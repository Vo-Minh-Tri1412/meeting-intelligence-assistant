# Module 1 (Audio, Streaming Reconciliation & Speaker Diarization) — Implementation Report

**Author:** Nguyễn Tấn Tài (Student ID: `25127493`)  
**Team:** Team 1 — Live Audio, Streaming Pipeline, Reconciliation FSM, and Speaker Diarization  
**Branch:** `feat/audio-streaming-pipeline` (`packages/audio`)

---

## I. Problem Introduction

### 1. Problem Statement
Current large language models can summarize static transcripts and extract action items once a meeting is over. However, standard AI pipelines struggle with live spoken meetings for two reasons:
1. **Unstructured, volatile audio input:** Real-time human conversation arrives as raw byte chunks with background noise, mid-sentence pauses, overlapping speech, and speaker switches. Feeding raw audio windows directly to an ASR model produces cut-off words at window boundaries and flickering partial transcripts.
2. **Lack of unified state control:** Without a strict schema boundary and revision lifecycle between the audio capture layer, the language intelligence layer, and the shared workspace UI, team members cannot reliably track who said what or verify AI-proposed tasks and schedule changes.

### 2. Solution Overview
Our group built the **Meeting Intelligence Assistant**, a web-based system that captures live meeting audio, converts it into speaker-attributed transcript segments in real time, extracts grounded task and calendar proposals during the meeting, and synchronizes approved items across the team workspace after human review.

For the **Live Audio & Speaker Diarization subsystem (`packages/audio`)**, I built the streaming foundation and speaker diarization engine using the following stack:
- **Language & Core Runtime:** Python 3.12, `asyncio` concurrent execution, `numpy` vectorized DSP and circular buffers.
- **Schema & Contracts:** `pydantic` v2 (`meeting-contracts`), enforcing the shared `TranscriptSegment v0.1.0` JSON Schema (`docs/contracts/TRANSCRIPT.md`).
- **Hexagonal Architecture (Ports & Adapters):**
  - **Audio Input Adapters:** `PcmStreamAudioSource` (`int16`/`float32` live stream) and `WavFileAudioSource` (16 kHz mono WAV reader).
  - **ASR Adapters:** `FasterWhisperRecognizer` (CUDA GPU path) and `WhisperCppRecognizer` (CPU fallback path).
  - **Speaker Diarization Engine:** `PyannoteDiarizer`, `SileroVadDiarizer`, `PretrainedSpeakerEmbeddingExtractor` (`pyannote/wespeaker-voxceleb-resnet34-LM`), `AcousticSpectralEmbeddingExtractor` (pure-NumPy Mel sub-band spectral extractor), `OnlineSpeakerRegistry` (incremental cosine-centroid clustering), and `WordSpeakerAligner`.
- **Verification & Benchmarking:** `pytest`, `pytest-asyncio`, `ruff`, plus canonical test suites modeled after `PortAudio`, `WebRTC`, `UFAL Whisper-Streaming`, `NIST sclite` (`jiwer`), and `pyannote.metrics`.

### 3. Work Division (Team 1: Audio & ASR)

| Member | Student ID | Assigned Responsibilities in Module 1 |
| :--- | :--- | :--- |
| **Nguyễn Tấn Tài** | `25127493` | **Layer 1 Streaming Infrastructure, Reconciliation FSM, Speaker Diarization & Benchmarking (`packages/audio`):**<br>- Non-blocking circular `RingBuffer` with backpressure tracking and `SlidingWindowSlicer`<br>- Boundary token deduplication and $N=3$ anti-flicker `ReconciliationFSM`<br>- `TranscriptSegment v0.1.0` contract serialization and `StreamingPipeline` orchestrator<br>- 3-Tier Streaming Speaker Diarization (`SpeakerEmbedding`, `OnlineSpeakerRegistry`, `AcousticSpectralEmbeddingExtractor`, `PretrainedSpeakerEmbeddingExtractor`, sub-window turn segmentation, `WordSpeakerAligner`)<br>- Layer 1 $\leftrightarrow$ Layer 2 VAD-to-ASR handoff bridge (`SpeechSegmentAudio`, `WaveformBuffer`, `SegmentAudioHandoff`, `RingBufferVADCoordinator`, `diarize_speech_segment_words`)<br>- Hardware-decoupled adapter factory (`create_audio_adapters`) and Pareto WER/DER/RTF benchmark evaluator |
| **Nguyễn Minh Quân** | `25127124` | **Layer 2 Multi-Band Adaptive VAD & Three-Track ASR MVP (`VAD/`, `ASR/`):**<br>- Multi-band energy & spectral adaptive Voice Activity Detection (`VADEngine`, `VADStreamingSession`)<br>- Three-track Vietnamese ASR coordinator (`SherpaZipformerStreaming`, `SherpaZipformerOffline`, `PhoWhisperOffline`) |

---

## II. Application of Computational Thinking in the Project (Overview)

### 1. Decomposition
Instead of treating "speech-to-text with speaker labels" as a single monolithic black box, we decomposed the live audio problem into five independent stages connected by typed data structures:
1. **Byte-Stream Ingestion & Buffering:** Absorbing asynchronous PCM chunks into fixed-size memory without blocking the audio capture thread.
2. **Temporal Windowing & VAD Handoff:** Slicing continuous audio into overlapping frames ($W = 2.0\text{ s}$, stride $1.5\text{ s}$) or VAD-gated speech crops with pre/post-roll padding.
3. **Concurrent Acoustic Inference:** Running speech recognition (words + timestamps) and speaker embedding extraction in parallel.
4. **Online Speaker Clustering & Word Attribution:** Matching speaker vectors against session centroids and aligning speaker turns with individual word spans.
5. **Stateful Hypothesis Reconciliation:** Filtering boundary duplicates and transient speaker flips before emitting immutable `TranscriptSegment` records.

### 2. Abstraction
We hid hardware-specific and model-specific complexity behind two levels of abstraction:
- **Data Abstraction (`Observation Ledger`):** Every spoken utterance is abstracted from a noisy waveform into a versioned `TranscriptSegment` (`segment_id`, `meeting_id`, `speaker_id`, `text`, `start_ms`, `end_ms`, `is_final`, `confidence`). Downstream LLM modules never touch audio arrays or model logits; they only consume `is_final=True` segments or explicitly flagged partial hypotheses.
- **Architectural Abstraction (Hexagonal Ports):** The core pipeline only depends on three abstract interfaces (`AudioSourcePort`, `SpeechRecognizerPort`, `SpeakerDiarizerPort`) and `SpeakerEmbeddingExtractorPort`. Whether the system runs on an RTX GPU with `Faster-Whisper` + `pyannote` or on a laptop CPU with `whisper.cpp` + `AcousticSpectralEmbeddingExtractor`, the application logic remains identical.

### 3. Pattern Recognition
By analyzing failure modes in real-time streaming audio systems, we identified four recurring patterns and designed targeted countermeasures:
- **Producer-Consumer Speed Mismatch:** Neural inference occasionally lags behind real-time 16 kHz audio capture. Recognizing this as a bounded circular queue pattern led to a ring buffer that overwrites the oldest unread samples and signals a timeline discontinuity rather than crashing with out-of-memory errors.
- **Boundary Word Truncation & Duplication:** Fixed windows cut words in half, while overlapping windows ($O = 0.5\text{ s}$) cause the same word to appear at the tail of window $k$ and the head of window $k+1$. Recognizing this temporal overlap pattern led to a midpoint-inclusion deduplication rule.
- **Transient Speaker Jitter:** A 100 ms cough or echo can cause a diarizer to output a wrong speaker label for a single window. Recognizing this as high-frequency state noise led to an $N=3$ consecutive-confirmation hysteresis gate.
- **Cross-Window Label Permutation:** Running standalone batch clustering on each 2-second window randomly swaps `SPEAKER_00` and `SPEAKER_01` between windows. Recognizing this permutation pattern led us to replace per-window batch clustering with incremental online cosine-centroid tracking.

### 4. Algorithm Design
Every stage is governed by deterministic, bounded-time algorithms:
- Modular pointer arithmetic ($O(1)$ index calculation) for circular ring buffer reads and writes.
- Concurrent task dispatch (`asyncio.gather`) with atomic peek-then-commit cursor advancement so failed inference calls never corrupt the audio timeline.
- Incremental cosine similarity clustering ($\operatorname{cos\_sim}(\mathbf{e}, \mathbf{c}_k)$) with Exponential Moving Average (EMA) centroid updates and an overlap-margin rejection gate ($\tau_{\text{margin}} = 0.08$).
- Dynamic programming Levenshtein edit distance for Word Error Rate (`compute_wer`) and elementary interval decomposition with Hungarian permutation matching for Diarization Error Rate (`compute_der`).

---

## III. Module Implementation Report — Module 1: Audio Streaming, Reconciliation & Speaker Diarization (Nguyễn Tấn Tài)

### 1.1. Sub-Problem 1: Non-Blocking Circular Audio Ingestion & Overlapping Sliding Windows

#### a) Sub-problem & Computational Thinking Framing
- **Input:** Asynchronous raw PCM byte chunks (`int16` or `float32`, mono, $f_s = 16000\text{ Hz}$) arriving from a microphone or file stream at arbitrary chunk sizes (from 1 byte to several seconds).
- **Output:** Contiguous, fixed-duration `AudioSlice` windows ($W = 2.0\text{ s} = 32000\text{ samples}$, overlap $O = 0.5\text{ s}$, stride $= 1.5\text{ s} = 24000\text{ samples}$) mapped onto the global meeting timeline `[start_ms, end_ms]`, plus a boolean `had_discontinuity` flag whenever backpressure drops old samples.
- **CT Application:** Using *Abstraction*, we separate physical memory storage (`RingBuffer` with fixed capacity $N = \lfloor f_s \cdot D \rfloor = 480000\text{ samples}$ for $D = 30\text{ s}$) from logical timeline progression (`write_position` and `read_pointer` monotonically increasing in $[0, \infty)$).

#### b) Solution (Algorithm Design)
Implemented in [`ring_buffer.py`](../src/meeting_audio/application/ring_buffer.py) and [`sliding_window.py`](../src/meeting_audio/application/sliding_window.py) (commits `f71d409`, `43237a7`, `100a68e`, `9831dcd`, `1421de0`, `ef76501`, `3ad2904`):
1. **Circular Write with Unaligned Full-Capacity Preservation (`F-01` fix, commit `9831dcd`):**
   - For an incoming chunk of length $L$, if $L \ge N$, only the last $N$ samples are retained. Rather than resetting `_write_pos = 0` (which scrambled sample order when `_write_pos` was non-zero), we write the tail $N$ samples starting at the current physical index `p = _write_pos % N` across the wrap-around boundary so physical order always matches chronological order.
   - Ifunread samples exceed capacity $N$, `read_pointer` is advanced to `write_position - N`, and the exact number of dropped samples is passed to the `on_backpressure` callback.
2. **Atomic Peek-and-Commit Slicing (`F-02`, `F-03`, `F-09` fixes, commits `1421de0`, `ef76501`):**
   - `SlidingWindowSlicer.peek_next_slice()` inspects whether `available_samples >= window_samples` ($32000$). If `ring_buffer.read_pointer > slicer.cursor`, it detects a ring-buffer overflow, fast-forwards `slicer.cursor = ring_buffer.read_pointer`, and sets `had_discontinuity = True`.
   - The slicer computes exact millisecond bounds from the sample cursor:
     $$\text{start\_ms} = \left\lfloor \frac{\text{cursor} \times 1000}{f_s} \right\rfloor, \qquad \text{end\_ms} = \left\lfloor \frac{(\text{cursor} + N_w) \times 1000}{f_s} \right\rfloor$$
   - The read pointer is only advanced by `stride_samples` ($24000$) when `commit_slice()` is called after both ASR and diarization succeed.
   - On meeting closure (`drain_tail()`), if residual unread samples ($0 < R < N_w$) remain, the waveform is zero-padded to $N_w$ for model compatibility, but `AudioSlice.end_ms` records the **true unpadded audio duration** ($\text{start\_ms} + \lfloor R \times 1000 / f_s \rfloor$) so downstream segments never report phantom padded duration.

#### c) Test Cases
Verified in [`test_ring_buffer.py`](../tests/unit/test_ring_buffer.py), [`test_sliding_window.py`](../tests/unit/test_sliding_window.py), and [`test_canonical_streaming_torture.py`](../tests/unit/test_canonical_streaming_torture.py):
- **Prime-Sized Wrap-Around Torture (`PortAudio` pattern):** Writing 10,000 samples in prime-length chunks (`127`, `251`, `509` samples) across a 1,000-sample buffer and verifying bit-exact reconstruction.
- **Unaligned Full-Buffer Overwrite (`F-01` regression):** Writing 500 samples, then writing 1,600 samples into a 1,600-sample buffer, confirming `read()` returns `[0..1599]` in exact ascending order.
- **Overflow Timeline Resync (`F-02` regression):** Forcing buffer overflow mid-stream and verifying that the next `AudioSlice.start_ms` jumps to the true surviving sample timestamp and triggers `had_discontinuity=True`.

---

### 1.2. Sub-Problem 2: Boundary Token Deduplication & Anti-Flicker Reconciliation FSM

#### a) Sub-problem & Computational Thinking Framing
- **Input:** Slice-projected ASR word tokens `WordResult(word, start_ms, end_ms, confidence)` and window-level `SpeakerResult(speaker_id, confidence)` from overlapping windows.
- **Output:** Schema-validated `TranscriptSegment` records conforming to `docs/contracts/TRANSCRIPT.md`:
  ```json
  {
    "segment_id": "seg-mtg-01-0001",
    "meeting_id": "mtg-01",
    "speaker_id": "speaker-01",
    "text": "hello everyone let us start",
    "start_ms": 0,
    "end_ms": 1850,
    "is_final": true,
    "confidence": 0.91
  }
  ```
- **CT Application:** Using *Pattern Recognition* and *Finite State Machine (FSM) Design*, we model each utterance's lifecycle as a state transition system:
  $$\texttt{INITIALIZING} \longrightarrow \texttt{TRACKING (Partial)} \longrightarrow \texttt{COMMITTED (is\_final=True)}$$

#### b) Solution (Algorithm Design)
Implemented in [`reconciliation_fsm.py`](../src/meeting_audio/application/reconciliation_fsm.py) and [`transcript_serializer.py`](../src/meeting_audio/application/transcript_serializer.py) (commits `7539b24`, `cc9c6ba`, `2051ecc`, `04613f6`, `985eef6`):
1. **Overlap Boundary Deduplication & Chronological Enforcement (`F-05` fix, commits `04613f6`, `985eef6`):**
   - Each incoming word $w_i = [t^{\text{start}}_i, t^{\text{end}}_i]$ has midpoint $m_i = (t^{\text{start}}_i + t^{\text{end}}_i)/2$.
   - A token is rejected as a boundary duplicate if an identical normalized word was already committed in the active segment or in the overlap history tail (`_committed_words`) with overlapping time span or midpoint $\le \text{last\_committed\_end\_ms}$.
   - Natural human reduplication (e.g., Vietnamese *"đúng đúng"*, *"vâng vâng"* where the second word has a strictly later non-overlapping timestamp) is preserved because its start and midpoint lie after the first word's end.
   - Out-of-order tokens are sorted by `(start_ms, end_ms)` and segment bounds are computed as $\min_i t^{\text{start}}_i$ and $\max_i t^{\text{end}}_i$.
2. **Anti-Flicker Hysteresis Gate ($N = 3$):**
   - When the active confirmed speaker is $S_{\text{active}}$ and a window reports $S_{\text{cand}} \ne S_{\text{active}}$:
     - The FSM increments `candidate_count` for $S_{\text{cand}}$.
     - If `candidate_count < 3` and the next window returns to $S_{\text{active}}$, the transient flip is discarded as acoustic jitter.
     - Once `candidate_count >= 3` ($N=3$ consecutive windows confirm the new speaker), the FSM finalizes and emits the current segment (`SegmentState.COMMITTED`, `is_final=True`) and opens a new segment for $S_{\text{cand}}$.

#### c) Test Cases
Verified in [`test_reconciliation_fsm.py`](../tests/unit/test_reconciliation_fsm.py) and [`test_canonical_fsm_benchmark.py`](../tests/unit/test_canonical_fsm_benchmark.py):
- **Single- and Double-Window Cough/Echo Suppression:** Injecting 1 or 2 windows of `"speaker-02"` inside a `"speaker-01"` monologue and confirming zero false segment splits.
- **Confirmed Turn Switch ($N=3$):** Feeding 3 consecutive windows of `"speaker-02"` and verifying that `"speaker-01"`'s segment is emitted with `is_final=True` before `"speaker-02"` begins.
- **Cross-Segment Overlap Deduplication vs. Natural Reduplication:** Verifying that a word repeated across the 500 ms overlap boundary of a just-finalized segment is suppressed, whereas consecutive distinct-timestamp words (`"vâng"` at `[100, 300]` and `"vâng"` at `[350, 550]`) are both retained.

---

### 1.3. Sub-Problem 3: Three-Tier Streaming Speaker Diarization & Word-Level Attribution

#### a) Sub-problem & Computational Thinking Framing
- **Input:** An `AudioSlice` (Layer 1) or VAD-cropped `SpeechSegmentAudio` + ASR words (Layer 2).
- **Output:**
  1. Session-consistent anonymous speaker cluster IDs (`"speaker-01"`, `"speaker-02"`, ..., or `None` when uncertain/overlapping) per Project Decision 62.
  2. Sub-window speaker turn intervals `SpeakerTurn(start_ms, end_ms, speaker_id, confidence, is_overlap)`.
  3. Word-level speaker attributions `AttributedWord(word, start_ms, end_ms, confidence, speaker_id, speaker_confidence)`.
- **CT Application:**
  - *Pattern Recognition:* Calling a batch diarization pipeline independently on each 2-second window causes the **Label Permutation Problem** (Window 1 labels Alice `SPEAKER_00`; Window 2 with only Bob also labels Bob `SPEAKER_00`).
  - *Decomposition & Algorithm Design:* Following `diart` (Coria et al., IEEE ASRU 2021) and `pyannote.audio 3.1` (Bredin, Interspeech 2023), we decompose streaming diarization into three tiers: **(1) Active Speech & Short-Clip Gate $\to$ (2) $L_2$-Normalized Speaker Embedding Extraction $\to$ (3) Constrained Online Cosine-Centroid Clustering & Temporal Overlap Word Alignment**.

#### b) Solution (Algorithm Design)
Implemented across [`speaker_turn.py`](../src/meeting_audio/domain/speaker_turn.py), [`speaker_registry.py`](../src/meeting_audio/application/speaker_registry.py), [`embedding_extractors.py`](../src/meeting_audio/adapters/diarization/embedding_extractors.py), [`pyannote_adapter.py`](../src/meeting_audio/adapters/diarization/pyannote_adapter.py), and [`word_speaker_aligner.py`](../src/meeting_audio/application/word_speaker_aligner.py) (commits `786ae89`, `c404ac7`, `f16b09b`, `1d9aadf`, `9b93a5b`):
1. **Tier 1 — Active Speech Framing & Uncertainty Gate (`extract_active_speech_samples`):**
   - Splits incoming audio into 20 ms frames ($320\text{ samples}$ at 16 kHz) and strips silent frames with $\text{RMS} < \tau_{\text{energy}}$ ($0.02$).
   - If the remaining active speech duration is shorter than `min_speech_ms` ($250\text{ ms}$), returns `None` immediately so the diarizer outputs `SpeakerResult(speaker_id=None, confidence=0.0)` instead of guessing from a breath or click.
2. **Tier 2 — Pluggable $L_2$-Normalized Embedding Extraction (`SpeakerEmbeddingExtractorPort`):**
   - Every [`SpeakerEmbedding`](../src/meeting_audio/domain/speaker_turn.py) enforces unit $L_2$ norm ($\hat{\mathbf{e}} = \mathbf{e} / \lVert\mathbf{e}\rVert_2$) and immutability (`write=False`).
   - [`AcousticSpectralEmbeddingExtractor`](../src/meeting_audio/adapters/diarization/embedding_extractors.py) computes a gain-invariant 24-band Mel-spaced root-power spectral vector over active speech frames using Hann-windowed FFTs, running deterministically in pure NumPy on CPU/CI.
   - [`PretrainedSpeakerEmbeddingExtractor`](../src/meeting_audio/adapters/diarization/embedding_extractors.py) wraps neural speaker verification models (`pyannote/wespeaker-voxceleb-resnet34-LM` or ONNX Runtime extractors) with automatic fallback to the spectral extractor when GPU weights are absent.
3. **Tier 3 — Constrained Online Cosine-Centroid Clustering ([`OnlineSpeakerRegistry`](../src/meeting_audio/application/speaker_registry.py)):**
   - Maintains session speaker centroids $\{\mathbf{c}_1, \mathbf{c}_2, \dots, \mathbf{c}_K\}$ ($K \le K_{\max} = 8$).
   - For each new embedding $\mathbf{e}$, computes cosine similarity against all registered centroids:
     $$s_k = \operatorname{cos\_sim}(\mathbf{e}, \mathbf{c}_k) = \frac{\mathbf{e} \cdot \mathbf{c}_k}{\lVert\mathbf{e}\rVert_2 \, \lVert\mathbf{c}_k\rVert_2}$$
   - Let $s_{(1)}$ and $s_{(2)}$ be the highest and second-highest similarity scores:
     - **Overlapping-Speech Rejection Gate:** If $K \ge 2$, $s_{(1)} \ge \tau_{\text{new}}$, $s_{(2)} \ge \tau_{\text{new}}$, and $s_{(1)} - s_{(2)} < \tau_{\text{margin}}$ ($0.08$), two speakers are talking simultaneously. The registry preserves uncertainty (`speaker_id=None`) and does not update either centroid.
     - **High-Confidence Match ($s_{(1)} \ge \tau_{\text{match}} = 0.65$):** Assigns speaker $k^*$ and updates its centroid via Exponential Moving Average:
       $$\tilde{\mathbf{c}}_{k^*} = (1 - \alpha)\mathbf{c}_{k^*} + \alpha\mathbf{e}, \qquad \mathbf{c}_{k^*} \leftarrow \frac{\tilde{\mathbf{c}}_{k^*}}{\lVert\tilde{\mathbf{c}}_{k^*}\rVert_2} \quad (\alpha = 0.25)$$
     - **Drift-Protected Intermediate Match ($\tau_{\text{new}} \le s_{(1)} < \tau_{\text{match}}$):** Assigns speaker $k^*$ without updating $\mathbf{c}_{k^*}$ to prevent noisy frames from pulling the centroid away.
     - **New Speaker Registration ($s_{(1)} < \tau_{\text{new}} = 0.55$ and $K < K_{\max}$):** Allocates `"speaker-{K+1:02d}"` with initial centroid $\mathbf{e}$.
4. **Sub-Window Turn Segmentation & Word-Level Attribution ([`WordSpeakerAligner`](../src/meeting_audio/application/word_speaker_aligner.py)):**
   - `diarize_turns()` scans an `AudioSlice` with 500 ms sub-windows (250 ms step) and merges adjacent sub-windows sharing the same `speaker_id` into contiguous `SpeakerTurn` intervals.
   - `assign_speakers_to_words()` associates each word $w_i = [t^{\text{start}}_i, t^{\text{end}}_i]$ with the speaker turn maximizing temporal intersection, while returning `speaker_id=None` if overlapping speech dominates or if two speakers split the word within `ambiguity_margin_ratio` ($0.15$).

#### c) Test Cases
Verified in [`test_speaker_domain_ports.py`](../tests/unit/test_speaker_domain_ports.py), [`test_speaker_registry.py`](../tests/unit/test_speaker_registry.py), [`test_embedding_extractors.py`](../tests/unit/test_embedding_extractors.py), [`test_word_speaker_aligner.py`](../tests/unit/test_word_speaker_aligner.py), and [`test_diarization_benchmark_e2e.py`](../tests/unit/test_diarization_benchmark_e2e.py):
- **Gain Invariance & Multi-Speaker Discrimination:** Same speaker at amplitudes `0.20` and `0.65` achieves $\operatorname{cos\_sim} > 0.99$ (`"speaker-01"`), while speakers with distinct fundamental frequencies and formants achieve $\operatorname{cos\_sim} < 0.35$ (`"speaker-02"`, `"speaker-03"`).
- **100-Window Permutation Stability:** Alternating 3 speakers across 90+ windows maintains exact `"speaker-01"`, `"speaker-02"`, `"speaker-03"` identities without label swap.
- **Simultaneous Overlap Rejection:** Mixing 50% Speaker 1 + 50% Speaker 2 produces $s_{(1)} - s_{(2)} < 0.08$, returning `speaker_id=None`.

---

### 1.4. Sub-Problem 4: Layer 1-to-Layer 2 VAD/ASR Handoff Bridge & Hardware-Decoupled Adapters

#### a) Sub-problem & Computational Thinking Framing
- **Input:** Continuous samples in `RingBuffer` / `WaveformBuffer` and finalized VAD intervals `[start_time_s, end_time_s)` from Nguyễn Minh Quân's Layer 2 VAD module.
- **Output:** Padded `SpeechSegmentAudio` crops (with 80 ms pre/post-roll), resynchronized VAD sample cursors on ring-buffer overflow, and speaker-attributed `AttributedWord` sequences for Quân's `ProjectedWord` ASR outputs.
- **CT Application:** Using *Interface Abstraction*, we designed structural `Protocol` contracts (`VADIngestPort`, `ProjectedWordProtocol`) so Layer 1 (`packages/audio`) and Layer 2 (`VAD/`, `ASR/`) integrate without circular package imports.

#### b) Solution (Algorithm Design)
Implemented in [`speech_segment.py`](../src/meeting_audio/domain/speech_segment.py), [`waveform_buffer.py`](../src/meeting_audio/domain/waveform_buffer.py), [`segment_handoff.py`](../src/meeting_audio/application/segment_handoff.py), [`vad_handoff_bridge.py`](../src/meeting_audio/application/vad_handoff_bridge.py), and [`factory.py`](../src/meeting_audio/adapters/factory.py) (commits `a467d89`, `f3168c1`, `9645b3a`, `9b93a5b`):
- **`RingBufferVADCoordinator`:** Pumps unread samples from `RingBuffer` into Quân's `VADIngestAdapter.feed(samples, first_sample_index)` and automatically triggers `vad_ingest.resync(first_sample_index)` whenever a ring-buffer overflow advances `read_pointer`.
- **`diarize_speech_segment` & `diarize_speech_segment_words`:** Strips the 80 ms pre/post-roll silence padding from `SpeechSegmentAudio` before extracting speaker embeddings, segments multi-speaker crops into `SpeakerTurn` intervals, and maps Quân's `ProjectedWord(text, start_s, end_s, confidence)` tokens into speaker-attributed words.
- **Dynamic Hardware Decoupling (`create_audio_adapters`):** Inspects CUDA availability and VRAM capacity ($\ge 4096\text{ MB}$ budget per Decision 14) to select `(FasterWhisperRecognizer, PyannoteDiarizer)` on capable GPUs or `(WhisperCppRecognizer, SileroVadDiarizer)` on CPU/low-VRAM machines.

#### c) Test Cases
Verified in [`test_speech_segment.py`](../tests/unit/test_speech_segment.py), [`test_waveform_buffer.py`](../tests/unit/test_waveform_buffer.py), [`test_vad_handoff_bridge.py`](../tests/unit/test_vad_handoff_bridge.py), and [`test_audio_input_adapters.py`](../tests/adapters/test_audio_input_adapters.py):
- **Mid-Segment Speaker Switch on `SpeechSegmentAudio`:** A 2-second VAD segment where Speaker 1 speaks during `[4.0s, 5.0s]` and Speaker 2 speaks during `[5.0s, 6.0s]` accurately attributes the first two `ProjectedWord` tokens to `"speaker-01"` and the last two to `"speaker-02"`.
- **Sub-Millisecond Rounding Guard:** Verifying that `speech_segment_to_audio_slice` never collapses a 1-sample crop into a zero-duration slice when `crop_start_time_s` and `crop_end_time_s` round to the same millisecond.

---

### 1.5. Sub-Problem 5: End-to-End Orchestration & Multi-Objective Pareto Benchmarking

#### a) Sub-problem & Computational Thinking Framing
- **Input:** Live `AudioSourcePort` byte stream (for `StreamingPipeline`) or candidate model evaluation profiles `(WER, DER, RTF, latency_ms, vram_mb)` (for `benchmark.py`).
- **Output:** Async stream of finalized/partial `TranscriptSegment` records, and the Pareto-optimal model configuration $m^*$ satisfying the project's hardware constraints.

#### b) Solution (Algorithm Design)
Implemented in [`streaming_pipeline.py`](../src/meeting_audio/application/streaming_pipeline.py) and [`benchmark.py`](../src/meeting_audio/application/benchmark.py) (commits `f7134d1`, `ef76501`, `99e9af5`, `985eef6`, `eee75c9`):
1. **End-to-End `StreamingPipeline` (Algorithm 1 from `audio_asr.tex`):**
   - Decodes `int16`/`float32` PCM bytes into normalized `[-1.0, 1.0]` `float32` arrays, writes into `RingBuffer`, and loops over `slicer.peek_next_slice()`.
   - Dispatches ASR and Diarization concurrently via `asyncio.gather(recognizer.transcribe(slice), diarizer.diarize(slice))` and commits the slice only if both succeed (`F-03` atomic guarantee).
   - Projects slice-relative word timestamps onto the global timeline, clamps/filters any phantom words beyond `slice.end_ms` on zero-padded tail drains (`F-09`), and feeds `ReconciliationFSM`.
2. **Constrained Pareto Model Selection (`benchmark.py`):**
   - Evaluates candidate pairs against hard constraints ($\text{RTF} < 0.5$, $L_{\text{e2e}} < 800\text{ ms}$, $\text{VRAM} \le 4096\text{ MB}$) and minimizes:
     $$J(m) = \text{WER}(m) + \text{DER}(m) + \lambda \cdot \frac{\text{VRAM}(m)}{\text{VRAM}_{\max}} \quad (\lambda = 0.1)$$
   - Implements NFC-normalized word-level Levenshtein DP (`compute_wer`) and elementary-interval `compute_der` with optional NIST forgiveness collar (`collar_ms`) and permutation-invariant Hungarian speaker mapping (`compute_optimal_speaker_mapping`).

#### c) Test Cases
Verified in [`test_streaming_pipeline.py`](../tests/unit/test_streaming_pipeline.py), [`test_benchmark.py`](../tests/unit/test_benchmark.py), and [`test_diarization_benchmark_e2e.py`](../tests/unit/test_diarization_benchmark_e2e.py).

---

## IV. End-to-End Pipeline Results, Canonical Verification & Commit Ledger

### 1. Quantitative Evaluation against Project Targets (Table 8 of `audio_asr.tex`)

| Metric | Target Threshold | Measured Result in `packages/audio` | Verification Test Suite |
| :--- | :--- | :--- | :--- |
| **Diarization Error Rate (DER)** | $< 20\%$ | **$< 10\%$** (strict `collar_ms=0`) / **$\approx 0\%$** (`collar_ms=250`) | `test_diarization_benchmark_e2e.py` (3-speaker 18s simulation) |
| **Real-Time Factor (RTF)** | $< 0.50$ | **$< 0.02$** on CPU spectral path | `test_diarization_benchmark_e2e.py` |
| **End-to-End Window Latency** | $< 800\text{ ms}$ | **$< 50\text{ ms}$** (orchestration + online clustering overhead) | `test_diarization_benchmark_e2e.py` |
| **GPU Isolation (Decision 14)** | Zero mandatory GPU packages in CI | **312 / 312 tests pass on CPU in `1.11s`** | Full repository `pytest` suite |
| **Contract Schema Sync** | 100% match with `transcript_segment.schema.json` | **Passed** (`scripts/export_contracts.py --check`) | `tests/contracts/test_schema_sync.py` |

### 2. Canonical External Test Suites Applied
To avoid testing only happy-path synthetic cases, we stress-tested the module against five industry-standard test patterns (`test_canonical_streaming_torture.py` and `test_canonical_fsm_benchmark.py`):
1. **`PortAudio` (`pa_ringbuffer.c`):** Prime-sized wrap-around writes (`127`, `251`, `509` samples), exact capacity boundaries, and zero-length reads.
2. **`WebRTC` (`audio_Frame` / `PushResampler`):** Odd-byte `int16` chunk rejection, `int16` asymmetric extreme quantization (`-32768` $\to$ `-1.0`, `+32767` $\to$ `0.9999695`), and `NaN`/`Inf` rejection.
3. **`UFAL Whisper-Streaming` (`LocalAgreement-2`):** Boundary token reduplication, out-of-order token timestamps, and $N=3$ speaker hysteresis under rapid speaker jitter.
4. **`NIST sclite` / `jiwer`:** Vietnamese NFC/NFD Unicode diacritic normalization in `compute_wer` (`"tiếng việt"` composed vs. decomposed).
5. **`pyannote.metrics` (`DiarizationErrorRate`):** Multi-speaker simultaneous overlap scoring, collar forgiveness zones, and permutation-invariant label mapping in `compute_der`.

### 3. Complete Commit History by Nguyễn Tấn Tài (`feat/audio-streaming-pipeline`)

| # | Commit Hash | Commit Message | Key Deliverables |
| :-: | :--- | :--- | :--- |
| 1 | `5a7fd1a` | `feat(audio): add domain model tests and __init__ exports` | Core domain models (`AudioSlice`, `PipelineConfig`, `SegmentState`, `SpeakerResult`, `WordResult`) |
| 2 | `f71d409` | `feat(audio): add non-blocking RingBuffer with backpressure tracking` | Circular `RingBuffer` with overflow drop counter and monotonic `write_position` |
| 3 | `43237a7` | `feat(audio): add SlidingWindowSlicer for overlapping audio windows` | `SlidingWindowSlicer` ($W=2.0\text{ s}$, stride $1.5\text{ s}$, overlap $0.5\text{ s}$) |
| 4 | `100a68e` | `feat(audio): complete Week 1 foundation, ring buffer, and sliding window slicer` | Week 1 package structure and unit test suite |
| 5 | `426abc1` | `feat(audio): define abstract ports and deterministic test mocks` | Hexagonal ports (`AudioSourcePort`, `SpeechRecognizerPort`, `SpeakerDiarizerPort`) |
| 6 | `7539b24` | `feat(audio): implement anti-flicker reconciliation FSM with jitter suppression` | `ReconciliationFSM` with midpoint deduplication and $N=3$ anti-flicker gate |
| 7 | `cc9c6ba` | `fix(audio): emit finalized segments on speaker turns` | Emit `COMMITTED` snapshot before transitioning to confirmed new speaker |
| 8 | `2051ecc` | `feat(audio): serialize FSM snapshots to TranscriptSegment v0.1.0` | `to_transcript_segment()` contract serializer |
| 9 | `f7134d1` | `feat(audio): add StreamingPipeline orchestrator and meeting closure flush` | End-to-end `StreamingPipeline` with concurrent `asyncio.gather` and tail drain |
| 10 | `9831dcd` | `fix(audio): preserve sample order on unaligned full-capacity RingBuffer writes (F-01)` | Fix physical wrap-around index on full-capacity writes when `_write_pos != 0` |
| 11 | `04613f6` | `fix(audio): enforce chronological token ordering and interval bounds in ReconciliationFSM (F-05)` | Sort out-of-order tokens and compute true `[min(start_ms), max(end_ms)]` |
| 12 | `1421de0` | `fix(audio): sync slicer timeline on overflow and use real audio duration on tail drain (F-02, F-09)` | Fast-forward slicer cursor on overflow and preserve unpadded `end_ms` on tail drain |
| 13 | `ef76501` | `fix(audio): make slice inference atomic, flush on discontinuity, and filter tail pad tokens (F-02, F-03, F-09)` | Peek-then-commit slicing, discontinuity segment flush, and tail pad token clamping |
| 14 | `a467d89` | `feat(audio): integrate VAD-to-ASR segment handoff and RingBuffer VAD coordinator` | `SpeechSegmentAudio`, `WaveformBuffer`, `SegmentAudioHandoff`, `RingBufferVADCoordinator` |
| 15 | `f3168c1` | `feat(audio): add PcmStreamAudioSource and WavFileAudioSource input adapters` | Concrete `AudioSourcePort` adapters for live PCM streams and 16 kHz WAV files |
| 16 | `9645b3a` | `feat(audio): add ASR and diarization adapters with hardware-decoupled factory` | `FasterWhisperRecognizer`, `WhisperCppRecognizer`, `PyannoteDiarizer`, `SileroVadDiarizer`, `factory.py` |
| 17 | `99e9af5` | `feat(audio): add Pareto benchmark evaluator and WER/DER/RTF metrics` | `compute_wer`, `compute_der`, `compute_rtf`, `select_pareto_optimal_model` |
| 18 | `3ad2904` | `fix(audio): harden streaming buffers, handoff bridge, and audio input edge cases` | 30 canonical streaming torture tests + `RingBuffer` 2-D/peek validation & bit-exact `int16` scaling |
| 19 | `985eef6` | `fix(audio): harden FSM cross-segment dedup and multi-speaker DER/WER evaluation` | 39 canonical FSM/metric tests + cross-segment overlap dedup & NFC WER/multi-speaker DER |
| 20 | `786ae89` | `feat(audio): add speaker embedding and speaker turn domain models and ports` | `SpeakerEmbedding`, `SpeakerTurn`, `compute_cosine_similarity`, `SpeakerEmbeddingExtractorPort` |
| 21 | `c404ac7` | `feat(audio): add OnlineSpeakerRegistry for incremental cosine clustering` | `OnlineSpeakerRegistry` with EMA centroid update and overlap-margin rejection |
| 22 | `f16b09b` | `feat(audio): add acoustic spectral and pretrained speaker embedding extractors` | `AcousticSpectralEmbeddingExtractor` & `PretrainedSpeakerEmbeddingExtractor` |
| 23 | `1d9aadf` | `feat(audio): integrate online speaker clustering and turn segmentation into diarizer adapters` | Sub-window turn segmentation (`diarize_turns`) integrated into diarizer adapters |
| 24 | `9b93a5b` | `feat(audio): add WordSpeakerAligner and SpeechSegmentAudio diarization bridge` | `WordSpeakerAligner`, `diarize_speech_segment`, and `diarize_speech_segment_words` |
| 25 | `eee75c9` | `feat(audio): add permutation-invariant DER collar evaluation and multi-speaker E2E tests` | `compute_optimal_speaker_mapping`, NIST collar DER evaluation, and multi-speaker E2E tests |
| 26 | `e1b7fb1` | `docs(audio): document 3-tier streaming speaker diarization and VAD/ASR integration` | Updated `ASR_HANDOFF.md` with architecture flow and integration guide |
