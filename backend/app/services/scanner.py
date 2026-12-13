import ast
import re
from bisect import bisect_right
from dataclasses import dataclass
from textwrap import dedent

from unidiff import PatchedFile

from app.models.entities import Category, Severity

ASSIGNED_SECRET = re.compile(
    r"""(?i)\b(?:[a-z0-9_]*(?:api[_-]?key|client[_-]?secret|password|passwd|secret[_-]?key|access[_-]?token|auth[_-]?token)|token)["']?\s*(?::\s*[\w\[\] |.]+\s*)?[:=]\s*(?P<secret>['"][^'"\n]{6,}['"])"""
)
TOKEN_SECRET = re.compile(
    r"\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16})\b"
)
PRIVATE_KEY = re.compile(r"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----")
PRIVATE_KEY_BLOCK = re.compile(
    r"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----"
)
PRIVATE_KEY_BODY = re.compile(r"(?m)^([+ -]?[ \t]*)[A-Za-z0-9+/]{60,}={0,2}$")
PLACEHOLDER = re.compile(r"(?i)^(?:example|changeme|your[_-]|placeholder|<|\$\{|redacted|dummy|test[_-])")

ROUTE = re.compile(
    r"""(?i)(?:@|\b)(?:app|[a-z_]\w*router|router|api|server)\.(get|post|patch|put|delete|options|head|api_route|route)\(\s*['"]([^'"]+)['"]"""
)
METHODS = re.compile(r"""methods\s*=\s*\[([^\]]+)\]""")
CHAIN_METHOD = re.compile(r"\.(get|post|patch|put|delete|options|head)\s*\(")
ZOD_FIELD = re.compile(r"^\s*(\w+)\s*:\s*z\.[\w.]+\(")
ENV_CONFIG_MODULE = re.compile(
    r"(?:^|/)(?:config|configs|settings)/(?:env|environment)(?:[._-](?:schema|config|settings))?\.[cm]?[jt]sx?$",
    re.IGNORECASE,
)
DDL = re.compile(r"(?i)\b(?:DROP\s+(?:TABLE|COLUMN|TYPE)|RENAME\s+(?:COLUMN|TO)|ALTER\s+COLUMN\b.+(?:\bTYPE\b|\bSET\s+NOT\s+NULL))\b")
SQL_STAR = re.compile(r"(?is)\bSELECT\s+(?:[\w]+\.)?\*\s+FROM\b")
SQL_BOUND = re.compile(r"(?i)\b(?:LIMIT\s+[\d:$?]|FETCH\s+(?:NEXT|FIRST)\b)")
DB_RECEIVER = re.compile(r"(?i)(?:^|\.)(?:db|conn(?:ection)?|.*session|cursor|engine|objects|.*repo(?:sitory)?)(?:\.|$)")
DB_METHODS = {"execute", "executemany", "get", "query", "scalar", "scalars", "fetch", "fetchall", "filter", "find_all", "select"}
COMPREHENSIONS = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)


@dataclass(frozen=True, slots=True)
class Signal:
    category: Category
    severity: Severity
    file_path: str
    line_number: int | None
    explanation: str
    source_line: bool = False


def redact(text: str) -> str:
    def scrub_key(match: re.Match) -> str:
        lines = match[0].split("\n")
        return "\n".join((line[0] if index and line.startswith(("+", "-", " ")) else "") + "[REDACTED PRIVATE KEY]"
                         for index, line in enumerate(lines))

    text = PRIVATE_KEY_BLOCK.sub(scrub_key, text)
    text = ASSIGNED_SECRET.sub(lambda match: match[0].replace(match["secret"], '"[REDACTED]"'), text)
    text = TOKEN_SECRET.sub("[REDACTED]", text)
    text = PRIVATE_KEY_BODY.sub(r"\1[REDACTED ENCODED DATA]", text)
    return re.sub(r"-----\b(?:BEGIN|END) (?:[A-Z0-9 ]+ )?PRIVATE KEY-----", "[REDACTED PRIVATE KEY]", text)


def has_secret(line: str) -> bool:
    for match in ASSIGNED_SECRET.finditer(line):
        if not PLACEHOLDER.match(match["secret"][1:-1]):
            return True
    return bool(TOKEN_SECRET.search(line) or PRIVATE_KEY.search(line))


def parse_python(source: str) -> ast.Module | None:
    try:
        return ast.parse(source)
    except (SyntaxError, ValueError, RecursionError):
        return None


def overlaps(node: ast.AST, changed: set[int]) -> bool:
    return any(line in changed for line in range(node.lineno, node.end_lineno + 1))


def db_call(node: ast.AST) -> bool:
    return (
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr in DB_METHODS
        and bool(DB_RECEIVER.search(ast.unparse(node.func.value)))
    )


def loop_lines(tree: ast.AST, changed: set[int]) -> set[int]:
    lines: set[int] = set()

    class Visitor(ast.NodeVisitor):
        def __init__(self):
            self.loop_headers: list[int] = []

        def generic_visit(self, node):
            if isinstance(node, COMPREHENSIONS):
                self.visit(node.generators[0].iter)
                self.loop_headers.append(node.lineno)
                for generator in node.generators[1:]:
                    self.visit(generator)
                for condition in node.generators[0].ifs:
                    self.visit(condition)
                for field in ("elt", "key", "value"):
                    if child := getattr(node, field, None):
                        self.visit(child)
                self.loop_headers.pop()
                return
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
                outer_loops, self.loop_headers = self.loop_headers, []
                super().generic_visit(node)
                self.loop_headers = outer_loops
                return
            if self.loop_headers and db_call(node):
                new_loop = next((line for line in reversed(self.loop_headers) if line in changed), None)
                if overlaps(node, changed):
                    lines.add(node.lineno)
                elif new_loop is not None:
                    lines.add(new_loop)
            super().generic_visit(node)

        def visit_For(self, node):
            self.visit(node.iter)
            self.loop_headers.append(node.lineno)
            for statement in node.body:
                self.visit(statement)
            self.loop_headers.pop()
            for statement in node.orelse:
                self.visit(statement)

        visit_AsyncFor = visit_For

        def visit_While(self, node):
            self.loop_headers.append(node.lineno)
            self.visit(node.test)
            for statement in node.body:
                self.visit(statement)
            self.loop_headers.pop()
            for statement in node.orelse:
                self.visit(statement)

    Visitor().visit(tree)
    return lines


def scan_n_plus_one(source: str, changed: set[int]) -> set[int]:
    tree = parse_python(source)
    return loop_lines(tree, changed) if tree else set()


def is_route(node: ast.FunctionDef | ast.AsyncFunctionDef) -> bool:
    return any(ROUTE.search("@" + ast.unparse(decorator)) for decorator in node.decorator_list)


def unbounded_orm(tree: ast.Module, changed: set[int]) -> set[int]:
    found: set[int] = set()
    for function in ast.walk(tree):
        if not isinstance(function, (ast.FunctionDef, ast.AsyncFunctionDef)) or not is_route(function):
            continue
        assignments = {
            target.id: node.value
            for node in ast.walk(function)
            if isinstance(node, ast.Assign)
            for target in node.targets if isinstance(target, ast.Name)
        }
        for node in ast.walk(function):
            if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
                continue
            method = node.func.attr
            if method not in {"all", "fetchall", "execute", "scalars", "fetch"}:
                continue
            query = ast.unparse(node)
            related = overlaps(node, changed)
            if method in {"execute", "scalars", "fetch"} and node.args and isinstance(node.args[0], ast.Name):
                if (value := assignments.get(node.args[0].id)) is not None:
                    query = ast.unparse(value)
                    related = related or overlaps(value, changed)
            selects_rows = re.search(r"\b(?:select|query)\(|\.objects\.", query)
            bound = re.search(r"\.(?:limit|paginate|take|first|one|scalar)\(", query)
            if selects_rows and not bound and related:
                found.add(node.lineno)
    return found


def request_fields(tree: ast.Module, changed: set[int], removed_text: str) -> list[tuple[int, str]]:
    used = {
        item.id
        for func in ast.walk(tree)
        if isinstance(func, (ast.FunctionDef, ast.AsyncFunctionDef)) and is_route(func)
        for arg in (*func.args.posonlyargs, *func.args.args, *func.args.kwonlyargs)
        if arg.annotation is not None
        for item in ast.walk(arg.annotation)
        if isinstance(item, ast.Name)
    }
    found: list[tuple[int, str]] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.ClassDef):
            continue
        if node.name not in used and not node.name.endswith(("Request", "Input", "Payload")):
            continue
        if node.lineno in changed and not re.search(rf"(?m)^\s*class\s+{re.escape(node.name)}\b", removed_text):
            continue
        for field in node.body:
            if not isinstance(field, ast.AnnAssign) or not isinstance(field.target, ast.Name):
                continue
            if not overlaps(field, changed):
                continue
            value = field.value
            required = value is None or (
                isinstance(value, ast.Constant) and value.value is Ellipsis
            ) or (
                isinstance(value, ast.Call) and ast.unparse(value.func).split(".")[-1] == "Field"
                and not any(keyword.arg == "default_factory" or (
                    keyword.arg == "default" and ast.unparse(keyword.value) != "..."
                ) for keyword in value.keywords)
                and (not value.args or ast.unparse(value.args[0]) == "...")
            )
            name = field.target.id
            prior_required = any(
                re.match(rf"\s*{re.escape(name)}\s*:[^=\n]+(?:=\s*\.\.\.)?$", line)
                for line in removed_text.splitlines()
            )
            if required and not prior_required:
                found.append((field.lineno, name))
    return found


def routes_in_hunks(file: PatchedFile, before: bool) -> list[tuple[tuple[str, str], int, bool]]:
    found = []
    for hunk in file:
        lines = [line for line in hunk if not (line.is_added if before else line.is_removed)]
        text = "".join(line.value for line in lines)
        starts = [0, *(match.end() for match in re.finditer("\n", text))]
        for route in ROUTE.finditer(text):
            verb = route[1].upper()
            end = route.end()
            if verb in {"API_ROUTE", "ROUTE"}:
                tail = text[end:end + 500]
                if verb == "API_ROUTE":
                    methods = METHODS.search(tail.split(")", 1)[0])
                    if methods:
                        verb = ",".join(sorted(re.findall(r"[A-Za-z]+", methods[1].upper())))
                        end += methods.end()
                else:
                    tail = re.split(r";|\n[ \t]*[A-Za-z_]", tail, maxsplit=1)[0]
                    methods = list(CHAIN_METHOD.finditer(tail))
                    if methods:
                        verb = ",".join(sorted({item[1].upper() for item in methods}))
                        end += methods[-1].end()
            start_index = bisect_right(starts, route.start()) - 1
            end_index = bisect_right(starts, end) - 1
            location = lines[start_index].source_line_no if before else lines[start_index].target_line_no
            changed = any(line.is_removed if before else line.is_added for line in lines[start_index:end_index + 1])
            found.append(((verb, route[2]), location, changed))
    return found


def scan_file(file: PatchedFile, source: str | None) -> list[Signal]:
    path = file.path
    signals: list[Signal] = []
    scan_zod_requests = path.endswith((".js", ".jsx", ".ts", ".tsx")) and not ENV_CONFIG_MODULE.search(path)

    def add(category, severity, line, explanation, *, removed=False):
        signals.append(Signal(category, severity, path, line, explanation, removed))

    added = [line for hunk in file for line in hunk if line.is_added]
    removed = [line for hunk in file for line in hunk if line.is_removed]
    changed = {line.target_line_no for line in added}
    new_routes = {route for route, _, _ in routes_in_hunks(file, before=False)}
    for route, line, touched in routes_in_hunks(file, before=True):
        if touched and route not in new_routes:
            method, route_path = route
            add(Category.BREAKING_API, Severity.HIGH, line,
                f"Existing route {method} {redact(route_path)} was removed or changed. Keep the old contract during migration.",
                removed=True)

    for hunk in file:
        new_lines = [line for line in hunk if not line.is_removed]
        for index, line in enumerate(new_lines):
            if not line.is_added:
                continue
            value = line.value
            if has_secret(value):
                add(Category.SECURITY, Severity.HIGH, line.target_line_no,
                    "A hardcoded credential pattern was detected. Move the credential to a secret store and rotate it if exposed.")
            window = "".join(part.value for part in new_lines[index:index + 5]).split(";", 1)[0]
            if re.search(r"(?i)\bSELECT\b", value) and SQL_STAR.search(window) and not SQL_BOUND.search(window):
                add(Category.SQL_N_PLUS_1, Severity.MEDIUM, line.target_line_no,
                    "SELECT * has no visible row limit. Select the needed columns and add a bounded page size.")
            if DDL.search(value):
                add(Category.BREAKING_API, Severity.HIGH, line.target_line_no,
                    "Schema DDL removes or restricts an existing contract. Stage a backwards-compatible migration.")
            if re.search(r"(?i)(?:openapi|swagger|schema)", path) and re.match(r"^\s*-\s+\w+", value):
                prior = "".join(part.value for part in new_lines[max(0, index - 12):index])
                if re.search(r"(?m)^\s*required\s*:\s*$", prior):
                    add(Category.BREAKING_API, Severity.HIGH, line.target_line_no,
                        "The API schema adds a required field. Existing clients may need a default or a versioned contract.")
            if scan_zod_requests and (field := ZOD_FIELD.match(value)):
                optional = r"\.(?:optional|default|nullish)\("
                optional_before = any(
                    re.search(rf"\b{re.escape(field[1])}\s*:", old.value)
                    and re.search(optional, old.value) for old in removed
                )
                in_object = any("z.object(" in part.value for part in new_lines[max(0, index - 16):index])
                same_required = any(old.value.strip() == value.strip() for old in removed)
                if not re.search(optional, value) and not same_required and (in_object or optional_before):
                    add(Category.BREAKING_API, Severity.HIGH, line.target_line_no,
                        f"Validation adds required input {field[1]}. Existing clients may omit it.")

    if not path.endswith(".py") or not added:
        return signals

    tree = parse_python(source) if source is not None else None
    parsed = [tree] if tree is not None else []
    if tree is None:
        for hunk in file:
            fragment = "".join(line.value for line in hunk if not line.is_removed)
            offset = max(0, hunk.target_start - 1)
            partial = parse_python(dedent(fragment))
            if partial is not None:
                parsed.append(ast.increment_lineno(partial, offset))

    removed_text = "".join(line.value for line in removed)
    for tree in parsed:
        for line in sorted(loop_lines(tree, changed)):
            add(Category.SQL_N_PLUS_1, Severity.HIGH, line,
                "A database call can run once per loop iteration. Batch the lookups or eager-load the related records.")
        for line in sorted(unbounded_orm(tree, changed)):
            add(Category.SQL_N_PLUS_1, Severity.MEDIUM, line,
                "This endpoint may read an unbounded result set. Add pagination or an explicit query limit.")
        for line, name in request_fields(tree, changed, removed_text):
            add(Category.BREAKING_API, Severity.HIGH, line,
                f"Request field {name} is now required. Add a backwards-compatible default or version the contract.")
    return list(dict.fromkeys(signals))
