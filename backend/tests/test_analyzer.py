from decimal import Decimal
from difflib import unified_diff
from io import StringIO
from textwrap import dedent

import pytest
from unidiff import PatchSet

from app.core.config import Settings
from app.models.entities import Category, Severity
from app.services.analyzer_service import ReviewFinding, analyze, flagged_hunks, inline_review_comments
from app.services.cost import BASE_RATES, Usage, file_delta, monthly_cost, round_delta
from app.services.scanner import Signal, redact, scan_file, scan_n_plus_one


def make_diff(before: str, after: str, path: str) -> str:
    return "".join(unified_diff(
        dedent(before).lstrip("\n").splitlines(keepends=True),
        dedent(after).lstrip("\n").splitlines(keepends=True),
        fromfile="a/" + path, tofile="b/" + path,
    ))


def test_ast_finds_only_new_queries_inside_loops():
    code = dedent("""
        async def get_all(session, ids):
            seeded = await session.execute(select(User))
            for id in ids:
                await session.get(User, id)
                log.info(id)
            while ids:
                await session.scalar(select(User))
                ids.pop()
            return [await session.get(User, id) for id in ids]
    """).lstrip("\n")
    assert scan_n_plus_one(code, {2, 4, 5, 7, 9}) == {4, 7, 9}
    assert scan_n_plus_one(code, {3}) == {3}
    assert scan_n_plus_one(code, {2, 5}) == set()


def test_inline_suggestion_matches_current_diff_and_preserves_indentation():
    path = "customers.py"
    old = "def load(ids):\n    return fetch_all(ids)\n"
    current = "def load(ids):\n    rows = [lookup(item) for item in ids]\n    return rows\n"
    fix = make_diff(current, old, path)
    pull_diff = PatchSet(StringIO(make_diff(old, current, path)))
    finding = Signal(Category.SQL_N_PLUS_1, Severity.HIGH, path, 2, "Batch lookups")

    comment, = inline_review_comments(pull_diff, [ReviewFinding(finding, finding.explanation, fix)])
    assert {key: value for key, value in comment.items() if key != "body"} == {
        "path": path, "line": 3, "side": "RIGHT", "start_line": 2, "start_side": "RIGHT",
    }
    assert chr(96) * 3 + "suggestion\n    return fetch_all(ids)\n" in comment["body"]

    stale_fix = fix.replace("-    return rows", "-    return stale")
    comment, = inline_review_comments(pull_diff, [ReviewFinding(finding, finding.explanation, stale_fix)])
    assert comment["line"] == 2
    assert "suggestion" not in comment["body"]


def test_ast_ignores_query_constructing_an_iterable_and_nested_function_defs():
    code = dedent("""
        async def users(db):
            for row in await db.fetch():
                async def later():
                    return await db.get(row)
                record(row)
    """).lstrip("\n")
    assert scan_n_plus_one(code, {2, 4}) == set()


@pytest.mark.parametrize(
    ("before", "after", "path", "category"),
    [
        ("@router.get('/users')\n", "@router.post('/users')\n", "routes.py", Category.BREAKING_API),
        ("app.get('/v1/users', fn);\n", "app.get('/v2/users', fn);\n", "routes.ts", Category.BREAKING_API),
        ("app.route('/users').get(fn);\n", "app.route('/users').post(fn);\n", "routes.ts", Category.BREAKING_API),
        ("@router.api_route('/users',\n    methods=['GET'],\n)\n",
         "@router.api_route('/users',\n    methods=['POST'],\n)\n", "routes.py", Category.BREAKING_API),
        ("class UserInput(BaseModel):\n    timezone: str = 'UTC'\n",
         "class UserInput(BaseModel):\n    timezone: str\n", "schemas.py", Category.BREAKING_API),
        ("SELECT id FROM users LIMIT 100;\n", "SELECT * FROM users;\n", "query.sql", Category.SQL_N_PLUS_1),
        ("-- start\n", "ALTER TABLE events DROP COLUMN period;\n", "migration.sql", Category.BREAKING_API),
    ],
)
def test_detects_static_regressions(before, after, path, category):
    patch = PatchSet(StringIO(make_diff(before, after, path)))
    assert category in {item.category for item in scan_file(patch[0], after)}


def test_flags_unbounded_endpoint_queries_and_honors_explicit_limits():
    before = "@router.get('/users')\nasync def users(session):\n    return []\n"
    after = before.replace("return []", "return (await session.execute(select(User))).all()")
    diff = PatchSet(StringIO(make_diff(before, after, "routes.py")))
    assert any(item.severity == Severity.MEDIUM for item in scan_file(diff[0], after))
    bounded = after.replace("select(User)", "select(User).limit(100)")
    diff = PatchSet(StringIO(make_diff(before, bounded, "routes.py")))
    assert not scan_file(diff[0], bounded)


def test_environment_validation_is_not_an_api_schema_change():
    before = """
        const config = z.object({
          CORS_ORIGIN: z.string().optional(),
        });
    """
    after = before.replace(".optional()", "").replace(
        "const config", 'const client_secret = "fixture_very_long_secret";\n        const config',
    )
    env_patch = PatchSet(StringIO(make_diff(before, after, "server/src/config/env.js")))
    env_findings = scan_file(env_patch[0], None)
    assert {item.category for item in env_findings} == {Category.SECURITY}

    request_patch = PatchSet(StringIO(make_diff(before, after, "server/src/routes/request.js")))
    request_findings = scan_file(request_patch[0], None)
    assert any(item.category == Category.BREAKING_API for item in request_findings)


def test_projects_monthly_cost_from_signed_usage_changes():
    old = """
        response = client.responses.create(
            model="gpt-4o", input="abcdefghijkl", max_output_tokens=200,
        )
    """
    new = old.replace('"gpt-4o"', '"gpt-4o-mini"').replace("max_output_tokens=200", "max_output_tokens=100")
    patch = PatchSet(StringIO(make_diff(old, new, "inference.py")))
    delta, findings = file_delta(patch[0], daily_requests=10_000, override={})
    before = monthly_cost(Usage("openai", "gpt-4o", 3, 200), 10_000, BASE_RATES)
    after = monthly_cost(Usage("openai", "gpt-4o-mini", 3, 100), 10_000, BASE_RATES)
    assert round_delta(delta) == round_delta(after - before) == Decimal("-584.12")
    assert len(findings) == 1 and findings[0].severity == Severity.LOW
    assert file_delta(patch[0], 0, {})[0] == Decimal(0)


def test_picks_up_anthropic_and_bedrock_calls():
    source = (
        'await claude.messages.create(model="claude-sonnet-4-5", max_tokens=100, content="1234")\n'
        'await bedrock.converse(modelId="amazon.nova-lite-v1:0", maxTokens=100, text="1234")\n'
    )
    patch = PatchSet(StringIO(make_diff("", source, "inference.py")))
    delta, findings = file_delta(patch[0], 1_000, {"bedrock:amazon.nova-lite-v1:0": (Decimal("0.06"), Decimal("0.24"))})
    assert round_delta(delta) == Decimal("45.81")
    assert len(findings) == 2
    assert any("fallback rate" in item.explanation for item in findings)


async def test_analysis_redacts_secrets_and_excludes_their_hunks_from_ai():
    secret = "fixture_" + "very_long_secret"
    source = f'client_secret: str = "{secret}"\nquery = "SELECT * FROM users"\n'
    diff = make_diff("", source, "routes.py")

    async def load_source(_: str):
        return source

    review = await analyze(diff, "f" * 40, 200, Settings(_env_file=None), load_source, 1)
    assert review.risk_score >= 70
    assert Category.SECURITY in {item.signal.category for item in review.findings}
    assert secret not in review.flagged_diff and "[REDACTED]" in review.flagged_diff
    assert secret not in review.summary_markdown
    assert flagged_hunks(PatchSet(StringIO(diff)), [item.signal for item in review.findings],
                         include_security=False) == ""


def test_redacting_pem_preserves_diff_line_counts():
    body = "mock-key-material"
    diff = make_diff("", f"-----BEGIN PRIVATE KEY-----\n{body}\n-----END PRIVATE KEY-----\n", "credentials.pem")
    cleaned = redact(diff)
    assert body not in cleaned
    assert PatchSet(StringIO(cleaned))[0].added == 3
