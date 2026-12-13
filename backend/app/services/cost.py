import math
import re
from collections import Counter
from dataclasses import dataclass
from decimal import Decimal, ROUND_HALF_UP
from textwrap import dedent

from unidiff import PatchedFile

from app.core.config import Settings
from app.models.entities import Category, Severity
from .scanner import DB_METHODS, DB_RECEIVER, Signal, scan_n_plus_one

BASE_RATES = {
    "openai:gpt-4o-mini": (Decimal("0.15"), Decimal("0.60")),
    "openai:gpt-4o": (Decimal("2.50"), Decimal("10")),
    "openai:gpt-4.1-mini": (Decimal("0.40"), Decimal("1.60")),
    "openai:*": (Decimal("0.15"), Decimal("0.60")),
    "anthropic:claude-haiku-4-5": (Decimal("1"), Decimal("5")),
    "anthropic:claude-sonnet-4-6": (Decimal("3"), Decimal("15")),
    "anthropic:*": (Decimal("3"), Decimal("15")),
    "bedrock:anthropic.claude-3-5-sonnet-20241022-v2:0": (Decimal("6"), Decimal("30")),
    "bedrock:*": (Decimal("3"), Decimal("15")),
}
CALL = re.compile(
    r"(?P<openai>(?:\b[\w.]+\.)?(?:chat\.completions|responses|embeddings)\.create\s*\()"
    r"|(?P<anthropic>(?:\b[\w.]+\.)?messages\.(?:create|stream)\s*\()"
    r"|(?P<bedrock>\b(?:[\w.]+\.)?(?:invoke_model(?:_with_response_stream)?|converse(?:_stream)?|"
    r"InvokeModel(?:WithResponseStream)?Command|Converse(?:Stream)?Command)\s*\()"
)
MODEL = re.compile(r"""(?:["']?(?:model|modelId|model_id)["']?)\s*[:=]\s*["']([\w.:-]+)["']""")
OUTPUT = re.compile(r"""(?:["']?(?:max_tokens|max_output_tokens|max_completion_tokens|maxTokens|maxTokenCount)["']?)\s*[:=]\s*(\d{1,7})""")
PROMPT = re.compile(r"""(?:["']?(?:content|input|prompt|text|system)["']?)\s*[:=]\s*(?:"([^"\n]*)"|'([^'\n]*)'|\x60([^\x60]+)\x60)""")
MAX_USD = Decimal("99999999.99")
DB_CALL = re.compile(r"\b(?P<receiver>[\w.]+)\.(?P<method>[A-Za-z]\w*)\s*\(")
SQL_QUERY = re.compile(r"""(?i)(?:^\s*|['"\x60])(?:SELECT\b|INSERT\s+INTO\b|UPDATE\s+\w+\s+SET\b|DELETE\s+FROM\b)""")
QUERY_METHODS = DB_METHODS | {"findMany", "findUnique", "findFirst", "aggregate", "queryRaw"}
TRAFFIC_TIERS = (10_000, 100_000, 1_000_000)


@dataclass(frozen=True, slots=True)
class Usage:
    provider: str
    model: str
    input_tokens: int
    output_tokens: int


@dataclass(frozen=True, slots=True)
class CostProjection:
    daily_requests: int
    llm: Decimal
    database: Decimal
    compute: Decimal


def rate_key(usage: Usage, rates: dict) -> str:
    prefix = f"{usage.provider}:"
    key = prefix + usage.model.lower()
    if key in rates:
        return key
    return max((candidate for candidate in rates if key.startswith(candidate + "-")),
               key=len, default=prefix + "*")


def monthly_cost(usage: Usage, daily_requests: int, rates: dict) -> Decimal:
    input_rate, output_rate = rates[rate_key(usage, rates)]
    return (usage.input_tokens * input_rate + usage.output_tokens * output_rate) * daily_requests * 30 / 1_000_000


def call_end(text: str, start: int) -> int:
    stack = 1
    quote = ""
    escaped = False
    for index in range(start, min(len(text), start + 8_000)):
        char = text[index]
        if quote:
            if not escaped and char == quote:
                quote = ""
            escaped = char == "\\" and not escaped
        elif char in "\"'\x60":
            quote = char
        elif char == "(":
            stack += 1
        elif char == ")":
            stack -= 1
            if stack == 0:
                return index + 1
    return min(len(text), start + 2_000)


def calls(file: PatchedFile, before: bool) -> list[tuple[Usage, int]]:
    found = []
    for hunk in file:
        lines = [
            (line.value, line.source_line_no if before else line.target_line_no,
             line.is_removed if before else line.is_added)
            for line in hunk if (line.source_line_no if before else line.target_line_no) is not None
        ]
        text = "".join(line[0] for line in lines)
        for match in CALL.finditer(text):
            end = call_end(text, match.end())
            start_line = text.count("\n", 0, match.start())
            end_line = text.count("\n", 0, end)
            related = lines[start_line:end_line + 1]
            if not any(line[2] for line in related):
                continue
            snippet = text[match.start():end]
            provider = match.lastgroup
            model = MODEL.search(snippet)
            output = OUTPUT.search(snippet)
            literals = ["".join(groups) for groups in PROMPT.findall(snippet)]
            inputs = max(1, math.ceil(sum(len(part) for part in literals) / 4)) if literals else 300
            outputs = 0 if "embeddings.create" in match[0] else (int(output[1]) if output else 256)
            found.append((Usage(provider, model[1] if model else "", inputs, outputs), related[0][1]))
    return found


def file_delta(file: PatchedFile, daily_requests: int, override: dict) -> tuple[Decimal, list[Signal]]:
    rates = BASE_RATES | override
    before, after = calls(file, before=True), calls(file, before=False)
    counts = Counter(usage for usage, _ in after)
    counts.subtract(usage for usage, _ in before)
    signals: list[Signal] = []
    total = Decimal(0)
    for provider in sorted({usage.provider for usage, count in counts.items() if count}):
        changes = {usage: count for usage, count in counts.items() if count and usage.provider == provider}
        amount = sum((monthly_cost(usage, daily_requests, rates) * count for usage, count in changes.items()), Decimal(0))
        total += amount
        primary = next((usage for usage, count in changes.items() if count > 0), next(iter(changes)))
        removed = changes[primary] < 0
        line = next(line for item, line in (before if removed else after) if item == primary)
        added_calls = sum(count for count in changes.values() if count > 0)
        removed_calls = sum(-count for count in changes.values() if count < 0)
        rate_note = ""
        if any(rate_key(usage, rates).endswith(":*") for usage in changes):
            rate_note = " Includes the configured provider fallback rate."
        signals.append(Signal(
            Category.LLM_COST,
            Severity.HIGH if amount >= 100 else Severity.MEDIUM if amount > 0 else Severity.LOW,
            file.path, line,
            f"{provider} usage changed ({added_calls} added, {removed_calls} removed). "
            f"A changed call uses ~{primary.input_tokens} input and {primary.output_tokens} output tokens. "
            f"Projected monthly change {amount:+,.2f} USD.{rate_note}",
            source_line=removed,
        ))
    return total, signals


def round_delta(amount: Decimal) -> Decimal:
    return max(-MAX_USD, min(MAX_USD, amount)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def database_calls(file: PatchedFile, *, before: bool, loop_iterations: int) -> int:
    total = 0
    for hunk in file:
        lines = [line.value for line in hunk if line.is_context or (line.is_removed if before else line.is_added)]
        counts = {}
        for number, line in enumerate(lines, 1):
            if line.lstrip().startswith(("#", "//", "--")):
                continue
            calls_on_line = sum(
                match["method"] in QUERY_METHODS and DB_RECEIVER.search(match["receiver"]) is not None
                for match in DB_CALL.finditer(line)
            )
            if calls_on_line or SQL_QUERY.search(line):
                counts[number] = max(1, calls_on_line)
        loops = (
            scan_n_plus_one(dedent("".join(lines)), set(counts))
            if counts and file.path.endswith(".py") else set()
        )
        total += sum(count * (loop_iterations if number in loops else 1) for number, count in counts.items())
    return total


def project_costs(files: list[PatchedFile], settings: Settings) -> list[CostProjection]:
    llm_delta, db_delta, llm_calls_delta = Decimal(0), 0, 0
    loop_iterations = settings.slash_db_loop_iterations
    for file in files:
        llm_delta += file_delta(file, 1, settings.model_pricing)[0]
        db_delta += database_calls(file, before=False, loop_iterations=loop_iterations)
        db_delta -= database_calls(file, before=True, loop_iterations=loop_iterations)
        llm_calls_delta += len(calls(file, before=False)) - len(calls(file, before=True))
    cpu_ms_delta = (db_delta + llm_calls_delta) * settings.slash_cpu_ms_per_call
    return [
        CostProjection(
            volume,
            llm_delta * volume,
            db_delta * volume * 30 * settings.slash_db_usd_per_million_queries / 1_000_000,
            cpu_ms_delta * volume * 30 * settings.slash_compute_usd_per_vcpu_hour / 3_600_000,
        )
        for volume in TRAFFIC_TIERS
    ]
