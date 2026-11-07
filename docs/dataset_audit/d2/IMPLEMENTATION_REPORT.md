# Phase D2 — Local Dataset Human Review Tool

2026-11-06. **PASS cho công cụ review local có giới hạn đã nêu. Không phải kết quả human review hoặc phê duyệt dataset.** Không chạy model/benchmark hoặc kích hoạt production route.

## Cơ sở thiết kế đã đọc

Đọc task D2, D1 `EXECUTIVE_SUMMARY.md`, `PROVENANCE_LICENSE_CONTAMINATION.md`, `READINESS_DECISIONS.md`, config root và schema thực tế của `audited_review_queue.jsonl`, `audited_inventory.jsonl`, `annotations.jsonl`. Đối chiếu findings/readiness và ca repeatability thông qua output/report D1; không lấy tên file để đoán schema. Đọc dependency workspace, API `main.py`, test foundation và cấu trúc web hiện có. Không đọc lại toàn bộ code VAD/ASR/diarization vì D2 không thay các module đó.

Repo MIA có FastAPI/uvicorn/httpx/pytest; không có Playwright package trong repo/Python. Dùng stdlib + dependency hiện có, static HTML/CSS/JS và browser native audio. Không sửa `pyproject.toml`, `uv.lock`, `.gitignore`, workspace membership hoặc D1.

## File/module D2

| File trong repo | Vai trò |
|---|---|
| `apps/dataset_review/catalog.py` | Join 160 ID D1 với inventory/reference source-line; exact source playback; đường dẫn allowlist + reparse/handle guard; SHA/live context; starter selection xác định |
| `apps/dataset_review/store.py` | SQLite, explicit save, revision concurrency, transaction review+position; export Unicode/CSV an toàn |
| `apps/dataset_review/app.py` | API local riêng, HTTP byte ranges, security middleware, CSRF, đọc/lưu/export; không import pipeline inference |
| `apps/dataset_review/main.py` và `__init__.py` | Entrypoint loopback-only, config local, browser launch tùy chọn |
| `apps/dataset_review/static/index.html`, `app.js`, `style.css` | UI tiếng Việt, reference gốc/thay thế, A/B/C/D, giữ nội dung D, unsaved guard, guide, media error và stale state |
| `scripts/start_dataset_review_d2.cmd` | Nhấp đúp từ Windows, giữ console để Ctrl+C dừng |
| `tests/integration/test_d2_dataset_review.py` | 17 case fixture, gồm 4 verdict parameterized; không lưu review thật |
| `docs/dataset_audit/d2/`, `artifacts/dataset_audit/d2/` | Hướng dẫn, gate, test/raw logs, selection, phase-only diff và evidence |

Giữ nguyên VAD multi-band causal/non-causal, ASR model/strategy, diarization, boundaries và public transcript contracts. D2 không được mount vào `meeting_api.main`; production default không đổi. Private review schema `D2.1` là dữ liệu mới của app tách biệt. Rủi ro tích hợp chủ yếu là file mapping, stale context và local filesystem; giải quyết trong adapter đọc D1 và lớp lưu review, không refactor thuật toán.

## Đọc dữ liệu và identity

URL nhận opaque token SHA-256 của dataset-relative ID, chỉ tra trong queue; không nhận user path. App chỉ mở file đã resolve từ inventory thuộc root config, từ chối `..`, drive/absolute injection, symlink/junction/reparse của từng component. Kiểm đường dẫn thật từ file handle trước khi đọc để bắt đổi junction giữa kiểm tra và open. Audio được đọc tối đa 64 MiB/response và so SHA D1 trước khi phát; range phục vụ byte chính file đó. Không decode/transcode/thay file khác. Không nạp waveform cả dataset.

Reference lấy từ source-line TXT/JSONL gốc, kiểm mapping filename hoặc sample ID/audio_path, giữ nguyên text để hiển thị. Bundle gồm primary và toàn bộ conflicting-reference locations D1, de-duplicate theo source-line. Radio chọn reference xác định rõ A/B đang áp dụng bản nào. Không tự chọn bản đúng giữa các transcript xung đột. Không có ref đọc được thì A bị từ chối với hướng dẫn C/D.

Mỗi GET item và mỗi save đọc lại SHA audio/reference context. Review có context khác được trả `stale=true`, hiển thị riêng nhận xét cũ và không tự điền verdict mới. Save có context cũ hoặc revision cũ trả 409. Audio đổi SHA D1 bị chặn playback; C/D vẫn có thể ghi nhận lỗi với hash basis minh bạch. Export tính lại stale flag. Một số thay đổi cấu trúc queue/inventory đòi hỏi restart app để nạp manifest mới; không có watcher tự sửa/ghi D1.

## Starter 20 và full 160

Seed `20261106`, rank SHA của seed/ID. Chọn không hoàn lại theo byte hash, thứ tự bucket: conflict → suspicious audio → no-speech/annotation → general/control, tối đa 5 mỗi bucket. Trong suspicious ưu tiên PCM disagreement rồi codec warning; anomaly ưu tiên pure no-speech. Interleave các bucket để review đa dạng, rồi fill seeded nếu thiếu.

**Thực tế: 5 conflict + 5 suspicious + 5 no-speech/annotation + 5 control, fill 0; 20 SHA khác nhau.** Có ca PCM bất nhất D1 và các ca codec/no-speech ưu tiên. Category là lý do chọn mẫu, không phải verdict hoặc ground truth. Full giữ nguyên thứ tự 160 của D1, không buộc review hết. `STARTER_SELECTION.json` lưu ID/category/SHA và method, không chứa lời nói gốc.

## Save, resume, export

Một row/sample ID, SQLite transaction `BEGIN IMMEDIATE`, FULL synchronous; cập nhật review và vị trí chung transaction. Revision ngăn hai tab ghi đè im lặng. Vị trí xem lưu riêng; mở/phát audio không tạo verdict. Review dùng chung giữa starter/full; set ID ghi bộ lúc lưu gần nhất. Không tạo nhãn đã review từ flag D1.

OTHER bắt buộc có nội dung không chỉ whitespace; validation chỉ kiểm, không strip/normalize text được lưu. Chuyển sang A/B/C vẫn giữ custom text và hiển thị thông báo. Notes độc lập; commit chỉ khi bấm Lưu. Trong save UI khóa chỉnh form để không có input mới bị response cũ đánh dấu nhầm đã lưu. Navigation dirty có dialog; refresh/đóng có beforeunload. Lỗi ghi giữ input và không chuyển trạng thái thành saved. Draft chưa save không bảo đảm tồn tại sau crash.

Record có relative identity, observed hoặc manifest SHA/basis nếu unreadable, D1 SHA, reference bundle/key/hash, review-set ID, verdict/custom/notes, timestamp UTC, schema version/revision và marker `REVIEWER_REPORTED_NOT_CERTIFIED_GROUND_TRUTH`. JSON/JSONL giữ nguyên Unicode, line breaks và spacing; CSV thêm BOM và bảo vệ ô có nguy cơ thành formula. Lớp CSV bảo vệ không thay raw SQLite. Không xuất transcript corpus hàng loạt.

## Security/local privacy

Bind cứng `127.0.0.1`, Host allowlist, same-Origin/cross-site checks, token CSRF riêng mỗi process, no CORS, no-store/CORP, CSP chặn external resources/frame/object/inline script; UI dùng `textContent`/textarea value cho nội dung không tin cậy. Database path không được nằm trong root nguồn hoặc D1; output symlink/reparse bị từ chối. Route static cố định, không mount arbitrary filesystem. Không có telemetry/cloud/API ngoài hoặc dependency mới.

Giới hạn: công cụ single-owner trên máy local đáng tin, không authentication đa người dùng hoặc boundary chống admin/tiến trình cùng tài khoản có quyền sửa file. Codec phụ thuộc native browser. Không hỗ trợ annotation word/speaker/waveform hoặc merge review vào ground truth tự động.

## Bằng chứng

- **42 pass:** 17 D2, 12 D1, 3 foundation, 10 contracts; Ruff pass, Node syntax pass. Chi tiết XML/raw logs và matrix cùng thư mục.
- Full read-only smoke: 160 item, 0 lỗi ref, 0 ref khác D1, 0 audio SHA lệch, 0 review thật.
- Browser thật phát MP3 D1: readyState 4, duration 7,464 s, không media error; speed và set switch được thao tác. Không lưu verdict thật.
- Browser fixture riêng: A/B/C/D, required D, text retention, unsaved guard, refresh/resume, literal HTML, JSONL download, missing reference, invalid playback + lưu C. Tất cả là **agent mô phỏng thao tác trên dữ liệu tổng hợp**, không người dùng review 160 mẫu. Ảnh `UI_FIXTURE.png` giữ nhãn fixture rõ ràng.
- Một wait locator browser bị detached khi đổi bộ; xử lý bằng snapshot và xác minh state mới. Lint có unused import/import-order trong phát triển, đã sửa và kiểm lại. Không che các lỗi trung gian thành pass.
- Snapshot trước D2 bảo vệ 156 file code/config/test/output D1; hash cuối và trạng thái Git ghi trong `GIT_STATE.json`. Không có write vào source audio/transcript hoặc D1. Không stage/commit/push/merge/reset/clean.

## Bàn giao

Xem `README.md` để mở/dừng và hướng dẫn reviewer, `RELEASE_GATE.md` để phân biệt công cụ hoạt động với dữ liệu đã được review. Dừng sau bàn giao; **human review thực tế và phase model evaluation chưa bắt đầu**.
