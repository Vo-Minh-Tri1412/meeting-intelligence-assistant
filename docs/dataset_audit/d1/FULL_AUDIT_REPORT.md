# Phase D1 — Full Dataset Discovery, Integrity & Quality Audit

Ngày thực hiện: 2026-11-06. Trạng thái: **audit kỹ thuật và quyết định có giới hạn; không phê duyệt benchmark accuracy**. Xem `EXECUTIVE_SUMMARY.md`, `READINESS_DECISIONS.md`, `PROVENANCE_LICENSE_CONTAMINATION.md` và số liệu cuối tại `artifacts/dataset_audit/d1/full/final_summary.json`.

## 1. Phạm vi và bảo toàn hệ thống

Worktree: `C:\file\meeting-intelligence-assistant`. Nguồn chỉ đọc: `C:\file\VAD_ASR_Diarization\test_data`; mở rộng có lý do sang `VAD\report\tầng 4\human_annotation_pilot` và `ASR_Benchmark\Dataset` của external repo vì loader/manifest tham chiếu tới đó. Không quét đệ quy ổ đĩa hay thư mục cá nhân ngoài scope. Mọi absolute root nằm trong config/environment local; các inventory dùng root alias và đường dẫn tương đối.

Giữ nguyên kiến trúc VAD multi-band causal/non-causal → ASR → diarization, model, inference strategy, public contracts và module boundaries. D1 chỉ thêm ba script audit, test fixture và tài liệu; không sửa production. Không huấn luyện, ASR inference/benchmark, tải dữ liệu/model, thêm dependency, DVC metadata, sửa/đổi tên/xóa dữ liệu, stage/commit/push/merge/reset/clean. `.dvc` có sẵn trong repo không phải do D1 tạo.

## 2. Discovery thực tế

| Nguồn | Số file | Audio | Ý nghĩa |
|---|---:|---:|---|
| `test_data` | 60.202 | 60.198 | FPT cùng alias, một M4A không rõ nguồn, transcript và notes |
| Pilot | 44 | 22 | 11 mixed + 11 clean WAV; CSV/guideline/script/log và cache có sẵn đều được inventory |
| ASR Dataset metadata | 3 | 0 | Manifest dev/test và summary |
| **Tổng** | **60.249** | **60.220** | Không cộng metadata thành sample audio |

FPT có 25.921 file tên `.mp3` chuẩn và 34.276 alias `.mp3 1/2/3`; alias được nhận diện là media bằng pattern, không bỏ sót vì extension khác chuẩn. Kết quả hash cho thấy **25.566 byte-content FPT khác nhau**, không phải 60.197 sample độc lập. Ngoài alias còn có 355 tên MP3 chuẩn trùng byte với tên chuẩn khác. Không xóa hoặc tự chọn reference đúng cho các nhóm này.

## 3. Integrity toàn bộ audio

- Toàn bộ file được hash SHA-256 theo block 1 MiB. Audio được nhóm theo byte hash; mỗi content khác nhau đọc toàn bộ sample bằng soundfile, không chỉ đọc header hoặc đoạn đầu.
- 25.589 audio content gồm 25.566 FPT, 22 WAV pilot và một M4A. MP3/WAV decode được; M4A chưa xác minh vì decoder hiện có, không có ffmpeg/ffprobe trên PATH. Không có bằng chứng đủ để gọi M4A corrupt.
- FPT đều mono; sample rate vật lý là 48 kHz hoặc 16 kHz. Pilot mỗi bộ có 6 file 16 kHz, 5 file 8 kHz. Không mặc định FPT đều 16 kHz hay corpus đã bao phủ audio telephony 8 kHz.
- FPT sau dedup byte: **106.919,3725 giây (~29,700 giờ)**. Tổng duration theo mọi bản lưu: **233.410,568125 giây (~64,836 giờ)**; con số lớn hơn là do duplicate. Đây không phải dữ liệu meeting dài.
- FPT duration min 0,408 s, median 3,936 s, p95 7,781625 s, max 48,389625 s. Pilot clean/mixed mỗi bộ 69,1 s, từng clip 5,5–7,3 s. Không có meeting thực 30–180 phút đã xác minh.
- Lượt serial riêng phát hiện **7 byte-content MP3 có cảnh báo phục hồi codec**, tương ứng 22 file vật lý. Cảnh báo được lưu theo file/hash; chúng vẫn decode được, nhưng canonical được quarantine. Dòng C stderr của lượt song song không được dùng để gán file.
- Đối chiếu ba lượt cache phát hiện thêm **một nhóm cùng byte nhưng PCM hash khác nhau**, `Set002_V0.1_000493.mp3` và một alias. Ba fresh serial decode cũng không đồng nhất dù SHA nguồn trước/sau giữ nguyên; canonical được quarantine. Không phát cảnh báo codec không có nghĩa fresh decode bất biến. Nguyên nhân chưa được xác định; không sửa decoder/data trong D1. Xem `decode_repeatability.json`.

RMS, quiet ratio (window 20 ms, RMS < 0,001), longest quiet, peak, clipping candidate (`abs(sample)>=0,999`), nonfinite và channel RMS được đo theo block. Quiet-recording RMS < ~−50 dBFS, clipping-ratio >1%, peak >1,01, imbalance >20 dB và duration <0,1 s hoặc >1.800 s chỉ là cờ chẩn đoán. Overshoot MP3 không tự chứng minh clipping gốc. Không loại audio vì accent/noise/quiet. `technical_category` dùng cờ kỹ thuật; annotation và readiness được giữ riêng.

## 4. Transcript và annotation

`transcriptAll.txt` ánh xạ exact filename, không chỉ đoán tên tương tự. Transcript gốc giữ nguyên ở nguồn; output chỉ ghi source-line, hash raw/NFC/comparison, độ dài và issues. Comparison policy: NFC, casefold, gộp whitespace; không xóa dấu tiếng Việt, không rewrite reference. Không trích lời nói vào báo cáo.

Các khoảng FPT có thể gồm nhiều cặp start–end và scientific notation. Công cụ giữ danh sách interval theo giây, kiểm thứ tự, âm/ngoài duration/gap/overlap; không gọi chúng word alignment. Gaps giữa speech có thể hợp lệ. File duration không bắt buộc bằng độ dài interval speech. Tương tự, `duration_s` trong prediction segment so với end–start, không so với full recording.

Manifest ASR hiện có **22 dev + 62 test = 84 record**; reference được resolve bằng base `ASR_Benchmark`, toàn bộ trong scope. Đây là lựa chọn local, không phải split chính thức của publisher. Speaker IDs của 84 record chưa có; không có speaker-turn reference cho DER trong corpus được audit.

Pilot có template 11 dòng chưa điền, energy pseudo-label 60 dòng, Silero preannotation 56 dòng, causal prediction 32 và noncausal prediction 36 dòng. Các metrics CSV cũ được inventory như bằng chứng lịch sử, **không được chạy lại hoặc coi là kết quả accuracy D1**. Clean WAV không có transcript gắn trực tiếp; timeline pseudo-label được dùng trong mixed pilot, không phải người nghe xác nhận từng từ.

**59 nhóm cùng byte audio nhưng khác comparison text** cần xác minh: có thể khác reference thật hoặc khác quy ước nội dung; chưa nghe thì không tự chọn câu đúng. No-speech `-N`, inline `-N`, Unicode không NFC và nghi mismatch `011477` được giữ cờ riêng. Empty reference trong manifest no-speech không tự là lỗi chép lời, nhưng phải xác nhận audio thực sự không có speech trước khi dùng chấm hallucination.

Đếm lại 25.921 dòng gốc: 4 pure `-N`, 432 dòng có inline `-N` đúng chữ hoa hoặc 433 nếu so không phân biệt hoa/thường; 9 dòng không NFC. Đây là quy tắc tìm marker, không phải xác nhận 433 audio có noise. Số 430 trong note cũ không được dùng thay kết quả hiện tại.

## 5. Duplicate, split và contamination

15.747 exact-binary duplicate groups; **34.631 bản sao audio** bị loại khỏi số sample độc lập. Không thấy thêm exact float32-decoded duplicate group giữa các byte-content khác nhau theo decoder/sample-rate/channel policy hiện dùng. Shortlist near-duplicate có **62 cặp** dựa trên 32-bin log-RMS shape, top-3 neighbor, distance ≤0,025 và duration ratio ≥0,985. Đây là ứng viên review, không chứng minh tương đương lời nói hoặc loại trừ mọi near duplicate.

Không có repeated transcript filename ID hoặc manifest sample ID trong bằng chứng đã parse. Raw split labels có 6 pilot được gọi `eval` trong pilot và `test` trong ASR manifest. Output cuối tách chúng thành **namespace difference cần review**, không báo thành bằng chứng dev/test leakage. Clean utterance groups pilot không có source ID chia đồng thời dev/eval theo manifest, nhưng shared noise material vẫn tồn tại và speaker/session independence **UNKNOWN**. Không suy luận độc lập chỉ từ khác filename hoặc không exact duplicate.

Model contamination được đối chiếu ở `PROVENANCE_LICENSE_CONTAMINATION.md`, có link nguồn chính thức và phân biệt công bố training cấp corpus với membership từng file local. FPT/pilot không đủ điều kiện làm generalization độc lập cho S01/S02. PhoWhisper/Whisper vẫn **UNKNOWN**. Chưa đối chiếu training manifest/checkpoint hash theo file.

## 6. Case coverage và review

`case_coverage.csv/json` có 10 family × 5 dataset group. Cột conditional candidate chỉ là khả năng kỹ thuật; **approved scored count/duration bằng 0**. Family gồm lexical ASR, VAD, timestamp/projection, diarization, overlap, streaming 8/16 kHz, batch, meeting, multi-speaker và noise. VAD/timestamp candidate FPT chỉ có interval utterance; pilot có provisional activity labels. Native 8/16 kHz I/O không chứng minh ASR acoustic suitability hoặc latency.

Domain hội thoại/đọc, accent vùng miền, tuổi/giới, identity, môi trường, overlap và speaker count giữ **UNKNOWN** nếu thiếu nhãn đáng tin. Chỉ pilot có khai báo mixture/noise tổng hợp; không gọi đó là robustness trên môi trường meeting thật. Không chạy resampler hoặc tạo thêm audio trong D1.

Review queue cuối `audited_review_queue.jsonl`: **160 mẫu**, seed `20261106`; giữ strata dataset/split/duration/warning từ lượt cơ sở, bắt buộc thêm toàn bộ pilot, no-speech/nghi mismatch, codec warning và conflicting-reference canonical. Queue chứa source-line/hash và các reference đối nghịch, không copy raw text. Trạng thái **PENDING_AUTHORIZED_HUMAN_REVIEW** cho mọi mẫu. **Không có human listening hoặc phương pháp xác minh nội dung độc lập đã được validated**; structural/signal inspection đã làm toàn bộ không thay thế điều này.

## 7. Readiness và hướng tiếp

Quy tắc A/B/C/D/E và phạm vi kỹ thuật/chấm điểm được ghi riêng trong `READINESS_DECISIONS.md`. Counts cuối theo file và dataset nằm trong JSON cuối; duplicate D vẫn có thể kỹ thuật decode tốt. Rights **LICENSE REVIEW REQUIRED**, annotation accuracy **NOT VERIFIED**; không chấm điểm chất lượng tổng hợp thiếu giải thích.

Ưu tiên tiếp theo: hoàn thành review queue và bằng chứng nguồn/quyền trước khi chọn subset chấm điểm. Bộ độc lập có speaker/session và meeting thực là thiếu hụt dữ liệu, không phải lý do đổi kiến trúc. D1 không tự tải corpus mới hay bắt đầu phase benchmark.

## 8. Tái lập và thay đổi

Ba script: `audit_datasets_d1.py` (inventory/hash/decode/annotation/cache), `verify_decoder_diagnostics_d1.py` (serial file-scoped codec stderr), `finalize_dataset_audit_d1.py` (overlay/coverage/readiness/review). Test: `tests/integration/test_d1_dataset_audit.py`. Bounded workers 4, pending ≤8, waveform không được giữ toàn bộ trong RAM. SQLite lưu output/cache local; inventories lớn ở artifacts vốn bị `.gitignore` loại, không sửa ignore hoặc thêm DVC.

Re-audit rehash đủ 60.249 file; inventory, annotation, duplicate list và review queue cơ sở giữ nguyên SHA-256. Decode-cache reused 25.589, decoded new 0. **Đây là tái lập bằng cache**, không chứng minh fresh decode bất biến; trường hợp nêu trên vẫn bị quarantine trong overlay cuối. `execution.elapsed_s` đo ingestion trước bước tổng hợp, không phải wall time toàn phase.

Xem `TEST_MATRIX.md`, `TEST_LOGS.txt`, `REPRODUCIBILITY.json`, `GIT_STATE.json`, `D1_GIT_DIFF.txt` và `OUTPUT_MANIFEST.json`. Một lượt đầu phải dừng vì thiếu index SQLite, đã sửa và chạy lại; một lượt refinement xử lý interval nhiều đoạn/số mũ và duration segment, không thay dữ liệu. Không che output cũ bị truncate hoặc coi nó là raw log đầy đủ. Log final và serial diagnostics được giữ riêng.

## 9. Tài liệu đã đọc

AGENTS.md; hai note `test_data/report/report data/tìm kiếm dữ liệu và phân nhóm.txt`, `xây dựng benchmark.txt`; pilot `ANNOTATION_GUIDELINE.md`, manifest/annotation CSV và generator; `ASR_Benchmark/scripts/build_dataset_manifests.py`; `MODEL_REGISTRY.md`, `BENCHMARK_PROTOCOL.md`; benchmark noise-material loader; backend family mappings; báo cáo Phase 3/4 và `INTEGRATION_PHASE4_PERFORMANCE.json` phần data/model boundaries. Chỉ đọc tài liệu/code liên quan; không tuyên bố đã đọc toàn bộ hệ thống.
