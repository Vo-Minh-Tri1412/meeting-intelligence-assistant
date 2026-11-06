"""Mocked backend/controlled vectors only; genuine LM evidence is separate."""

import hashlib
from types import SimpleNamespace as NS

import numpy as np
import pytest

from meeting_audio.adapters.diarization.lm_candidate import LMCandidateDiarizer
from meeting_audio.adapters.diarization.wespeaker_lm import (
    LMInitializationError,
    WeSpeakerLMExtractor,
)
from meeting_audio.application.candidate_speaker import (
    CandidateSpeakerPolicy,
    CandidateSpeakerRegistry,
)
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.speaker_turn import SpeakerEmbedding


def embedding(vector=(1.0, 0.0), quality=1, duration=1500):
    return SpeakerEmbedding(np.array(vector, np.float32), duration, quality)


def registry(**options):
    return CandidateSpeakerRegistry("checkpoint+frontend", 2, CandidateSpeakerPolicy(**options))


def observe(r, i, vector=(1.0, 0.0), **kw):
    return r.observe(
        embedding(vector, **kw), i * 2000, i * 2000 + 2000, model_identity=r.model_identity
    )


@pytest.fixture
def fake_lm(tmp_path, monkeypatch):
    p = tmp_path / "lm.onnx"
    p.write_bytes(b"mock only")
    state = NS(
        input_shape=["B", "T", 80], output_shape=["B", 256], vector=np.ones((1, 256), np.float32)
    )

    class Session:
        def get_inputs(self):
            return [NS(name="feats", type="tensor(float)", shape=state.input_shape)]

        def get_outputs(self):
            return [NS(name="embs", type="tensor(float)", shape=state.output_shape)]

        def run(self, names, feed):
            assert names == ["embs"] and feed["feats"].shape[-1] == 80
            if isinstance(state.vector, Exception):
                raise state.vector
            return [state.vector]

    ort = NS(
        SessionOptions=lambda: NS(), InferenceSession=lambda *a, **k: Session(), __version__="mock"
    )
    monkeypatch.setattr(
        "meeting_audio.adapters.diarization.wespeaker_lm.importlib.import_module",
        lambda name: ort if name == "onnxruntime" else NS(),
    )
    return p, hashlib.sha256(p.read_bytes()).hexdigest(), state


def test_explicit_lm_loader_identity_normalization_and_configuration_binding(fake_lm):
    p, digest, state = fake_lm
    e = WeSpeakerLMExtractor(p, expected_sha256=digest)
    e.features = lambda x, sr: np.zeros((100, 80), np.float32)
    result = e.extract(AudioSlice(np.full(32000, 0.1, np.float32), 16000, 0, 2000))
    assert result.dimension == 256 and result.vector.dtype == np.float32
    assert np.linalg.norm(result.vector) == pytest.approx(1) and e.inference_calls == 1
    assert e.last_diagnostic.executed_backend == "wespeaker_lm_onnx_cpu"
    old = e.model_identity
    e.min_speech_ms = 1200
    assert old != e.model_identity
    assert e.runtime_version == "mock"


@pytest.mark.parametrize("kind", ["missing", "hash", "contract_input", "contract_output"])
def test_load_failures_never_fall_back(fake_lm, kind):
    p, digest, state = fake_lm
    if kind == "missing":
        p = p.with_name("missing")
    if kind == "hash":
        digest = "0" * 64
    if kind == "contract_input":
        state.input_shape = ["B", 80]
    if kind == "contract_output":
        state.output_shape = ["B", 128]
    with pytest.raises((FileNotFoundError, ValueError, LMInitializationError)):
        WeSpeakerLMExtractor(p, expected_sha256=digest)


@pytest.mark.parametrize("kind", ["shape", "nan", "zero", "failure"])
def test_output_and_compute_failures_record_error(fake_lm, kind):
    p, digest, state = fake_lm
    e = WeSpeakerLMExtractor(p, expected_sha256=digest)
    e.features = lambda x, sr: np.zeros((100, 80), np.float32)
    state.vector = {
        "shape": np.ones((256,)),
        "nan": np.full((1, 256), np.nan),
        "zero": np.zeros((1, 256)),
        "failure": RuntimeError("mock failure"),
    }[kind]
    with pytest.raises((ValueError, RuntimeError)):
        e.extract(AudioSlice(np.full(32000, 0.1, np.float32), 16000, 0, 2000))
    assert e.last_diagnostic.status == "error" and e.inference_calls == 1


@pytest.mark.parametrize("samples", [np.zeros(32000, np.float32), np.full(1120, 0.1, np.float32)])
def test_zero_and_70ms_do_not_invoke_model(fake_lm, samples):
    p, digest, _ = fake_lm
    e = WeSpeakerLMExtractor(p, expected_sha256=digest)
    assert e.extract(AudioSlice(samples, 16000, 0, round(len(samples) / 16))) is None
    assert e.inference_calls == 0


def test_invalid_waveform_and_rate(fake_lm):
    p, digest, _ = fake_lm
    e = WeSpeakerLMExtractor(p, expected_sha256=digest)
    with pytest.raises(ValueError):
        e.extract(AudioSlice(np.full(16000, np.nan, np.float32), 16000, 0, 1000))
    with pytest.raises(ValueError):
        e.features(np.ones(16000, np.float32), 8000)
    assert e.inference_calls == 0


def test_two_disjoint_supports_then_a_b_a_without_fragmentation():
    r = registry()
    ids = [
        observe(r, i, v).speaker_id for i, v in enumerate([(1, 0), (1, 0), (0, 1), (0, 1), (1, 0)])
    ]
    assert ids == [None, "lm-speaker-01", None, "lm-speaker-02", "lm-speaker-01"]
    assert r._confirmed == 2


def test_overlaps_duplicates_and_conflicts_do_not_confirm_or_update():
    r = registry()
    a = embedding()
    kw = {"model_identity": r.model_identity}
    assert r.observe(a, 0, 2000, **kw).speaker_id is None
    assert r.observe(a, 0, 2000, **kw).speaker_id is None and r.clusters[0].count == 1
    assert r.observe(a, 250, 2250, **kw).speaker_id is None and r.clusters[0].count == 1
    assert r.observe(a, 2250, 4250, **kw).speaker_id is not None
    count = r.clusters[0].count
    r.observe(a, 2500, 4500, **kw)
    assert r.clusters[0].count == count
    with pytest.raises(ValueError):
        r.observe(embedding((0, 1)), 2500, 4500, **kw)


def test_ambiguous_mixed_embedding_does_not_pollute_confirmed_speakers():
    r = registry()
    for i, v in enumerate([(1, 0), (1, 0), (0, 1), (0, 1)]):
        observe(r, i, v)
    before = [c.centroid.copy() for c in r.clusters]
    assert observe(r, 4, (1, 1)).speaker_id is None
    for a, b in zip(before, r.clusters):
        np.testing.assert_array_equal(a, b.centroid)


def test_low_energy_cannot_seed_but_can_match_existing_identity_without_update():
    r = registry()
    assert observe(r, 0, quality=0.55).speaker_id is None and not r.clusters
    observe(r, 1)
    observe(r, 2)
    before = r.clusters[0].centroid.copy()
    count = r.clusters[0].count
    assert observe(r, 3, quality=0.55).speaker_id == "lm-speaker-01"
    assert r.clusters[0].count == count
    np.testing.assert_array_equal(before, r.clusters[0].centroid)


def test_zero_confidence_and_short_evidence_cannot_seed():
    r = registry()
    observe(r, 0, quality=0)
    observe(r, 1, duration=70)
    assert not r.clusters


def test_anchor_limits_ema_drift_even_when_current_centroid_matches():
    r = registry()
    observe(r, 0)
    observe(r, 1)
    for i in range(2, 14):
        observe(r, i, (0.5, np.sqrt(0.75)))
    old = r.clusters[0].centroid.copy()
    count = r.clusters[0].count
    observe(r, 14, (np.cos(np.deg2rad(80)), np.sin(np.deg2rad(80))))
    assert r.clusters[0].count == count
    np.testing.assert_array_equal(old, r.clusters[0].centroid)


def test_checkpoint_dimension_reset_and_pending_expiration():
    r = registry()
    observe(r, 0)
    with pytest.raises(ValueError):
        r.observe(embedding(), 2000, 4000, model_identity="other-checkpoint")
    with pytest.raises(ValueError):
        r.observe(embedding((1, 0, 0)), 2000, 4000, model_identity=r.model_identity)
    observe(r, 10)
    assert len(r.clusters) == 1 and r.clusters[0].count == 1
    r.reset()
    assert not r.clusters and r._confirmed == 0
    assert observe(r, 0).speaker_id is None


def test_registry_growth_is_bounded():
    r = registry(max_speakers=2)
    observe(r, 0, (1, 0))
    observe(r, 1, (-1, 0))
    observe(r, 2, (0, 1))
    assert len(r.clusters) == 2 and r._confirmed == 0


class FixtureExtractor:
    model_identity = "controlled-fixture-not-neural"
    dimension = 2

    def __init__(self):
        self.calls = 0

    def extract(self, audio):
        self.calls += 1
        return embedding(duration=audio.duration_ms) if audio.duration_ms >= 1000 else None


def test_registry_model_policy_binding_is_not_mutable():
    r = registry()
    for field, value in [
        ("model_identity", "other"),
        ("dimension", 3),
        ("policy", CandidateSpeakerPolicy()),
    ]:
        with pytest.raises(AttributeError):
            setattr(r, field, value)


@pytest.mark.asyncio
async def test_changing_window_configuration_requires_new_session():
    d = LMCandidateDiarizer(FixtureExtractor(), policy=CandidateSpeakerPolicy())
    d.window_ms = 4000
    with pytest.raises(ValueError, match="window/policy"):
        await d.diarize_turns(AudioSlice(np.ones(64000, np.float32), 16000, 0, 4000))


@pytest.mark.asyncio
async def test_candidate_port_retry_switch_short_source_and_session_isolation():
    e = FixtureExtractor()
    d = LMCandidateDiarizer(e, policy=CandidateSpeakerPolicy())
    audio = AudioSlice(np.ones(80000, np.float32) * 0.1, 16000, 0, 5000)
    first = await d.diarize_turns(audio)
    calls = e.calls
    assert await d.diarize_turns(audio) == first and e.calls == calls
    assert first[0].start_ms == 0 and first[-1].end_ms == 5000
    assert any(t.speaker_id is not None for t in first)
    other = LMCandidateDiarizer(FixtureExtractor(), policy=CandidateSpeakerPolicy())
    assert not other.registry.clusters
    d.reset_session()
    short = await d.diarize_turns(
        AudioSlice(np.ones(1120, np.float32) * 0.1, 16000, 153090, 153160)
    )
    assert len(short) == 1 and short[0].speaker_id is None and short[0].duration_ms == 70
    e.model_identity = "different-checkpoint"
    with pytest.raises(ValueError):
        await d.diarize_turns(audio)
    with pytest.raises(ValueError):
        d.reset_session()


@pytest.mark.asyncio
async def test_candidate_in_authentic_f1_path_preserves_untimed_text_and_n3():
    from meeting_contracts.models.transcript import TranscriptSegment
    from packages.audio.tests.integration.test_f1_five_sp import native_path, speech

    pipeline, output = native_path()
    candidate = LMCandidateDiarizer(FixtureExtractor(), policy=CandidateSpeakerPolicy())
    pipeline.binding.bridge.diarizer = candidate
    audio = speech()
    await pipeline.feed(audio, first_sample_index=0)
    await pipeline.close()
    final = [TranscriptSegment.model_validate(p) for p in output if p["is_final"]]
    assert final and all(
        p.text == "Xin chào, đây là toàn bộ câu." and p.speaker_id is None for p in final
    )
    assert pipeline.source.cursor == len(audio)
    assert pipeline.binding.bridge.router.fsm._stability_threshold == 3
