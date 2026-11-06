"""Deterministic normalization, PII redaction with replayable spans, and outbound PII pre-flight."""

import html
import re
import unicodedata

from meeting_labeler.curation.schema import RedactionSpan

NORMALIZER_VERSION = "nfc-pii-v1"

_CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b\u200c\u200d\ufeff]")
_HTML_BLOCK_TAG_RE = re.compile(r"</?(?:p|div|br|li|tr|h[1-6]|blockquote)\b[^>]*>", re.IGNORECASE)
_HTML_TAG_RE = re.compile(r"<[A-Za-z!/][^>]*>")

_SECRET_RE = re.compile(
    r"\b(?:AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}"
    r"|sk-[A-Za-z0-9_-]{20,}|glpat-[A-Za-z0-9_-]{16,}"
    r"|eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,})\b"
)
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_PRIVATE_URL_RE = re.compile(
    r"\bhttps?://(?:localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}"
    r"|192\.168\.\d{1,3}\.\d{1,3})(?::\d+)?(?:/\S*)?",
    re.IGNORECASE,
)
_NATIONAL_ID_RE = re.compile(r"(?<!\d)(?:0\d{11})(?!\d)")
_PHONE_RE = re.compile(
    r"(?<!\w)(?:\+84|84|0)(?:[\s.-]?\d){8,9}(?!\d)"
)
_HANDLE_RE = re.compile(r"(?:^|(?<=\s)|(?<=[(\[,:]))(@[A-Za-z0-9_][\w-]{1,38})\b")

_CODE_DECORATORS = frozenset({
    "@property", "@staticmethod", "@classmethod", "@dataclass", "@pytest", "@app",
    "@router", "@override", "@model_validator", "@field_validator", "@contextmanager",
    "@param", "@params", "@return", "@returns", "@throws", "@type", "@author",
})

_SUSPICIOUS_CREDENTIAL_LABEL_RE = re.compile(
    r"(?i)\b(?:cccd|cmnd|mật\s*khẩu|mat\s*khau|password|passwd|api[_-]?key|secret[_-]?key"
    r"|access[_-]?token|số\s*tài\s*khoản|so\s*tai\s*khoan|stk)\s*[:=]\s*(?!\[)[A-Za-z0-9@#$%^&*_.-]{4,}"
)
_LONG_DIGITS_RE = re.compile(r"(?<!\d)\d{10,16}(?!\d)")

_VI_DIACRITIC_RE = re.compile(
    r"[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]",
    re.IGNORECASE,
)
_VI_FUNCTION_WORDS = frozenset({
    "khong", "duoc", "nhung", "truoc", "ngay", "tuan", "chieu", "sang", "chot",
    "lich", "hop", "giao", "phan", "cong", "minh", "ban", "anh", "chi", "nhe",
    "nha", "roi", "chua", "viec", "bao", "cao", "cua", "cho", "nay", "nhat",
    "hoac", "neu", "thi", "can", "lam", "xong", "giup", "gui", "cap", "nhat",
})


def _base_normalize(raw_text: str, strip_html: bool) -> tuple[str, list[str]]:
    transforms = ["nfc", "strip_control"]
    text = unicodedata.normalize("NFC", raw_text).replace("\r\n", "\n").replace("\r", "\n")
    text = _CONTROL_RE.sub("", text)
    if strip_html:
        transforms.append("strip_html")
        text = _HTML_BLOCK_TAG_RE.sub("\n", text)
        text = _HTML_TAG_RE.sub("", text)
        text = html.unescape(text)
    return text, transforms


def _trim_lines(text: str) -> str:
    lines = [line.rstrip() for line in text.split("\n")]
    collapsed: list[str] = []
    blank_run = 0
    for line in lines:
        if not line.strip():
            blank_run += 1
            if blank_run <= 1:
                collapsed.append("")
        else:
            blank_run = 0
            collapsed.append(line)
    return "\n".join(collapsed).strip()


def pseudonymize_speaker(raw_speaker: str, speaker_map: dict[str, str]) -> str:
    cleaned = _CONTROL_RE.sub("", unicodedata.normalize("NFC", raw_speaker)).strip()
    if not cleaned:
        return "Unverified"
    key = cleaned.casefold()
    if key not in speaker_map:
        speaker_map[key] = f"Member_{len(speaker_map) + 1:02d}"
    return speaker_map[key]


def normalize_and_redact_turn(
    raw_text: str,
    *,
    strip_html: bool = False,
    redact_handles: bool = False,
    handle_map: dict[str, str] | None = None,
) -> tuple[str, list[str], list[RedactionSpan]]:
    pre_text, transforms = _base_normalize(raw_text, strip_html=strip_html)
    candidates: list[tuple[int, int, str, str]] = []

    patterns = [
        ("secret", _SECRET_RE, "[REDACTED_SECRET]"),
        ("email", _EMAIL_RE, "[EMAIL]"),
        ("ip_or_private_url", _PRIVATE_URL_RE, "[PRIVATE_URL]"),
        ("national_id", _NATIONAL_ID_RE, "[ID_NUMBER]"),
        ("phone", _PHONE_RE, "[PHONE]"),
    ]
    for kind, regex, replacement in patterns:
        for match in regex.finditer(pre_text):
            candidates.append((match.start(), match.end(), kind, replacement))

    if redact_handles:
        mapping = handle_map if handle_map is not None else {}
        for match in _HANDLE_RE.finditer(pre_text):
            token = match.group(1)
            if token.casefold() in _CODE_DECORATORS:
                continue
            start, end = match.span(1)
            alias = pseudonymize_speaker(token.lstrip("@"), mapping)
            candidates.append((start, end, "handle", f"@{alias}"))

    candidates.sort(key=lambda item: (item[0], -(item[1] - item[0])))
    accepted: list[RedactionSpan] = []
    cursor = 0
    for start, end, kind, replacement in candidates:
        if start < cursor:
            continue
        if kind == "national_id":
            digits = pre_text[start:end]
            if digits.startswith(("024", "028", "090", "091", "093", "094", "096", "097", "098")):
                kind = "phone"
                replacement = "[PHONE]"
        accepted.append(
            RedactionSpan(kind=kind, raw_start=start, raw_end=end, replacement=replacement)
        )
        cursor = end

    if accepted:
        transforms.append("redact_pii")
    pieces: list[str] = []
    pos = 0
    for span in accepted:
        pieces.append(pre_text[pos:span.raw_start])
        pieces.append(span.replacement)
        pos = span.raw_end
    pieces.append(pre_text[pos:])
    transforms.append("trim_lines")
    derived = _trim_lines("".join(pieces))
    return derived, transforms, accepted


def verify_allowed_transforms(
    raw_text: str,
    derived_text: str,
    transforms_applied: list[str],
    redaction_spans: list[RedactionSpan],
) -> bool:
    allowed = {"nfc", "strip_control", "strip_html", "redact_pii", "trim_lines"}
    if not transforms_applied or any(step not in allowed for step in transforms_applied):
        return False
    if transforms_applied[:2] != ["nfc", "strip_control"] or transforms_applied[-1] != "trim_lines":
        return False
    strip_html = "strip_html" in transforms_applied
    pre_text, _ = _base_normalize(raw_text, strip_html=strip_html)
    if redaction_spans and "redact_pii" not in transforms_applied:
        return False
    cursor = 0
    pieces: list[str] = []
    for span in redaction_spans:
        if span.raw_start < cursor or span.raw_end > len(pre_text):
            return False
        pieces.append(pre_text[cursor:span.raw_start])
        pieces.append(span.replacement)
        cursor = span.raw_end
    pieces.append(pre_text[cursor:])
    replayed = _trim_lines("".join(pieces))
    return replayed == derived_text


def scan_outbound_pii_risk(text: str) -> list[str]:
    risks: list[str] = []
    if _EMAIL_RE.search(text):
        risks.append("unredacted_email")
    if _SECRET_RE.search(text):
        risks.append("unredacted_secret_token")
    if _PRIVATE_URL_RE.search(text):
        risks.append("unredacted_private_url")
    if _SUSPICIOUS_CREDENTIAL_LABEL_RE.search(text):
        risks.append("credential_or_id_key_value")
    for match in _LONG_DIGITS_RE.finditer(text):
        digits = match.group(0)
        # Allow standard YYYYMMDDHHMMSS-like compact dates starting with 202x if 14 digits,
        # otherwise treat 10-16 digit sequences as potential account/ID/phone leakage.
        if not (len(digits) == 14 and digits.startswith("20")):
            risks.append("unclassified_long_digit_sequence")
            break
    return risks


def estimate_code_ratio(text: str) -> float:
    if not text.strip():
        return 0.0
    code_chars = sum(len(m.group(0)) for m in re.finditer(r"```[\s\S]*?```", text))
    lines = text.splitlines()
    log_chars = sum(
        len(line)
        for line in lines
        if re.match(r"^\s*(?:Traceback|File \".*\", line \d+|at [\w.$]+\(|[{}[\];]{2,})\s*$", line)
    )
    return min(1.0, (code_chars + log_chars) / max(1, len(text)))


def check_language_compatibility(text: str, expected_language: str) -> bool:
    lang = expected_language.lower()
    words = re.findall(r"[A-Za-zÀ-ỹà-ỹđĐ]+", text)
    if len(words) < 2:
        return False
    if lang == "en":
        ascii_words = sum(word.isascii() for word in words)
        return ascii_words / len(words) >= 0.60
    if _VI_DIACRITIC_RE.search(text):
        return True
    lowered = [word.casefold() for word in words]
    vi_hits = sum(word in _VI_FUNCTION_WORDS for word in lowered)
    return vi_hits >= 2 or (vi_hits >= 1 and len(words) <= 8)
