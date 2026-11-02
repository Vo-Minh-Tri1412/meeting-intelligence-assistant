"""Timeline projection translating ASR crop-relative timestamps onto the source session timeline."""

from __future__ import annotations

from meeting_audio.asr.contracts import (
    ASRResult,
    ProjectedASRResult,
    ProjectedWordResult,
)
from meeting_audio.vad.pipeline.asr_contracts import SpeechSegmentAudio


class ASRResultProjector:
    """Project relative ASR word timestamps to absolute session timestamps using SpeechSegmentAudio."""

    def project(self, result: ASRResult, segment_audio: SpeechSegmentAudio) -> ProjectedASRResult:
        """Map raw ASR output onto the source timeline.

        Rules:
            1. Origin is crop_start_time_s (via segment_audio.project_timestamp), NOT speech_start_time_s.
            2. Relative timestamps must stay strictly within the crop duration [0, duration_s].
            3. Incomplete, inverted, or out-of-boundary timestamps are rejected.
            4. If no word alignment was provided by the backend, no alignment is invented.
            5. The input ASRResult and segment_audio are never mutated.
        """
        if not isinstance(result, ASRResult):
            raise TypeError("result must be an instance of ASRResult")

        if result.segment_id != segment_audio.segment_id:
            raise ValueError(
                f"segment_id mismatch: result has {result.segment_id}, "
                f"segment_audio has {segment_audio.segment_id}"
            )

        crop_start = float(segment_audio.crop_start_time_s)
        crop_end = float(segment_audio.crop_end_time_s)
        duration = float(segment_audio.duration_s)

        speech_start: float | None = getattr(segment_audio, "speech_start_time_s", None)
        if speech_start is None and hasattr(segment_audio, "segment"):
            speech_start = float(segment_audio.segment.start_time_s)

        speech_end: float | None = getattr(segment_audio, "speech_end_time_s", None)
        if speech_end is None and hasattr(segment_audio, "segment"):
            speech_end = float(segment_audio.segment.end_time_s)

        if result.words is None:
            return ProjectedASRResult(
                segment_id=result.segment_id,
                text=result.text,
                words=None,
                crop_start_time_s=crop_start,
                crop_end_time_s=crop_end,
                language=result.language,
                backend_name=result.backend_name,
                speech_start_time_s=speech_start,
                speech_end_time_s=speech_end,
            )

        projected_words: list[ProjectedWordResult] = []
        for word in result.words:
            if word.start_s is None and word.end_s is None:
                projected_words.append(
                    ProjectedWordResult(
                        text=word.text,
                        start_s=None,
                        end_s=None,
                        confidence=word.confidence,
                    )
                )
            else:
                # Both are not None by WordResult contract
                start_rel = word.start_s
                end_rel = word.end_s
                assert start_rel is not None and end_rel is not None

                if start_rel < 0.0:
                    raise ValueError(f"Word timestamp cannot be negative: start_s={start_rel}")
                if start_rel > end_rel:
                    raise ValueError(f"Word start_s ({start_rel}) > end_s ({end_rel})")
                if end_rel > duration:
                    raise ValueError(
                        f"Word end_s ({end_rel}) exceeds crop duration ({duration})"
                    )

                if hasattr(segment_audio, "project_timestamp"):
                    abs_start = segment_audio.project_timestamp(start_rel)
                    abs_end = segment_audio.project_timestamp(end_rel)
                else:
                    abs_start = segment_audio.absolute_time(start_rel)
                    abs_end = segment_audio.absolute_time(end_rel)

                projected_words.append(
                    ProjectedWordResult(
                        text=word.text,
                        start_s=abs_start,
                        end_s=abs_end,
                        confidence=word.confidence,
                    )
                )

        return ProjectedASRResult(
            segment_id=result.segment_id,
            text=result.text,
            words=tuple(projected_words),
            crop_start_time_s=crop_start,
            crop_end_time_s=crop_end,
            language=result.language,
            backend_name=result.backend_name,
            speech_start_time_s=speech_start,
            speech_end_time_s=speech_end,
        )
