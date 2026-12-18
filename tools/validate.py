#!/usr/bin/env python3
"""Reference validator for the Trip Repository Protocol (schema: 1).

Requires Python 3.10+ and PyYAML (`pip install pyyaml`).
Checks YAML 1.2 Core Schema restrictions, YAML 1.1/1.2 quoting parity,
field types/enums/unknown keys (allowing `x_*`), cross-file references,
Markdown link schemes and relative targets, and Git conflict markers.
"""

from __future__ import annotations

import argparse
from datetime import date, datetime, timezone
import math
from pathlib import Path
import posixpath
import re
import sys
from urllib.parse import unquote
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

try:
    import yaml
except ImportError:
    sys.stderr.write(
        "error: PyYAML is required to run this validator (install with: pip install pyyaml)\n"
    )
    sys.exit(2)

# Repo-local copies may flip these defaults to enforce stricter policies without CLI flags.
DEFAULT_NO_ORPHANS = False
DEFAULT_FLAT_PDFS = False
DEFAULT_NO_STRAY_ROOT_MD = False
DEFAULT_REQUIRE_REFERENCED_BOOKINGS = False

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*$")
DATE_RE = re.compile(r"^([0-9]{4})-([0-9]{2})-([0-9]{2})$")
DATETIME_RE = re.compile(
    r"^([0-9]{4})-([0-9]{2})-([0-9]{2})T([01][0-9]|2[0-3]):([0-5][0-9])$"
)
TIME_RE = re.compile(r"^([01][0-9]|2[0-3]):([0-5][0-9])$")
TIME_LIKE_RE = re.compile(r"^[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?$")
DATE_LIKE_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:$|[Tt ])")
CURRENCY_RE = re.compile(r"^[A-Z]{3}$")
HTTP_URL_RE = re.compile(r"^https?://\S+$", re.IGNORECASE)
SCHEME_RE = re.compile(r"^([A-Za-z][A-Za-z0-9+.-]*):")
ALLOWED_SCHEMES = {"http", "https", "mailto", "tel"}
CONFLICT_RE = re.compile(r"^(<<<<<<<|=======|>>>>>>>)(\s|$)")
FENCE_RE = re.compile(r"^ {0,3}```")
MD_LINK_RE = re.compile(r"\[[^\]]*\]\(((?:[^()\s]+|\([^()\s]*\))+)\)")
INLINE_CODE_RE = re.compile(r"`[^`]*`")
HTML_COMMENT_RE = re.compile(r"<!--[\s\S]*?-->")
FLAT_PDF_RE = re.compile(r"^[^\s/\\)]+\.pdf$")

YAML12_NULL = {"", "~", "null", "Null", "NULL"}
YAML12_BOOL = {"true", "True", "TRUE", "false", "False", "FALSE"}
YAML12_INT_RE = re.compile(r"^(?:[-+]?[0-9]+|0o[0-7]+|0x[0-9a-fA-F]+)$")
YAML12_FLOAT_RE = re.compile(
    r"^(?:[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$"
)
PLAIN_DEC_INT_RE = re.compile(r"^-?(?:0|[1-9][0-9]*)$")
PLAIN_DEC_NUM_RE = re.compile(r"^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?$")

BOOKING_TYPES = {
    "flight", "train", "transit", "ferry", "car", "transfer",
    "stay", "activity", "dining", "pass", "document", "other",
}
BOOKING_STATUSES = {"confirmed", "pending", "unbooked", "cancelled"}
COST_STATUSES = {"paid", "due", "estimated", "free"}
LAUNDRY_STATUSES = {"available", "tight", "none"}
BOOKING_ROLES = {"checkin", "stay", "checkout", "pickup", "dropoff"}
ALLOWED_ROOT_MD = {"checklist.md", "agents.md", "readme.md", "license.md", "contributing.md"}

try:
    ZoneInfo("UTC")
    HAS_TZDATA = True
except ZoneInfoNotFoundError:
    HAS_TZDATA = False


class _StrictSafeLoader(yaml.SafeLoader):
    """SafeLoader used purely for composing YAML nodes with YAML 1.1 implicit tags."""


class YVal:
    """Parsed YAML value carrying its 1-indexed source line and scalar style."""

    __slots__ = ("kind", "value", "line", "raw", "style", "key_lines")

    def __init__(self, kind, value, line, raw=None, style=None, key_lines=None):
        self.kind = kind  # "map" | "seq" | "str" | "int" | "float" | "bool" | "null" | "invalid"
        self.value = value
        self.line = line
        self.raw = raw
        self.style = style
        self.key_lines = key_lines or {}


def _yaml12_plain_kind(raw: str) -> str:
    if raw in YAML12_NULL:
        return "null"
    if raw in YAML12_BOOL:
        return "bool"
    if YAML12_INT_RE.match(raw):
        return "int"
    if YAML12_FLOAT_RE.match(raw):
        return "float"
    return "str"


def _strip_html_comments_outside_fences(text: str) -> str:
    if "<!--" not in text:
        return text
    parts = re.split(
        r"(^ {0,3}```[\s\S]*?^ {0,3}```[^\r\n]*|^ {0,3}```[\s\S]*$)",
        text,
        flags=re.MULTILINE,
    )
    for i in range(0, len(parts), 2):
        parts[i] = HTML_COMMENT_RE.sub(lambda m: re.sub(r"[^\r\n]", "", m.group(0)), parts[i])
    return "".join(parts)


def _check_conflicts(text: str, rel: str, errors: list[str], line_offset: int = 0) -> None:
    in_fence = False
    for idx, line in enumerate(text.splitlines(), 1):
        if FENCE_RE.match(line):
            in_fence = not in_fence
            continue
        if not in_fence and CONFLICT_RE.match(line):
            errors.append(f"{rel}:{idx + line_offset}: unresolved Git conflict marker")


def parse_strict_yaml(
    text: str, rel: str, errors: list[str], line_offset: int = 0
) -> YVal | None:
    """Parse a single YAML document enforcing YAML 1.2 Core + YAML 1.1 quoting parity."""
    doc_count = 0
    bad_syntax = False
    try:
        for ev in yaml.parse(text, Loader=_StrictSafeLoader):
            ln = ev.start_mark.line + 1 + line_offset
            if isinstance(ev, yaml.DocumentStartEvent):
                doc_count += 1
                if doc_count > 1:
                    errors.append(f"{rel}:{ln}: multiple YAML documents are not allowed")
                    bad_syntax = True
            elif isinstance(ev, yaml.AliasEvent):
                errors.append(f"{rel}:{ln}: YAML aliases (*{ev.anchor}) are not allowed")
                bad_syntax = True
            else:
                anchor = getattr(ev, "anchor", None)
                if anchor is not None:
                    errors.append(f"{rel}:{ln}: YAML anchors (&{anchor}) are not allowed")
                    bad_syntax = True
                tag = getattr(ev, "tag", None)
                if tag is not None:
                    errors.append(f"{rel}:{ln}: explicit YAML tags ({tag}) are not allowed")
                    bad_syntax = True
    except yaml.YAMLError as exc:
        mark = getattr(exc, "problem_mark", None)
        ln = (mark.line + 1 + line_offset) if mark is not None else (1 + line_offset)
        msg = getattr(exc, "problem", None) or str(exc).splitlines()[0]
        errors.append(f"{rel}:{ln}: YAML syntax error: {msg}")
        return None

    if bad_syntax:
        return None

    try:
        root = yaml.compose(text, Loader=_StrictSafeLoader)
    except yaml.YAMLError as exc:
        mark = getattr(exc, "problem_mark", None)
        ln = (mark.line + 1 + line_offset) if mark is not None else (1 + line_offset)
        msg = getattr(exc, "problem", None) or str(exc).splitlines()[0]
        errors.append(f"{rel}:{ln}: YAML syntax error: {msg}")
        return None

    if root is None:
        return YVal("null", None, 1 + line_offset)

    def convert(node: yaml.Node) -> YVal:
        ln = node.start_mark.line + 1 + line_offset
        if isinstance(node, yaml.MappingNode):
            out: dict[str, YVal] = {}
            klines: dict[str, int] = {}
            for k_node, v_node in node.value:
                k_ln = k_node.start_mark.line + 1 + line_offset
                if not isinstance(k_node, yaml.ScalarNode):
                    errors.append(f"{rel}:{k_ln}: mapping keys must be plain strings")
                    continue
                if k_node.style is None and k_node.value == "<<":
                    errors.append(f"{rel}:{k_ln}: YAML merge keys (<<) are not allowed")
                    continue
                if k_node.style is None and (
                    _yaml12_plain_kind(k_node.value) != "str"
                    or k_node.tag != "tag:yaml.org,2002:str"
                ):
                    errors.append(
                        f"{rel}:{k_ln}: quote mapping key {k_node.value!r} so it stays a string"
                    )
                key = k_node.value
                if key in out:
                    errors.append(
                        f"{rel}:{k_ln}: duplicate key {key!r} (first seen at line {klines[key]})"
                    )
                    continue
                out[key] = convert(v_node)
                klines[key] = k_ln
            return YVal("map", out, ln, key_lines=klines)

        if isinstance(node, yaml.SequenceNode):
            return YVal("seq", [convert(c) for c in node.value], ln)

        assert isinstance(node, yaml.ScalarNode)
        raw = node.value
        if node.style is not None:
            return YVal("str", raw, ln, raw=raw, style=node.style)

        k12 = _yaml12_plain_kind(raw)
        tag11 = node.tag
        if k12 == "null":
            return YVal("null", None, ln, raw=raw)
        if k12 == "bool":
            if raw not in ("true", "false"):
                errors.append(
                    f"{rel}:{ln}: use lowercase true/false instead of {raw!r} (or quote as string)"
                )
            return YVal("bool", raw.lower() == "true", ln, raw=raw)
        if k12 == "int":
            if not PLAIN_DEC_INT_RE.match(raw):
                errors.append(
                    f"{rel}:{ln}: ambiguous unquoted numeric literal {raw!r} — quote it if it is a string (e.g. \"{raw}\") or write a plain decimal integer"
                )
                return YVal("invalid", raw, ln, raw=raw)
            return YVal("int", int(raw), ln, raw=raw)
        if k12 == "float":
            if not PLAIN_DEC_NUM_RE.match(raw):
                errors.append(
                    f"{rel}:{ln}: non-standard numeric literal {raw!r} — use a finite decimal number or quote it as a string"
                )
                return YVal("invalid", raw, ln, raw=raw)
            val = float(raw)
            if not math.isfinite(val):
                errors.append(f"{rel}:{ln}: number {raw!r} must be finite")
                return YVal("invalid", raw, ln, raw=raw)
            return YVal("float", val, ln, raw=raw)

        # k12 == "str": ensure YAML 1.1 SafeLoader also keeps it a string, and require quoting dates/times.
        if tag11 != "tag:yaml.org,2002:str":
            short_tag = tag11.rsplit(":", 1)[-1]
            errors.append(
                f"{rel}:{ln}: quote {raw!r} (e.g. \"{raw}\") — YAML 1.1 parsers read it as {short_tag}"
            )
            return YVal("str", raw, ln, raw=raw)
        if TIME_LIKE_RE.match(raw) or DATE_LIKE_RE.match(raw):
            errors.append(
                f"{rel}:{ln}: quote date/time value \"{raw}\" for YAML 1.1/1.2 consistency"
            )
        return YVal("str", raw, ln, raw=raw)

    return convert(root)


def _valid_iso_date(s: str) -> date | None:
    m = DATE_RE.match(s)
    if not m:
        return None
    try:
        return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None


def _valid_iso_date_or_dt(s: str) -> tuple[date, datetime | None] | None:
    d = _valid_iso_date(s)
    if d is not None:
        return (d, None)
    m = DATETIME_RE.match(s)
    if not m:
        return None
    try:
        dt = datetime(
            int(m.group(1)), int(m.group(2)), int(m.group(3)),
            int(m.group(4)), int(m.group(5)),
        )
        return (dt.date(), dt)
    except ValueError:
        return None


def _check_tz(s: str, rel: str, ln: int, field: str, errors: list[str]) -> ZoneInfo | None:
    if not HAS_TZDATA:
        return None
    try:
        return ZoneInfo(s)
    except (ZoneInfoNotFoundError, ValueError, KeyError):
        errors.append(f"{rel}:{ln}: {field}: unknown IANA timezone {s!r}")
        return None


def _check_keys(
    node: YVal, allowed: set[str], required: set[str], rel: str, ctx: str, errors: list[str]
) -> dict[str, YVal] | None:
    if node.kind != "map":
        errors.append(f"{rel}:{node.line}: {ctx}: expected mapping, got {node.kind}")
        return None
    m: dict[str, YVal] = node.value
    for k in m:
        if k not in allowed and not k.startswith("x_"):
            errors.append(f"{rel}:{node.key_lines.get(k, node.line)}: {ctx}: unknown key {k!r}")
    for k in sorted(required):
        if k not in m:
            errors.append(f"{rel}:{node.line}: {ctx}: missing required key {k!r}")
    return m


def _expect_str(
    node: YVal, rel: str, ctx: str, errors: list[str], *, non_empty: bool = True
) -> str | None:
    if node.kind == "invalid":
        return None
    if node.kind != "str":
        hint = f' — wrap in quotes ("{node.raw}")' if node.raw is not None and node.kind in ("int", "float", "bool") else ""
        errors.append(f"{rel}:{node.line}: {ctx}: expected string, got {node.kind}{hint}")
        return None
    if non_empty and not node.value.strip():
        errors.append(f"{rel}:{node.line}: {ctx}: must be a non-empty string")
        return None
    return node.value


def _expect_slug(node: YVal, rel: str, ctx: str, errors: list[str]) -> str | None:
    s = _expect_str(node, rel, ctx, errors)
    if s is not None and not SLUG_RE.match(s):
        errors.append(f"{rel}:{node.line}: {ctx}: invalid slug {s!r} (expected ^[a-z0-9][a-z0-9_-]*$)")
        return None
    return s


def _expect_bool(node: YVal, rel: str, ctx: str, errors: list[str]) -> bool | None:
    if node.kind != "bool":
        errors.append(f"{rel}:{node.line}: {ctx}: expected boolean (true/false), got {node.kind}")
        return None
    return bool(node.value)


def _expect_int(node: YVal, rel: str, ctx: str, errors: list[str]) -> int | None:
    if node.kind == "invalid":
        return None
    if node.kind != "int":
        errors.append(f"{rel}:{node.line}: {ctx}: expected integer, got {node.kind}")
        return None
    return int(node.value)


def _expect_num(node: YVal, rel: str, ctx: str, errors: list[str]) -> float | None:
    if node.kind == "invalid":
        return None
    if node.kind not in ("int", "float"):
        errors.append(f"{rel}:{node.line}: {ctx}: expected number, got {node.kind}")
        return None
    return float(node.value)


def _expect_seq(node: YVal, rel: str, ctx: str, errors: list[str]) -> list[YVal] | None:
    if node.kind != "seq":
        errors.append(f"{rel}:{node.line}: {ctx}: expected list, got {node.kind}")
        return None
    return node.value


def _expect_url(node: YVal, rel: str, ctx: str, errors: list[str]) -> str | None:
    s = _expect_str(node, rel, ctx, errors)
    if s is not None and not HTTP_URL_RE.match(s):
        errors.append(f"{rel}:{node.line}: {ctx}: expected http:// or https:// URL, got {s!r}")
        return None
    return s


def _expect_date(node: YVal, rel: str, ctx: str, errors: list[str]) -> date | None:
    s = _expect_str(node, rel, ctx, errors)
    if s is None:
        return None
    d = _valid_iso_date(s)
    if d is None:
        errors.append(f"{rel}:{node.line}: {ctx}: expected valid YYYY-MM-DD date, got {s!r}")
    return d


def _expect_date_or_dt(
    node: YVal, rel: str, ctx: str, errors: list[str]
) -> tuple[date, datetime | None] | None:
    s = _expect_str(node, rel, ctx, errors)
    if s is None:
        return None
    res = _valid_iso_date_or_dt(s)
    if res is None:
        errors.append(
            f"{rel}:{node.line}: {ctx}: expected YYYY-MM-DD or YYYY-MM-DDTHH:MM, got {s!r}"
        )
    return res


def _check_codes(node: YVal, rel: str, ctx: str, errors: list[str]) -> None:
    seq = _expect_seq(node, rel, ctx, errors)
    if seq is None:
        return
    for i, item in enumerate(seq):
        m = _check_keys(item, {"label", "value"}, {"value"}, rel, f"{ctx}[{i}]", errors)
        if m is None:
            continue
        if "label" in m:
            _expect_str(m["label"], rel, f"{ctx}[{i}].label", errors)
        if "value" in m:
            _expect_str(m["value"], rel, f"{ctx}[{i}].value", errors)


def _check_attachments(
    node: YVal,
    trip_dir: Path,
    rel: str,
    ctx: str,
    referenced_atts: set[str],
    errors: list[str],
    flat_pdfs: bool,
) -> None:
    seq = _expect_seq(node, rel, ctx, errors)
    if seq is None:
        return
    for i, item in enumerate(seq):
        m = _check_keys(item, {"path", "label"}, {"path"}, rel, f"{ctx}[{i}]", errors)
        if m is None:
            continue
        if "label" in m:
            _expect_str(m["label"], rel, f"{ctx}[{i}].label", errors)
        if "path" not in m:
            continue
        p = _expect_str(m["path"], rel, f"{ctx}[{i}].path", errors)
        if p is None:
            continue
        ln = m["path"].line
        parts = p.split("/")
        if "\\" in p or not p.startswith("attachments/") or len(parts) < 2 or any(
            seg in ("", ".", "..") for seg in parts
        ):
            errors.append(
                f"{rel}:{ln}: {ctx}[{i}].path: must be a normalized path under attachments/ (got {p!r})"
            )
            continue
        sub = "/".join(parts[1:])
        if flat_pdfs and not FLAT_PDF_RE.match(sub):
            errors.append(
                f"{rel}:{ln}: {ctx}[{i}].path: must be a flat lowercase .pdf with no whitespace or ')' (got {p!r})"
            )
        target = trip_dir / p
        if not target.is_file():
            errors.append(f"{rel}:{ln}: {ctx}[{i}].path: missing file {p!r}")
        else:
            referenced_atts.add(sub)


def _check_markdown_links(
    text: str,
    trip_dir: Path,
    file_rel_to_trip: str,
    disp_rel: str,
    base_line: int,
    is_literal_block: bool,
    referenced_atts: set[str],
    errors: list[str],
    flat_pdfs: bool,
) -> None:
    clean = _strip_html_comments_outside_fences(text)
    base_dir = posixpath.dirname(file_rel_to_trip)
    in_fence = False
    for idx, line in enumerate(clean.splitlines()):
        if FENCE_RE.match(line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        ln = (base_line + idx) if is_literal_block else base_line
        scan = INLINE_CODE_RE.sub("", line)
        for m in MD_LINK_RE.finditer(scan):
            href = m.group(1).strip()
            if not href or href.startswith("#"):
                continue
            if href.startswith("//") or href.startswith("/"):
                errors.append(f"{disp_rel}:{ln}: root/protocol-relative link not allowed: {href!r}")
                continue
            sm = SCHEME_RE.match(href)
            if sm:
                scheme = sm.group(1).lower()
                if scheme not in ALLOWED_SCHEMES:
                    errors.append(f"{disp_rel}:{ln}: disallowed link scheme {scheme!r} in {href!r}")
                continue
            path_part = unquote(href.split("#", 1)[0].split("?", 1)[0])
            if not path_part:
                continue
            if "\\" in path_part:
                errors.append(f"{disp_rel}:{ln}: backslash in relative link: {href!r}")
                continue
            joined = posixpath.normpath(posixpath.join(base_dir, path_part) if base_dir else path_part)
            if joined == ".." or joined.startswith("../") or joined.startswith("/"):
                errors.append(f"{disp_rel}:{ln}: relative link escapes trip root: {href!r}")
                continue
            target = trip_dir / joined
            if not target.exists():
                errors.append(f"{disp_rel}:{ln}: broken relative link {href!r} (resolved to {joined!r})")
                continue
            if joined.startswith("attachments/") and target.is_file():
                sub = joined[len("attachments/"):]
                if flat_pdfs and not FLAT_PDF_RE.match(sub):
                    errors.append(
                        f"{disp_rel}:{ln}: attachment link must target a flat lowercase .pdf with no whitespace or ')': {href!r}"
                    )
                referenced_atts.add(sub)


def _check_md_field(
    node: YVal,
    trip_dir: Path,
    file_rel: str,
    disp_rel: str,
    ctx: str,
    referenced_atts: set[str],
    errors: list[str],
    flat_pdfs: bool,
    *,
    non_empty: bool = False,
) -> str | None:
    s = _expect_str(node, disp_rel, ctx, errors, non_empty=non_empty)
    if s is None:
        return None
    is_lit = node.style == "|"
    base_ln = node.line + 1 if is_lit else node.line
    _check_markdown_links(
        s, trip_dir, file_rel, disp_rel, base_ln, is_lit, referenced_atts, errors, flat_pdfs
    )
    return s


def _split_frontmatter(text: str) -> tuple[str | None, int, bool]:
    """Return (frontmatter_text, body_start_line_0idx, unclosed_error)."""
    lines = text.splitlines(keepends=True)
    if not lines or lines[0].rstrip("\r\n") != "---":
        return (None, 0, False)
    for i in range(1, len(lines)):
        if lines[i].rstrip("\r\n") in ("---", "..."):
            return ("".join(lines[1:i]), i + 1, False)
    return (None, 0, True)


def validate_trip(
    trip_dir: Path,
    label_prefix: str,
    *,
    no_orphans: bool = False,
    flat_pdfs: bool = False,
    no_stray_root_md: bool = False,
    require_referenced_bookings: bool = False,
) -> tuple[list[str], dict[str, int]]:
    errors: list[str] = []
    stats = {"days": 0, "bookings": 0, "notes": 0, "attachments": 0}
    disp = lambda rel: f"{label_prefix}{rel}" if label_prefix else rel

    # Flag common misnamed files.
    for bad_yml in ("trip.yml", "bookings.yml"):
        if (trip_dir / bad_yml).exists():
            errors.append(f"{disp(bad_yml)}:1: use .yaml extension, not .yml")
    if (trip_dir / "plan.md").exists():
        errors.append(
            f"{disp('plan.md')}:1: legacy plan.md found alongside trip.yaml — remove it to avoid two sources of truth"
        )
    if no_stray_root_md:
        for entry in sorted(trip_dir.iterdir()):
            if entry.is_file() and not entry.name.startswith(".") and entry.suffix.lower() == ".md":
                if entry.name.lower() not in ALLOWED_ROOT_MD and entry.name != "plan.md":
                    errors.append(
                        f"{disp(entry.name)}:1: unexpected root Markdown file — put reader-facing docs in notes/ or drafts in research/"
                    )

    trip_path = trip_dir / "trip.yaml"
    if not trip_path.is_file():
        errors.append(f"{disp('trip.yaml')}:1: missing required trip.yaml")
        return errors, stats

    def read_utf8(path: Path, rel: str) -> str | None:
        try:
            txt = path.read_text(encoding="utf-8")
        except UnicodeDecodeError as exc:
            errors.append(f"{disp(rel)}:1: invalid UTF-8: {exc}")
            return None
        _check_conflicts(txt, disp(rel), errors)
        return txt

    # 1. trip.yaml
    traveler_ids: set[str] = set()
    leg_ids: set[str] = set()
    default_tz: str | None = None
    trip_txt = read_utf8(trip_path, "trip.yaml")
    if trip_txt is not None:
        t_root = parse_strict_yaml(trip_txt, disp("trip.yaml"), errors)
        if t_root is not None:
            tm = _check_keys(
                t_root,
                {"schema", "title", "short_title", "start", "end", "timezone", "travelers", "legs"},
                {"schema", "title"},
                disp("trip.yaml"),
                "trip",
                errors,
            )
            if tm is not None:
                if "schema" in tm:
                    sv = _expect_int(tm["schema"], disp("trip.yaml"), "schema", errors)
                    if sv is not None and sv != 1:
                        errors.append(f"{disp('trip.yaml')}:{tm['schema'].line}: schema: expected 1, got {sv}")
                if "title" in tm:
                    _expect_str(tm["title"], disp("trip.yaml"), "title", errors)
                if "short_title" in tm:
                    _expect_str(tm["short_title"], disp("trip.yaml"), "short_title", errors)
                d_start = _expect_date(tm["start"], disp("trip.yaml"), "start", errors) if "start" in tm else None
                d_end = _expect_date(tm["end"], disp("trip.yaml"), "end", errors) if "end" in tm else None
                if d_start and d_end and d_end < d_start:
                    errors.append(f"{disp('trip.yaml')}:{tm['end'].line}: end ({d_end}) is before start ({d_start})")
                if "timezone" in tm:
                    tz_s = _expect_str(tm["timezone"], disp("trip.yaml"), "timezone", errors)
                    if tz_s:
                        _check_tz(tz_s, disp("trip.yaml"), tm["timezone"].line, "timezone", errors)
                        default_tz = tz_s
                if "travelers" in tm:
                    seq = _expect_seq(tm["travelers"], disp("trip.yaml"), "travelers", errors)
                    for i, it in enumerate(seq or []):
                        m = _check_keys(it, {"id", "name", "short_name"}, {"id", "name"}, disp("trip.yaml"), f"travelers[{i}]", errors)
                        if not m:
                            continue
                        if "id" in m:
                            tid = _expect_slug(m["id"], disp("trip.yaml"), f"travelers[{i}].id", errors)
                            if tid:
                                if tid in traveler_ids:
                                    errors.append(f"{disp('trip.yaml')}:{m['id'].line}: duplicate traveler id {tid!r}")
                                traveler_ids.add(tid)
                        if "name" in m:
                            _expect_str(m["name"], disp("trip.yaml"), f"travelers[{i}].name", errors)
                        if "short_name" in m:
                            _expect_str(m["short_name"], disp("trip.yaml"), f"travelers[{i}].short_name", errors)
                if "legs" in tm:
                    seq = _expect_seq(tm["legs"], disp("trip.yaml"), "legs", errors)
                    for i, it in enumerate(seq or []):
                        m = _check_keys(it, {"id", "title", "short_title"}, {"id", "title"}, disp("trip.yaml"), f"legs[{i}]", errors)
                        if not m:
                            continue
                        if "id" in m:
                            lid = _expect_slug(m["id"], disp("trip.yaml"), f"legs[{i}].id", errors)
                            if lid:
                                if lid in leg_ids:
                                    errors.append(f"{disp('trip.yaml')}:{m['id'].line}: duplicate leg id {lid!r}")
                                leg_ids.add(lid)
                        if "title" in m:
                            _expect_str(m["title"], disp("trip.yaml"), f"legs[{i}].title", errors)
                        if "short_title" in m:
                            _expect_str(m["short_title"], disp("trip.yaml"), f"legs[{i}].short_title", errors)

    referenced_atts: set[str] = set()

    # 2. bookings.yaml
    booking_ids: dict[str, tuple[str, int]] = {}  # id -> (status, line)
    backup_refs: list[tuple[str, str, int]] = []
    bk_path = trip_dir / "bookings.yaml"
    if bk_path.is_file():
        bk_txt = read_utf8(bk_path, "bookings.yaml")
        if bk_txt is not None:
            b_root = parse_strict_yaml(bk_txt, disp("bookings.yaml"), errors)
            if b_root is not None:
                bm = _check_keys(b_root, {"bookings"}, {"bookings"}, disp("bookings.yaml"), "bookings.yaml", errors)
                seq = _expect_seq(bm["bookings"], disp("bookings.yaml"), "bookings", errors) if bm and "bookings" in bm else None
                allowed_bk = {
                    "id", "type", "status", "title", "short_title", "subtitle", "url",
                    "start", "end", "timezone", "end_timezone", "travelers", "backup_for",
                    "codes", "location", "contact", "cost", "cancel_by", "cancel_note",
                    "book_opens", "book_by", "laundry", "passengers", "attachments",
                    "updates", "notes",
                }
                for i, it in enumerate(seq or []):
                    stats["bookings"] += 1
                    ctx = f"bookings[{i}]"
                    m = _check_keys(it, allowed_bk, {"id", "type", "title"}, disp("bookings.yaml"), ctx, errors)
                    if not m:
                        continue
                    bid = _expect_slug(m["id"], disp("bookings.yaml"), f"{ctx}.id", errors) if "id" in m else None
                    if bid:
                        ctx = f"bookings[{bid}]"
                    status = "confirmed"
                    if "status" in m:
                        st = _expect_str(m["status"], disp("bookings.yaml"), f"{ctx}.status", errors)
                        if st:
                            if st not in BOOKING_STATUSES:
                                errors.append(f"{disp('bookings.yaml')}:{m['status'].line}: {ctx}.status: invalid {st!r} (expected one of {sorted(BOOKING_STATUSES)})")
                            else:
                                status = st
                    if bid:
                        if bid in booking_ids:
                            errors.append(f"{disp('bookings.yaml')}:{m['id'].line}: duplicate booking id {bid!r} (first at line {booking_ids[bid][1]})")
                        else:
                            booking_ids[bid] = (status, m["id"].line)
                    if "type" in m:
                        bt = _expect_str(m["type"], disp("bookings.yaml"), f"{ctx}.type", errors)
                        if bt and bt not in BOOKING_TYPES:
                            errors.append(f"{disp('bookings.yaml')}:{m['type'].line}: {ctx}.type: invalid {bt!r} (expected one of {sorted(BOOKING_TYPES)})")
                    for sk in ("title", "short_title", "subtitle", "cancel_note"):
                        if sk in m:
                            _expect_str(m[sk], disp("bookings.yaml"), f"{ctx}.{sk}", errors)
                    if "url" in m:
                        _expect_url(m["url"], disp("bookings.yaml"), f"{ctx}.url", errors)
                    b_start = _expect_date_or_dt(m["start"], disp("bookings.yaml"), f"{ctx}.start", errors) if "start" in m else None
                    b_end = _expect_date_or_dt(m["end"], disp("bookings.yaml"), f"{ctx}.end", errors) if "end" in m else None
                    tz_name = default_tz
                    tz_obj = None
                    if "timezone" in m:
                        ts = _expect_str(m["timezone"], disp("bookings.yaml"), f"{ctx}.timezone", errors)
                        if ts:
                            tz_name = ts
                            tz_obj = _check_tz(ts, disp("bookings.yaml"), m["timezone"].line, f"{ctx}.timezone", errors)
                    elif default_tz and HAS_TZDATA:
                        try:
                            tz_obj = ZoneInfo(default_tz)
                        except Exception:
                            tz_obj = None
                    end_tz_name = tz_name
                    end_tz_obj = tz_obj
                    if "end_timezone" in m:
                        ets = _expect_str(m["end_timezone"], disp("bookings.yaml"), f"{ctx}.end_timezone", errors)
                        if ets:
                            end_tz_name = ets
                            end_tz_obj = _check_tz(ets, disp("bookings.yaml"), m["end_timezone"].line, f"{ctx}.end_timezone", errors)
                    if b_start and b_end:
                        if end_tz_name and tz_name and end_tz_name != tz_name:
                            if b_start[1] and b_end[1] and tz_obj and end_tz_obj:
                                u1 = b_start[1].replace(tzinfo=tz_obj).astimezone(timezone.utc)
                                u2 = b_end[1].replace(tzinfo=end_tz_obj).astimezone(timezone.utc)
                                if u2 < u1:
                                    errors.append(f"{disp('bookings.yaml')}:{m['end'].line}: {ctx}.end is before start in UTC")
                        elif b_start[1] and b_end[1]:
                            if b_end[1] < b_start[1]:
                                errors.append(f"{disp('bookings.yaml')}:{m['end'].line}: {ctx}.end is before start (set end_timezone if crossing timezones)")
                        elif b_end[0] < b_start[0]:
                            errors.append(f"{disp('bookings.yaml')}:{m['end'].line}: {ctx}.end is before start")
                    for dk in ("cancel_by", "book_opens", "book_by"):
                        if dk in m:
                            _expect_date_or_dt(m[dk], disp("bookings.yaml"), f"{ctx}.{dk}", errors)
                    if "travelers" in m:
                        tseq = _expect_seq(m["travelers"], disp("bookings.yaml"), f"{ctx}.travelers", errors)
                        seen_t: set[str] = set()
                        for j, tn in enumerate(tseq or []):
                            tid = _expect_slug(tn, disp("bookings.yaml"), f"{ctx}.travelers[{j}]", errors)
                            if tid:
                                if tid not in traveler_ids:
                                    errors.append(f"{disp('bookings.yaml')}:{tn.line}: {ctx}.travelers[{j}]: unknown traveler {tid!r}")
                                if tid in seen_t:
                                    errors.append(f"{disp('bookings.yaml')}:{tn.line}: {ctx}.travelers[{j}]: duplicate traveler {tid!r}")
                                seen_t.add(tid)
                    if "backup_for" in m:
                        bf = _expect_slug(m["backup_for"], disp("bookings.yaml"), f"{ctx}.backup_for", errors)
                        if bf and bid:
                            backup_refs.append((bid, bf, m["backup_for"].line))
                    if "codes" in m:
                        _check_codes(m["codes"], disp("bookings.yaml"), f"{ctx}.codes", errors)
                    if "location" in m:
                        lm = _check_keys(m["location"], {"name", "address", "lat", "lng", "url"}, set(), disp("bookings.yaml"), f"{ctx}.location", errors)
                        if lm is not None:
                            for sk in ("name", "address"):
                                if sk in lm:
                                    _expect_str(lm[sk], disp("bookings.yaml"), f"{ctx}.location.{sk}", errors)
                            if "url" in lm:
                                _expect_url(lm["url"], disp("bookings.yaml"), f"{ctx}.location.url", errors)
                            if ("lat" in lm) != ("lng" in lm):
                                errors.append(f"{disp('bookings.yaml')}:{m['location'].line}: {ctx}.location: lat and lng must be provided together")
                            if "lat" in lm:
                                lat = _expect_num(lm["lat"], disp("bookings.yaml"), f"{ctx}.location.lat", errors)
                                if lat is not None and not (-90 <= lat <= 90):
                                    errors.append(f"{disp('bookings.yaml')}:{lm['lat'].line}: {ctx}.location.lat out of range [-90, 90]")
                            if "lng" in lm:
                                lng = _expect_num(lm["lng"], disp("bookings.yaml"), f"{ctx}.location.lng", errors)
                                if lng is not None and not (-180 <= lng <= 180):
                                    errors.append(f"{disp('bookings.yaml')}:{lm['lng'].line}: {ctx}.location.lng out of range [-180, 180]")
                    if "contact" in m:
                        cm = _check_keys(m["contact"], {"name", "phone", "email"}, set(), disp("bookings.yaml"), f"{ctx}.contact", errors)
                        if cm is not None:
                            for sk in ("name", "phone", "email"):
                                if sk in cm:
                                    _expect_str(cm[sk], disp("bookings.yaml"), f"{ctx}.contact.{sk}", errors)
                    if "cost" in m:
                        cm = _check_keys(m["cost"], {"amount", "currency", "status", "note"}, set(), disp("bookings.yaml"), f"{ctx}.cost", errors)
                        if cm is not None:
                            if "amount" in cm:
                                amt = _expect_num(cm["amount"], disp("bookings.yaml"), f"{ctx}.cost.amount", errors)
                                if amt is not None and amt < 0:
                                    errors.append(f"{disp('bookings.yaml')}:{cm['amount'].line}: {ctx}.cost.amount must be >= 0")
                                if "currency" not in cm:
                                    errors.append(f"{disp('bookings.yaml')}:{m['cost'].line}: {ctx}.cost: currency is required when amount is set")
                            if "currency" in cm:
                                cur = _expect_str(cm["currency"], disp("bookings.yaml"), f"{ctx}.cost.currency", errors)
                                if cur and not CURRENCY_RE.match(cur):
                                    errors.append(f"{disp('bookings.yaml')}:{cm['currency'].line}: {ctx}.cost.currency: expected 3 uppercase letters, ISO 4217 (got {cur!r})")
                            if "status" in cm:
                                cs = _expect_str(cm["status"], disp("bookings.yaml"), f"{ctx}.cost.status", errors)
                                if cs and cs not in COST_STATUSES:
                                    errors.append(f"{disp('bookings.yaml')}:{cm['status'].line}: {ctx}.cost.status: invalid {cs!r} (expected one of {sorted(COST_STATUSES)})")
                            if "note" in cm:
                                _expect_str(cm["note"], disp("bookings.yaml"), f"{ctx}.cost.note", errors)
                    if "laundry" in m:
                        lnd = _check_keys(m["laundry"], {"status", "note"}, {"status"}, disp("bookings.yaml"), f"{ctx}.laundry", errors)
                        if lnd is not None:
                            if "status" in lnd:
                                ls = _expect_str(lnd["status"], disp("bookings.yaml"), f"{ctx}.laundry.status", errors)
                                if ls and ls not in LAUNDRY_STATUSES:
                                    errors.append(f"{disp('bookings.yaml')}:{lnd['status'].line}: {ctx}.laundry.status: invalid {ls!r} (expected one of {sorted(LAUNDRY_STATUSES)})")
                            if "note" in lnd:
                                _expect_str(lnd["note"], disp("bookings.yaml"), f"{ctx}.laundry.note", errors)
                    if "passengers" in m:
                        pseq = _expect_seq(m["passengers"], disp("bookings.yaml"), f"{ctx}.passengers", errors)
                        for j, pn in enumerate(pseq or []):
                            pm = _check_keys(pn, {"traveler", "label", "codes", "attachments", "notes"}, set(), disp("bookings.yaml"), f"{ctx}.passengers[{j}]", errors)
                            if pm is None:
                                continue
                            if "traveler" not in pm and "label" not in pm:
                                errors.append(f"{disp('bookings.yaml')}:{pn.line}: {ctx}.passengers[{j}]: requires traveler or label")
                            if "traveler" in pm:
                                tid = _expect_slug(pm["traveler"], disp("bookings.yaml"), f"{ctx}.passengers[{j}].traveler", errors)
                                if tid and tid not in traveler_ids:
                                    errors.append(f"{disp('bookings.yaml')}:{pm['traveler'].line}: {ctx}.passengers[{j}].traveler: unknown traveler {tid!r}")
                            if "label" in pm:
                                _expect_str(pm["label"], disp("bookings.yaml"), f"{ctx}.passengers[{j}].label", errors)
                            if "codes" in pm:
                                _check_codes(pm["codes"], disp("bookings.yaml"), f"{ctx}.passengers[{j}].codes", errors)
                            if "attachments" in pm:
                                _check_attachments(pm["attachments"], trip_dir, disp("bookings.yaml"), f"{ctx}.passengers[{j}].attachments", referenced_atts, errors, flat_pdfs)
                            if "notes" in pm:
                                _check_md_field(pm["notes"], trip_dir, "bookings.yaml", disp("bookings.yaml"), f"{ctx}.passengers[{j}].notes", referenced_atts, errors, flat_pdfs)
                    if "attachments" in m:
                        _check_attachments(m["attachments"], trip_dir, disp("bookings.yaml"), f"{ctx}.attachments", referenced_atts, errors, flat_pdfs)
                    if "updates" in m:
                        useq = _expect_seq(m["updates"], disp("bookings.yaml"), f"{ctx}.updates", errors)
                        for j, un in enumerate(useq or []):
                            um = _check_keys(un, {"date", "note"}, {"date", "note"}, disp("bookings.yaml"), f"{ctx}.updates[{j}]", errors)
                            if not um:
                                continue
                            if "date" in um:
                                _expect_date(um["date"], disp("bookings.yaml"), f"{ctx}.updates[{j}].date", errors)
                            if "note" in um:
                                _check_md_field(um["note"], trip_dir, "bookings.yaml", disp("bookings.yaml"), f"{ctx}.updates[{j}].note", referenced_atts, errors, flat_pdfs, non_empty=True)
                    if "notes" in m:
                        _check_md_field(m["notes"], trip_dir, "bookings.yaml", disp("bookings.yaml"), f"{ctx}.notes", referenced_atts, errors, flat_pdfs)

    for bid, bf, ln in backup_refs:
        if bf == bid:
            errors.append(f"{disp('bookings.yaml')}:{ln}: bookings[{bid}].backup_for cannot reference itself")
        elif bf not in booking_ids:
            errors.append(f"{disp('bookings.yaml')}:{ln}: bookings[{bid}].backup_for: unknown booking {bf!r}")

    # 3. days/*.yaml
    referenced_bookings: set[str] = set()
    days_dir = trip_dir / "days"
    if days_dir.is_dir():
        for entry in sorted(days_dir.iterdir()):
            if entry.name.startswith("."):
                continue
            rel = f"days/{entry.name}"
            if entry.is_dir():
                errors.append(f"{disp(rel)}:1: subdirectories inside days/ are not part of the protocol")
                continue
            if entry.suffix == ".yml":
                errors.append(f"{disp(rel)}:1: use .yaml extension, not .yml")
                continue
            if entry.suffix != ".yaml":
                errors.append(f"{disp(rel)}:1: unexpected file in days/ (expected *.yaml)")
                continue
            stats["days"] += 1
            d_txt = read_utf8(entry, rel)
            if d_txt is None:
                continue
            d_root = parse_strict_yaml(d_txt, disp(rel), errors)
            if d_root is None:
                continue
            dm = _check_keys(
                d_root,
                {"date", "end_date", "order", "leg", "title", "subtitle", "route", "bookings", "notes", "items"},
                {"date", "title"},
                disp(rel),
                "day",
                errors,
            )
            if not dm:
                continue
            dd = _expect_date(dm["date"], disp(rel), "date", errors) if "date" in dm else None
            de = _expect_date(dm["end_date"], disp(rel), "end_date", errors) if "end_date" in dm else None
            if dd and de and de < dd:
                errors.append(f"{disp(rel)}:{dm['end_date'].line}: end_date ({de}) is before date ({dd})")
            if "order" in dm:
                _expect_int(dm["order"], disp(rel), "order", errors)
            if "leg" in dm:
                lid = _expect_slug(dm["leg"], disp(rel), "leg", errors)
                if lid and lid not in leg_ids:
                    errors.append(f"{disp(rel)}:{dm['leg'].line}: unknown leg {lid!r} (not defined in trip.yaml)")
            if "title" in dm:
                _expect_str(dm["title"], disp(rel), "title", errors)
            if "subtitle" in dm:
                _expect_str(dm["subtitle"], disp(rel), "subtitle", errors)
            if "route" in dm:
                rm = _check_keys(dm["route"], {"drive", "distance_km", "summary", "links"}, set(), disp(rel), "route", errors)
                if rm is not None:
                    if "drive" in rm:
                        _expect_str(rm["drive"], disp(rel), "route.drive", errors)
                    if "distance_km" in rm:
                        dkm = _expect_num(rm["distance_km"], disp(rel), "route.distance_km", errors)
                        if dkm is not None and dkm <= 0:
                            errors.append(f"{disp(rel)}:{rm['distance_km'].line}: route.distance_km must be > 0")
                    if "summary" in rm:
                        _check_md_field(rm["summary"], trip_dir, rel, disp(rel), "route.summary", referenced_atts, errors, flat_pdfs)
                    if "links" in rm:
                        lseq = _expect_seq(rm["links"], disp(rel), "route.links", errors)
                        for j, lnode in enumerate(lseq or []):
                            lm = _check_keys(lnode, {"label", "url"}, {"label", "url"}, disp(rel), f"route.links[{j}]", errors)
                            if not lm:
                                continue
                            if "label" in lm:
                                _expect_str(lm["label"], disp(rel), f"route.links[{j}].label", errors)
                            if "url" in lm:
                                _expect_url(lm["url"], disp(rel), f"route.links[{j}].url", errors)
            if "bookings" in dm:
                bseq = _expect_seq(dm["bookings"], disp(rel), "bookings", errors)
                for j, bn in enumerate(bseq or []):
                    if bn.kind == "str":
                        bid = _expect_slug(bn, disp(rel), f"bookings[{j}]", errors)
                        if bid:
                            if bid not in booking_ids:
                                errors.append(f"{disp(rel)}:{bn.line}: bookings[{j}]: unknown booking {bid!r}")
                            referenced_bookings.add(bid)
                    elif bn.kind == "map":
                        bm = _check_keys(bn, {"id", "role", "note"}, {"id"}, disp(rel), f"bookings[{j}]", errors)
                        if not bm:
                            continue
                        if "id" in bm:
                            bid = _expect_slug(bm["id"], disp(rel), f"bookings[{j}].id", errors)
                            if bid:
                                if bid not in booking_ids:
                                    errors.append(f"{disp(rel)}:{bm['id'].line}: bookings[{j}].id: unknown booking {bid!r}")
                                referenced_bookings.add(bid)
                        if "role" in bm:
                            role = _expect_str(bm["role"], disp(rel), f"bookings[{j}].role", errors)
                            if role and role not in BOOKING_ROLES:
                                errors.append(f"{disp(rel)}:{bm['role'].line}: bookings[{j}].role: invalid {role!r} (expected one of {sorted(BOOKING_ROLES)})")
                        if "note" in bm:
                            _check_md_field(bm["note"], trip_dir, rel, disp(rel), f"bookings[{j}].note", referenced_atts, errors, flat_pdfs)
                    else:
                        errors.append(f"{disp(rel)}:{bn.line}: bookings[{j}]: expected booking id string or mapping")
            if "notes" in dm:
                _check_md_field(dm["notes"], trip_dir, rel, disp(rel), "notes", referenced_atts, errors, flat_pdfs)
            if "items" in dm:
                iseq = _expect_seq(dm["items"], disp(rel), "items", errors)
                for j, inode in enumerate(iseq or []):
                    ictx = f"items[{j}]"
                    im = _check_keys(
                        inode,
                        {"time", "end", "approx", "optional", "highlight", "label", "bookings", "codes", "notes"},
                        set(),
                        disp(rel),
                        ictx,
                        errors,
                    )
                    if im is None:
                        continue
                    for tk in ("time", "end"):
                        if tk in im:
                            ts = _expect_str(im[tk], disp(rel), f"{ictx}.{tk}", errors)
                            if ts is not None and not TIME_RE.match(ts):
                                errors.append(f"{disp(rel)}:{im[tk].line}: {ictx}.{tk}: expected 24-hour HH:MM (00:00–23:59), got {ts!r}")
                    for bk in ("approx", "optional", "highlight"):
                        if bk in im:
                            _expect_bool(im[bk], disp(rel), f"{ictx}.{bk}", errors)
                    if "label" in im:
                        _expect_str(im["label"], disp(rel), f"{ictx}.label", errors)
                    has_bookings = False
                    if "bookings" in im:
                        bseq = _expect_seq(im["bookings"], disp(rel), f"{ictx}.bookings", errors)
                        if bseq:
                            has_bookings = True
                        for k, bn in enumerate(bseq or []):
                            bid = _expect_slug(bn, disp(rel), f"{ictx}.bookings[{k}]", errors)
                            if bid:
                                if bid not in booking_ids:
                                    errors.append(f"{disp(rel)}:{bn.line}: {ictx}.bookings[{k}]: unknown booking {bid!r}")
                                referenced_bookings.add(bid)
                    if "codes" in im:
                        _check_codes(im["codes"], disp(rel), f"{ictx}.codes", errors)
                    has_notes = False
                    if "notes" in im:
                        ns = _check_md_field(im["notes"], trip_dir, rel, disp(rel), f"{ictx}.notes", referenced_atts, errors, flat_pdfs)
                        if ns and ns.strip():
                            has_notes = True
                    if not has_notes and not has_bookings:
                        errors.append(f"{disp(rel)}:{inode.line}: {ictx}: requires non-empty notes or at least one booking")

    if require_referenced_bookings:
        for bid, (status, ln) in sorted(booking_ids.items(), key=lambda kv: kv[1][1]):
            if status != "cancelled" and bid not in referenced_bookings:
                errors.append(f"{disp('bookings.yaml')}:{ln}: booking {bid!r} is not referenced by any file in days/")

    # 4. checklist.md
    cl_path = trip_dir / "checklist.md"
    if cl_path.is_file():
        cl_txt = read_utf8(cl_path, "checklist.md")
        if cl_txt is not None:
            _check_markdown_links(cl_txt, trip_dir, "checklist.md", disp("checklist.md"), 1, True, referenced_atts, errors, flat_pdfs)

    # 5. notes/*.md
    notes_dir = trip_dir / "notes"
    if notes_dir.is_dir():
        for entry in sorted(notes_dir.iterdir()):
            if entry.name.startswith("."):
                continue
            rel = f"notes/{entry.name}"
            if entry.is_dir():
                errors.append(f"{disp(rel)}:1: subdirectories inside notes/ are not part of the protocol")
                continue
            if entry.suffix.lower() != ".md":
                errors.append(f"{disp(rel)}:1: unexpected file in notes/ (expected *.md)")
                continue
            stats["notes"] += 1
            n_txt = read_utf8(entry, rel)
            if n_txt is None:
                continue
            fm_txt, body_idx, unclosed = _split_frontmatter(n_txt)
            if unclosed:
                errors.append(f"{disp(rel)}:1: unclosed YAML frontmatter (missing closing ---)")
            elif fm_txt is not None and fm_txt.strip():
                fm_root = parse_strict_yaml(fm_txt, disp(rel), errors, line_offset=1)
                if fm_root is not None and fm_root.kind != "null":
                    fmm = _check_keys(fm_root, {"title", "short_title", "order"}, set(), disp(rel), "frontmatter", errors)
                    if fmm is not None:
                        if "title" in fmm:
                            _expect_str(fmm["title"], disp(rel), "frontmatter.title", errors)
                        if "short_title" in fmm:
                            _expect_str(fmm["short_title"], disp(rel), "frontmatter.short_title", errors)
                        if "order" in fmm:
                            _expect_num(fmm["order"], disp(rel), "frontmatter.order", errors)
            body_lines = n_txt.splitlines(keepends=True)[body_idx:]
            _check_markdown_links("".join(body_lines), trip_dir, rel, disp(rel), body_idx + 1, True, referenced_atts, errors, flat_pdfs)

    # 6. attachments/
    att_dir = trip_dir / "attachments"
    if att_dir.is_dir():
        on_disk: set[str] = set()
        for p in sorted(att_dir.rglob("*")):
            if p.name.startswith(".") or p.is_dir():
                continue
            sub = p.relative_to(att_dir).as_posix()
            on_disk.add(sub)
            if flat_pdfs and not FLAT_PDF_RE.match(sub):
                errors.append(f"{disp('attachments/' + sub)}:1: attachment must be a flat lowercase .pdf with no whitespace or ')'")
        stats["attachments"] = len(on_disk)
        if no_orphans:
            for sub in sorted(on_disk - referenced_atts):
                errors.append(f"{disp('attachments/' + sub)}:1: unreferenced attachment (not linked from bookings.yaml, days/, checklist.md, or notes/)")

    return errors, stats


def discover_targets(root: Path) -> tuple[list[tuple[Path, str]], list[str]]:
    if (root / "trip.yaml").is_file():
        return [(root, "")], []
    trips: list[tuple[Path, str]] = []
    errs: list[str] = []
    for entry in sorted(root.iterdir()):
        if not entry.is_dir() or entry.name.startswith(".") or entry.name == "attachments":
            continue
        if (entry / "trip.yaml").is_file():
            trips.append((entry, f"{entry.name}/"))
        elif (entry / "trip.yml").is_file():
            errs.append(f"{entry.name}/trip.yml:1: use trip.yaml, not trip.yml")
        elif (entry / "plan.md").is_file():
            errs.append(f"{entry.name}/plan.md:1: missing trip.yaml (legacy plan.md format is no longer supported)")
    return trips, errs


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Validate Trip Repository Protocol (schema: 1) trips.")
    ap.add_argument("paths", nargs="*", help="Trip directory or repo root (defaults to repo root of script or cwd).")
    ap.add_argument("--no-orphans", action="store_true", default=DEFAULT_NO_ORPHANS, help="Fail if any file in attachments/ is unreferenced.")
    ap.add_argument("--flat-pdfs", action="store_true", default=DEFAULT_FLAT_PDFS, help="Require attachments to be flat lowercase .pdf files without spaces or ')'.")
    ap.add_argument("--no-stray-root-md", action="store_true", default=DEFAULT_NO_STRAY_ROOT_MD, help="Fail on unexpected *.md files directly in the trip root.")
    ap.add_argument("--require-referenced-bookings", action="store_true", default=DEFAULT_REQUIRE_REFERENCED_BOOKINGS, help="Fail if a non-cancelled booking is not referenced in days/.")
    args = ap.parse_args(argv)

    raw_paths = [Path(p) for p in args.paths]
    if not raw_paths:
        script_path = Path(__file__).resolve()
        if script_path.parent.name == "scripts" and script_path.parent.parent.name == ".github":
            raw_paths = [script_path.parent.parent.parent]
        else:
            raw_paths = [Path.cwd()]

    all_errors: list[str] = []
    summaries: list[str] = []
    for target in raw_paths:
        if not target.is_dir():
            all_errors.append(f"{target}: not a directory")
            continue
        trips, disc_errs = discover_targets(target)
        all_errors.extend(disc_errs)
        if not trips and not disc_errs:
            all_errors.append(f"{target}: no trip.yaml found (neither directly nor in a top-level subdirectory)")
            continue
        for tdir, prefix in trips:
            errs, st = validate_trip(
                tdir,
                prefix,
                no_orphans=args.no_orphans,
                flat_pdfs=args.flat_pdfs,
                no_stray_root_md=args.no_stray_root_md,
                require_referenced_bookings=args.require_referenced_bookings,
            )
            all_errors.extend(errs)
            name = prefix.rstrip("/") or tdir.resolve().name
            summaries.append(
                f"{name}: {st['days']} days, {st['bookings']} bookings, {st['notes']} notes, {st['attachments']} attachments"
            )

    if all_errors:
        for e in all_errors:
            print(f"ERROR: {e}")
        print(f"\nValidation failed with {len(all_errors)} error(s).")
        return 1

    for s in summaries:
        print(f"OK — {s}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
