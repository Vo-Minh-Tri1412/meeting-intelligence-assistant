"""Explicit opt-in speaker port, pinned to one embedding model/config per session."""

from __future__ import annotations

import hashlib

import numpy as np

from meeting_audio.application.candidate_speaker import (
    CandidateSpeakerPolicy,
    CandidateSpeakerRegistry,
)
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.speaker_turn import SpeakerTurn
from meeting_audio.ports.speaker_diarizer import SpeakerDiarizerPort


def candidate_turns(rows, results):
    """Center cells with neighbor agreement as veto, NEVER independent votes.

    No retrospective relabeling of pending windows. Missing vectors/changes are
    unknown. A sub-window acknowledgement hidden inside a stable embedding can
    still be missed: this function cannot manufacture finer acoustic evidence.
    """
    centers = [(r["start_ms"] + r["end_ms"]) // 2 for r in rows]
    turns = []
    for i, (row, result) in enumerate(zip(rows, results)):
        left = row["start_ms"] if i == 0 else (centers[i - 1] + centers[i]) // 2
        right = row["end_ms"] if i == len(rows) - 1 else (centers[i] + centers[i + 1]) // 2
        neighbors = results[max(0, i - 1) : min(len(results), i + 2)]
        agreed = result.speaker_id is not None and all(
            x.speaker_id == result.speaker_id for x in neighbors
        )
        if right > left:
            turns.append(
                SpeakerTurn(
                    left,
                    right,
                    result.speaker_id if agreed else None,
                    result.confidence if agreed else 0,
                )
            )
    return turns


class LMCandidateDiarizer(SpeakerDiarizerPort):
    """Inject into existing binding as diarizer=; defaults/routes remain unchanged.

    Uses completed AudioSlice supports, not a new native streaming architecture.
    Calls must arrive in source order and share one extractor identity. A new
    checkpoint/config requires a new instance; reset clears only this session.
    """

    def __init__(self, extractor, *, policy: CandidateSpeakerPolicy, window_ms=2000, step_ms=250):
        if not 2000 <= window_ms <= 6000 or not 0 < step_ms <= window_ms:
            raise ValueError("explicit bounded LM windows required")
        self.extractor = extractor
        self.model_identity = extractor.model_identity
        self.registry = CandidateSpeakerRegistry(self.model_identity, extractor.dimension, policy)
        self.window_ms, self.step_ms = window_ms, step_ms
        self._session_config = (window_ms, step_ms, policy)
        self._last_audio = None
        self._last_turns = ()

    def reset_session(self):
        if self.extractor.model_identity != self.model_identity:
            raise ValueError("model/config switch requires a new diarizer")
        self.registry.reset()
        self._last_audio = None
        self._last_turns = ()

    async def diarize_turns(self, audio_slice: AudioSlice):
        if (self.window_ms, self.step_ms, self.registry.policy) != self._session_config:
            raise ValueError("window/policy change requires a new diarizer/session")
        if self.extractor.model_identity != self.model_identity:
            raise ValueError("model/config switch requires a new diarizer")
        if self.extractor.dimension != self.registry.dimension:
            raise ValueError("embedding dimension changed; create a new diarizer")
        if (
            audio_slice.sample_rate != 16000
            or audio_slice.samples.ndim != 1
            or not np.isfinite(audio_slice.samples).all()
        ):
            raise ValueError("candidate requires finite mono16kHz audio")
        if audio_slice.num_samples == 0:
            return []
        if abs(audio_slice.duration_ms - round(audio_slice.num_samples / 16)) > 1:
            raise ValueError("source duration/sample count mismatch")
        key = (
            audio_slice.start_ms,
            audio_slice.end_ms,
            hashlib.sha256(audio_slice.samples.tobytes()).hexdigest(),
        )
        if key == self._last_audio:
            return list(self._last_turns)
        if self._last_audio is not None and key[0] <= self._last_audio[0]:
            raise ValueError("stale or conflicting audio crop")
        rows, results = [], []
        pos = 0
        while pos < audio_slice.num_samples:
            end = min(audio_slice.num_samples, pos + self.window_ms * 16)
            if audio_slice.num_samples - end < self.step_ms * 8:
                end = audio_slice.num_samples
            left = audio_slice.start_ms + round(pos / 16)
            right = audio_slice.start_ms + round(end / 16)
            clip = AudioSlice(audio_slice.samples[pos:end], 16000, left, right)
            embedding = self.extractor.extract(clip)
            rows.append(dict(start_ms=left, end_ms=right))
            results.append(
                self.registry.observe(embedding, left, right, model_identity=self.model_identity)
            )
            if end == audio_slice.num_samples:
                break
            pos += self.step_ms * 16
        turns = candidate_turns(rows, results)
        self._last_audio, self._last_turns = key, tuple(turns)
        return turns

    async def diarize(self, audio_slice: AudioSlice):
        turns = await self.diarize_turns(audio_slice)
        ids = {t.speaker_id for t in turns if t.speaker_id is not None}
        if len(ids) != 1 or any(t.speaker_id is None for t in turns):
            return SpeakerResult(None, 0)
        return SpeakerResult(next(iter(ids)), min(t.confidence for t in turns))
