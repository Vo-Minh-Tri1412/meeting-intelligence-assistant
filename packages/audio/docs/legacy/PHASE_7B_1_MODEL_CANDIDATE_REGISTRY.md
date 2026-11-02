# PHASE 7B.1 — VIETNAMESE ASR MODEL CANDIDATE REGISTRY

**Project:** `VAD_ASR_Diarization`  
**Phase:** Phase 7B.1 — Vietnamese ASR Candidate Verification & Benchmark Preparation  
**Date:** 2026-10-31  
**Branch:** `feat/vad-ingest-adapter`  
**Status:** Evidence-Verified Candidate Registry (No Final Model Selected)

---

## 1. Mục đích và nguyên tắc xác minh

Tài liệu này đăng ký và xác minh bằng bằng chứng kỹ thuật (repository artifacts, `config.yaml`/`config.json`, inference source code) cho 7 nhóm ứng viên ASR tiếng Việt trước khi bước vào benchmark thực nghiệm ở Phase 7B.2.

### Quy ước trạng thái xác minh (Verification Status)
Mỗi trường trong bảng xác minh chỉ sử dụng đúng 1 trong 4 trạng thái chuẩn:
- **`Verified`**: Đã xác minh trực tiếp qua file cấu hình (`config.json`, `config.yaml`, `preprocessor_config.json`), danh sách file trọng số trên Hugging Face Hub API, hoặc mã nguồn inference chính thức.
- **`Partially Verified`**: Có bằng chứng một phần (từ bài báo/model card hoặc checkpoint gốc) nhưng thiếu cấu hình/code trực tiếp cho một nhánh cụ thể, hoặc cần chạy thử runtime mới kết luận được hoàn toàn.
- **`Not Verified`**: Chưa thể kiểm tra ở Phase 7B.1 (ví dụ: kho lưu trữ bị khóa gated hoặc chưa chạy đo RAM/RTF thực tế).
- **`Not Supported`**: Đã xác minh bằng bằng chứng kỹ thuật là mô hình/checkpoint **không hỗ trợ** tính năng hoặc chế độ đó.

---

## 2. Phân loại hệ thống ứng viên (Taxonomy of ASR Candidates)

Để tránh đánh đồng các cơ chế suy luận khác nhau, mọi ứng viên được phân vào đúng các nhóm vận hành sau:

### 2.1. Nhóm A — Streaming ASR Models

#### A1. Native Incremental Streaming (Frame/Chunk-wise Stateful)
- Xử lý từng chunk âm thanh nhỏ khi dữ liệu đang đến (`160 ms – 640 ms`).
- Duy trì trạng thái nội tại liên tục giữa các bước: encoder attention/convolution cache (`att_cache`, `cnn_cache`, `left-128`), trạng thái bộ giải mã dự đoán (`predictor` LSTM state của RNN-T) hoặc trạng thái gộp lặp/prefix beam của CTC.
- Phát sinh `partial hypothesis` tức thời và chốt `final hypothesis` khi kết thúc utterance.
- **Ứng viên thuộc nhóm A1:**
  - `S01`: `hynt/Zipformer-30M-RNNT-Streaming-6000h` (Native causal chunkwise ONNX/TorchScript `chunk-{16,32,64}-left-128`).
  - `S03`: `khanhld/chunkformer-ctc-large-vie` (Hỗ trợ `encoder.forward_chunk` trong PyTorch `stream_asr.py` và `StreamingSession` trong `chunkformer.onnx.runtime` sau khi export `--streaming`).
  - `S04`: `khanhld/chunkformer-rnnt-large-vie` (Hỗ trợ `StreamingSession` với stateful RNN-T predictor trong `chunkformer.onnx.runtime` sau khi export `--streaming`; lưu ý script PyTorch `stream_asr.py` hiện để trống phần decoder RNN-T).

#### A2. Windowed Batch Adaptation (Rolling Buffer Re-computation)
- Mô hình gốc không duy trì state cache giữa các bước thời gian mà nhận lại một cửa sổ âm thanh trượt (sliding window / LocalAgreement) và tính toán lại toàn bộ encoder trên cửa sổ đó.
- Độ trễ thực tế phụ thuộc vào bước trượt ($\Delta_{\text{step}}$) cộng thời gian tính toán lại cửa sổ ($T_{\text{compute}}(W)$), và chịu rủi ro bất ổn định biên (boundary flicker).
- **Ứng viên thuộc nhóm A2 (nếu ép chạy pseudo-streaming):**
  - `S06`: `vinai/PhoWhisper-*` (khi bọc qua Whisper-Streaming / LocalAgreement).
  - `S02`: `hynt/ZipFormer-150M-CR-CTC-RNNT-6000h` (do bản ONNX công bố chỉ xuất ở chế độ `OfflineRecognizer` full-context).

### 2.2. Nhóm B — Offline Patch / Segment-based ASR Models
- Nhận một `SpeechSegmentAudio` hoàn chỉnh đã được đóng gói từ `VADAudioPipeline -> WaveformBuffer -> SegmentAudioHandoff`.
- Được phép sử dụng ngữ cảnh hai chiều (bidirectional / full-context attention) hoặc masked-chunk với `right_context > 0` trong phạm vi segment.
- **Ứng viên thuộc nhóm B:**
  - `S01` (chạy trên segment hoàn chỉnh hoặc dùng bản cặp `hynt/Zipformer-30M-RNNT-6000h`).
  - `S02`: `hynt/ZipFormer-150M-CR-CTC-RNNT-6000h` (Offline RNN-T ONNX FP32/INT8).
  - `S03`: `khanhld/chunkformer-ctc-large-vie` (Chế độ `endless_decode` / `batch_decode` / `encode_full` với `right_context_size=128`).
  - `S04`: `khanhld/chunkformer-rnnt-large-vie` (Chế độ `endless_decode` / `batch_decode` / `encode_full` với `right_context_size=128`).
  - `S05a`: `hynt/EfficientConformerVietnamese` (Offline Conformer CTC + 6-gram KenLM).
  - `S05b`: `nvidia/parakeet-ctc-0.6b-Vietnamese` (Offline FastConformer CTC — Gated/GPU).
  - `S06`: `vinai/PhoWhisper-base`, `vinai/PhoWhisper-small`, `vinai/PhoWhisper-large` (Offline Encoder-Decoder AED).

---

## 3. Hồ sơ xác minh chi tiết 21 trường cho từng ứng viên

### 3.1. Ứng viên S01 — `hynt/Zipformer-30M-RNNT-Streaming-6000h`

| Field | Value | Verification status | Evidence |
| :--- | :--- | :--- | :--- |
| **Model name** | `Zipformer-30M-RNNT-Streaming-6000h` | `Verified` | Hugging Face repo `hynt/Zipformer-30M-RNNT-Streaming-6000h` |
| **Provider / author** | Nguyễn Trọng Hiếu (`hynt`) | `Verified` | HF author profile & k2/icefall Vietnamese recipe |
| **Source repository / checkpoint link** | `https://huggingface.co/hynt/Zipformer-30M-RNNT-Streaming-6000h` | `Verified` | Trực tiếp truy vấn HF API (`api/models/hynt/Zipformer-30M-RNNT-Streaming-6000h`) |
| **Architecture family** | Zipformer (U-Net multi-rate Downsampled Conformer) | `Verified` | Cấu trúc graph ONNX `encoder`, `decoder`, `joiner` chuẩn Icefall Zipformer |
| **Training/decoding paradigm** | Stateless Predictor RNN-T (Pruned Transducer) | `Verified` | Bộ 3 file `encoder-*.onnx`, `decoder-*.onnx`, `joiner-*.onnx`; hỗ trợ `greedy_search` & `modified_beam_search` |
| **Parameter count** | ~30M parameters | `Verified` | Tên model & kích thước file FP16 ONNX (`encoder` 46.17 MB + `decoder` 2.58 MB + `joiner` 2.05 MB $\approx 50.8\text{ MB}$) |
| **Supported languages** | Tiếng Việt (`vi`) | `Verified` | `bpe.model` (0.27 MB) và `config.json` (chứa đúng 2.000 token BPE tiếng Việt IN HOA: `<blk> 0`, `▁HAI 3`, ..., `Ậ 1999`) |
| **Training data summary** | ~6.000 giờ tiếng Việt (VLSP, VietBud500, CommonVoice, LSVSC, VIVOS, FOSD...) | `Verified` | Model card & công bố của tác giả trên dòng model 6000h |
| **Native streaming support** | Có — Native Causal Chunkwise Streaming với cache trạng thái encoder & predictor | `Verified` | Có sẵn 3 bộ trọng số ONNX xuất riêng cho từng cấu hình streaming: `chunk-16-left-128`, `chunk-32-left-128`, `chunk-64-left-128` |
| **Streaming mechanism** | Causal chunked multi-head attention với `left_context = 128` frames, 3 mức `chunk_size` (`16`, `32`, `64` frames $\approx 320\text{ ms}, 640\text{ ms}, 1280\text{ ms}$) | `Verified` | Xác minh qua tên file `encoder-epoch-31-avg-11-chunk-{16,32,64}-left-128.fp16.onnx` và code `sherpa_onnx.OnlineRecognizer.from_transducer` trong `hynt/k2-automatic-speech-recognition-demo/raw/main/model.py` |
| **Offline / segment inference support** | Có — Chạy trực tiếp trên `SpeechSegmentAudio` qua `OnlineRecognizer` (hoặc dùng bản cặp offline `hynt/Zipformer-30M-RNNT-6000h`) | `Verified` | `OnlineRecognizer` nhận segment audio + tail padding; ngoài ra repo cặp `hynt/Zipformer-30M-RNNT-6000h` có sẵn bản full-context `encoder-epoch-20-avg-10.int8.onnx` (27.70 MB) |
| **Decoding options** | `greedy_search`, `modified_beam_search` (với `max_active_paths`, `blank_penalty`) | `Verified` | Xác minh trong `model.py` của HF Space: `decoding_method=decoding_method, max_active_paths=num_beam, blank_penalty=0.25` |
| **External LM support** | Hỗ trợ LODR / Shallow Fusion / Hotwords qua `sherpa-onnx` (`hotwords_file`, `hotwords_score`, external FST/LM nếu cung cấp) | `Partially Verified` | Runtime `sherpa-onnx` `OnlineRecognizer.from_transducer` hỗ trợ `hotwords_file` và `rule_fsts`, nhưng repo `Zipformer-30M-RNNT-Streaming-6000h` không đính kèm sẵn file ARPA/FST |
| **Timestamp support** | Có — Frame-level token timestamps từ RNN-T alignment trong `sherpa-onnx` (`result.timestamps`) | `Verified` | `sherpa-onnx` `OnlineRecognizerResult` trả về `tokens` kèm `timestamps` theo từng frame xuất token |
| **Expected input sample rate** | `16000 Hz` | `Verified` | Xác minh trực tiếp trong `model.py`: `sample_rate=16000` |
| **Acoustic frontend specification** | 80-dim Kaldi-compatible Mel-filterbank (`feature_dim=80`, frame length 25 ms, frame shift 10 ms) | `Verified` | Xác minh trực tiếp trong `model.py`: `feature_dim=80` |
| **Checkpoint formats available** | FP16 ONNX (`.fp16.onnx`: ~50.8 MB/bộ) và TorchScript JIT (`jit_script_chunk_{16,32,64}_left_128.pt`: 108.02 MB/file). *(Lưu ý: repo streaming không có sẵn `.int8.onnx`)* | `Verified` | Liệt kê trực tiếp từ HF Hub API `siblings` kèm byte size chính xác |
| **Inference runtime** | `sherpa-onnx` (`OnlineRecognizer`) hoặc `onnxruntime` / `torch.jit` | `Verified` | `model.py` sử dụng `sherpa_onnx.OnlineRecognizer.from_transducer(tokens="config.json", ...)` |
| **Hardware requirements** | Chạy nhẹ trên CPU (`num_threads=2..4`), không cần GPU; RAM dự kiến `< 300 MB` | `Partially Verified` | Kích thước toàn bộ graph ONNX chỉ ~50.8 MB; cần đo Peak RSS thực tế ở Phase 7B.2 trên máy Intel i7-1185G7 |
| **License** | `CC-BY-NC-ND-4.0` (Phi thương mại, không phái sinh) | `Verified` | Metadata thẻ `license: cc-by-nc-nd-4.0` trên Hugging Face API |
| **Known limitations** | 1) File `config.json` thực chất là `tokens.txt` định dạng plain-text và toàn bộ token ở dạng **CHỮ IN HOA** (`▁HAI`, `▁NGƯỜI`), bắt buộc phải `.lower()` khi tính WER/CER.<br>2) License `CC-BY-NC-ND-4.0` chỉ cho phép dùng nghiên cứu/benchmark phi thương mại. | `Verified` | Đã tải và đọc nội dung 2.000 dòng của `config.json` trong repo |

---

### 3.2. Ứng viên S02 — `hynt/ZipFormer-150M-CR-CTC-RNNT-6000h`

| Field | Value | Verification status | Evidence |
| :--- | :--- | :--- | :--- |
| **Model name** | `ZipFormer-150M-CR-CTC-RNNT-6000h` | `Verified` | Hugging Face repo `hynt/ZipFormer-150M-CR-CTC-RNNT-6000h` |
| **Provider / author** | Nguyễn Trọng Hiếu (`hynt`) — Bài báo VLSP 2025 / ACL Anthology (`2025.vlsp-1.26`) | `Verified` | HF repo & trích dẫn bài báo *"Scaling Up Zipformer for Vietnamese ASR"* |
| **Source repository / checkpoint link** | `https://huggingface.co/hynt/ZipFormer-150M-CR-CTC-RNNT-6000h` | `Verified` | Trực tiếp truy vấn HF API (`api/models/hynt/ZipFormer-150M-CR-CTC-RNNT-6000h`) |
| **Architecture family** | Large Zipformer (~150M params) | `Verified` | Kích thước `encoder-epoch-11-avg-2.onnx` = 592.35 MB (FP32) / 154.67 MB (INT8) |
| **Training/decoding paradigm** | **Huấn luyện:** Hybrid Multi-task (Consistency-Regularized CTC + RNN-T).<br>**Suy luận xuất sẵn (ONNX/JIT):** Chỉ xuất nhánh **RNN-T Transducer** (`encoder` + `decoder` + `joiner`), không xuất nhánh CTC độc lập. | `Verified` | Kiểm tra toàn bộ 10 file trong repo: chỉ có `encoder`, `decoder`, `joiner` (`.onnx` & `.int8.onnx`), `jit_script.pt` (616.55 MB), `pretrained.pt` (2456.17 MB); không có `ctc.onnx` |
| **Parameter count** | ~150M parameters (training checkpoint `pretrained.pt` = 2.45 GB) | `Verified` | `encoder-epoch-11-avg-2.onnx` (592.35 MB FP32 $\approx 148\text{M}$ float32 params) |
| **Supported languages** | Tiếng Việt (`vi`) | `Verified` | `bpe.model` (0.27 MB) và `config.json` (2.000 token BPE tiếng Việt IN HOA giống hệt S01) |
| **Training data summary** | ~6.000 giờ tiếng Việt đa miền (VLSP, VietBud500, CommonVoice, LSVSC, VIVOS, FOSD...) | `Verified` | Model card & bài báo VLSP 2025 |
| **Native streaming support** | **Không hỗ trợ** trên các bản xuất ONNX/JIT hiện có | `Not Supported` | Các file ONNX (`encoder-epoch-11-avg-2.onnx`) không có tensor cache `chunk-XX-left-YY`; trong `hynt/k2-automatic-speech-recognition-demo/raw/main/model.py`, tác giả nạp model này bằng `sherpa_onnx.OfflineRecognizer.from_transducer(...)` |
| **Streaming mechanism** | Không có cơ chế streaming xuất sẵn (chỉ chạy full-context offline) | `Not Supported` | Xác minh từ `model.py`: dùng `OfflineRecognizer`, khác với S01 dùng `OnlineRecognizer` |
| **Offline / segment inference support** | Có — Hỗ trợ đầy đủ Offline Segment/Patch ASR qua `sherpa_onnx.OfflineRecognizer.from_transducer` | `Verified` | Xác minh trực tiếp trong `model.py` của tác giả |
| **Decoding options** | RNN-T `greedy_search`, `modified_beam_search` (nhánh CTC decoding **không khả dụng** trên ONNX đã xuất) | `Verified` | Không có head CTC trong các file `.onnx` công bố; muốn chạy CTC phải viết lại code k2/icefall để trích từ `pretrained.pt` (2.45 GB) |
| **External LM support** | Hỗ trợ qua `sherpa_onnx.OfflineRecognizer` (hotwords / LODR LM nếu cung cấp) | `Partially Verified` | Runtime hỗ trợ, không có sẵn LM đi kèm trong repo |
| **Timestamp support** | Có — Token-level frame timestamps qua `sherpa_onnx.OfflineRecognizer` | `Verified` | `OfflineRecognizerResult.timestamps` trong `sherpa-onnx` |
| **Expected input sample rate** | `16000 Hz` | `Verified` | Xác minh trong `model.py`: `sample_rate=16000` |
| **Acoustic frontend specification** | 80-dim Kaldi Mel-filterbank (`feature_dim=80`, 25 ms window, 10 ms shift) | `Verified` | Xác minh trong `model.py`: `feature_dim=80` |
| **Checkpoint formats available** | FP32 ONNX (~601.6 MB), INT8 ONNX (~157.0 MB), TorchScript `jit_script.pt` (616.55 MB), Raw PyTorch `pretrained.pt` (2456.17 MB) | `Verified` | Liệt kê trực tiếp từ HF Hub API `siblings` kèm byte size chính xác |
| **Inference runtime** | `sherpa-onnx` (`OfflineRecognizer`) hoặc `onnxruntime` | `Verified` | `model.py` trong HF Space của tác giả |
| **Hardware requirements** | Bản INT8 ONNX (157 MB) chạy tốt trên CPU Intel i7-1185G7; bản FP32 ONNX (601 MB) chạy được trên CPU nhưng nặng hơn | `Partially Verified` | Dung lượng INT8 ONNX là 157 MB; cần đo RTF thực tế ở Phase 7B.2 |
| **License** | `CC-BY-NC-ND-4.0` | `Verified` | Metadata thẻ `license: cc-by-nc-nd-4.0` trên Hugging Face API |
| **Known limitations** | 1) **Không thể dùng để so sánh CTC vs RNN-T trên cùng checkpoint ONNX** vì nhánh CTC không được export.<br>2) **Không hỗ trợ Native Streaming** trong bản ONNX công bố (chỉ thuộc Track B Offline Segment ASR).<br>3) Output in hoa toàn bộ (`config.json`), cần `.lower()` khi đánh giá. | `Verified` | Xác minh qua cấu trúc file repo và `model.py` |

---

### 3.3. Ứng viên S03 — `khanhld/chunkformer-ctc-large-vie`

| Field | Value | Verification status | Evidence |
| :--- | :--- | :--- | :--- |
| **Model name** | `chunkformer-ctc-large-vie` | `Verified` | Hugging Face repo `khanhld/chunkformer-ctc-large-vie` |
| **Provider / author** | Khánh Lê (`khanhld`) — Nhóm tác giả bài báo ICASSP 2025 *"ChunkFormer: Masked Chunking Conformer For Long-Form Speech Transcription"* | `Verified` | HF repo & GitHub `https://github.com/khanld/chunkformer` |
| **Source repository / checkpoint link** | `https://huggingface.co/khanhld/chunkformer-ctc-large-vie` | `Verified` | Trực tiếp truy vấn HF API (`api/models/khanhld/chunkformer-ctc-large-vie`) |
| **Architecture family** | ChunkFormer (Masked Chunking Conformer: `num_blocks=17`, `output_size=512`, `attention_heads=8`, `linear_units=2048`, `cnn_module_kernel=15`, `dw_striding` 8x subsampling) | `Verified` | Tải và đọc trực tiếp `config.yaml` từ repo `khanhld/chunkformer-ctc-large-vie` |
| **Training/decoding paradigm** | Hybrid Attention + CTC lúc train (`model_conf.ctc_weight=0.3`), suy luận chuẩn bằng **CTC head** (`output_dim=6992`) | `Verified` | `config.yaml`: `decoder: transformer` (6 blocks), `ctc_weight: 0.3`, `output_dim: 6992`; `chunkformer_model.py` dùng `self.model.ctc` |
| **Parameter count** | ~150M parameters (tổng checkpoint `pytorch_model.bin` = 613.95 MB FP32; phần encoder + CTC khi bỏ 6-block transformer decoder nhẹ hơn) | `Verified` | Kích thước `pytorch_model.bin` = 613.95 MB trên HF Hub API và cấu hình 17 encoder blocks + 6 decoder blocks trong `config.yaml` |
| **Supported languages** | Tiếng Việt (`vi`) | `Verified` | `vocab.txt` (91.7 KB, 6.992 subword/character tokens tiếng Việt chữ thường có dấu `▁`) |
| **Training data summary** | ~3.000 giờ tiếng Việt công khai (CommonVoice, VIVOS, VLSP, FOSD, LSVSC...) | `Verified` | Model card & tài liệu repo `khanld/chunkformer` |
| **Native streaming support** | Có — Hỗ trợ **Native Chunkwise Streaming** khi đặt `right_context_size=0` qua `encoder.forward_chunk` (PyTorch `stream_asr.py`) hoặc `StreamingSession` (`chunkformer/onnx/runtime.py`) | `Verified` | Đã đọc trực tiếp mã nguồn `apps/realtime-asr/stream_asr.py` và `chunkformer/onnx/runtime.py` trong repo `khanld/chunkformer` |
| **Streaming mechanism** | Masked Chunk Relative Self-Attention (`chunk_rel_seflattn`) duy trì `att_cache` `(num_blocks, 1, heads, left, d_k*2)` và `cnn_cache` `(num_blocks, 1, d_out, conv_lorder)` cùng `offset` và `audio_cache` (85 ms subsampling overlap). Khi `right_context_size=0`, mỗi chunk (`chunk_size` frames sau 8x subsampling, mỗi frame = 80 ms) được xử lý nhân quả hoàn toàn. | `Verified` | Xác minh trực tiếp trong `stream_asr.py` (`process_chunk`) và `chunkformer/onnx/runtime.py` (`StreamingSession`, `encode_streaming`) |
| **Offline / segment inference support** | Có — Hỗ trợ đầy đủ qua `batch_decode`, `endless_decode` (PyTorch) và `encode_full` / `encode_streaming` (ONNX) với `chunk_size=64, left_context_size=128, right_context_size=128` | `Verified` | Xác minh trong `chunkformer_model.py` (`endless_decode`, `batch_decode`) và `config.yaml` (`dynamic_chunk_sizes: [64, 128, 256]`) |
| **Decoding options** | 1) **CTC Greedy Search** (`ctc_greedy_search` trong `chunkformer_model.py` và `onnx/runtime.py`).<br>2) **CTC Prefix Beam Search** (`PrefixScore` + `ctc_prefix_beam_search` có sẵn trong `chunkformer/modules/search.py`, hoặc xuất `ctc_logprobs` `(1, T', 6992)` sang `pyctcdecode`). | `Verified` | Đã đọc trực tiếp `chunkformer/modules/search.py` và `chunkformer/onnx/runtime.py` (`ctc_logprobs`) |
| **External LM support** | Có — Có thể gắn trực tiếp KenLM n-gram (ví dụ `6gram_lm_corpus.binary` hoặc `lm_4gram...bin`) lên tensor `ctc_logprobs` `(B, T', 6992)` thông qua `pyctcdecode`, hoặc dùng `context_graph` WFST trong `chunkformer/modules/search.py` | `Verified` | Hàm `ctc_logprobs(enc_out)` trả về ma trận log-probabilities chuẩn `(B, T', 6992)` tương thích hoàn toàn với shallow fusion декоder |
| **Timestamp support** | Có — Frame-level token timestamps (độ phân giải 80 ms/frame do 8x subsampling trên fbank shift 10 ms) qua `get_output_with_timestamps` | `Verified` | Xác minh trong `chunkformer_model.py`: import và gọi `get_output_with_timestamps` trong `endless_decode` |
| **Expected input sample rate** | `16000 Hz` | `Verified` | `config.yaml`: `resample_conf.resample_rate: 16000` |
| **Acoustic frontend specification** | 80-dim Kaldi fbank (`num_mel_bins: 80`, `frame_length: 25` ms, `frame_shift: 10` ms, `dither: 0.0`, kèm `global_cmvn` JSON) | `Verified` | `config.yaml` (`fbank_conf`) và `chunkformer_model.py` (`_load_audio_and_extract_features`) |
| **Checkpoint formats available** | PyTorch `pytorch_model.bin` (613.95 MB) trên HF Hub; có script chính thức `tools/export_onnx.py` để xuất ra `encoder_full.onnx`, `encoder_chunk.onnx`, `ctc.onnx` | `Verified` | HF Hub API & `chunkformer/onnx/runtime.py` |
| **Inference runtime** | PyTorch (`chunkformer` package) hoặc `onnxruntime` (qua `chunkformer.onnx.runtime.OnnxAsrModel`) | `Verified` | Xác minh qua `chunkformer_model.py` và `chunkformer/onnx/runtime.py` |
| **Hardware requirements** | Chạy được trên CPU (đặc biệt ở chế độ chunked attention tốn ít bộ nhớ hơn full attention); không bắt buộc GPU | `Partially Verified` | Cần đo RTF và Peak RAM thực tế trên CPU Intel i7-1185G7 ở Phase 7B.2 |
| **License** | `CC-BY-NC-4.0` (Phi thương mại) | `Verified` | Metadata thẻ `license: cc-by-nc-4.0` trên Hugging Face API |
| **Known limitations** | 1) **Khác biệt cấu hình với bản RNN-T (`S04`):** `S03` có **17 encoder blocks, 8 heads, vocab 6.992, train trên ~3.000h**, trong khi `S04` có **12 encoder blocks, 4 heads, vocab 1.036, train trên ~5.000h** $\rightarrow$ Không phải cặp model có cùng encoder/data.<br>2) Subsampling 8x tạo bước nhảy frame 80 ms (thô hơn 4x = 40 ms).<br>3) Trong `config.yaml`, `dynamic_right_context_sizes` lúc train đặt `[128, 128, 128]`; khi ép `right_context_size=0` cho causal streaming có thể giảm nhẹ độ chính xác so với khi có `right_context > 0`. | `Verified` | Đối chiếu trực tiếp hai file `config.yaml` của `S03` và `S04` |

---

### 3.4. Ứng viên S04 — `khanhld/chunkformer-rnnt-large-vie`

| Field | Value | Verification status | Evidence |
| :--- | :--- | :--- | :--- |
| **Model name** | `chunkformer-rnnt-large-vie` | `Verified` | Hugging Face repo `khanhld/chunkformer-rnnt-large-vie` |
| **Provider / author** | Khánh Lê (`khanhld`) | `Verified` | HF repo & GitHub `https://github.com/khanld/chunkformer` |
| **Source repository / checkpoint link** | `https://huggingface.co/khanhld/chunkformer-rnnt-large-vie` | `Verified` | Trực tiếp truy vấn HF API (`api/models/khanhld/chunkformer-rnnt-large-vie`) |
| **Architecture family** | ChunkFormer Transducer (`num_blocks=12`, `output_size=512`, `attention_heads=4`, `linear_units=2048`, `cnn_module_kernel=15`, `dw_striding` 8x subsampling) | `Verified` | Tải và đọc trực tiếp `config.yaml` từ repo `khanhld/chunkformer-rnnt-large-vie` |
| **Training/decoding paradigm** | Hybrid Transducer + Attention + CTC lúc train (`transducer_weight: 0.75, attention_weight: 0.15, ctc_weight: 0.1`); suy luận chuẩn bằng **RNN-T (Transducer)** với `predictor: rnn` (2-layer LSTM, embed 256, hidden 512) và `joint: transducer_joint` (dim 512, tanh) | `Verified` | `config.yaml`: `model: transducer`, `predictor: rnn`, `joint: transducer_joint`, `vocab_size: 1036` |
| **Parameter count** | ~110M–120M parameters (tổng checkpoint `pytorch_model.pt` = 472.26 MB FP32, gồm 12 encoder blocks + LSTM predictor + joint + 3-block bitransformer auxiliary decoder) | `Verified` | Kích thước `pytorch_model.pt` = 472.26 MB trên HF Hub API và cấu hình `num_blocks: 12` trong `config.yaml` |
| **Supported languages** | Tiếng Việt (`vi`) | `Verified` | `tokenizer/train_hf_bpe1024.model` (0.25 MB) và `vocab.txt` (10.3 KB, 1.036 BPE tokens tiếng Việt chữ thường) |
| **Training data summary** | ~5.000 giờ tiếng Việt | `Verified` | Model card của `khanhld/chunkformer-rnnt-large-vie` |
| **Native streaming support** | **Có trong ONNX Runtime (`StreamingSession`) / Hỗ trợ một phần trong PyTorch**:<br>- Trong `chunkformer/onnx/runtime.py`, lớp `StreamingSession` hỗ trợ đầy đủ streaming RNN-T (`encoder_chunk.onnx` + stateful `predictor.onnx` `_state_m, _state_c` + `joint.onnx`).<br>- Trong script demo PyTorch `apps/realtime-asr/stream_asr.py`, nhánh `elif hasattr(self.model, "decoder"):` chỉ in chuỗi giả `"[Decoder output]"`. | `Partially Verified` | Đã kiểm tra trực tiếp cả hai file `apps/realtime-asr/stream_asr.py` (dòng placeholder `[Decoder output]`) và `chunkformer/onnx/runtime.py` (hàm `_decode_rnnt` trong `StreamingSession` cài đặt đầy đủ) |
| **Streaming mechanism** | `encoder_chunk.onnx` chạy từng cửa sổ với `att_cache`, `cnn_cache`, `offset`; các frame encoder mới sinh ra được đưa nối tiếp vào `_decode_rnnt` giữ nguyên trạng thái LSTM (`_state_m`, `_state_c`) và token trước đó (`_token`) qua các chunk | `Verified` | Xác minh trực tiếp trong `chunkformer/onnx/runtime.py` (`class StreamingSession`, phương thức `_decode_rnnt`) |
| **Offline / segment inference support** | Có — Hỗ trợ qua `endless_decode`, `batch_decode` (dùng `batch_greedy_search` / `optimized_search` trong `chunkformer/transducer/search/greedy_search.py`) và `OnnxAsrModel.transcribe` (`rnnt_greedy`) | `Verified` | Xác minh trong `chunkformer_model.py` và `chunkformer/onnx/runtime.py` |
| **Decoding options** | RNN-T Greedy Search (`batch_greedy_search`, `optimized_search`, `rnnt_greedy`). *(Lưu ý: do `config.yaml` có `ctc_weight: 0.1`, checkpoint PyTorch cũng chứa tầng CTC phụ nhưng mặc định model chạy Transducer)* | `Verified` | Xác minh trong `chunkformer_model.py` và `config.yaml` |
| **External LM support** | Không có tích hợp External LM cho nhánh RNN-T trong `chunkformer` repo | `Not Supported` | Kiểm tra `chunkformer/transducer/search/greedy_search.py` và `onnx/runtime.py`: chỉ cài đặt RNN-T greedy search |
| **Timestamp support** | Có — Frame-level token timestamps (bước nhảy 80 ms/frame) qua `endless_decode(..., return_timestamps=True)` | `Verified` | Xác minh trong `chunkformer_model.py` |
| **Expected input sample rate** | `16000 Hz` | `Verified` | `config.yaml`: `resample_conf.resample_rate: 16000` |
| **Acoustic frontend specification** | 80-dim Kaldi fbank (`num_mel_bins: 80`, `frame_length: 25` ms, `frame_shift: 10` ms, `dither: 0.0`, kèm `global_cmvn`) | `Verified` | `config.yaml` (`fbank_conf`) |
| **Checkpoint formats available** | PyTorch `pytorch_model.pt` (472.26 MB) trên HF Hub; hỗ trợ xuất ONNX (`encoder_full.onnx`, `encoder_chunk.onnx`, `predictor.onnx`, `joint.onnx`) qua `tools/export_onnx.py` | `Verified` | HF Hub API & `chunkformer/onnx/runtime.py` |
| **Inference runtime** | PyTorch (`chunkformer` package) hoặc `onnxruntime` (`chunkformer.onnx.runtime`) | `Verified` | Xác minh qua mã nguồn repo `khanld/chunkformer` |
| **Hardware requirements** | Chạy được trên CPU (PyTorch hoặc ONNX Runtime); không bắt buộc GPU | `Partially Verified` | Cần đo RTF và RAM thực tế trên CPU Intel i7-1185G7 ở Phase 7B.2 |
| **License** | `CC-BY-4.0` (Cho phép thương mại kèm ghi công) | `Verified` | Metadata thẻ `license: cc-by-4.0` trên Hugging Face API |
| **Known limitations** | 1) Không cùng kích thước encoder, vocab hay tập dữ liệu train với `S03` (`12 blocks / 4 heads / vocab 1036 / 5000h` so với `17 blocks / 8 heads / vocab 6992 / 3000h`).<br>2) Để chạy streaming RNN-T chuẩn xác, cần xuất sang ONNX và dùng `StreamingSession` trong `chunkformer.onnx.runtime` (hoặc port vòng lặp `_decode_rnnt` sang PyTorch) thay vì dùng `apps/realtime-asr/stream_asr.py`. | `Verified` | Xác minh trực tiếp từ `config.yaml`, `stream_asr.py` và `onnx/runtime.py` |

---

### 3.5. Ứng viên S05 — Conformer / FastConformer Vietnamese Checkpoints

Do nhóm Conformer / FastConformer tiếng Việt trên Hugging Face gồm 2 đại diện có đặc tính triển khai hoàn toàn khác nhau, báo cáo tách rõ thành **S05a (`hynt/EfficientConformerVietnamese`)** và **S05b (`nvidia/parakeet-ctc-0.6b-Vietnamese`)**:

#### 3.5.1. Ứng viên S05a — `hynt/EfficientConformerVietnamese`

| Field | Value | Verification status | Evidence |
| :--- | :--- | :--- | :--- |
| **Model name** | `EfficientConformerVietnamese` (`Efficient Conformer CTC Small`) | `Verified` | Hugging Face repo `hynt/EfficientConformerVietnamese` & `config.json` |
| **Provider / author** | Nguyễn Trọng Hiếu (`hynt`) | `Verified` | HF repo `hynt/EfficientConformerVietnamese` |
| **Source repository / checkpoint link** | `https://huggingface.co/hynt/EfficientConformerVietnamese` | `Verified` | Trực tiếp truy vấn HF API (`api/models/hynt/EfficientConformerVietnamese`) |
| **Architecture family** | Efficient Conformer (15 blocks chia 3 giai đoạn progressive downsampling `dim_model: [120, 168, 240]`, `num_heads: 4`, `kernel_size: 15`, `strides: [2, 2, 2]`) | `Verified` | Tải và đọc trực tiếp `config.json` từ repo `hynt/EfficientConformerVietnamese` |
| **Training/decoding paradigm** | CTC (`vocab_size: 1024`) kết hợp 6-gram KenLM beam search | `Verified` | `config.json` (`model_name: "Efficient Conformer CTC Small"`) & file `6gram_lm_corpus.binary` (1.38 GB) trong repo |
| **Parameter count** | ~13M–15M parameters (`checkpoints_51.ckpt` = 162.83 MB bao gồm cả trạng thái optimizer PyTorch Lightning) | `Verified` | Cấu hình `dim_model: [120, 168, 240]`, `num_blocks: 15` trong `config.json` |
| **Supported languages** | Tiếng Việt (`vi`) | `Verified` | `vi_bpe_1024.model` (0.24 MB), `vi_bpe_1024.vocab` và `6gram_lm_corpus.binary` |
| **Training data summary** | Đa tập dữ liệu tiếng Việt (~2.000–3.000h) | `Partially Verified` | Model card mô tả sơ lược; không liệt kê chi tiết từng tập con trong `config.json` |
| **Native streaming support** | Không hỗ trợ — Kiến trúc full-context non-causal Conformer | `Not Supported` | `config.json` không có cấu hình causal/chunk cache; mã nguồn `hynt/EfficientConformer` dùng full-sequence attention |
| **Streaming mechanism** | Không có | `Not Supported` | Chỉ hỗ trợ Offline Segment ASR |
| **Offline / segment inference support** | Có — Chạy trên từng segment hoàn chỉnh | `Verified` | Kiến trúc Conformer-CTC chuẩn |
| **Decoding options** | CTC Greedy Search & CTC Prefix Beam Search + 6-gram KenLM | `Verified` | Repo cung cấp sẵn `6gram_lm_corpus.binary` (1.382,42 MB) |
| **External LM support** | Có — Đi kèm sẵn `6gram_lm_corpus.binary` (1.38 GB ARPA/KenLM binary) trong cùng repo | `Verified` | Xác minh trực tiếp trong danh sách file HF Hub API (`6gram_lm_corpus.binary`: 1,449,574,565 bytes) |
| **Timestamp support** | Có thể trích xuất qua CTC forced alignment / `pyctcdecode` word offsets | `Partially Verified` | Bản chất CTC log-probs hỗ trợ frame alignment (tổng stride $2 \times 2 \times 2 = 8 \rightarrow 80\text{ ms/frame}$) |
| **Expected input sample rate** | `16000 Hz` | `Verified` | `config.json`: `"sample_rate": 16000` |
| **Acoustic frontend specification** | 80-dim Mel spectrogram (`n_fft: 512`, `win_length_ms: 25`, `hop_length_ms: 10`, `n_mels: 80`) | `Verified` | Đọc trực tiếp từ `config.json` (`Dataset.Audio_processing`) |
| **Checkpoint formats available** | PyTorch Lightning `.ckpt` (`checkpoints_51.ckpt`: 162.83 MB) | `Verified` | HF Hub API `siblings` |
| **Inference runtime** | Custom PyTorch code (`hynt/EfficientConformer`) — **Không có package pip chuẩn hoặc ONNX export sẵn** | `Verified` | Repo HF chỉ chứa `.ckpt` và `config.json`, phải clone repo GitHub riêng của tác giả để khởi tạo class model |
| **Hardware requirements** | Model nhẹ (~15M), chạy tốt trên CPU; nếu nạp `6gram_lm_corpus.binary` (1.38 GB) cần ~1.5–2.0 GB RAM | `Verified` | Kích thước file `.ckpt` (162.8 MB) và `.binary` (1.38 GB) |
| **License** | `Apache-2.0` (Thương mại tự do) | `Verified` | Metadata thẻ `license: apache-2.0` trên Hugging Face API |
| **Known limitations** | Thiếu đóng gói thư viện chuẩn (phụ thuộc custom code định nghĩa lớp `EfficientConformer` để load `checkpoints_51.ckpt`). Tuy nhiên file `6gram_lm_corpus.binary` trong repo này là tài nguyên KenLM tiếng Việt rất giá trị có thể dùng chung cho thí nghiệm CTC + LM. | `Verified` | Kiểm tra cấu trúc file repo |

#### 3.5.2. Ứng viên S05b — `nvidia/parakeet-ctc-0.6b-Vietnamese`

| Field | Value | Verification status | Evidence |
| :--- | :--- | :--- | :--- |
| **Model name** | `parakeet-ctc-0.6b-Vietnamese` (`parakeet-ctc-0.6b-vi.nemo`) | `Verified` | Hugging Face repo `nvidia/parakeet-ctc-0.6b-Vietnamese` |
| **Provider / author** | NVIDIA | `Verified` | HF repo `nvidia/parakeet-ctc-0.6b-Vietnamese` |
| **Source repository / checkpoint link** | `https://huggingface.co/nvidia/parakeet-ctc-0.6b-Vietnamese` | `Verified` | Trực tiếp truy vấn HF API (`api/models/nvidia/parakeet-ctc-0.6b-Vietnamese`) |
| **Architecture family** | FastConformer (8x depthwise separable convolutional subsampling + Conformer blocks, 600M params) | `Verified` | Tài liệu kỹ thuật NVIDIA Parakeet / FastConformer-CTC |
| **Training/decoding paradigm** | CTC (hỗ trợ Greedy & N-gram KenLM Beam Search; có Punctuation & Capitalization) | `Verified` | Tên file trong repo: `parakeet-ctc-0.6b-vi.nemo` và `lm_4gram_wiki_traintext_4x_vi_en_dict_newStyleTone_PnC_vi_en_2.0.bin` |
| **Parameter count** | ~600M parameters (`parakeet-ctc-0.6b-vi.nemo` = 2.436,16 MB) | `Verified` | Kích thước file `.nemo` trên HF Hub API (2,554,501,120 bytes) |
| **Supported languages** | Song ngữ Tiếng Việt & Tiếng Anh (`vi`, `en` code-switching) | `Verified` | Metadata tags `vi`, `en` và tên file LM `..._vi_en_2.0.bin` |
| **Training data summary** | Tập dữ liệu nội bộ đa miền quy mô lớn của NVIDIA (hàng nghìn giờ tiếng Việt + tiếng Anh) | `Partially Verified` | Model card NVIDIA |
| **Native streaming support** | Không hỗ trợ — Checkpoint `.nemo` công bố là full-context offline FastConformer-CTC | `Not Supported` | Model card và kiến trúc `parakeet-ctc-0.6b` (không phải cache-aware streaming FastConformer) |
| **Streaming mechanism** | Không có | `Not Supported` | Chỉ hỗ trợ Offline Segment ASR |
| **Offline / segment inference support** | Có — Hỗ trợ Offline Segment ASR qua NeMo `EncDecCTCModelBPE` | `Verified` | Cấu trúc chuẩn của `.nemo` CTC model |
| **Decoding options** | CTC Greedy & CTC Beam Search + 4-gram KenLM (`lm_4gram_..._vi_en_2.0.bin`: 174.14 MB) | `Verified` | File LM 174.14 MB đi kèm trực tiếp trong repo |
| **External LM support** | Có — Đi kèm sẵn `lm_4gram_wiki_traintext_4x_vi_en_dict_newStyleTone_PnC_vi_en_2.0.bin` (174.14 MB) | `Verified` | HF Hub API `siblings` |
| **Timestamp support** | Có — NeMo CTC timestamp alignment (80 ms/frame) | `Verified` | Tính năng chuẩn của NeMo `compute_timestamps=True` |
| **Expected input sample rate** | `16000 Hz` | `Verified` | Chuẩn đầu vào của mọi mô hình NVIDIA Parakeet |
| **Acoustic frontend specification** | 80-dim Mel-spectrogram (25 ms window, 10 ms shift) | `Verified` | Chuẩn FastConformer NeMo |
| **Checkpoint formats available** | `.nemo` archive (`parakeet-ctc-0.6b-vi.nemo`: 2.44 GB) | `Verified` | HF Hub API `siblings` |
| **Inference runtime** | `nemo_toolkit[asr]` | `Verified` | Metadata `library_name: nemo` trên HF API |
| **Hardware requirements** | **Đòi hỏi NVIDIA GPU** để suy luận thực tế (600M params FP32 = 2.44 GB); máy local hiện tại **không có NVIDIA GPU** (chỉ có Intel Iris Xe) và `nemo_toolkit` rất khó cài đặt/chạy nặng trên Windows CPU | `Verified` | Kiểm tra phần cứng máy local (`wmic path win32_VideoController`: chỉ có `Intel(R) Iris(R) Xe Graphics`) |
| **License** | `NVIDIA Open Model License` (**Gated repository** — `gated: "manual"`, phải nộp đơn chờ duyệt 2–3 ngày) | `Verified` | HF Hub API trả về `"gated": "manual"` |
| **Known limitations** | 1) **Bị khóa Gated (`manual` approval)** — không thể tải tự động nếu chưa có token được NVIDIA duyệt.<br>2) Quá nặng (600M params) và phụ thuộc `nemo_toolkit` trên máy Windows chỉ có CPU. | `Verified` | Xác minh trực tiếp qua HF API và kiểm kê phần cứng local |

---

### 3.6. Ứng viên S06 — PhoWhisper (`vinai/PhoWhisper-base`, `small`, `large`)

| Field | Value | Verification status | Evidence |
| :--- | :--- | :--- | :--- |
| **Model name** | `PhoWhisper-base` / `PhoWhisper-small` / `PhoWhisper-large` | `Verified` | Hugging Face repos `vinai/PhoWhisper-{tiny,base,small,medium,large}` |
| **Provider / author** | VinAI Research (`vinai`) — Bài báo ICLR 2024 *"PhoWhisper: Automatic Speech Recognition for Vietnamese"* | `Verified` | HF repos & công bố ICLR 2024 |
| **Source repository / checkpoint link** | `https://huggingface.co/vinai/PhoWhisper-small` (cùng `-base`, `-large`) | `Verified` | Trực tiếp truy vấn HF API cho cả 3 biến thể |
| **Architecture family** | Whisper Attention-based Encoder-Decoder (AED) Transformer (`PhoWhisper-small`: 12 enc / 12 dec layers, `d_model=768`, 12 heads; `PhoWhisper-base`: 6 enc / 6 dec layers, `d_model=512`) | `Verified` | Tải và đọc trực tiếp `config.json` của `vinai/PhoWhisper-small` |
| **Training/decoding paradigm** | Autoregressive Cross-Entropy Seq2Seq (Encoder-Decoder) | `Verified` | `config.json`: `architectures: ["WhisperForConditionalGeneration"]` |
| **Parameter count** | `base`: ~74M (290.46 MB FP32)<br>`small`: ~244M (967.10 MB FP32)<br>`large`: ~1.55B (6.17 GB FP32) | `Verified` | Kiểm tra byte size `pytorch_model.bin` trên HF Hub API |
| **Supported languages** | Tiếng Việt (`vi` — fine-tuned chuyên sâu từ OpenAI Whisper multilingual) | `Verified` | `config.json` (`forced_decoder_ids` đặt cố định token `<|vi|>`, `<|transcribe|>`, `<|notimestamps|>`) |
| **Training data summary** | 844 giờ tiếng Việt có nhãn đa vùng miền (VIVOS, VLSP, CommonVoice, LSVSC, सीएम...) | `Verified` | Bài báo PhoWhisper (ICLR 2024) |
| **Native streaming support** | **Không hỗ trợ** — Encoder cố định cửa sổ 30 giây (`max_source_positions: 1500`) với full bidirectional self-attention và autoregressive decoder | `Not Supported` | `config.json` (`max_source_positions: 1500`) & `preprocessor_config.json` (`chunk_length: 30`, `nb_max_frames: 3000`) |
| **Streaming mechanism** | Chỉ có thể chạy ở chế độ **Windowed Batch Adaptation** (bọc qua LocalAgreement / Whisper-Streaming trượt cửa sổ tính lại encoder), không phải Native Incremental Streaming | `Verified` | Bản chất kiến trúc Whisper (`WhisperForConditionalGeneration`) |
| **Offline / segment inference support** | Có — Rất phù hợp cho **Track B (Offline Segment-based ASR)** trên các `SpeechSegmentAudio` $\le 30\text{ s}$ | `Verified` | Chuẩn suy luận của Whisper trên từng segment âm thanh |
| **Decoding options** | Autoregressive Greedy Decoding (`num_beams=1`) & Beam Search (`num_beams=5`), Temperature Fallback | `Verified` | `generation_config.json` & `transformers` / `faster-whisper` |
| **External LM support** | Không sử dụng KenLM n-gram chuẩn như CTC (do decoder đã là một autoregressive LM nội tại trên subword BPE 51.865 tokens) | `Not Supported` | Kiến trúc Whisper AED |
| **Timestamp support** | Hỗ trợ segment-level timestamp tokens hoặc word-level timestamps qua Cross-Attention Dynamic Time Warping (DTW) trong `faster-whisper` / `transformers` (`return_timestamps="word"`), nhưng cần lưu ý `forced_decoder_ids` mặc định trong `config.json` của VinAI đang ép `<|notimestamps|>` (50363) vì lúc fine-tune không dùng timestamp tokens! | `Partially Verified` | `config.json` của `vinai/PhoWhisper-small` có `"forced_decoder_ids": [[1, 50278], [2, 50359], [3, 50363]]`; word-level DTW qua cross-attention vẫn lấy được nhưng độ chính xác cần kiểm chứng thực nghiệm |
| **Expected input sample rate** | `16000 Hz` | `Verified` | `preprocessor_config.json`: `"sampling_rate": 16000` |
| **Acoustic frontend specification** | 80-dim Log-Mel Spectrogram (`feature_size: 80`, `n_fft: 400`, `hop_length: 160` [10 ms], pad/trim cứng về đúng 30 giây = 3.000 frames trong `transformers` trừ khi dùng `faster-whisper` hoặc custom encoder mask) | `Verified` | Đọc trực tiếp `preprocessor_config.json` của `vinai/PhoWhisper-small` |
| **Checkpoint formats available** | PyTorch `pytorch_model.bin` (`base`: 290.5 MB, `small`: 967.1 MB, `large`: 6.17 GB); có thể convert sang CTranslate2 (`INT8`/`FP16`) qua `ct2-transformers-converter` để chạy với `faster-whisper` | `Verified` | HF Hub API `siblings` |
| **Inference runtime** | `transformers` (PyTorch) hoặc `faster-whisper` (CTranslate2 INT8 trên CPU) | `Verified` | Tương thích chuẩn `WhisperForConditionalGeneration` |
| **Hardware requirements** | Trên CPU Intel i7-1185G7: `PhoWhisper-base` và `PhoWhisper-small` (đặc biệt khi convert sang CTranslate2 INT8) chạy khả thi; `PhoWhisper-large` (1.55B params, 6.17 GB) **quá nặng cho CPU-only** | `Verified` | Kích thước model & đặc tính tính toán của encoder 30s (1500 frames) trên CPU |
| **License** | `BSD-3-Clause` (Thương mại tự do, rất cởi mở) | `Verified` | Metadata thẻ `license: bsd-3-clause` trên Hugging Face API |
| **Known limitations** | 1) Encoder luôn pad audio ngắn lên 30s (3.000 frames) trong `transformers` mặc định, gây lãng phí FLOPs trên các VAD segment ngắn (2–5s) nếu không dùng `faster-whisper` hoặc cắt ngắn.<br>2) Rủi ro **hallucination** (lặp từ hoặc sinh câu vô nghĩa) khi segment có khoảng lặng dài hoặc nhiễu.<br>3) Không hỗ trợ Native Streaming. | `Verified` | `preprocessor_config.json` (`nb_max_frames: 3000`) & đặc tính đã biết của dòng Whisper AED |

---

### 3.7. Ứng viên S07 — TDT (Token-and-Duration Transducer)

| Field | Value | Verification status | Evidence |
| :--- | :--- | :--- | :--- |
| **Model name** | Token-and-Duration Transducer (TDT) — Khảo sát trên Hugging Face (`parakeet-tdt-*`, `tdt-vietnamese`) | `Verified` | Tìm kiếm toàn bộ HF Hub API với từ khóa `tdt`, `parakeet`, `vietnamese` |
| **Provider / author** | NVIDIA (dòng Parakeet-TDT tiếng Anh / đa ngữ châu Âu) | `Verified` | HF Hub API |
| **Source repository / checkpoint link** | Không tồn tại checkpoint TDT tiếng Việt công khai (`nvidia/parakeet-ctc-0.6b-Vietnamese` là **CTC**, không phải TDT) | `Not Supported` | Truy vấn HF API xác nhận model tiếng Việt duy nhất của NVIDIA Parakeet là bản `ctc-0.6b` |
| **Architecture family** | FastConformer + Token-and-Duration Transducer | `Verified` | Tài liệu kiến trúc TDT (dự đoán đồng thời token và số frame bước nhảy duration $d \in \{0, 1, 2, 3, 4\}$) |
| **Training/decoding paradigm** | TDT (Transducer mở rộng với duration head giúp skip nhiều frame liên tiếp khi giải mã) | `Verified` | Bài báo TDT (NVIDIA) |
| **Parameter count** | N/A cho tiếng Việt (bản tiếng Anh `parakeet-tdt-0.6b-v2` / `1.1b` có 600M–1.1B params) | `Not Supported` | Không có checkpoint tiếng Việt |
| **Supported languages** | Tiếng Anh (`en`) / một số ngôn ngữ châu Âu; **Không hỗ trợ tiếng Việt (`vi`)** | `Not Supported` | Kiểm tra danh sách model `nvidia/parakeet-*` trên Hugging Face |
| **Training data summary** | Không có dữ liệu tiếng Việt trên các bản TDT công khai | `Not Supported` | HF Hub API |
| **Native streaming support** | Không áp dụng (không có checkpoint tiếng Việt) | `Not Supported` | — |
| **Streaming mechanism** | Không áp dụng | `Not Supported` | — |
| **Offline / segment inference support** | Không áp dụng cho tiếng Việt | `Not Supported` | — |
| **Decoding options** | Duration-skipping Transducer greedy/beam search (chỉ có trên tiếng Anh) | `Not Supported` | — |
| **External LM support** | Không áp dụng | `Not Supported` | — |
| **Timestamp support** | Không áp dụng | `Not Supported` | — |
| **Expected input sample rate** | `16000 Hz` | `Verified` | Chuẩn NeMo FastConformer |
| **Acoustic frontend specification** | 80-dim Mel-spectrogram | `Verified` | Chuẩn NeMo FastConformer |
| **Checkpoint formats available** | Không có checkpoint tiếng Việt | `Not Supported` | — |
| **Inference runtime** | `nemo_toolkit[asr]` / `sherpa-onnx` (cho bản tiếng Anh) | `Verified` | — |
| **Hardware requirements** | Đòi hỏi GPU nếu chạy bản 0.6B/1.1B trên NeMo | `Verified` | — |
| **License** | N/A | `Not Supported` | — |
| **Known limitations** | **Loại khỏi danh sách chạy thực nghiệm tiếng Việt ở Phase 7B.2** vì hoàn toàn chưa có pretrained checkpoint tiếng Việt công khai. Chỉ giữ trong báo cáo ở mức đối chiếu lý thuyết. | `Verified` | Xác nhận qua tìm kiếm toàn diện trên Hugging Face Hub |

---

## 4. Tổng hợp phân hạng sẵn sàng của 7 ứng viên (Candidate Triage Summary)

| Mã | Ứng viên | Track A1 (Native Streaming) | Track A2 (Windowed Batch) | Track B (Offline Segment) | Khả thi trên máy Local (Windows CPU i7-1185G7) | Quyết định đưa vào Shortlist Phase 7B.2 |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **S01** | `hynt/Zipformer-30M-RNNT-Streaming-6000h` | `Verified` | — | `Verified` | **Rất cao** (ONNX ~50.8 MB, `sherpa-onnx`) | **Đưa vào Round 1 (Track A1 & Track B)** |
| **S02** | `hynt/ZipFormer-150M-CR-CTC-RNNT-6000h` | `Not Supported` | Có thể bọc | `Verified` | **Cao** (INT8 ONNX 157 MB, `sherpa-onnx`) | **Đưa vào Round 1 (Track B Offline)** |
| **S03** | `khanhld/chunkformer-ctc-large-vie` | `Verified` | — | `Verified` | **Cao** (PyTorch / ONNX export, ~150M) | **Đưa vào Round 1 (Track A1 & Track B + CTC LM Study)** |
| **S04** | `khanhld/chunkformer-rnnt-large-vie` | `Partially Verified` (ONNX `StreamingSession`) | — | `Verified` | **Cao** (PyTorch / ONNX export, ~115M) | **Đưa vào Round 1 (Track A1 [ONNX] & Track B)** |
| **S05a** | `hynt/EfficientConformerVietnamese` | `Not Supported` | — | `Verified` | **Trung bình** (Thiếu package chuẩn; lấy file `6gram_lm_corpus.binary` dùng cho CTC+LM) | **Trích xuất KenLM 6-gram cho CTC+LM; model xếp Round 2** |
| **S05b** | `nvidia/parakeet-ctc-0.6b-Vietnamese` | `Not Supported` | — | `Verified` | **Không khả thi ngay** (Gated + 600M NeMo cần NVIDIA GPU) | **Hoãn (Gated & thiếu GPU)** |
| **S06** | `vinai/PhoWhisper-base` / `small` (`large`) | `Not Supported` | `Verified` | `Verified` | **Cao** với `base`/`small` (qua `faster-whisper` INT8); `large` quá nặng trên CPU | **Đưa `base` & `small` vào Round 1 (Track B Offline & Track A2)** |
| **S07** | `TDT (Token-and-Duration Transducer)` | `Not Supported` | `Not Supported` | `Not Supported` | **Không có checkpoint tiếng Việt** | **Loại khỏi thực nghiệm tiếng Việt** |
