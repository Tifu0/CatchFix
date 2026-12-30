"""Masks error data before it leaves the process. Rules: specs/002-sanitization.md.

This mirrors packages/domain/src/sanitization. The vectors in specs/vectors keep both equal.
"""

import re

from ._vocabulary import TEMPLATES, WORDS

_MAX_INPUT = 4096
_MAX_OUTPUT = 1000
_MAX_IDENTIFIER = 64
_MAX_IDENTIFIER_DIGITS = 3
_MAX_PATH = 300
_MAX_FUNCTION = 200

_SPACE_CHARS = " \t\n\r\f\v"
_CUTS = ("[SQL:", "[parameters:", "DETAIL:", "(Background on this error")
_SPACES = re.compile(r"[ \t\n\r\f\v]+")
_UUID = re.compile(r"[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}")
_IPV4 = re.compile(r"(?<![A-Za-z0-9_])[0-9]{1,3}(?:\.[0-9]{1,3}){3}(?![A-Za-z0-9_])")
_NUMBER = re.compile(r"(?<![A-Za-z0-9_])[0-9]+(?:[.,:][0-9]+)*")
_TOKEN = re.compile(
    r"(?P<kept><(?:text|number|url|email|uuid|ip)>|[()\[\]{}'\":,;.=])"
    r"|(?P<word>[A-Za-z0-9_\u0080-\U0010ffff]+)"
    r"|(?P<other>.)",
    re.DOTALL,
)
_OUTPUT_TOKEN = re.compile(r"<[a-z]+>|[A-Za-z0-9_$]+|.", re.DOTALL)
_ASCII_WORD = re.compile(r"[A-Za-z0-9_]+")

# The rest of the message can hold values, in the query of an address.
_REACT_ERROR = re.compile(r"Minified React error #[0-9]{1,4}(?![A-Za-z0-9_])")

_IDENTIFIER = r"(<text>|[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*)"
_TEMPLATES = [
    (parts, re.compile(_IDENTIFIER.join(re.escape(part) for part in parts)))
    for parts in (template.split("{id}") for template in TEMPLATES)
]

_HOME_DIRECTORIES = {"home", "Users", "users"}
_DEPLOYMENT_ROOTS = (["opt", "render", "project", "src"], ["var", "task"], ["vercel", "path0"])
_DEPENDENCY_DIRECTORIES = ("node_modules", "site-packages", "dist-packages")
_WEBPACK_LAYERS = {"(rsc)", "(ssr)", "(app-pages-browser)", "(action-browser)"}


def sanitize_message(raw: str) -> str:
    text = raw[:_MAX_INPUT]
    positions = [index for index in map(text.find, _CUTS) if index >= 0]
    text = text[: min(positions, default=len(text))].strip(_SPACE_CHARS)
    known = _match_template(text)
    if known is not None:
        return known
    react = _REACT_ERROR.match(text)
    return react[0] if react else _mask(text)


def _match_template(text: str) -> str | None:
    for parts, pattern in _TEMPLATES:
        match = pattern.fullmatch(text)
        if match:
            names = [name if _is_safe_identifier(name) else "<text>" for name in match.groups()]
            return "".join(a + b for a, b in zip(parts, [*names, ""], strict=True))
    return None


def _is_safe_identifier(name: str) -> bool:
    digits = sum(char in "0123456789" for char in name)
    return len(name) <= _MAX_IDENTIFIER and digits <= _MAX_IDENTIFIER_DIGITS


def _mask(text: str) -> str:
    masked = " ".join(_mask_chunk(chunk) for chunk in _SPACES.split(text))
    masked = _UUID.sub("<uuid>", masked)
    masked = _IPV4.sub("<ip>", masked)
    masked = _NUMBER.sub("<number>", masked)
    masked = _TOKEN.sub(_mask_token, masked)
    masked = re.sub(" +", " ", masked)
    masked = re.sub("<text>(?: <text>)+", "<text>", masked)
    return _truncate(masked.strip(" "))


def _mask_chunk(chunk: str) -> str:
    if "://" in chunk:
        return "<url>"
    at = chunk.find("@", 1)
    return "<email>" if 0 < at < len(chunk) - 1 else chunk


def _mask_token(match: re.Match[str]) -> str:
    if match["kept"]:
        return match["kept"]
    word = match["word"]
    if not word:
        return " "
    # Only ASCII words are looked up: lowercasing maps some other characters onto ASCII letters.
    return word if _ASCII_WORD.fullmatch(word) and word.lower() in WORDS else "<text>"


def _truncate(text: str) -> str:
    if len(text) <= _MAX_OUTPUT:
        return text
    end = 0
    for match in _OUTPUT_TOKEN.finditer(text):
        if match.end() > _MAX_OUTPUT:
            break
        end = match.end()
    return text[:end].strip(" ")


def sanitize_path(raw: str, project_root: str | None = None) -> str:
    absolute, segments = _parse_path(raw)
    if absolute:
        segments = _drop_root(segments, project_root)
    for index in range(len(segments) - 1, 0, -1):
        if segments[index] in _DEPENDENCY_DIRECTORIES:
            segments = segments[index:]
            break
    segments = _drop_layers(_last_segments(_drop_layers(segments)))
    return "/".join(segments) or "unknown"


def _parse_path(raw: str) -> tuple[bool, list[str]]:
    path = re.split("[?#]", raw.replace("\\", "/"), maxsplit=1)[0]
    path = re.sub(r"\A[A-Za-z][A-Za-z0-9+.-]*://[^/]*", "", path)
    path = re.sub(r"\A(?:[A-Za-z]:(?=/)|node:|file:|webpack-internal:)", "", path)
    segments: list[str] = []
    for segment in path.split("/"):
        if segment in ("", "."):
            continue
        if segment != "..":
            segments.append(_clean_segment(segment))
        elif segments:
            segments.pop()
    return path.startswith("/"), segments


def _clean_segment(segment: str) -> str:
    prefix = "@" if segment.startswith("@") else ""
    return prefix + re.sub(r"[^A-Za-z0-9_.$+~()\[\]-]+", "_", segment[len(prefix) :])


def _drop_root(segments: list[str], project_root: str | None) -> list[str]:
    root = _parse_path(project_root)[1] if project_root is not None else []
    if root and segments[: len(root)] == root:
        return segments[len(root) :]
    if segments and segments[0] in _HOME_DIRECTORIES:
        return segments[2:]
    if segments and segments[0] == "root":
        return segments[1:]
    for root in _DEPLOYMENT_ROOTS:
        if segments[: len(root)] == root:
            return segments[len(root) :]
    return segments


def _drop_layers(segments: list[str]) -> list[str]:
    start = 0
    while start < len(segments) and segments[start] in _WEBPACK_LAYERS:
        start += 1
    return segments[start:]


def _last_segments(segments: list[str]) -> list[str]:
    start = len(segments)
    length = -1
    while start > 0:
        length += 1 + len(segments[start - 1])
        if length > _MAX_PATH:
            break
        start -= 1
    if start < len(segments):
        return segments[start:]
    return [segment[-_MAX_PATH:] for segment in segments[-1:]]


def sanitize_function(raw: str | None) -> str | None:
    if raw is None:
        return None
    name = re.sub(r"\A(?:async |new )+", "", raw)
    name = re.sub(r" \[as [^\]]*\]\Z", "", name)
    if not name or re.search(r"[ \t\n\r\f\v@]", name):
        return None
    clean = re.sub(r"[^A-Za-z0-9_$.<>#]+", "_", name)
    return clean if len(clean) <= _MAX_FUNCTION else None


def sanitize_error_type(raw: str) -> str:
    return raw if re.fullmatch(r"[A-Za-z_$][A-Za-z0-9_$.]{0,199}", raw) else "UnknownError"
