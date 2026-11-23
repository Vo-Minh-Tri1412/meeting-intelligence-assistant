"""One shared S01 recognizer, one source cursor, FIR history and VAD per active microphone."""
import base64
import hashlib
import json
import math
import os
import sys
import time

import numpy as np
from scipy.signal import firwin, resample_poly

from meeting_audio.asr.backends.sherpa_streaming import SherpaZipformerStreamingBackend
from meeting_audio.asr.config import CanonicalASRConfig
from meeting_audio.vad.noise_estimator import NoiseConfig
from meeting_audio.vad.pipeline.streaming_handoff import StreamingAudioHandoffBuffer


class SourceResampler:
    """Emit only outputs with full right filter support until EOF."""
    def __init__(self, rate):
        gcd = math.gcd(rate, 16000)
        self.up, self.down = 16000 // gcd, rate // gcd
        half = 10 * max(self.up, self.down)
        self.kernel = None if self.up == self.down else firwin(2*half+1, 1/max(self.up,self.down), window=("kaiser",5))
        self.halo = math.ceil(half/self.up) + self.down
        self.left = self.out = 0
        self.buffer = np.empty(0, dtype=np.float32)

    def push(self, audio, eof=False):
        if self.kernel is None:
            return audio
        self.buffer = np.concatenate((self.buffer, audio))
        end = self.left + len(self.buffer)
        safe = end if eof else max(0,end-self.halo)
        stop = (safe*self.up+self.down-1)//self.down
        if stop <= self.out:
            return np.empty(0,dtype=np.float32)
        offset = self.left*self.up//self.down
        out = resample_poly(self.buffer,self.up,self.down,window=self.kernel)[self.out-offset:stop-offset]
        self.out = stop
        left = max(0,(safe-self.halo)//self.down*self.down)
        self.buffer = self.buffer[left-self.left:].copy()
        self.left = left
        return np.clip(out,-1,1).astype(np.float32)


class Track:
    def __init__(self, backend, msg):
        self.backend = backend
        self.rate = msg['rate']
        self.resampler = SourceResampler(self.rate)
        self.vad = StreamingAudioHandoffBuffer(
            sample_rate=16000,
            noise_config=NoiseConfig(bootstrap_speech_after_silence=not msg.get('ambient_warmup', False)),
        )
        self.decoder = self.active = None
        self.revisions = {}
        self.provisional = {}
        self.last_text = None
        self.origin = msg['first']
        self.source_cursor = 0
        self.source_file = None

    def close_source(self):
        if self.source_file:
            self.source_file.close()
            self.source_file = None

    def row(self, key, left, right, text, status):
        self.revisions[key] = self.revisions.get(key,0)+1
        return dict(key=key,revision=self.revisions[key],source_sample_start=round(left*self.rate/16000),
                    source_sample_end=min(self.source_cursor,round(right*self.rate/16000)),text=text,status=status)

    def diagnostics(self, rows):
        session = self.vad._adapter._session
        sm = session._sm

        def source_frame(frame):
            return self.origin + round(frame * sm.hop_seconds * self.rate) if frame is not None else None

        return {
            'vad_state': sm.state.name,
            'vad_frames': sm.frame_index,
            'noise_ready': session._est._ready,
            'noise_floor': session._est._floor.tolist(),
            'noise_frozen_frames': session._est._frozen.tolist(),
            'candidate_start_source_sample': source_frame(sm._cand_start),
            'active_start_source_sample': source_frame(sm._active_start),
            'pending_start_source_sample': source_frame(sm._pending_seg[0]) if sm._pending_seg else None,
            'pending_end_source_sample': source_frame(sm._pending_seg[1]) if sm._pending_seg else None,
            'pending_post_roll_spans': self.vad.pending_span_count,
            'finalized_vad_crops': self.vad.emitted_segment_count,
            'source_cursor': self.origin + self.source_cursor,
            'run_origin_source_sample': self.origin,
            'resampled_cursor_16k': self.vad.next_sample_index,
            'decoder_cursor_16k': self.decoder.next_sample_index if self.decoder else None,
            'current_hypothesis_chars': len(self.last_text or ''),
            'nonempty_partial_rows': sum(
                row['status'] == 'PARTIAL' and row.get('disposition') != 'RETRACTED' and bool(row['text'].strip())
                for row in rows
            ),
            'nonempty_final_rows': sum(row['status'] == 'FINAL' and bool(row['text'].strip()) for row in rows),
            'empty_final_rows': sum(row['status'] == 'FINAL' and not row['text'].strip() for row in rows),
        }

    def process(self, msg):
        started = time.perf_counter()
        read_done = hash_done = started
        eof = msg['eof']
        if msg['first'] != self.origin + self.source_cursor:
            raise ValueError('Discontinuous source samples')
        if eof:
            raw = np.empty(0,dtype=np.float32)
        else:
            if 'inline' in msg:
                payload = base64.b64decode(msg['inline'], validate=True)
            else:
                if self.source_file is None or self.source_file.name != msg['file']:
                    self.close_source()
                    self.source_file = open(msg['file'], 'rb', buffering=0)
                if msg.get('standalone') and os.fstat(self.source_file.fileno()).st_size != msg['length']:
                    raise ValueError('Committed source length changed')
                self.source_file.seek(msg.get('offset', 0))
                payload = self.source_file.read(msg.get('length', -1))
            if 'length' in msg and len(payload) != msg['length']:
                raise ValueError('Truncated committed input')
            read_done = time.perf_counter()
            if hashlib.sha256(payload).hexdigest()!=msg['sha256']:
                raise ValueError('Committed input hash mismatch')
            hash_done = time.perf_counter()
            raw = np.frombuffer(payload,dtype='<f4').reshape(-1,msg['channels']).mean(axis=1)
        self.source_cursor += len(raw)
        audio = self.resampler.push(raw,eof)
        resample_done = time.perf_counter()
        crops = self.vad.feed(audio)
        if eof:
            crops += self.vad.flush()
        vad_done = time.perf_counter()
        rows = []
        for crop in crops:
            key = round(crop.segment.start_time_s*16000)
            # VAD may trim/merge provisional boundaries. Decode only its exact finalized crop.
            session = self.backend.create_session()
            try:
                session.accept_audio_chunk(crop.waveform)
                text = session.finalize().text
            finally:
                session.close()
            rows.append(self.row(key,crop.crop_start_sample,crop.crop_end_sample,text,'FINAL'))
            self.provisional.pop(key,None)
            for prior in list(self.provisional):
                if prior < round(crop.segment.end_time_s*16000):
                    left,right,last = self.provisional.pop(prior)
                    withdrawn=self.row(prior,left,right,last,'PARTIAL')
                    withdrawn.update(disposition='RETRACTED',superseded_by=key if prior>=key else None)
                    rows.append(withdrawn)
        final_done = time.perf_counter()
        sm = self.vad._adapter._session._sm
        start_frame = sm._active_start
        if sm._pending_seg and (start_frame is None or start_frame-sm._pending_seg[1]<=sm.min_silence_frames):
            start_frame=sm._pending_seg[0]
        active = None if eof or start_frame is None else round(start_frame*sm.hop_seconds*16000)
        if eof:
            for prior,(left,right,last) in self.provisional.items():
                rows.append({**self.row(prior,left,right,last,'PARTIAL'),'disposition':'RETRACTED'})
            self.provisional.clear()
        if active != self.active:
            if self.decoder:
                self.decoder.close()
            self.decoder = None
            self.active, self.last_text = active, None
        end = self.vad.next_sample_index
        if active is not None:
            left = max(0,active-1280)
            if self.decoder is None:
                self.decoder = self.backend.create_session(start_sample=left)
            start = self.decoder.next_sample_index
            if start<end:
                result = self.decoder.accept_audio_chunk(self.vad.get_audio_slice(start,end))
                if result.text and result.text!=self.last_text:
                    rows.append(self.row(active,left,end,result.text,'PARTIAL'))
                    self.last_text = result.text
                    self.provisional[active]=(left,end,result.text)
        processed = min(self.source_cursor,round(end*self.rate/16000))
        pending = [x for x in (sm._cand_start,sm._active_start) if x is not None]
        if sm._pending_seg:
            pending.append(sm._pending_seg[0])
        pending.extend(span.start_sample/(16000*sm.hop_seconds) for span in self.vad._pending_spans)
        frontier = min([end,*(round(f*sm.hop_seconds*16000) for f in pending)])
        finalized = processed if eof else max(0,round((frontier-3200)*self.rate/16000))
        # The journal owns history after publication; keep only current revision counters.
        self.revisions={k:v for k,v in self.revisions.items() if k in self.provisional or k==active}
        del self.vad._emitted_segments[:-1]
        if self.origin:
            for row in rows:
                row['key'] = f"gap-{self.origin}:{row['key']}"
                if row.get('superseded_by') is not None:
                    row['superseded_by'] = f"gap-{self.origin}:{row['superseded_by']}"
                row['source_sample_start'] += self.origin
                row['source_sample_end'] += self.origin
        result = dict(rows=rows, processed=self.origin+processed, finalized=self.origin+finalized)
        if msg.get('profile'):
            points = [started, read_done, hash_done, resample_done, vad_done, final_done, time.perf_counter()]
            result['timings_ms'] = dict(zip(('read', 'verify', 'downmix_resample', 'vad', 'final', 'partial'),
                                            [(b-a)*1000 for a, b in zip(points, points[1:])]))
            result['worker_cpu_ms'] = time.process_time() * 1000
            try:
                import psutil
                result['worker_rss'] = psutil.Process().memory_info().rss
            except ImportError:
                pass
        return result


def main():
    backend = None
    startup_error = None
    try:
        backend = SherpaZipformerStreamingBackend(CanonicalASRConfig().s01_config)
    except Exception as exc:
        startup_error = f"S01 runtime/model unavailable ({type(exc).__name__}): {str(exc)[:180]}"
    tracks = {}
    try:
        for line in sys.stdin:
            msg=json.loads(line)
            if startup_error is not None:
                print(json.dumps({'error': startup_error}, ensure_ascii=True), flush=True)
                continue
            try:
                if msg.get('warm'):
                    session=backend.create_session()
                    session.close()
                    print(json.dumps({'warmed': True, 'python_executable': sys.executable}),flush=True)
                    continue
                tid=msg['track_id']
                previous_rows=[]
                if msg.get('gap_before') and tid in tracks:
                    previous=tracks.pop(tid)
                    try:
                        end=previous.origin+previous.source_cursor
                        previous_rows=previous.process(dict(msg,eof=True,first=end))['rows']
                    finally:
                        previous.close_source()
                if tid not in tracks:
                    tracks[tid]=Track(backend,msg)
                response=tracks[tid].process(msg)
                response['rows']=previous_rows+response['rows']
                if msg.get('diagnostics'):
                    response['vad_diagnostics'] = tracks[tid].diagnostics(response['rows'])
                if msg['eof']:
                    tracks.pop(tid).close_source()
            except Exception as exc:
                failed=tracks.pop(msg.get('track_id'),None)
                if failed:
                    failed.close_source()
                if failed and failed.decoder:
                    failed.decoder.close()
                response={'error':type(exc).__name__ + ': ' + str(exc)[:180]}
            print(json.dumps(response,ensure_ascii=True),flush=True)
    finally:
        for track in tracks.values():
            track.close_source()
        if backend is not None:
            backend.close()


if __name__=='__main__':
    main()
