"""Word-level and utterance-level speaker attribution via temporal interval overlap.

Implements the word-speaker association rule from
``docs/W2-Concept/sections/audio_asr.tex`` (Sections 2.3 and 2.9, lines 144-146 & 337-339)
and Park et al. (2022, Computer Speech & Language):
- Associates each word ``w_i = [t_i^start, t_i^end]`` with the speaker turn that maximizes
  temporal overlap ``|[t_i^start, t_i^end] intersect [t_j^spk, t_j^spk']|``
- Preserves uncertainty (``speaker_id = None``) when:
  1. An overlapping-speech turn (``is_overlap=True``) dominates the word span
  2. Two distinct speakers overlap the word within ``ambiguity_margin_ratio``
  3. Total speaker overlap falls below ``min_overlap_ratio`` of the word duration
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from meeting_audio.domain.speaker_turn import SpeakerTurn
from meeting_audio.domain.word_result import WordResult


@dataclass(frozen=True)
class AttributedWord:
    """Word token enriched with speaker attribution and speaker confidence."""

    word: str
    start_ms: int
    end_ms: int
    confidence: float = 1.0
    speaker_id: str | None = None
    speaker_confidence: float = 0.0

    def to_word_result(self) -> WordResult:
        """Convert back to a Layer 1 WordResult."""
        return WordResult(
            word=self.word,
            start_ms=self.start_ms,
            end_ms=self.end_ms,
            confidence=self.confidence,
        )


def assign_speakers_to_words(
    words: Sequence[WordResult],
    turns: Sequence[SpeakerTurn],
    *,
    min_overlap_ratio: float = 0.25,
    ambiguity_margin_ratio: float = 0.15,
) -> list[AttributedWord]:
    """Attribute each WordResult to a speaker based on temporal interval overlap with ``turns``."""
    if not (0.0 <= min_overlap_ratio <= 1.0):
        raise ValueError("min_overlap_ratio must be in [0.0, 1.0]")
    if not (0.0 <= ambiguity_margin_ratio < 1.0):
        raise ValueError("ambiguity_margin_ratio must be in [0.0, 1.0)")

    attributed: list[AttributedWord] = []
    for w in words:
        spk_id, spk_conf = _resolve_word_speaker(
            w,
            turns,
            min_overlap_ratio=min_overlap_ratio,
            ambiguity_margin_ratio=ambiguity_margin_ratio,
        )
        attributed.append(
            AttributedWord(
                word=w.word,
                start_ms=w.start_ms,
                end_ms=w.end_ms,
                confidence=w.confidence,
                speaker_id=spk_id,
                speaker_confidence=spk_conf,
            )
        )
    return attributed


def group_words_by_speaker(
    attributed_words: Sequence[AttributedWord],
) -> list[tuple[str | None, list[AttributedWord]]]:
    """Group contiguous AttributedWord tokens that share the same speaker_id."""
    if not attributed_words:
        return []

    groups: list[tuple[str | None, list[AttributedWord]]] = [
        (attributed_words[0].speaker_id, [attributed_words[0]])
    ]
    for item in attributed_words[1:]:
        current_spk, current_list = groups[-1]
        if item.speaker_id == current_spk:
            current_list.append(item)
        else:
            groups.append((item.speaker_id, [item]))
    return groups


def _resolve_word_speaker(
    word: WordResult,
    turns: Sequence[SpeakerTurn],
    *,
    min_overlap_ratio: float,
    ambiguity_margin_ratio: float,
) -> tuple[str | None, float]:
    if not turns:
        return None, 0.0

    word_dur = max(1, word.end_ms - word.start_ms)
    speaker_overlap_ms: dict[str, int] = {}
    speaker_weighted_conf: dict[str, float] = {}
    overlap_flag_ms = 0

    for turn in turns:
        if word.end_ms > word.start_ms:
            ov = turn.overlap_ms(word.start_ms, word.end_ms)
        else:
            ov = 1 if (turn.start_ms <= word.start_ms <= turn.end_ms) else 0

        if ov <= 0:
            continue

        if turn.is_overlap or turn.speaker_id is None:
            overlap_flag_ms += ov
            continue

        spk = turn.speaker_id
        speaker_overlap_ms[spk] = speaker_overlap_ms.get(spk, 0) + ov
        speaker_weighted_conf[spk] = (
            speaker_weighted_conf.get(spk, 0.0) + float(ov) * turn.confidence
        )

    if not speaker_overlap_ms:
        return None, 0.0

    ranked = sorted(speaker_overlap_ms.items(), key=lambda kv: kv[1], reverse=True)
    best_spk, best_ov = ranked[0]

    # Reject if overlapping/uncertain speech covers at least as much of the word as best_spk
    if overlap_flag_ms >= best_ov:
        return None, 0.0

    if word.end_ms > word.start_ms and (float(best_ov) / float(word_dur)) < min_overlap_ratio:
        return None, 0.0

    total_attributed_ov = sum(speaker_overlap_ms.values())
    if len(ranked) >= 2:
        second_ov = ranked[1][1]
        if (
            total_attributed_ov > 0
            and float(best_ov - second_ov) / float(total_attributed_ov) < ambiguity_margin_ratio
        ):
            return None, 0.0

    conf = speaker_weighted_conf[best_spk] / float(best_ov)
    return best_spk, max(0.0, min(1.0, conf))
