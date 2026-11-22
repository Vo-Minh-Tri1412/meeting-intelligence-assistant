"""Real S02 on a 42s finalized technical VAD contract; no VAD-boundary/model tuning."""
import dataclasses
import hashlib
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [
    str(ROOT),
    str(ROOT / 'packages/audio/src'),
    str(ROOT / 'packages/contracts/src'),
]
from experiments.participant_tracks_phase3.batch import guard, memory_guard  # noqa: E402
from experiments.participant_tracks_phase3_1.bounded import split  # noqa: E402

handle, peak = memory_guard()

import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402

from meeting_audio.asr.backends.sherpa_offline import SherpaZipformerOfflineBackend  # noqa: E402
from meeting_audio.asr.config import CanonicalASRConfig  # noqa: E402
from meeting_audio.asr.service import ASRTranscriptionService  # noqa: E402
from meeting_audio.vad.pipeline.asr_contracts import SpeechSegmentAudio  # noqa: E402
from meeting_audio.vad.pipeline.contracts import VADSegment  # noqa: E402

source = Path(
    'C:/file/mia-participant-tracks-poc/experiments/participant_tracks_phase1/evidence/run_20261118/track-1.wav'
)
wave, rate = sf.read(source, dtype='float32')
wave = np.tile(wave, 7)
assert rate == 16000 and len(wave) == 42 * rate
audio = SpeechSegmentAudio(17, VADSegment(0, 42), 0, len(wave), 0, 42, rate, wave)
rows = []
start = time.perf_counter()
config = CanonicalASRConfig()
with SherpaZipformerOfflineBackend(config.s02_config) as backend:
    service = ASRTranscriptionService(backend)
    for index, child in split(audio):
        guard(len(child.waveform), rate)
        raw, _ = service.process_segment(child)
        rows.append(
            {
                'window_index': index,
                'start_sample': child.crop_start_sample,
                'end_sample': child.crop_end_sample,
                'sample_count': len(child.waveform),
                'input_sha256': hashlib.sha256(
                    child.waveform.astype('<f4').tobytes()
                ).hexdigest(),
                'native_result': dataclasses.asdict(raw),
            }
        )
out = Path(__file__).parent / 'private_evidence'
out.mkdir(exist_ok=True)
(out / 'native_long_raw.json').write_text(
    json.dumps(rows, ensure_ascii=False, indent=2), encoding='utf-8'
)
report = {
    'evidence': 'TECHNICAL42S_FINALIZED_VAD_CONTRACT_FROM_REPEATED_PHASE1_AUDIO_NOT_REAL_MIC',
    'source_sha256': hashlib.sha256(source.read_bytes()).hexdigest(),
    'input_samples': len(wave),
    'native_calls': len(rows),
    'window_samples': [r['sample_count'] for r in rows],
    'source_coverage_samples': sum(r['sample_count'] for r in rows),
    'raw_output_saved_privately': True,
    'runtime_seconds': time.perf_counter() - start,
    'peak_private_commit_bytes': peak(),
    'configuration': dataclasses.asdict(config),
    'vad_detection_for_this_synthetic_contract': 'NOT_CLAIMED',
    'quality_improvement': 'NOT_CLAIMED',
}
(Path(__file__).parent / 'NATIVE_LONG_REPORT.json').write_text(
    json.dumps(report, indent=2), encoding='utf-8'
)
print(json.dumps(report))
