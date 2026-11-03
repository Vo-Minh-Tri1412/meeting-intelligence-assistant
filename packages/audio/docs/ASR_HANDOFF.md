# VAD-to-ASR & Speaker Diarization Handoff

This integration layer defines the audio contract, buffer lifecycle, and online speaker diarization bridge between Layer 1 (`meeting_audio`) and Layer 2 (`VAD/` + `ASR/`).

## 1. End-to-End Flow

```text
input adapter (mono float32, 8/16 kHz)
    -> WaveformBuffer.append(chunk) / RingBufferVADCoordinator.pump_available()
    -> VAD finalizes [start_time_s, end_time_s)
    -> SegmentAudioHandoff.on_vad_finalized(interval)
    -> SpeechSegmentAudio
    -> Parallel / Sequential Dispatch:
         1) ASR Coordinator (Sherpa / PhoWhisper / Faster-Whisper) -> ProjectedWord[] / WordResult[]
         2) Speaker Diarizer (PyannoteDiarizer / SileroVadDiarizer)
              -> SpeakerEmbeddingExtractorPort -> OnlineSpeakerRegistry (Cosine Similarity)
              -> diarize_speech_segment() / diarize_speech_segment_words()
    -> AttributedWord[] / TranscriptSegment (with session-consistent speaker_id)
```

## 2. Audio Crop Contract (`SpeechSegmentAudio`)

- Waveform is one-dimensional mono `float32`, finite and within `[-1, 1]`.
- Supported sample rates are `8 kHz` and `16 kHz`.
- Speech interval timestamps (`speech_start_time_s`, `speech_end_time_s`) are absolute seconds from the original stream origin and stay separate from the padded audio crop (`crop_start_time_s`, `crop_end_time_s`).
- Default pre-roll and post-roll are `80 ms` each. Padding is clipped only at the true stream start or after `WaveformBuffer.finish()` marks the true end-of-stream.
- While streaming is still open, a crop that needs samples not received yet raises `AudioWindowNotReadyError`; it is never silently truncated at the current chunk boundary.
- `SpeechSegmentAudio.project_timestamp(t)` maps a crop-relative ASR timestamp to the source timeline as `crop_start_time_s + t`.
- `discard_before(time_s)` is an explicit lifecycle operation. Attempting to crop discarded samples raises `AudioDataUnavailableError`.

## 3. Speaker Diarization Integration (`diarize_speech_segment` & `diarize_speech_segment_words`)

The `meeting_audio` package provides a 3-tier streaming speaker diarization pipeline that eliminates cross-window label permutation via `OnlineSpeakerRegistry`:

1. **Embedding Extraction (`SpeakerEmbeddingExtractorPort`)**:
   - Filters active speech frames (`extract_active_speech_samples`) and rejects clips shorter than `min_speech_ms` (`250 ms` default).
   - Extracts unit $L_2$-normalized embeddings $\mathbf{e} \in \mathbb{R}^D$ via `PretrainedSpeakerEmbeddingExtractor` (`pyannote/wespeaker-voxceleb-resnet34-LM` / custom neural backend) or deterministic CPU fallback `AcousticSpectralEmbeddingExtractor`.
2. **Constrained Online Cosine-Centroid Clustering (`OnlineSpeakerRegistry`)**:
   - Matches embeddings against session speaker centroids using $\operatorname{cos\_sim}(\mathbf{e}, \mathbf{c}_k)$.
   - Emits anonymous session-consistent IDs (`"speaker-01"`, `"speaker-02"`, ..., per Project Decision 62).
   - Preserves uncertainty (`speaker_id = None`) when simultaneous/overlapping speakers fall within `overlap_margin` ($\tau_{\text{margin}} = 0.08$).
3. **Segment & Word Attribution for `VAD/` + `ASR/`**:
   - **Utterance-level attribution** (strips pre/post-roll silence automatically):
     ```python
     from meeting_audio import create_speaker_diarizer, diarize_speech_segment

     diarizer = create_speaker_diarizer()
     speaker_result = await diarize_speech_segment(segment_audio, diarizer)
     # speaker_result.speaker_id -> "speaker-01" | "speaker-02" | None
     ```
   - **Sub-segment turn segmentation & word-level attribution** (compatible with both Layer 1 `WordResult` and `ASR.reconciliation.ProjectedWord`):
     ```python
     from meeting_audio import diarize_speech_segment_words, group_words_by_speaker

     turns, attributed_words = await diarize_speech_segment_words(
         segment_audio,
         diarizer,
         projected_asr_result.words,
     )
     speaker_utterances = group_words_by_speaker(attributed_words)
     ```
