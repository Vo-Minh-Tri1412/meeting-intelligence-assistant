"""Unit and integration tests for the StreamingPipeline orchestrator.

Verifies:
- Concurrent dispatch to SpeechRecognizerPort and SpeakerDiarizerPort per slice.
- Global timestamp projection (slice.start_ms + relative word offset).
- Multi-segment emission on confirmed speaker turns.
- Raw PCM bytes (int16 and float32) and numpy array ingestion.
- Meeting closure cycle (drain_tail + flush_on_meeting_closure) finalizing tail speech.
- End-to-end streaming from an AudioSourcePort async iterator.
"""

import asyncio

import numpy as np
import pytest

from meeting_audio.application.streaming_pipeline import StreamingPipeline
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.pipeline_config import PipelineConfig
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.word_result import WordResult
from meeting_audio.ports.audio_source import AudioSourcePort
from meeting_audio.ports.speaker_diarizer import SpeakerDiarizerPort
from meeting_audio.ports.speech_recognizer import SpeechRecognizerPort
from meeting_contracts.models.transcript import TranscriptSegment


class ScriptedRecognizer(SpeechRecognizerPort):
    """Returns scripted relative-timestamped words for each consecutive slice call."""

    def __init__(self, responses: list[list[WordResult]], delay_s: float = 0.0) -> None:
        self._responses = list(responses)
        self._delay_s = delay_s
        self.slices_seen: list[AudioSlice] = []

    async def transcribe(self, audio_slice: AudioSlice) -> list[WordResult]:
        if self._delay_s > 0:
            await asyncio.sleep(self._delay_s)
        self.slices_seen.append(audio_slice)
        if not self._responses:
            return []
        return self._responses.pop(0)


class ScriptedDiarizer(SpeakerDiarizerPort):
    """Returns scripted SpeakerResult for each consecutive slice call."""

    def __init__(self, responses: list[SpeakerResult], delay_s: float = 0.0) -> None:
        self._responses = list(responses)
        self._delay_s = delay_s
        self.slices_seen: list[AudioSlice] = []

    async def diarize(self, audio_slice: AudioSlice) -> SpeakerResult:
        if self._delay_s > 0:
            await asyncio.sleep(self._delay_s)
        self.slices_seen.append(audio_slice)
        if not self._responses:
            return SpeakerResult(speaker_id=None)
        return self._responses.pop(0)


class ListAudioSource(AudioSourcePort):
    """Yields pre-configured byte chunks."""

    def __init__(self, chunks: list[bytes]) -> None:
        self._chunks = chunks

    async def stream_chunks(self):
        for chunk in self._chunks:
            yield chunk


def _config(
    sample_rate: int = 1000,
    window_s: float = 2.0,
    stride_s: float = 1.5,
    stability: int = 3,
) -> PipelineConfig:
    return PipelineConfig(
        sample_rate=sample_rate,
        window_duration_s=window_s,
        stride_s=stride_s,
        stability_threshold=stability,
    )


class TestProcessSamplesAndProjection:
    """Ingesting samples slices windows, projects word timestamps, and emits segments."""

    @pytest.mark.asyncio
    async def test_under_one_window_emits_nothing(self) -> None:
        cfg = _config(sample_rate=1000, window_s=2.0, stride_s=1.5)
        asr = ScriptedRecognizer([[WordResult(word="hi", start_ms=0, end_ms=200)]])
        diar = ScriptedDiarizer([SpeakerResult(speaker_id="spk-1")])
        pipeline = StreamingPipeline(
            meeting_id="mtg-1", recognizer=asr, diarizer=diar, config=cfg
        )

        out = await pipeline.process_samples(np.zeros(1500, dtype=np.float32))

        assert out == []
        assert len(asr.slices_seen) == 0

    @pytest.mark.asyncio
    async def test_projects_relative_word_timestamps_onto_global_timeline(self) -> None:
        cfg = _config(sample_rate=1000, window_s=2.0, stride_s=1.5)
        # Window 1 starts at 0ms; Window 2 starts at 1500ms (stride = 1.5s)
        asr = ScriptedRecognizer(
            [
                [WordResult(word="xin", start_ms=100, end_ms=400)],
                [WordResult(word="chào", start_ms=200, end_ms=600)],
            ]
        )
        diar = ScriptedDiarizer(
            [
                SpeakerResult(speaker_id="spk-1"),
                SpeakerResult(speaker_id="spk-1"),
            ]
        )
        pipeline = StreamingPipeline(
            meeting_id="mtg-1", recognizer=asr, diarizer=diar, config=cfg
        )

        # 3500 samples -> slice 1 [0..2000ms] and slice 2 [1500..3500ms]
        segments = await pipeline.process_samples(np.zeros(3500, dtype=np.float32))

        assert len(segments) == 2
        assert all(isinstance(s, TranscriptSegment) for s in segments)
        # First emission: "xin" at [100, 400]
        assert segments[0].start_ms == 100
        assert segments[0].end_ms == 400
        assert segments[0].revision == 1
        assert segments[0].is_final is False
        # Second emission: "chào" relative [200, 600] + slice start 1500 = [1700, 2100]
        assert segments[1].text == "xin chào"
        assert segments[1].start_ms == 100
        assert segments[1].end_ms == 2100
        assert segments[1].revision == 2

    @pytest.mark.asyncio
    async def test_dispatches_asr_and_diarizer_concurrently(self) -> None:
        cfg = _config(sample_rate=1000, window_s=2.0, stride_s=1.5)
        asr = ScriptedRecognizer(
            [[WordResult(word="alo", start_ms=0, end_ms=300)]], delay_s=0.05
        )
        diar = ScriptedDiarizer([SpeakerResult(speaker_id="spk-1")], delay_s=0.05)
        pipeline = StreamingPipeline(
            meeting_id="mtg-1", recognizer=asr, diarizer=diar, config=cfg
        )

        loop = asyncio.get_running_loop()
        t0 = loop.time()
        await pipeline.process_samples(np.zeros(2000, dtype=np.float32))
        elapsed = loop.time() - t0

        # Sequential would take >= 0.10s; concurrent gather finishes well under 0.09s
        assert elapsed < 0.09
        assert len(asr.slices_seen) == 1
        assert len(diar.slices_seen) == 1


class TestSpeakerTurnAndByteIngestion:
    """Speaker changes emit both finalized old and new segment; PCM bytes decode properly."""

    @pytest.mark.asyncio
    async def test_speaker_turn_emits_finalized_and_new_segment(self) -> None:
        cfg = _config(sample_rate=1000, window_s=2.0, stride_s=1.5, stability=1)
        asr = ScriptedRecognizer(
            [
                [WordResult(word="mot", start_ms=0, end_ms=300)],
                [WordResult(word="hai", start_ms=100, end_ms=400)],
            ]
        )
        diar = ScriptedDiarizer(
            [
                SpeakerResult(speaker_id="spk-A"),
                SpeakerResult(speaker_id="spk-B"),
            ]
        )
        pipeline = StreamingPipeline(
            meeting_id="mtg-1", recognizer=asr, diarizer=diar, config=cfg
        )

        segments = await pipeline.process_samples(np.zeros(3500, dtype=np.float32))

        assert len(segments) == 3
        assert segments[0].speaker_id == "spk-A"
        assert segments[0].is_final is False
        # Turn confirmed on window 2: emits finalized spk-A then tentative spk-B
        assert segments[1].speaker_id == "spk-A"
        assert segments[1].is_final is True
        assert segments[1].sequence == 1
        assert segments[2].speaker_id == "spk-B"
        assert segments[2].is_final is False
        assert segments[2].sequence == 2

    @pytest.mark.asyncio
    async def test_process_pcm_int16_bytes(self) -> None:
        cfg = _config(sample_rate=1000, window_s=2.0, stride_s=1.5)
        asr = ScriptedRecognizer([[WordResult(word="test", start_ms=0, end_ms=200)]])
        diar = ScriptedDiarizer([SpeakerResult(speaker_id="spk-1")])
        pipeline = StreamingPipeline(
            meeting_id="mtg-1", recognizer=asr, diarizer=diar, config=cfg
        )

        pcm_int16 = (np.ones(2000, dtype=np.int16) * 16384).tobytes()
        segments = await pipeline.process_pcm_bytes(pcm_int16, pcm_format="int16")

        assert len(segments) == 1
        assert segments[0].text == "test"
        # 16384 / 32768.0 == 0.5
        assert np.allclose(asr.slices_seen[0].samples, 0.5, atol=1e-4)


class TestMeetingClosureAndStream:
    """close_meeting drains remaining tail samples and finalizes active segment."""

    @pytest.mark.asyncio
    async def test_close_meeting_drains_tail_and_finalizes(self) -> None:
        cfg = _config(sample_rate=1000, window_s=2.0, stride_s=1.5)
        asr = ScriptedRecognizer(
            [
                [WordResult(word="바", start_ms=0, end_ms=300)],
                [WordResult(word="bốn", start_ms=100, end_ms=400)],
            ]
        )
        diar = ScriptedDiarizer(
            [
                SpeakerResult(speaker_id="spk-1"),
                SpeakerResult(speaker_id="spk-1"),
            ]
        )
        pipeline = StreamingPipeline(
            meeting_id="mtg-1", recognizer=asr, diarizer=diar, config=cfg
        )

        # Feed 2500 samples -> 1 window processed ([0..2000]), 500 new tail samples remain beyond window 1
        await pipeline.process_samples(np.zeros(2500, dtype=np.float32))
        tail_events = await pipeline.close_meeting()

        # Drain tail runs inference on remaining samples (emit interim rev 2), then flushes as final (rev 3)
        assert len(asr.slices_seen) == 2
        assert len(tail_events) >= 1
        assert tail_events[-1].is_final is True
        assert tail_events[-1].text == "바 bốn"
        assert tail_events[-1].sequence == 1

    @pytest.mark.asyncio
    async def test_run_stream_consumes_audio_source_and_flushes_on_end(self) -> None:
        cfg = _config(sample_rate=1000, window_s=2.0, stride_s=1.5)
        asr = ScriptedRecognizer(
            [
                [WordResult(word="hello", start_ms=0, end_ms=300)],
                [],  # tail silence
            ]
        )
        diar = ScriptedDiarizer(
            [
                SpeakerResult(speaker_id="spk-1"),
                SpeakerResult(speaker_id="spk-1"),
            ]
        )
        chunk1 = np.zeros(1000, dtype=np.int16).tobytes()
        chunk2 = np.zeros(1000, dtype=np.int16).tobytes()
        source = ListAudioSource([chunk1, chunk2])
        pipeline = StreamingPipeline(
            meeting_id="mtg-stream", recognizer=asr, diarizer=diar, config=cfg
        )

        emitted: list[TranscriptSegment] = []
        async for seg in pipeline.run_stream(source, pcm_format="int16"):
            emitted.append(seg)

        # Total 2000 samples == 1 exact window; close_meeting skips pure-overlap tail inference and flushes active segment
        assert len(asr.slices_seen) == 1
        assert len(emitted) == 2
        assert emitted[0].is_final is False
        assert emitted[0].text == "hello"
        assert emitted[1].is_final is True
        assert emitted[1].text == "hello"
        assert emitted[1].revision == 2


class TestEdgeCasesAndValidation:
    """Validation, float32 PCM decoding, overlap deduplication, and backpressure."""

    def test_rejects_blank_meeting_id(self) -> None:
        asr = ScriptedRecognizer([])
        diar = ScriptedDiarizer([])
        with pytest.raises(ValueError, match="meeting_id"):
            StreamingPipeline(meeting_id="   ", recognizer=asr, diarizer=diar)

    def test_decode_pcm_rejects_odd_int16_bytes(self) -> None:
        with pytest.raises(ValueError, match="multiple of 2"):
            StreamingPipeline.decode_pcm_bytes(b"\x00\x01\x02", pcm_format="int16")

    def test_decode_pcm_rejects_non_multiple_of_4_float32_bytes(self) -> None:
        with pytest.raises(ValueError, match="multiple of 4"):
            StreamingPipeline.decode_pcm_bytes(b"\x00\x01\x02", pcm_format="float32")

    @pytest.mark.asyncio
    async def test_process_float32_pcm_bytes_and_empty_inputs(self) -> None:
        cfg = _config(sample_rate=1000, window_s=2.0, stride_s=1.5)
        asr = ScriptedRecognizer([[WordResult(word="ok", start_ms=0, end_ms=200)]])
        diar = ScriptedDiarizer([SpeakerResult(speaker_id="spk-1")])
        pipeline = StreamingPipeline(
            meeting_id="mtg-f32", recognizer=asr, diarizer=diar, config=cfg
        )

        assert await pipeline.process_pcm_bytes(b"", pcm_format="float32") == []
        assert await pipeline.process_samples(np.empty(0, dtype=np.float32)) == []

        raw_f32 = np.full(2000, 0.25, dtype=np.float32).tobytes()
        out = await pipeline.process_pcm_bytes(raw_f32, pcm_format="float32")
        assert len(out) == 1
        assert out[0].text == "ok"

    @pytest.mark.asyncio
    async def test_overlap_word_deduplication_across_sliding_windows(self) -> None:
        cfg = _config(sample_rate=1000, window_s=2.0, stride_s=1.5)
        # Window 1 [0..2000ms]: "ba" at [1600..1900ms] (inside the 1500..2000ms overlap)
        # Window 2 [1500..3500ms]: "ba" re-detected at relative [100..400ms] -> global [1600..1900ms], plus "bon" at relative [500..800ms] -> global [2000..2300ms]
        asr = ScriptedRecognizer(
            [
                [
                    WordResult(word="hai", start_ms=200, end_ms=500),
                    WordResult(word="ba", start_ms=1600, end_ms=1900),
                ],
                [
                    WordResult(word="ba", start_ms=100, end_ms=400),
                    WordResult(word="bon", start_ms=500, end_ms=800),
                ],
            ]
        )
        diar = ScriptedDiarizer(
            [
                SpeakerResult(speaker_id="spk-1"),
                SpeakerResult(speaker_id="spk-1"),
            ]
        )
        pipeline = StreamingPipeline(
            meeting_id="mtg-dedup", recognizer=asr, diarizer=diar, config=cfg
        )

        segments = await pipeline.process_samples(np.zeros(3500, dtype=np.float32))

        assert len(segments) == 2
        assert segments[0].text == "hai ba"
        # "ba" in overlap is deduplicated; only "bon" is appended
        assert segments[1].text == "hai ba bon"
        assert segments[1].end_ms == 2300


class FlakyRecognizer(SpeechRecognizerPort):
    """Fails when an entry in responses is an Exception, otherwise returns words."""

    def __init__(self, responses: list[list[WordResult] | Exception]) -> None:
        self._responses = list(responses)
        self.calls: int = 0

    async def transcribe(self, audio_slice: AudioSlice) -> list[WordResult]:
        self.calls += 1
        item = self._responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


class TestAuditFixesF02F03F09:
    """Regression tests for F-02 (discontinuity), F-03 (exception safety), and F-09 (tail pad)."""

    @pytest.mark.asyncio
    async def test_f03_inference_exception_preserves_unprocessed_slices_and_emitted_segments(
        self,
    ) -> None:
        cfg = _config(sample_rate=1000, window_s=2.0, stride_s=1.5)
        asr = FlakyRecognizer(
            [
                [WordResult(word="mot", start_ms=100, end_ms=400)],
                RuntimeError("transient GPU error on window 2"),
                [WordResult(word="hai", start_ms=200, end_ms=500)],
            ]
        )
        diar = ScriptedDiarizer(
            [
                SpeakerResult(speaker_id="spk-1"),
                SpeakerResult(speaker_id="spk-1"),
                SpeakerResult(speaker_id="spk-1"),
            ]
        )
        pipeline = StreamingPipeline(
            meeting_id="mtg-f03", recognizer=asr, diarizer=diar, config=cfg
        )

        # Feed 3500 samples -> 2 windows ([0..2000] and [1500..3500]). Window 2 fails.
        with pytest.raises(RuntimeError, match="transient GPU error"):
            await pipeline.process_samples(np.zeros(3500, dtype=np.float32))

        # Window 1 was committed (read_pointer == 1500), Window 2 (2000 samples) is still in buffer!
        assert pipeline.ring_buffer.read_pointer == 1500
        assert pipeline.ring_buffer.available_samples == 2000

        # Retry without feeding new samples: recovers window 1's segment + processes window 2
        recovered = await pipeline.process_samples(np.empty(0, dtype=np.float32))
        assert len(recovered) == 2
        assert recovered[0].text == "mot"
        assert recovered[1].text == "mot hai"
        assert recovered[1].end_ms == 2000

    @pytest.mark.asyncio
    async def test_f02_overflow_discontinuity_finalizes_previous_active_segment(self) -> None:
        cfg = PipelineConfig(
            sample_rate=1000,
            window_duration_s=2.0,
            stride_s=1.5,
            stability_threshold=3,
            ring_buffer_duration_s=3.0,  # capacity = 3000 samples
        )
        asr = ScriptedRecognizer(
            [
                [WordResult(word="truoc", start_ms=100, end_ms=400)],
                [WordResult(word="sau", start_ms=100, end_ms=400)],
            ]
        )
        diar = ScriptedDiarizer(
            [SpeakerResult(speaker_id="spk-1"), SpeakerResult(speaker_id="spk-1")]
        )
        pipeline = StreamingPipeline(
            meeting_id="mtg-f02", recognizer=asr, diarizer=diar, config=cfg
        )

        # Window 1 [0..2000ms] opens segment 1
        segs_1 = await pipeline.process_samples(np.zeros(2000, dtype=np.float32))
        assert len(segs_1) == 1
        assert segs_1[0].is_final is False

        # Feed 4000 samples into 3000-capacity buffer -> overflow drops unread samples!
        # read_pointer jumps to 2000 + 4000 - 3000 = 3000 (discontinuity from expected 1500)
        segs_2 = await pipeline.process_samples(np.zeros(4000, dtype=np.float32))
        # First emitted event finalizes "truoc" (seq 1), followed by new segment "sau" (seq 2) at 3100ms
        assert segs_2[0].sequence == 1
        assert segs_2[0].is_final is True
        assert segs_2[0].text == "truoc"
        assert segs_2[1].sequence == 2
        assert segs_2[1].start_ms == 3100
        assert segs_2[1].text == "sau"

    @pytest.mark.asyncio
    async def test_f09_tail_drain_filters_hallucinated_words_in_zero_pad_region(self) -> None:
        cfg = _config(sample_rate=1000, window_s=2.0, stride_s=1.5)
        # Feed 2500 samples: Window 1 covers [0..2000], tail covers [1500..2500] (1000ms real + 1000ms pad)
        asr = ScriptedRecognizer(
            [
                [WordResult(word="mot", start_ms=100, end_ms=400)],
                [
                    WordResult(word="hai", start_ms=600, end_ms=900),     # global [2100..2400] (valid)
                    WordResult(word="ghost", start_ms=1200, end_ms=1500),  # global [2700..3000] (in zero-pad!)
                ],
            ]
        )
        diar = ScriptedDiarizer(
            [SpeakerResult(speaker_id="spk-1"), SpeakerResult(speaker_id="spk-1")]
        )
        pipeline = StreamingPipeline(
            meeting_id="mtg-f09", recognizer=asr, diarizer=diar, config=cfg
        )

        await pipeline.process_samples(np.zeros(2500, dtype=np.float32))
        closed = await pipeline.close_meeting(zero_pad_tail=True)

        assert closed[-1].is_final is True
        assert closed[-1].text == "mot hai"
        assert closed[-1].end_ms == 2400

