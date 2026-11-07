# D1 — Kết luận điều kiện sử dụng dataset

**Đã hoàn tất audit trong phạm vi khai báo; chưa cấp phép dùng dữ liệu để chấm điểm accuracy.** Đã inventory/hash 60.249 file, trong đó 60.220 audio. Decode toàn bộ content MP3/WAV; một M4A chưa xác minh được. Không chạy ASR benchmark, không thay data/production contracts, không commit/push.

## Kết quả chính

| Quyết định cuối — toàn bộ file | Số lượng | Diễn giải |
|---|---:|---|
| A — Accepted | **0** | Chưa có xác minh nội dung độc lập và bằng chứng quyền đủ cho mục đích chấm điểm |
| B — Conditional | 25.534 | Gồm 25.505 audio canonical và 29 metadata; phục vụ kỹ thuật có điều kiện |
| C — Quarantined | **83** | 72 canonical FPT + 11 mixed pilot; không vào scored evaluation |
| D — Excluded | 34.631 | Bản sao byte trùng, loại khỏi tập sample độc lập; không xóa, không kết luận audio hỏng |
| E — Not verified | 1 | M4A chưa xác minh bằng decoder hiện có |

FPT: 25.566 byte-content, ~29,700 giờ sau dedup. **59 nhóm cùng audio khác reference text**, **7 nhóm MP3 có cảnh báo phục hồi codec**, và **một nhóm fresh decode không đồng nhất** cần cách ly. Không phát hiện zero-sample/NaN/Inf hoặc lỗi decode MP3/WAV trong lượt kiểm này; điều đó không chứng minh waveform/reference sạch. Có 62 cặp near-duplicate heuristic cần review.

## Trả lời tám quyết định sử dụng

| Vấn đề | Kết luận có bằng chứng |
|---|---|
| FPT đã tin cậy để chấm WER/CER chưa? | **Chưa**. Parseable reference không chứng minh lời nói đúng; chưa nghe độc lập, còn xung đột nhãn và quyền/version local cần review. |
| Đã xác minh đến đâu? | Full discovery/SHA/decode, signal indicators, reference mapping, cấu trúc timestamp, duplicates và current manifest 22 dev/62 test. Accuracy, speaker/session, accent/domain và training membership theo file chưa xác minh. |
| Có dữ liệu thiếu/hỏng/nghi vấn? | 83 canonical bị quarantine; 11 clean pilot thiếu transcript trực tiếp; một M4A không rõ nguồn/không decode được. Duplicate D không đồng nghĩa corrupt. |
| Hỗ trợ scenario MIA nào? | Decode/batch/chunk I/O; pilot 8/16 kHz; timestamp/projection cấu trúc với nhãn provisional. Chưa đủ nhãn độc lập cho WER/CER/VAD quality/DER/overlap hoặc meeting thật. |
| Đã loại trừ contamination chưa? | **Không**. [S01](https://huggingface.co/hynt/Zipformer-30M-RNNT-Streaming-6000h) và [S02](https://huggingface.co/hynt/ZipFormer-150M-CR-CTC-RNNT-6000h) công bố FPT trong training: confirmed ở mức corpus; từng file local UNKNOWN. PhoWhisper/Whisper UNKNOWN. Không coi FPT/pilot là generalization độc lập. |
| Cần review/label gì? | Queue **160 mẫu**, seed 20261106, có 94 mẫu ưu tiên bắt buộc: codec, PCM bất nhất, xung đột text, toàn pilot, no-speech/nghi mismatch. Chưa có mẫu được nghe; cần reviewer/source-line/hash/verdict, hoàn thiện activity label và speaker turns cho mục tiêu tương ứng. |
| Subset nào nên vào actual-model phase sau? | Chưa tự phê duyệt subset nào. Sau review/quyền, cân nhắc canonical FPT không blocker cho chẩn đoán trong miền đã thấy; no-speech đã nghe xác nhận; pilot có reference hoàn thiện cho integration. Corpus độc lập vẫn cần cho generalization. |
| Tập nào không dùng được cho meeting 30–180 phút? | FPT/pilot hiện tại không đủ: clip FPT tối đa 48,389625 s, pilot ≤7,3 s. M4A chưa biết duration/content; không tính là meeting đã xác minh. |

## Bằng chứng tái lập và bàn giao

**12 tests pass; Ruff pass.** Rehash 60.249 file, tái dùng 25.589 decode-cache entry; bốn output cơ sở giữ nguyên SHA-256. Đây là bằng chứng cache replay, không thay cho fresh decode: nhóm `Set002_V0.1_000493` có ba lần decode serial không đồng nhất dù SHA nguồn giữ nguyên, nên vẫn quarantine. Không quy kết nguyên nhân khi chưa kiểm chứng.

96 file code/test/config có trước D1 giữ nguyên hash. Branch `feat/audio-vad-pipeline`; HEAD `6b93a1a76a9950777e01f215559cd97620274e00`; MERGE_HEAD `e1b7fb170463a6df8b8a10be6f83b1331dbe5199`. Giữ 71 staged, 7 unstaged; untracked entries tăng từ 50 lên 55 do D1 (đếm theo porcelain mặc định, có directory entry). Artifacts lớn vẫn bị ignore theo cấu hình có sẵn. Không stage/commit/push hoặc kết thúc merge.

Đọc `FULL_AUDIT_REPORT.md` cho phạm vi/tài liệu liên quan, `PROVENANCE_LICENSE_CONTAMINATION.md` cho quyền/nguồn, `READINESS_DECISIONS.md` cho gate, `TEST_MATRIX.md`/`TEST_LOGS.txt` cho test. Output cuối ở `artifacts/dataset_audit/d1/full/`: `audited_inventory.jsonl`, `final_integrity_findings.jsonl`, `case_coverage.csv`, `readiness_decisions.jsonl`, `audited_review_queue.jsonl`, `decode_repeatability.json`.

**Bước tiếp theo đề xuất:** giải quyết review queue cùng bằng chứng nguồn/quyền. D1 dừng tại báo cáo, không tự chạy evaluation tiếp.
