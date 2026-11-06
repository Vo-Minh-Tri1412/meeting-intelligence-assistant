"""Focused F2 numerical/backend/evidence tests; no neural model inference."""

from dataclasses import replace

import numpy as np
import pytest

from meeting_audio.adapters.diarization.embedding_extractors import (
    PretrainedSpeakerEmbeddingExtractor,
)
from meeting_audio.adapters.diarization.pyannote_adapter import PyannoteDiarizer
from meeting_audio.application._observation_reliability import ResultTranscriptRouter
from meeting_audio.application.reconciliation_fsm import ReconciliationFSM
from meeting_audio.application.speaker_registry import OnlineSpeakerRegistry
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.speaker_turn import SpeakerEmbedding
from packages.audio.tests.unit.test_phase4_speaker_policy import item


def clip(samples=None, start=10000):
    if samples is None:
        t = np.arange(16000)/16000
        samples = (.2*np.sin(2*np.pi*180*t)).astype(np.float32)
    return AudioSlice(samples, 16000, start, start+len(samples)//16)


def test_invalid_audio_is_not_reported_as_silence():
    extractor = PretrainedSpeakerEmbeddingExtractor()
    with pytest.raises(ValueError, match='finite'):
        extractor.extract(clip(np.full(16000, np.nan, np.float32)))


def test_zero_confidence_cannot_enroll_or_update_a_speaker():
    registry = OnlineSpeakerRegistry()
    no_evidence = SpeakerEmbedding(np.array([1., 0.]), 500, 0)
    assert registry.assign(no_evidence).speaker_id is None
    assert registry.num_speakers == 0
    registry.assign(SpeakerEmbedding(np.array([1., 0.]), 500, 1))
    before = registry.get_clusters()[0]
    uncertain = SpeakerEmbedding(np.array([.9, .1]), 500, 0)
    assert registry.assign(uncertain).speaker_id is None
    after = registry.get_clusters()[0]
    assert after.observation_count == before.observation_count
    assert after.total_speech_ms == before.total_speech_ms
    np.testing.assert_array_equal(after.centroid, before.centroid)


def test_model_name_does_not_imply_neural_execution_and_diagnostics_are_snapshots():
    extractor = PretrainedSpeakerEmbeddingExtractor(model_name='a-model-name-is-not-a-loader')
    before = extractor.last_diagnostic
    assert before.status == 'not_run' and before.executed_backend is None
    result = extractor.extract(clip())
    assert result.dimension == 24
    now = extractor.last_diagnostic
    assert now.selected_backend == now.executed_backend == 'spectral_fallback'
    assert now.status == 'embedding' and now.dimension == 24
    assert before.status == 'not_run'
    with pytest.raises(AttributeError):
        now.status = 'neural'


@pytest.mark.parametrize('samples,status', [
    (np.zeros(16000, np.float32), 'no_active_speech'),
    (np.full(16000, .001, np.float32), 'no_active_speech'),
    (np.full(1600, .2, np.float32), 'insufficient_speech'),
])
def test_short_quiet_and_zero_do_not_call_a_backend(samples, status):
    def forbidden(*args):
        pytest.fail('insufficient audio reached injected backend')

    extractor = PretrainedSpeakerEmbeddingExtractor(embed_fn=forbidden)
    assert extractor.extract(clip(samples)) is None
    assert extractor.last_diagnostic.status == status
    assert extractor.last_diagnostic.executed_backend is None


@pytest.mark.parametrize('vector', [np.array([np.nan, 1]), np.zeros(2), np.ones((2, 2))])
def test_invalid_callable_embeddings_are_errors_not_spectral_fallback(vector):
    extractor = PretrainedSpeakerEmbeddingExtractor(embed_fn=lambda x, sr: vector)
    with pytest.raises(ValueError):
        extractor.extract(clip())
    assert extractor.last_diagnostic.status == 'error'
    assert extractor.last_diagnostic.executed_backend == 'injected_callable'


def test_callable_failure_is_propagated_and_next_call_resets_error_diagnostic():
    calls = []

    def backend(samples, sr):
        calls.append(sr)
        if len(calls) == 1:
            raise RuntimeError('fixture failure')
        return np.array([0., 3., 4.])

    extractor = PretrainedSpeakerEmbeddingExtractor(embed_fn=backend)
    with pytest.raises(RuntimeError, match='fixture failure'):
        extractor.extract(clip())
    assert extractor.last_diagnostic.error_type == 'RuntimeError'
    embedding = extractor.extract(clip())
    np.testing.assert_allclose(embedding.vector, [0, .6, .8])
    assert extractor.last_diagnostic.status == 'embedding'
    assert extractor.last_diagnostic.error_type is None
    assert extractor.last_diagnostic.selected_backend == 'injected_callable'  # Not neural proof.


@pytest.mark.parametrize('samples', [np.ones((160, 2)), np.array([np.inf]), np.array(['bad'])])
def test_invalid_audio_has_explicit_diagnostic(samples):
    extractor = PretrainedSpeakerEmbeddingExtractor()
    with pytest.raises(ValueError):
        extractor.extract(clip(samples))
    assert extractor.last_diagnostic.status == 'error'
    assert extractor.last_diagnostic.executed_backend is None


def test_custom_fallback_returning_none_is_observable_not_neural():
    class Unavailable:
        def extract(self, audio):
            return None

    extractor = PretrainedSpeakerEmbeddingExtractor(fallback_extractor=Unavailable())
    assert extractor.extract(clip()) is None
    assert extractor.last_diagnostic.selected_backend == 'custom_fallback'
    assert extractor.last_diagnostic.status == 'no_embedding'


@pytest.mark.asyncio
async def test_turn_time_origin_and_session_isolation_preserve_backend_observability():
    a = PyannoteDiarizer()
    b = PyannoteDiarizer()
    turns = await a.diarize_turns(clip())
    assert turns and turns[0].start_ms == 10000 and turns[-1].end_ms == 11000
    assert all(10000 <= t.start_ms <= t.end_ms <= 11000 for t in turns)
    assert b.registry.num_speakers == 0
    assert a.extractor.last_diagnostic.executed_backend == 'spectral_fallback'
    a.reset_session()
    assert a.registry.num_speakers == 0
    # Diagnostic describes the last extraction, not registry contents after reset.
    assert a.extractor.last_diagnostic.status == 'embedding'


def test_positive_evidence_returning_speakers_and_ambiguity_do_not_corrupt_centroids():
    registry = OnlineSpeakerRegistry()
    a = SpeakerEmbedding(np.array([1., 0.]), 500, 1)
    b = SpeakerEmbedding(np.array([0., 1.]), 500, 1)
    assert registry.assign(a).speaker_id == 'speaker-01'
    assert registry.assign(b).speaker_id == 'speaker-02'
    assert registry.assign(a).speaker_id == 'speaker-01'
    before = registry.get_clusters()
    assert registry.assign(SpeakerEmbedding(np.ones(2), 500, 1)).speaker_id is None
    for old, new in zip(before, registry.get_clusters()):
        np.testing.assert_array_equal(old.centroid, new.centroid)
        assert old.observation_count == new.observation_count


def test_default_three_support_gate_cannot_count_revisions_of_one_utterance():
    router = ResultTranscriptRouter(ReconciliationFSM('speaker-test'))
    original = item(0, final=False)
    first = router.accept(original)[0]
    assert first.speaker_id is None
    for revision in range(1, 4):
        router.accept(replace(original, identity=replace(original.identity, revision=revision)))
    count = len(router.pending_output)
    assert router.accept(replace(original, identity=replace(original.identity, revision=3))) == ()
    assert len(router.pending_output) == count
    content = router.fsm._reliable_state.contents[(0, 0)]
    assert len(content.evidence) == 1 and router.fsm._stability_threshold == 3
    router.flush()
    final = router.pending_output[-1]
    assert final.segment_id == first.segment_id and final.revision > first.revision
    assert final.is_final and final.speaker_id is None
