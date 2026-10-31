"""Canonical Industry Benchmark & Stress Test Suite for Layer 1 Audio Pipeline.

Covers:
1. jiwer / NIST sclite canonical Word Error Rate (WER) matrix (`compute_wer`).
2. pyannote.metrics canonical Diarization Error Rate (DER) matrix (`compute_der`).
3. Multi-objective Pareto optimization & hard boundary constraints (`select_pareto_optimal_model`, `compute_pareto_objective`, `compute_rtf`).
4. UFAL Whisper-Streaming (LocalAgreement-n) FSM & `StreamingPipeline` stress tests:
   - Rapid speaker label oscillation (`A -> B -> A -> C -> B -> B -> B`) with N=3 stability gate.
   - Legitimate repeated words outside overlap vs duplicate words inside the 500ms overlap region.
   - Two-phase Peek-then-Commit mid-stream adapter RuntimeError recovery without sample loss or sequence duplication.
   - Tail zero-pad hallucination filtering and timestamp clamping on `close_meeting()`.
5. Hardware-Decoupled Adapters & Factory fallback matrix (`FasterWhisperRecognizer`, `WhisperCppRecognizer`, `PyannoteDiarizer`, `SileroVadDiarizer`, `create_audio_adapters`).
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pytest

from meeting_audio import (
    AudioSlice,
    CandidateBenchmarkMetrics,
    FasterWhisperRecognizer,
    HardwareCapabilities,
    PipelineConfig,
    PyannoteDiarizer,
    ReconciliationFSM,
    SegmentState,
    SileroVadDiarizer,
    SpeakerDiarizerPort,
    SpeakerResult,
    SpeechRecognizerPort,
    StreamingPipeline,
    WhisperCppRecognizer,
    WordResult,
    compute_der,
    compute_pareto_objective,
    compute_rtf,
    compute_wer,
    create_audio_adapters,
    create_speaker_diarizer,
    create_speech_recognizer,
    select_pareto_optimal_model,
)

# ===========================================================================
# 1. jiwer / NIST sclite Canonical WER Matrix
# ===========================================================================


class TestCanonicalJiwerScliteWER:
    """Canonical word-level Levenshtein WER test vectors from jiwer / NIST sclite."""

    @pytest.mark.parametrize(
        ("reference", "hypothesis", "expected_wer"),
        [
            # Exact match: S=0, D=0, I=0, N=3 -> 0/3 = 0.0
            ("the cat sat", "the cat sat", 0.0),
            # Pure Substitution: S=1 ("cat"->"dog"), D=0, I=0, N=3 -> 1/3
            ("the cat sat", "the dog sat", 1.0 / 3.0),
            # Pure Deletion: S=0, D=1 ("sat"), I=0, N=3 -> 1/3
            ("the cat sat", "the cat", 1.0 / 3.0),
            # Pure Insertion: S=0, D=0, I=1 ("sat"), N=2 -> 1/2 = 0.5
            ("the cat", "the cat sat", 1.0 / 2.0),
            # Mixed Errors: S=1 ("cat"->"dog"), D=1 ("on"), I=0, N=5 -> 2/5 = 0.4
            ("the cat sat on mat", "the dog sat mat", 2.0 / 5.0),
            # Shifted duplicate words: D=2 ("go", "go"), N=4 -> 2/4 = 0.5
            ("go go go stop", "go stop", 2.0 / 4.0),
            # WER > 100% (4 syllable insertions on 2-token Vietnamese ref): I=4, N=2 -> 4/2 = 2.0
            ("xin chào", "xin chào tất cả mọi người", 4.0 / 2.0),
            # WER > 100% (6 syllable insertions on 2-token Vietnamese ref): I=6, N=2 -> 6/2 = 3.0
            ("xin chào", "xin chào tất cả mọi người hôm nay", 6.0 / 2.0),
        ],
    )
    def test_standard_jiwer_sclite_matrix(
        self, reference: str, hypothesis: str, expected_wer: float
    ) -> None:
        assert compute_wer(reference, hypothesis) == pytest.approx(expected_wer, rel=1e-6)

    def test_empty_reference_and_empty_hypothesis_edge_cases(self) -> None:
        # Both empty -> 0.0
        assert compute_wer("", "") == pytest.approx(0.0)
        assert compute_wer("   \t\n  ", "  ") == pytest.approx(0.0)
        # Non-empty reference vs empty hypothesis -> 100% deletions = 1.0
        assert compute_wer("hello world", "") == pytest.approx(1.0)
        assert compute_wer("hello world", "   ") == pytest.approx(1.0)
        # Empty reference vs non-empty hypothesis -> defined as 1.0
        assert compute_wer("", "hallucination") == pytest.approx(1.0)

    def test_whitespace_normalization_and_case_insensitivity(self) -> None:
        ref = "  The   CAT\tsat\non   THE   Mat  "
        hyp = "the cat sat on the mat"
        assert compute_wer(ref, hyp) == pytest.approx(0.0)


# ===========================================================================
# 2. pyannote.metrics Canonical DER Matrix
# ===========================================================================


class TestCanonicalPyannoteDER:
    """Canonical time-weighted Diarization Error Rate (DER) test vectors."""

    def test_exact_match_zero_der(self) -> None:
        ref = [(0, 1_500, "spk-A"), (1_500, 3_000, "spk-B")]
        hyp = [(0, 1_500, "spk-A"), (1_500, 3_000, "spk-B")]
        assert compute_der(ref, hyp) == pytest.approx(0.0)

    def test_pure_missed_detection(self) -> None:
        # Reference has 2000ms of speech; hypothesis detects only first 1200ms -> 800ms MD / 2000ms = 0.4
        ref = [(0, 2_000, "spk-A")]
        hyp = [(0, 1_200, "spk-A")]
        assert compute_der(ref, hyp) == pytest.approx(800.0 / 2_000.0)

        # Complete miss -> 1.0
        assert compute_der(ref, []) == pytest.approx(1.0)

    def test_pure_false_alarm(self) -> None:
        # Reference has 2000ms [1000..3000]; hypothesis predicts [500..3500] -> 1000ms FA / 2000ms = 0.5
        ref = [(1_000, 3_000, "spk-A")]
        hyp = [(500, 3_500, "spk-A")]
        assert compute_der(ref, hyp) == pytest.approx(1_000.0 / 2_000.0)

    def test_pure_speaker_confusion(self) -> None:
        # Total ref = 4000ms; [2000..3000] (1000ms) has wrong speaker label -> 1000 / 4000 = 0.25
        ref = [(0, 2_000, "spk-A"), (2_000, 4_000, "spk-B")]
        hyp = [(0, 3_000, "spk-A"), (3_000, 4_000, "spk-B")]
        assert compute_der(ref, hyp) == pytest.approx(1_000.0 / 4_000.0)

    def test_combined_fa_md_and_speaker_confusion(self) -> None:
        # Reference: [1000..3000 spk-A] (2000ms) + [3000..5000 spk-B] (2000ms) => Total Ref = 4000ms
        ref = [(1_000, 3_000, "spk-A"), (3_000, 5_000, "spk-B")]
        # Hypothesis:
        # - [500..1000 spk-A]   -> 500ms False Alarm
        # - [1000..2500 spk-A]  -> 1500ms Correct
        # - [2500..3000 None]   -> 500ms Missed Detection
        # - [3000..4000 spk-A]  -> 1000ms Speaker Confusion (ref=spk-B, hyp=spk-A)
        # - [4000..5000 spk-B]  -> 1000ms Correct
        # Total Error = 500 + 500 + 1000 = 2000ms -> DER = 2000 / 4000 = 0.50
        hyp = [
            (500, 2_500, "spk-A"),
            (3_000, 4_000, "spk-A"),
            (4_000, 5_000, "spk-B"),
        ]
        assert compute_der(ref, hyp) == pytest.approx(2_000.0 / 4_000.0)

    def test_non_contiguous_speech_turns_with_silence_gaps(self) -> None:
        # Reference has two 1000ms turns separated by a 2000ms silence gap [1000..3000] (Total Ref = 2000ms)
        ref = [(0, 1_000, "spk-A"), (3_000, 4_000, "spk-B")]
        # Hypothesis matches both turns but hallucinates 600ms of speech inside the silence gap [1200..1800]
        hyp = [
            (0, 1_000, "spk-A"),
            (1_200, 1_800, "spk-A"),
            (3_000, 4_000, "spk-B"),
        ]
        assert compute_der(ref, hyp) == pytest.approx(600.0 / 2_000.0)

    def test_der_exceeding_100_percent_on_large_false_alarm(self) -> None:
        # Reference has 1000ms of speech; hypothesis has 1000ms correct + 2500ms False Alarm -> DER = 2.5 (250%)
        ref = [(0, 1_000, "spk-A")]
        hyp = [(0, 1_000, "spk-A"), (1_000, 3_500, "spk-B")]
        assert compute_der(ref, hyp) == pytest.approx(2.5)

    def test_empty_reference_turns_edge_cases(self) -> None:
        assert compute_der([], []) == pytest.approx(0.0)
        assert compute_der([], [(0, 1_000, "spk-A")]) == pytest.approx(1.0)
        # Degenerate zero-duration reference interval (total_ref_ms == 0) with non-empty hypothesis returns 1.0
        assert compute_der([(500, 500, "spk-A")], [(0, 1_000, "spk-A")]) == pytest.approx(
            1.0
        )

    def test_shifted_turn_boundary_symmetric_confusion(self) -> None:
        # Ref switches A->B at 2000ms; Hyp switches A->B at 1800ms (200ms early) and B->A at 3200ms vs 3000ms (200ms late)
        # Total Ref = 4000ms; Confusion = 200ms + 200ms = 400ms -> DER = 0.10
        ref = [(0, 2_000, "spk-A"), (2_000, 3_000, "spk-B"), (3_000, 4_000, "spk-A")]
        hyp = [(0, 1_800, "spk-A"), (1_800, 3_200, "spk-B"), (3_200, 4_000, "spk-A")]
        assert compute_der(ref, hyp) == pytest.approx(400.0 / 4_000.0)


# ===========================================================================
# 3. Pareto Optimization & Hard Constraint Boundaries
# ===========================================================================


class TestParetoOptimizationBoundaries:
    """Boundary tests for Equation (6) objective and Equation (7) / Table 8 constraints."""

    def test_rtf_strict_upper_bound_0_5(self) -> None:
        accepted = CandidateBenchmarkMetrics(
            model_id="rtf-0.499",
            wer=0.10,
            der=0.10,
            rtf=0.499,
            latency_ms=500.0,
            vram_mb=2_000.0,
        )
        rejected = CandidateBenchmarkMetrics(
            model_id="rtf-0.500",
            wer=0.05,
            der=0.05,
            rtf=0.5,
            latency_ms=500.0,
            vram_mb=2_000.0,
        )
        assert accepted.is_feasible is True
        assert rejected.is_feasible is False

        selected = select_pareto_optimal_model([rejected, accepted])
        assert selected.model_id == "rtf-0.499"

        with pytest.raises(ValueError, match="feasible"):
            select_pareto_optimal_model([rejected])

    def test_latency_strict_upper_bound_800ms(self) -> None:
        accepted = CandidateBenchmarkMetrics(
            model_id="lat-799.9",
            wer=0.10,
            der=0.10,
            rtf=0.30,
            latency_ms=799.9,
            vram_mb=2_000.0,
        )
        rejected = CandidateBenchmarkMetrics(
            model_id="lat-800.0",
            wer=0.05,
            der=0.05,
            rtf=0.30,
            latency_ms=800.0,
            vram_mb=2_000.0,
        )
        assert accepted.is_feasible is True
        assert rejected.is_feasible is False

        selected = select_pareto_optimal_model([rejected, accepted])
        assert selected.model_id == "lat-799.9"

    def test_vram_inclusive_upper_bound_4096mb(self) -> None:
        accepted = CandidateBenchmarkMetrics(
            model_id="vram-4096.0",
            wer=0.10,
            der=0.10,
            rtf=0.30,
            latency_ms=500.0,
            vram_mb=4_096.0,
        )
        rejected = CandidateBenchmarkMetrics(
            model_id="vram-4096.1",
            wer=0.05,
            der=0.05,
            rtf=0.30,
            latency_ms=500.0,
            vram_mb=4_096.1,
        )
        assert accepted.is_feasible is True
        assert rejected.is_feasible is False

        selected = select_pareto_optimal_model([rejected, accepted], vram_max_mb=4_096.0)
        assert selected.model_id == "vram-4096.0"

    def test_quality_target_boundaries_wer_0_15_and_der_0_20(self) -> None:
        wer_at_bound = CandidateBenchmarkMetrics(
            model_id="wer-0.15",
            wer=0.15,
            der=0.10,
            rtf=0.30,
            latency_ms=500.0,
            vram_mb=2_048.0,
        )
        der_at_bound = CandidateBenchmarkMetrics(
            model_id="der-0.20",
            wer=0.10,
            der=0.20,
            rtf=0.30,
            latency_ms=500.0,
            vram_mb=2_048.0,
        )
        quality_ok = CandidateBenchmarkMetrics(
            model_id="wer-0.149-der-0.199",
            wer=0.149,
            der=0.199,
            rtf=0.30,
            latency_ms=500.0,
            vram_mb=2_048.0,
        )

        assert wer_at_bound.meets_quality_targets is False
        assert der_at_bound.meets_quality_targets is False
        assert quality_ok.meets_quality_targets is True

        # With require_quality_targets=True, 0.15 WER and 0.20 DER are rejected
        with pytest.raises(ValueError, match="feasible"):
            select_pareto_optimal_model(
                [wer_at_bound, der_at_bound], require_quality_targets=True
            )

        selected = select_pareto_optimal_model(
            [wer_at_bound, der_at_bound, quality_ok], require_quality_targets=True
        )
        assert selected.model_id == "wer-0.149-der-0.199"

        # With require_quality_targets=False, runtime-feasible candidates are allowed
        selected_relaxed = select_pareto_optimal_model(
            [wer_at_bound, der_at_bound], require_quality_targets=False
        )
        assert selected_relaxed.model_id == "wer-0.15"

    def test_compute_pareto_objective_and_rtf_validation(self) -> None:
        m = CandidateBenchmarkMetrics(
            model_id="test",
            wer=0.12,
            der=0.15,
            rtf=0.25,
            latency_ms=400.0,
            vram_mb=1_024.0,
        )
        # 0.12 + 0.15 + 0.2 * (1024 / 4096) = 0.27 + 0.05 = 0.32
        assert compute_pareto_objective(
            m, vram_max_mb=4_096.0, lambda_vram=0.2
        ) == pytest.approx(0.32)

        with pytest.raises(ValueError, match="vram_max_mb"):
            compute_pareto_objective(m, vram_max_mb=0.0)

        with pytest.raises(ValueError, match="processing_time_ms"):
            compute_rtf(-1.0, 1_000.0)


# ===========================================================================
# 4. UFAL Whisper-Streaming FSM & StreamingPipeline Stress Tests
# ===========================================================================


class _SequenceRecognizer(SpeechRecognizerPort):
    """Scripted recognizer that supports raising exceptions on specific calls."""

    def __init__(self, responses: list[list[WordResult] | Exception]) -> None:
        self._responses = list(responses)
        self.calls: int = 0

    async def transcribe(self, audio_slice: AudioSlice) -> list[WordResult]:
        self.calls += 1
        item = self._responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


class _SequenceDiarizer(SpeakerDiarizerPort):
    """Scripted diarizer returning pre-programmed SpeakerResult per window."""

    def __init__(self, responses: list[SpeakerResult | Exception]) -> None:
        self._responses = list(responses)
        self.calls: int = 0

    async def diarize(self, audio_slice: AudioSlice) -> SpeakerResult:
        self.calls += 1
        item = self._responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


class TestUFALWhisperStreamingFSMAndPipelineStress:
    """Stress tests for LocalAgreement-style reconciliation, overlap dedup, and fault recovery."""

    def test_rapid_speaker_label_oscillation_n3_anti_flicker_gate(self) -> None:
        """Verify A -> B -> A -> C -> B -> B -> B only confirms turn on the 7th window (3rd consecutive B)."""
        fsm = ReconciliationFSM(
            meeting_id="mtg-osc",
            config=PipelineConfig(stability_threshold=3),
        )
        schedule = ["spk-A", "spk-B", "spk-A", "spk-C", "spk-B", "spk-B", "spk-B"]
        all_emissions = []

        for idx, spk in enumerate(schedule):
            t0 = idx * 300
            t1 = t0 + 250
            words = [WordResult(word=f"w{idx}", start_ms=t0, end_ms=t1)]
            snaps = fsm.process_all(words=words, speaker=SpeakerResult(speaker_id=spk))
            all_emissions.append((spk, snaps))

        # Windows 0..5 must NOT finalize Segment 1; speaker_id remains "spk-A" throughout
        for step_idx in range(6):
            _, snaps = all_emissions[step_idx]
            assert len(snaps) == 1
            snap = snaps[0]
            assert snap.sequence == 1
            assert snap.speaker_id == "spk-A"
            assert snap.is_final is False
            assert snap.revision == step_idx + 1
            expected_state = (
                SegmentState.TENTATIVE if step_idx == 0 else SegmentState.INTERIM
            )
            assert snap.state == expected_state

        # Window 6 (3rd consecutive "spk-B") confirms speaker change:
        # emits finalized Segment 1 (spk-A) followed by new TENTATIVE Segment 2 (spk-B)
        _, turn_snaps = all_emissions[6]
        assert len(turn_snaps) == 2
        finalized_a, tentative_b = turn_snaps

        assert finalized_a.sequence == 1
        assert finalized_a.speaker_id == "spk-A"
        assert finalized_a.is_final is True
        assert finalized_a.state == SegmentState.FINALIZED
        assert finalized_a.revision == 7

        assert tentative_b.sequence == 2
        assert tentative_b.speaker_id == "spk-B"
        assert tentative_b.is_final is False
        assert tentative_b.state == SegmentState.TENTATIVE
        assert tentative_b.revision == 1
        assert tentative_b.text == "w6"

    @pytest.mark.asyncio
    async def test_legitimate_repeated_words_outside_overlap_vs_duplicate_words_inside_500ms_overlap(
        self,
    ) -> None:
        """Verify repeated words outside overlap are preserved while 500ms overlap duplicates are dropped."""
        cfg = PipelineConfig(
            sample_rate=1_000,
            window_duration_s=2.0,
            stride_s=1.5,  # overlap = 500ms ([1500..2000ms] between Window 1 and Window 2)
            stability_threshold=3,
        )
        # Window 1 [0..2000ms]:
        # - "go" at [100..300ms] and "go" at [300..500ms] (legitimate consecutive repeats outside overlap)
        # - "steady" at [1600..1900ms] (inside the [1500..2000ms] overlap region)
        # Window 2 [1500..3500ms]:
        # - "steady" re-emitted in overlap at slice-relative [120..380ms] -> global [1620..1880ms] (overlaps [1600..1900ms] -> duplicate!)
        # - "steady" spoken a second legitimate time at slice-relative [700..1000ms] -> global [2200..2500ms] (outside overlap -> kept!)
        asr = _SequenceRecognizer(
            [
                [
                    WordResult(word="go", start_ms=100, end_ms=300),
                    WordResult(word="go", start_ms=300, end_ms=500),
                    WordResult(word="steady", start_ms=1_600, end_ms=1_900),
                ],
                [
                    WordResult(word="steady", start_ms=120, end_ms=380),
                    WordResult(word="steady", start_ms=700, end_ms=1_000),
                ],
            ]
        )
        diar = _SequenceDiarizer(
            [SpeakerResult(speaker_id="spk-A"), SpeakerResult(speaker_id="spk-A")]
        )
        pipeline = StreamingPipeline(
            meeting_id="mtg-overlap", recognizer=asr, diarizer=diar, config=cfg
        )

        segments = await pipeline.process_samples(np.zeros(3_500, dtype=np.float32))

        assert len(segments) == 2
        assert segments[0].text == "go go steady"
        assert segments[1].text == "go go steady steady"
        assert segments[1].start_ms == 100
        assert segments[1].end_ms == 2_500
        assert segments[1].sequence == 1
        assert segments[1].revision == 2

    @pytest.mark.asyncio
    async def test_two_phase_peek_then_commit_exception_recovery_and_tail_hallucination_filtering(
        self,
    ) -> None:
        """Verify mid-stream RuntimeError recovery without sample loss and tail zero-pad hallucination filtering."""
        cfg = PipelineConfig(
            sample_rate=1_000,
            window_duration_s=2.0,
            stride_s=1.5,
            stability_threshold=3,
        )
        # Feed 4000 samples:
        # - Window 1 [0..2000ms]: succeeds ("one" at [100..400ms])
        # - Window 2 [1500..3500ms]: raises RuntimeError on 1st attempt, succeeds on retry ("two" at rel [500..800ms] -> global [2000..2300ms])
        # - Tail on close_meeting() [3000..4000ms] (1000ms real audio, zero-padded to 2000ms):
        #   * "three" at rel [100..400ms] -> global [3100..3400ms] (kept)
        #   * "clip" at rel [800..1300ms] -> global [3800..4300ms] (clamped to [3800..4000ms])
        #   * "hallucinated" at rel [1000..1500ms] -> global [4000..4500ms] (starts at slice_end_ms=4000 -> dropped!)
        asr = _SequenceRecognizer(
            [
                [WordResult(word="one", start_ms=100, end_ms=400)],
                RuntimeError("Simulated CUDA OOM on Window 2"),
                [WordResult(word="two", start_ms=500, end_ms=800)],
                [
                    WordResult(word="three", start_ms=100, end_ms=400),
                    WordResult(word="clip", start_ms=800, end_ms=1_300),
                    WordResult(word="hallucinated", start_ms=1_000, end_ms=1_500),
                ],
            ]
        )
        diar = _SequenceDiarizer(
            [
                SpeakerResult(speaker_id="spk-A"),
                SpeakerResult(speaker_id="spk-A"),
                SpeakerResult(speaker_id="spk-A"),
                SpeakerResult(speaker_id="spk-A"),
            ]
        )
        pipeline = StreamingPipeline(
            meeting_id="mtg-recover", recognizer=asr, diarizer=diar, config=cfg
        )

        with pytest.raises(RuntimeError, match="Simulated CUDA OOM"):
            await pipeline.process_samples(np.zeros(4_000, dtype=np.float32))

        # Window 1 was committed (read_pointer=1500), Window 2 + tail (2500 samples) remain intact in RingBuffer
        assert pipeline.ring_buffer.read_pointer == 1_500
        assert pipeline.ring_buffer.available_samples == 2_500

        # Retry with empty sample array: drains Window 1's buffered emission and processes Window 2
        recovered = await pipeline.process_samples(np.empty(0, dtype=np.float32))
        assert len(recovered) == 2
        assert [s.sequence for s in recovered] == [1, 1]
        assert [s.revision for s in recovered] == [1, 2]
        assert recovered[0].text == "one"
        assert recovered[1].text == "one two"
        assert pipeline.ring_buffer.read_pointer == 3_000
        assert pipeline.ring_buffer.available_samples == 1_000

        # Close meeting: processes zero-padded tail [3000..4000ms] and filters zero-pad hallucinations
        closed = await pipeline.close_meeting(zero_pad_tail=True)
        assert len(closed) == 2  # interim tail update (rev 3) + finalized flush (rev 4)
        final_seg = closed[-1]
        assert final_seg.is_final is True
        assert final_seg.sequence == 1
        assert final_seg.revision == 4
        assert final_seg.text == "one two three clip"
        assert final_seg.start_ms == 100
        assert final_seg.end_ms == 4_000

    @pytest.mark.asyncio
    async def test_diarizer_exception_on_second_window_preserves_ring_buffer_and_sequence(
        self,
    ) -> None:
        """Verify two-phase Peek-then-Commit also protects against SpeakerDiarizerPort failures."""
        cfg = PipelineConfig(
            sample_rate=1_000,
            window_duration_s=2.0,
            stride_s=1.5,
            stability_threshold=3,
        )
        asr = _SequenceRecognizer(
            [
                [WordResult(word="alpha", start_ms=100, end_ms=400)],
                [WordResult(word="beta", start_ms=500, end_ms=800)],
                [WordResult(word="beta", start_ms=500, end_ms=800)],
            ]
        )
        diar = _SequenceDiarizer(
            [
                SpeakerResult(speaker_id="spk-A"),
                RuntimeError("Diarizer embedding timeout on Window 2"),
                SpeakerResult(speaker_id="spk-A"),
            ]
        )
        pipeline = StreamingPipeline(
            meeting_id="mtg-diar-err", recognizer=asr, diarizer=diar, config=cfg
        )

        with pytest.raises(RuntimeError, match="Diarizer embedding timeout"):
            await pipeline.process_samples(np.zeros(3_500, dtype=np.float32))

        assert pipeline.ring_buffer.read_pointer == 1_500
        assert pipeline.ring_buffer.available_samples == 2_000

        recovered = await pipeline.process_samples(np.empty(0, dtype=np.float32))
        assert len(recovered) == 2
        assert [s.sequence for s in recovered] == [1, 1]
        assert [s.revision for s in recovered] == [1, 2]
        assert recovered[-1].text == "alpha beta"


# ===========================================================================
# 5. Hardware-Decoupled Adapters & Factory Fallback Matrix
# ===========================================================================


@dataclass
class _MockBackendWordObj:
    word: str
    start: float
    end: float
    probability: float


class TestAdaptersAndHardwareFactoryMatrix:
    """Clamping and fallback tests for ASR/Diarization adapters and hardware factory."""

    @pytest.mark.asyncio
    async def test_faster_whisper_and_whisper_cpp_clamp_out_of_bounds_timestamps_and_confidences(
        self,
    ) -> None:
        # Slice duration is 2000ms
        audio_slice = AudioSlice(
            samples=np.full(32_000, 0.25, dtype=np.float32),
            sample_rate=16_000,
            start_ms=0,
            end_ms=2_000,
        )
        raw_items = [
            # Negative start (-0.3s -> 0ms) and confidence > 1.0 (1.4 -> 1.0)
            {"word": "alpha", "start": -0.30, "end": 0.40, "probability": 1.40},
            # End precedes start (start=0.80s, end=0.50s -> end clamped to 800ms) and confidence < 0.0 (-0.5 -> 0.0)
            {"word": "beta", "start": 0.80, "end": 0.50, "confidence": -0.50},
            # Object token exceeding slice duration (start=1.80s, end=2.75s -> end clamped to 2000ms)
            _MockBackendWordObj(word="gamma", start=1.80, end=2.75, probability=0.75),
            # Blank/whitespace token -> skipped
            {"word": "   ", "start": 0.10, "end": 0.20, "probability": 0.90},
        ]

        fw = FasterWhisperRecognizer(backend=lambda _s, _sr: raw_items)
        wcpp = WhisperCppRecognizer(backend=lambda _s, _sr: raw_items)

        for recognizer in (fw, wcpp):
            words = await recognizer.transcribe(audio_slice)
            assert len(words) == 3

            assert words[0] == WordResult(
                word="alpha", start_ms=0, end_ms=400, confidence=1.0
            )
            assert words[1] == WordResult(
                word="beta", start_ms=800, end_ms=800, confidence=0.0
            )
            assert words[2] == WordResult(
                word="gamma", start_ms=1_800, end_ms=2_000, confidence=0.75
            )

    @pytest.mark.asyncio
    async def test_pyannote_and_silero_vad_clamp_backend_confidences_and_empty_slices(
        self,
    ) -> None:
        active_slice = AudioSlice(
            samples=np.full(16_000, 0.30, dtype=np.float32),
            sample_rate=16_000,
            start_ms=0,
            end_ms=1_000,
        )
        empty_slice = AudioSlice(
            samples=np.empty(0, dtype=np.float32),
            sample_rate=16_000,
            start_ms=0,
            end_ms=0,
        )

        pyannote_high = PyannoteDiarizer(backend=lambda _s, _sr: ("spk-1", 1.85))
        pyannote_low = PyannoteDiarizer(backend=lambda _s, _sr: ("spk-2", -0.40))
        silero_high = SileroVadDiarizer(backend=lambda _s, _sr: ("spk-3", 2.10))
        silero_low = SileroVadDiarizer(backend=lambda _s, _sr: ("spk-4", -0.90))

        assert await pyannote_high.diarize(active_slice) == SpeakerResult(
            speaker_id="spk-1", confidence=1.0
        )
        assert await pyannote_low.diarize(active_slice) == SpeakerResult(
            speaker_id="spk-2", confidence=0.0
        )
        assert await silero_high.diarize(active_slice) == SpeakerResult(
            speaker_id="spk-3", confidence=1.0
        )
        assert await silero_low.diarize(active_slice) == SpeakerResult(
            speaker_id="spk-4", confidence=0.0
        )

        # Empty 0-sample slice returns (None, 0.0)
        assert await pyannote_high.diarize(empty_slice) == SpeakerResult(
            speaker_id=None, confidence=0.0
        )
        assert await silero_high.diarize(empty_slice) == SpeakerResult(
            speaker_id=None, confidence=0.0
        )

    @pytest.mark.parametrize(
        ("cuda_available", "vram_mb", "min_vram_mb", "expected_asr", "expected_diar"),
        [
            # Exact threshold 4096.0 MB on CUDA -> GPU primary adapters
            (True, 4_096.0, 4_096.0, FasterWhisperRecognizer, PyannoteDiarizer),
            # High VRAM on CUDA -> GPU primary adapters
            (True, 8_192.0, 4_096.0, FasterWhisperRecognizer, PyannoteDiarizer),
            # Just below VRAM threshold (4095.9 MB) on CUDA -> CPU fallback adapters
            (True, 4_095.9, 4_096.0, WhisperCppRecognizer, SileroVadDiarizer),
            # CUDA unavailable despite high reported memory -> CPU fallback adapters
            (False, 16_384.0, 4_096.0, WhisperCppRecognizer, SileroVadDiarizer),
            # Pure CPU environment -> CPU fallback adapters
            (False, 0.0, 4_096.0, WhisperCppRecognizer, SileroVadDiarizer),
        ],
    )
    def test_hardware_factory_fallback_matrix(
        self,
        cuda_available: bool,
        vram_mb: float,
        min_vram_mb: float,
        expected_asr: type[SpeechRecognizerPort],
        expected_diar: type[SpeakerDiarizerPort],
    ) -> None:
        caps = HardwareCapabilities(
            cuda_available=cuda_available,
            vram_mb=vram_mb,
            device_name="test-device",
        )
        asr, diar = create_audio_adapters(capabilities=caps, min_vram_mb=min_vram_mb)
        assert isinstance(asr, expected_asr)
        assert isinstance(diar, expected_diar)
        assert isinstance(
            create_speech_recognizer(capabilities=caps, min_vram_mb=min_vram_mb),
            expected_asr,
        )
        assert isinstance(
            create_speaker_diarizer(capabilities=caps, min_vram_mb=min_vram_mb),
            expected_diar,
        )


class TestRedTeamCrossAuditRegressions:
    """Regression tests for subtle edge cases found by Red-Team Agent 1 & Agent 3."""

    def test_committed_words_not_reinserted_on_subsequent_interim_updates(self) -> None:
        from meeting_audio import ReconciliationFSM

        cfg = PipelineConfig(stability_threshold=1)
        fsm = ReconciliationFSM(meeting_id="mtg-cross-seg", config=cfg)

        # Window 1: speaker-A speaks "a" [1000..1500] and "b" [1500..1800]
        fsm.process_all(
            words=[
                WordResult(word="a", start_ms=1_000, end_ms=1_500),
                WordResult(word="b", start_ms=1_500, end_ms=1_800),
            ],
            speaker=SpeakerResult(speaker_id="speaker-A"),
        )

        # Window 2: speaker-B takes over (stability_threshold=1 -> finalizes A, starts B)
        # Overlap still contains "b" [1500..1800] plus new word "c" [1800..2100]
        snaps_w2 = fsm.process_all(
            words=[
                WordResult(word="b", start_ms=1_500, end_ms=1_800),
                WordResult(word="c", start_ms=1_800, end_ms=2_100),
            ],
            speaker=SpeakerResult(speaker_id="speaker-B"),
        )
        assert snaps_w2[0].is_final is True
        assert snaps_w2[0].text == "a b"
        assert snaps_w2[1].is_final is False
        assert snaps_w2[1].text == "c"

        # Window 3: speaker-B continues; wide overlap still includes "b" [1500..1800], "c" [1800..2100], "d" [2100..2400]
        snaps_w3 = fsm.process_all(
            words=[
                WordResult(word="b", start_ms=1_500, end_ms=1_800),
                WordResult(word="c", start_ms=1_800, end_ms=2_100),
                WordResult(word="d", start_ms=2_100, end_ms=2_400),
            ],
            speaker=SpeakerResult(speaker_id="speaker-B"),
        )
        assert len(snaps_w3) == 1
        assert snaps_w3[0].text == "c d"
        assert snaps_w3[0].start_ms == 1_800

    def test_merge_tokens_preserves_existing_reduplication_and_deduplicates_zero_duration_words(
        self,
    ) -> None:
        from meeting_audio import ReconciliationFSM

        fsm = ReconciliationFSM(meeting_id="mtg-redup")
        existing = [
            WordResult(word="đi", start_ms=100, end_ms=200),
            WordResult(word="đi", start_ms=200, end_ms=300),
        ]
        incoming = [WordResult(word="đi", start_ms=90, end_ms=250)]
        merged = fsm.merge_tokens(existing, incoming)
        assert [w.word for w in merged] == ["đi", "đi"]

        # Zero-duration words at the exact same timestamp are deduplicated
        z_merged = fsm.merge_tokens(
            [WordResult(word="xin", start_ms=500, end_ms=500)],
            [WordResult(word="xin", start_ms=500, end_ms=500)],
        )
        assert len(z_merged) == 1

    def test_compute_der_overlapping_speakers_duplicate_intervals_and_degenerate_turns(
        self,
    ) -> None:
        # Overlapping speakers: A and B both speak on [0, 1000] (total ref speaker-time = 2000ms)
        # Hypothesis only detects A on [0, 1000] -> 1000ms missed out of 2000ms = 0.50
        ref_overlap = [(0, 1_000, "A"), (0, 1_000, "B")]
        hyp_single = [(0, 1_000, "A")]
        assert compute_der(ref_overlap, hyp_single) == pytest.approx(0.50)

        # Order invariance on multi-speaker overlap
        assert compute_der(ref_overlap, list(reversed(ref_overlap))) == pytest.approx(0.0)

        # Duplicate identical intervals in reference should not double-count reference speech
        assert compute_der([(0, 1_000, "A"), (0, 1_000, "A")], []) == pytest.approx(1.0)

        # Degenerate zero-duration intervals
        assert compute_der([(500, 500, "A")], [(0, 1_000, "A")]) == pytest.approx(1.0)
        assert compute_der([], [(500, 500, "A")]) == pytest.approx(0.0)

    def test_compute_wer_vietnamese_unicode_nfc_nfd_and_nan_validation(self) -> None:
        import unicodedata

        nfc = unicodedata.normalize("NFC", "tiếng việt chuẩn")
        nfd = unicodedata.normalize("NFD", "tiếng việt chuẩn")
        assert compute_wer(nfc, nfd) == pytest.approx(0.0)

        with pytest.raises(ValueError):
            compute_rtf(float("nan"), 1_000.0)
        with pytest.raises(ValueError):
            CandidateBenchmarkMetrics(
                model_id="bad",
                wer=-0.1,
                der=0.1,
                rtf=0.2,
                latency_ms=100.0,
                vram_mb=512.0,
            )

