"""Opt-in bounded disk reader using existing MIA native coordinator, never GT."""
import argparse
import asyncio
import dataclasses
import hashlib
import json
import os
import sys
import time
from contextlib import nullcontext
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [
    str(ROOT / 'packages/audio/src'),
    str(ROOT / 'packages/contracts/src'),
    str(ROOT / 'apps/api/src'),
    str(ROOT),
]
from experiments.participant_tracks_phase3.exports import merge, save, write_transcript  # noqa: E402
from experiments.participant_tracks_phase3_1.bounded import split  # noqa: E402


def sha(p):
    with Path(p).open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def memory_guard():
    """Hard process commit cap, installed before native model imports. Windows pilot only."""
    if os.name != 'nt':
        raise RuntimeError('Native memory guard verified only on Windows; batch blocked')
    import ctypes
    from ctypes import wintypes as w

    class Basic(ctypes.Structure):
        _fields_ = [
            ('per_process', ctypes.c_longlong),
            ('per_job', ctypes.c_longlong),
            ('flags', w.DWORD),
            ('min_working', ctypes.c_size_t),
            ('max_working', ctypes.c_size_t),
            ('active', w.DWORD),
            ('affinity', ctypes.c_size_t),
            ('priority', w.DWORD),
            ('scheduling', w.DWORD),
        ]

    class IO(ctypes.Structure):
        _fields_ = [(x, ctypes.c_ulonglong) for x in ('r', 'w', 'o', 'rb', 'wb', 'ob')]

    class Extended(ctypes.Structure):
        _fields_ = [
            ('basic', Basic),
            ('io', IO),
            ('process_limit', ctypes.c_size_t),
            ('job_limit', ctypes.c_size_t),
            ('peak_process', ctypes.c_size_t),
            ('peak_job', ctypes.c_size_t),
        ]

    k = ctypes.WinDLL('kernel32', use_last_error=True)
    k.CreateJobObjectW.argtypes = [ctypes.c_void_p, w.LPCWSTR]
    k.CreateJobObjectW.restype = w.HANDLE
    k.GetCurrentProcess.restype = w.HANDLE
    for name, args in [
        ('SetInformationJobObject', [w.HANDLE, ctypes.c_int, ctypes.c_void_p, w.DWORD]),
        (
            'QueryInformationJobObject',
            [w.HANDLE, ctypes.c_int, ctypes.c_void_p, w.DWORD, ctypes.c_void_p],
        ),
        ('AssignProcessToJobObject', [w.HANDLE, w.HANDLE]),
    ]:
        getattr(k, name).argtypes = args
        getattr(k, name).restype = w.BOOL
    handle = k.CreateJobObjectW(None, None)
    info = Extended()
    info.basic.flags = 0x100
    info.process_limit = 3 * 1024**3
    if (
        not handle
        or not k.SetInformationJobObject(handle, 9, ctypes.byref(info), ctypes.sizeof(info))
        or not k.AssignProcessToJobObject(handle, k.GetCurrentProcess())
    ):
        raise RuntimeError('Cannot install native process memory cap')
    measured = Extended()
    if (
        not k.QueryInformationJobObject(handle, 9, ctypes.byref(measured), ctypes.sizeof(measured), None)
        or measured.process_limit != info.process_limit
    ):
        raise RuntimeError('Memory cap verification failed')

    def peak():
        if not k.QueryInformationJobObject(
            handle, 9, ctypes.byref(measured), ctypes.sizeof(measured), None
        ):
            raise RuntimeError('Memory measurement failed')
        return measured.peak_process

    return handle, peak


def guard(count, rate):
    if rate not in (8000, 16000) or not 0 < count <= 20 * rate:
        raise RuntimeError(
            'ASR_BATCH_BLOCKED: native S02 crop exceeds verified 20s cap; no automatic split/reset'
        )


async def transcribe(directory, manifest, track, native_file, source_directory=None):
    import numpy as np
    import soundfile as sf

    from meeting_api.live_audio_session import HEADER, LiveAudioSession
    from meeting_audio.application.wav_reader import wav_blocks
    from meeting_audio.asr.config import CanonicalASRConfig, create_canonical_coordinator
    from meeting_audio.settings import AudioSettings
    from meeting_contracts.models.transcript import TranscriptSegment

    source = directory / track['audio']['file']
    virtual = track['audio'].get('virtual', False)
    if not virtual and sha(source) != track['audio']['sha256']:
        raise ValueError('Original audio hash mismatch')
    if track['sample_rate'] > 48000:
        raise ValueError('ASR_BATCH_BLOCKED: capture rate >48k not supported by existing reader')
    # Source remains float32; this separately named PCM16 working copy is never exported as original.
    base_sample = track['audio'].get('source_start_sample', 0)
    working = directory / track['track_id'] / f'asr-working-{base_sample}-pcm16.wav'
    if virtual:
        from experiments.participant_tracks_phase3_1.batch_source import source_pcm16

        working_context = source_pcm16(source_directory, track)
    else:
        with (
            sf.SoundFile(source) as reader,
            sf.SoundFile(
                working,
                'w',
                samplerate=reader.samplerate,
                channels=reader.channels,
                subtype='PCM_16',
            ) as writer,
        ):
            while len(block := reader.read(4800, dtype='float32', always_2d=True)):
                writer.write(block)
        working_context = nullcontext(working)
    rows = []
    canonical = []
    fatal = []
    config = CanonicalASRConfig()

    def factory(**kw):
        coordinator = create_canonical_coordinator(config, **kw)
        original = coordinator.offline_service.process_segment

        def bounded(audio):
            try:
                children = []
                for window_index, child in split(audio):
                    guard(len(child.waveform), child.sample_rate)
                    raw, projected = original(child)
                    children.append(raw)
                    source_rate = track['sample_rate']
                    derived_rate = child.sample_rate
                    source_segment_id = (
                        str(raw.segment_id)
                        if len(audio.waveform) <= 20 * audio.sample_rate
                        else f'{audio.segment_id}:window-{window_index}'
                    )
                    if track['audio'].get('status') == 'INCOMPLETE':
                        source_segment_id = f'recovered-{base_sample}:{source_segment_id}'
                    start_sample = base_sample + round(
                        child.crop_start_sample * source_rate / derived_rate
                    )
                    end_sample = base_sample + min(
                        track['audio']['sample_count'],
                        round(child.crop_end_sample * source_rate / derived_rate),
                    )
                    row = {
                        'namespace': 'batch_s02',
                        'turn_id': track.get('turn_id'),
                        'meeting_id': manifest['meeting_id'],
                        'participant_id': track['participant_id'],
                        'track_id': track['track_id'],
                        'recording_epoch': track['recording_epoch'],
                        'source_segment_id': source_segment_id,
                        'segment_id': f"{track['track_id']}:{source_segment_id}",
                        'revision': 1,
                        'parent_vad_segment_id': int(audio.segment_id),
                        'window_index': window_index,
                        'parent_crop_start_sample': audio.crop_start_sample,
                        'parent_crop_end_sample': audio.crop_end_sample,
                        'derived_start_sample': child.crop_start_sample,
                        'derived_end_sample': child.crop_end_sample,
                        'partition_policy': 'DISJOINT_BALANCED_MAX20S_PARENT_MAX120S_NO_LEXICAL_DEDUP',
                        'source_start_sample': start_sample,
                        'source_end_sample': end_sample,
                        'source_provenance': 'VERIFIED_ORIGINAL_PCM_VAD_S02',
                        'source_sample_start': start_sample,
                        'source_sample_end': end_sample,
                        'status': 'FINAL',
                        'source_sample_rate': source_rate,
                        'start_s': base_sample / source_rate + child.crop_start_sample / derived_rate,
                        'end_s': base_sample / source_rate + child.crop_end_sample / derived_rate,
                        'timestamp_provenance': 'NATIVE_S02_INPUT_CROP_BOUNDS_NOT_WORD_TIMESTAMPS',
                        'text': raw.text,
                        'native_result': dataclasses.asdict(raw),
                        'speaker_id': None,
                        'speaker_attribution': 'UNVERIFIED_TRACK_OWNER_ONLY',
                        'audio_source': track['audio'],
                        'individual_transcript': f"{track['track_id']}/transcript.json",
                        'raw_s02_reference': {
                            'file': 'native_transcripts.jsonl',
                            'track_id': track['track_id'],
                            'source_segment_id': source_segment_id,
                        },
                        'native_input_sha256': hashlib.sha256(
                            child.waveform.astype('<f4').tobytes()
                        ).hexdigest(),
                        'native_input_samples': len(child.waveform),
                        'native_input_sample_rate': derived_rate,
                    }
                    native_file.write(json.dumps(row, ensure_ascii=False) + '\n')
                    native_file.flush()
                    os.fsync(native_file.fileno())
                    rows.append(row)
                if len(children) == 1:
                    return raw, projected
                combined = dataclasses.replace(
                    children[0],
                    segment_id=audio.segment_id,
                    text=' '.join(r.text for r in children),
                    words=None,
                )
                return combined, coordinator.offline_service.projector.project(combined, audio)
            except Exception as e:
                fatal.append(str(e))
                raise

        coordinator.offline_service.process_segment = bounded
        return coordinator

    async def sink(segment):
        canonical.append(TranscriptSegment.model_validate(segment).model_dump(mode='json'))

    start = {
        'stream_id': track['track_id'],
        'meeting_id': manifest['meeting_id'],
        'offset_sample': 0,
        'sequence_offset': 0,
    }
    session = LiveAudioSession(start, sink, factory=factory)
    cursor = sequence = 0
    try:
        await session.initialize()
        from experiments.participant_tracks_phase3_1.batch_source import open_working

        with working_context as working, open_working(working, track, virtual) as (reader, info):
            working_sha = sha(working)
            for offset, block in wav_blocks(reader, info, AudioSettings()):
                if offset != cursor:
                    raise RuntimeError('Source read gap')
                # Transport adapter is 16k; existing reader leaves 8k native, reject before feed.
                if info.sample_rate != 16000:
                    raise RuntimeError('ASR_BATCH_BLOCKED: existing live adapter requires16k derivative')
                for i in range(0, len(block), 1600):
                    part = np.asarray(block[i : i + 1600], dtype='<f4')
                    await session.feed(HEADER.pack(sequence, cursor, len(part)) + part.tobytes())
                    cursor += len(part)
                    sequence += 1
                    if fatal:
                        raise RuntimeError(fatal[-1])
        await session.close()
        if fatal:
            raise RuntimeError(fatal[-1])
        if not session.closed or session.pipeline.source.cursor != cursor:
            raise RuntimeError('Native source coverage incomplete')
        return {
            'status': 'COMPLETE',
            'segments': rows,
            'canonical_revision_history': canonical,
            'derived_samples_processed': cursor,
            'source_pcm16_working_copy_sha256': working_sha,
            'conversion': (
                'Original float32 preserved. Separate PCM16 quantization; existing mono averaging/'
                'phase-aligned reader resampling. No cross-track mixing.'
            ),
            'configuration': dataclasses.asdict(config),
        }
    except Exception as e:
        return {
            'status': 'BLOCKED' if 'BLOCKED' in str(e) else 'FAILED',
            'segments': rows,
            'canonical_revision_history': canonical,
            'error': str(e),
            'derived_samples_processed': cursor,
        }
    finally:
        if session.coordinator is not None:
            # After failure do not flush/replay uncertain input through another session.
            if not session.closed:

                def no_replay(*args, **kwargs):
                    raise RuntimeError('Failed session: native replay forbidden during cleanup')

                session.coordinator.offline_service.process_segment = no_replay
                await asyncio.to_thread(session.coordinator.close)
        if not virtual and sha(source) != track['audio']['sha256']:
            raise RuntimeError('Original source changed')


async def run(directory, source_directory=None):
    begun = time.perf_counter()
    manifest = json.loads((directory / 'input_manifest.json').read_text(encoding='utf-8'))
    if manifest.get('primaryCapture'):
        from experiments.participant_tracks_phase3_1.resumable_batch import run_primary

        return run_primary(directory, manifest, Path(__file__).resolve())
    if (directory / 'batch_result.json').exists():
        raise FileExistsError('Batch is immutable; no automatic rerun')
    tracks = []
    docs = []
    clocks = {}
    error = None

    def default_peak():
        return None

    peak = default_peak
    try:
        handle, peak = memory_guard()
    except Exception as e:
        error = str(e)
    with (directory / 'native_transcripts.jsonl').open('x', encoding='utf-8') as native_file:
        for t in manifest['tracks']:
            base = {
                'schema_version': 'mia-capture-3',
                'meeting_id': manifest['meeting_id'],
                'participant_id': t['participant_id'],
                'track_id': t['track_id'],
                'recording_epoch': t['recording_epoch'],
                'audio_source': t.get('audio'),
                'segments': [],
            }
            if not t.get('audio') and not error and t.get('recovery', {}).get('runs'):
                d = {**base, 'status': 'INCOMPLETE', 'recovery': t['recovery'], 'run_statuses': []}
                for run_item in t['recovery']['runs']:
                    try:
                        partial = await transcribe(
                            directory, manifest, {**t, 'audio': run_item}, native_file
                        )
                    except Exception as exc:
                        partial = {'status': 'FAILED', 'error': str(exc), 'segments': []}
                    d['segments'].extend(partial['segments'])
                    d['run_statuses'].append(
                        {
                            'start': run_item['source_start_sample'],
                            'status': partial['status'],
                            'error': partial.get('error'),
                        }
                    )
            elif not t.get('audio'):
                d = {
                    **base,
                    'status': 'NOT_AVAILABLE',
                    'error': 'Incomplete capture; no fabricated continuous audio or transcript',
                }
            elif error:
                d = {**base, 'status': 'BLOCKED', 'error': error}
            else:
                try:
                    d = {
                        **base,
                        **await transcribe(directory, manifest, t, native_file, source_directory),
                    }
                except Exception as e:
                    d = {**base, 'status': 'FAILED', 'error': str(e)}
            write_transcript(directory / t['track_id'], 'transcript', d)
            docs.append(d)
            clocks[t['track_id']] = manifest.get('sync_clocks', {}).get(t['track_id'], t['clock'])
            tracks.append(
                {
                    'track_id': t['track_id'],
                    'status': d['status'],
                    'transcript_file': f"{t['track_id']}/transcript.json",
                    'transcript_txt_file': f"{t['track_id']}/transcript.txt",
                    'error': d.get('error'),
                }
            )
    merged = merge(docs, clocks, manifest['meeting_id'])
    merged['individual_processing_issues'] = [
        {'track_id': t['track_id'], 'status': t['status']}
        for t in tracks
        if t['status'] != 'COMPLETE'
    ]
    if not merged['segments'] and not merged['unsynchronized_segments']:
        merged['status'] = 'BLOCKED_UNVALIDATED_SYNCHRONIZATION'
    write_transcript(directory, 'merged_transcript', merged)
    status = 'COMPLETE' if tracks and all(t['status'] == 'COMPLETE' for t in tracks) else 'ASR_BATCH_BLOCKED'
    result = {
        'meeting_id': manifest['meeting_id'],
        'status': status,
        'error': error,
        'tracks': tracks,
        'merge_status': merged['status'],
        'runtime_seconds': time.perf_counter() - begun,
        'peak_private_commit_bytes': peak(),
        's02_max_input_seconds': 20,
        'inference_concurrency': 1,
        'memory_cap_bytes': 3 * 1024**3,
        'real_microphone_validation': 'NOT_PERFORMED',
    }
    save(directory / 'batch_result.json', result)
    print(json.dumps(result, ensure_ascii=False))
    return 0 if status == 'COMPLETE' else 2


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--job-dir', type=Path, required=True)
    p.add_argument('--source-directory', type=Path)
    args = p.parse_args()
    raise SystemExit(asyncio.run(run(args.job_dir.resolve(), args.source_directory)))
