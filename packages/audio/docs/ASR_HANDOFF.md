# VAD-to-ASR audio handoff

This first integration layer defines the audio contract and buffer lifecycle. It does not
select or implement an ASR provider/model and does not resample audio.

## Flow

    input adapter (mono float32, 8/16 kHz)
        -> WaveformBuffer.append(chunk)
        -> VAD finalizes [start_time_s, end_time_s)
        -> SegmentAudioHandoff.on_vad_finalized(interval)
        -> SpeechSegmentAudio
        -> ASR adapter (future implementation)

## Contract

- Waveform is one-dimensional mono float32, finite and within [-1, 1].
- Supported sample rates are 8 kHz and 16 kHz. This layer does not convert between them.
- Speech interval timestamps are absolute seconds from the original stream origin and stay
  separate from the padded audio crop.
- Default pre-roll and post-roll are 80 ms each. Padding is clipped only at the true stream
  start or after WaveformBuffer.finish() marks the true end-of-stream.
- While streaming is still open, a crop that needs samples not received yet raises
  AudioWindowNotReadyError; it is never silently truncated at the current chunk boundary.
- SpeechSegmentAudio.project_timestamp(t) maps a crop-relative ASR timestamp to the source
  timeline as crop_start_time_s + t.
- discard_before(time_s) is an explicit lifecycle operation. The caller must keep enough history
  for the earliest in-flight VAD segment minus its pre-roll. Attempting to crop discarded samples
  raises AudioDataUnavailableError instead of producing incomplete audio.

## Intended orchestration

Append each normalized audio chunk to WaveformBuffer as it enters the VAD pipeline. When VAD
finalizes a segment, pass its absolute [start, end) interval to SegmentAudioHandoff. Dispatch the
returned SpeechSegmentAudio to a future ASR adapter. Only discard earlier waveform after VAD and
all queued ASR work no longer need it. A future bounded-retention policy should use an explicit
active-segment/consumer watermark rather than an arbitrary fixed duration.

## Scope boundaries

This phase provides sample retention and the adapter-neutral input object only. ASR inference,
8 kHz-to-16 kHz resampling, speaker diarization, batching, cancellation and retry policy remain
separate tasks.
