"""Cross-source and within-source exact + near deduplication (including AMI <-> QMSum overlap)."""

import hashlib
import re
import unicodedata
from dataclasses import dataclass
from typing import Literal

_MEETING_CODE_RE = re.compile(r"\b((?:[EI]S\d{4}[a-d]|TS\d{4}[a-d]|B[A-Za-z]{2}\d{3}))\b")
_NON_WORD_RE = re.compile(r"[^\w\s]", re.UNICODE)
_SPACE_RE = re.compile(r"\s+")
_NUM_PERM = 64
_SALTS = tuple(
    int.from_bytes(hashlib.sha256(f"dedup-perm-{i}".encode()).digest()[:8], "big")
    for i in range(_NUM_PERM)
)
_MASK64 = (1 << 64) - 1


def normalize_for_dedup(text: str) -> str:
    folded = unicodedata.normalize("NFC", text).casefold()
    cleaned = _NON_WORD_RE.sub(" ", folded)
    return _SPACE_RE.sub(" ", cleaned).strip()


def extract_canonical_meeting_code(source_id: str, title: str) -> str | None:
    for candidate in (source_id, title):
        match = _MEETING_CODE_RE.search(candidate)
        if match:
            return match.group(1).upper()
    return None


def char_shingles(text: str, k: int = 5) -> set[int]:
    compact = normalize_for_dedup(text)
    if not compact:
        return set()
    if len(compact) <= k:
        digest = hashlib.blake2b(compact.encode("utf-8"), digest_size=8).digest()
        return {int.from_bytes(digest, "big")}
    hashes: set[int] = set()
    # Stride by 2 on very long transcripts to keep memory/time fast while preserving overlap.
    step = 2 if len(compact) > 6000 else 1
    for idx in range(0, len(compact) - k + 1, step):
        gram = compact[idx:idx + k].encode("utf-8")
        hashes.add(int.from_bytes(hashlib.blake2b(gram, digest_size=8).digest(), "big"))
    return hashes


def minhash_signature(shingles: set[int]) -> tuple[int, ...]:
    if not shingles:
        return (0,) * _NUM_PERM
    sig = []
    for salt in _SALTS:
        sig.append(min(((h ^ salt) * 0x9E3779B97F4A7C15) & _MASK64 for h in shingles))
    return tuple(sig)


def signature_similarity(sig_a: tuple[int, ...], sig_b: tuple[int, ...]) -> float:
    if not sig_a or not sig_b:
        return 0.0
    matches = sum(a == b for a, b in zip(sig_a, sig_b, strict=True))
    return matches / len(sig_a)


def exact_jaccard(set_a: set[int], set_b: set[int]) -> float:
    if not set_a or not set_b:
        return 0.0
    inter = len(set_a & set_b)
    union = len(set_a | set_b)
    return inter / union if union else 0.0


def long_utterance_hashes(utterances: list[str], min_chars: int = 30) -> frozenset[int]:
    result: set[int] = set()
    for utt in utterances:
        norm = normalize_for_dedup(utt)
        if len(norm) >= min_chars:
            digest = hashlib.blake2b(norm.encode("utf-8"), digest_size=8).digest()
            result.add(int.from_bytes(digest, "big"))
    return frozenset(result)


@dataclass(frozen=True)
class IndexedEntry:
    ref_id: str
    source: str
    source_id: str
    canonical_family_id: str
    split: str
    meeting_code: str | None
    exact_sha256: str
    shingles: frozenset[int]
    signature: tuple[int, ...]
    utterance_hashes: frozenset[int]


@dataclass(frozen=True)
class DedupOutcome:
    action: Literal["unique", "family_variant", "duplicate"] = "unique"
    reason_code: str = ""
    matched_ref_id: str | None = None
    canonical_family_id: str = ""
    enforced_split: str | None = None
    similarity: float = 0.0


class CrossSourceDeduplicator:
    """Detects exact and near-duplicate conversations within and across datasets."""

    def __init__(self, *, jaccard_threshold: float = 0.80, shingle_size: int = 5):
        self.jaccard_threshold = jaccard_threshold
        self.shingle_size = shingle_size
        self._entries: list[IndexedEntry] = []
        self._by_exact: dict[str, IndexedEntry] = {}
        self._by_meeting_code: dict[str, IndexedEntry] = {}
        self._by_family: dict[str, IndexedEntry] = {}

    @property
    def size(self) -> int:
        return len(self._entries)

    def _build_entry(
        self,
        *,
        source: str,
        source_id: str,
        title: str,
        utterances: list[str],
        canonical_family_id: str,
        split: str,
    ) -> IndexedEntry:
        joined = "\n".join(normalize_for_dedup(u) for u in utterances if u.strip())
        exact_sha = hashlib.sha256(joined.encode("utf-8")).hexdigest()
        shingles = frozenset(char_shingles(joined, k=self.shingle_size))
        sig = minhash_signature(set(shingles))
        utt_hashes = long_utterance_hashes(utterances)
        meeting_code = extract_canonical_meeting_code(source_id, title)
        return IndexedEntry(
            ref_id=f"{source}:{source_id}",
            source=source,
            source_id=source_id,
            canonical_family_id=canonical_family_id,
            split=split,
            meeting_code=meeting_code,
            exact_sha256=exact_sha,
            shingles=shingles,
            signature=sig,
            utterance_hashes=utt_hashes,
        )

    def register_existing(
        self,
        *,
        source: str,
        source_id: str,
        title: str,
        utterances: list[str],
        canonical_family_id: str,
        split: str,
    ) -> None:
        entry = self._build_entry(
            source=source,
            source_id=source_id,
            title=title,
            utterances=utterances,
            canonical_family_id=canonical_family_id,
            split=split,
        )
        self._store_entry(entry)

    def _store_entry(self, entry: IndexedEntry) -> None:
        self._entries.append(entry)
        self._by_exact.setdefault(entry.exact_sha256, entry)
        if entry.meeting_code:
            self._by_meeting_code.setdefault(entry.meeting_code, entry)
        self._by_family.setdefault(entry.canonical_family_id, entry)

    def check_and_register(
        self,
        *,
        source: str,
        source_id: str,
        title: str,
        utterances: list[str],
        canonical_family_id: str,
        split: str,
        allowed_variant_families: set[str] | None = None,
    ) -> DedupOutcome:
        entry = self._build_entry(
            source=source,
            source_id=source_id,
            title=title,
            utterances=utterances,
            canonical_family_id=canonical_family_id,
            split=split,
        )
        variant_families = allowed_variant_families or set()

        # 1. Explicit canonical family already registered (e.g., SEADialogues 4-model variants)
        if entry.canonical_family_id in self._by_family:
            existing_fam = self._by_family[entry.canonical_family_id]
            if existing_fam.exact_sha256 == entry.exact_sha256:
                return DedupOutcome(
                    action="duplicate",
                    reason_code="exact_duplicate_in_family",
                    matched_ref_id=existing_fam.ref_id,
                    canonical_family_id=existing_fam.canonical_family_id,
                    enforced_split=existing_fam.split,
                    similarity=1.0,
                )
            self._store_entry(
                IndexedEntry(
                    **{**entry.__dict__, "split": existing_fam.split}
                )
            )
            return DedupOutcome(
                action="family_variant",
                reason_code="registered_family_variant",
                matched_ref_id=existing_fam.ref_id,
                canonical_family_id=existing_fam.canonical_family_id,
                enforced_split=existing_fam.split,
                similarity=1.0,
            )

        # 2. Meeting code match across sources (e.g., AMI ES2002a <-> QMSum)
        if entry.meeting_code and entry.meeting_code in self._by_meeting_code:
            hit = self._by_meeting_code[entry.meeting_code]
            reason = (
                "cross_source_meeting_code_duplicate"
                if hit.source != source
                else "within_source_meeting_code_duplicate"
            )
            return DedupOutcome(
                action="duplicate",
                reason_code=reason,
                matched_ref_id=hit.ref_id,
                canonical_family_id=hit.canonical_family_id,
                enforced_split=hit.split,
                similarity=1.0,
            )

        # 3. Exact normalized dialogue hash match
        if entry.exact_sha256 in self._by_exact:
            hit = self._by_exact[entry.exact_sha256]
            reason = (
                "cross_source_exact_duplicate"
                if hit.source != source
                else "within_source_exact_duplicate"
            )
            return DedupOutcome(
                action="duplicate",
                reason_code=reason,
                matched_ref_id=hit.ref_id,
                canonical_family_id=hit.canonical_family_id,
                enforced_split=hit.split,
                similarity=1.0,
            )

        # 4. Near-duplicate check via MinHash prefilter + exact Jaccard / utterance containment
        best_hit: IndexedEntry | None = None
        best_score = 0.0
        pre_cutoff = max(0.45, self.jaccard_threshold - 0.20)
        for candidate in self._entries:
            approx = signature_similarity(entry.signature, candidate.signature)
            utt_containment = 0.0
            if entry.utterance_hashes and candidate.utterance_hashes:
                smaller = min(len(entry.utterance_hashes), len(candidate.utterance_hashes))
                if smaller >= 3:
                    utt_containment = len(entry.utterance_hashes & candidate.utterance_hashes) / smaller
            if approx < pre_cutoff and utt_containment < 0.65:
                continue
            jaccard = exact_jaccard(set(entry.shingles), set(candidate.shingles))
            effective = max(jaccard, utt_containment if utt_containment >= 0.75 else 0.0)
            if effective > best_score:
                best_score = effective
                best_hit = candidate

        if best_hit is not None and best_score >= self.jaccard_threshold:
            if best_hit.canonical_family_id in variant_families:
                self._store_entry(
                    IndexedEntry(
                        **{
                            **entry.__dict__,
                            "canonical_family_id": best_hit.canonical_family_id,
                            "split": best_hit.split,
                        }
                    )
                )
                return DedupOutcome(
                    action="family_variant",
                    reason_code="near_duplicate_grouped_into_family",
                    matched_ref_id=best_hit.ref_id,
                    canonical_family_id=best_hit.canonical_family_id,
                    enforced_split=best_hit.split,
                    similarity=round(best_score, 4),
                )
            reason = (
                "cross_source_near_duplicate"
                if best_hit.source != source
                else "within_source_near_duplicate"
            )
            return DedupOutcome(
                action="duplicate",
                reason_code=reason,
                matched_ref_id=best_hit.ref_id,
                canonical_family_id=best_hit.canonical_family_id,
                enforced_split=best_hit.split,
                similarity=round(best_score, 4),
            )

        self._store_entry(entry)
        return DedupOutcome(
            action="unique",
            canonical_family_id=entry.canonical_family_id,
            enforced_split=entry.split,
            similarity=round(best_score, 4),
        )
