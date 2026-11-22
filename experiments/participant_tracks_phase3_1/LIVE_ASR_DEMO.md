# Mini Phase 3 — MIA Live ASR Demo & ML Transcript Inspector

**Trạng thái rollout: BLOCKED.** Cờ `MULTITRACK_LIVE_DEMO_ENABLED` mặc định **OFF** (`false`). Tính năng chỉ kích hoạt cho Host/Moderator trong phòng Multi-track khi bật cờ. Không thay đổi `.env` hiện hữu, route Legacy, mô hình S01/S02, quy tắc merge hay luồng End Meeting.

## 1. Bốn trạng thái nghiệm thu độc lập (Independent Gate Statuses)

| Gate | Verdict | Bằng chứng đã xác minh | Giới hạn / Điều kiện còn mở |
|---|---|---|---|
| **1. UI (Operator Dashboard & Inspector)** | **PASS (trên Chrome fake-device & fixture)** | `LiveAsrDemoPanel.jsx`, `liveAsrDemoState.mjs`, `MultiTrackRoom.jsx`, `live_demo_acceptance.mjs` (`private_evidence/live_demo-1795354349354/LIVE_DEMO_ACCEPTANCE.json`). Đã xác minh trên 3 context Chrome thật (Host, Moderator, Speaker): tiến độ capture/S01, `persisted_samples` vs `saved_source_end` khi có gap, `PARTIAL (FINAL PENDING)` / `RETRACTED` / `FINAL`, đối chiếu byte-exact Raw JSON và SHA-256 của ML exchange cũ sau khi có revision + clock mới, Mode A `PREVIEW_ONLY` + `next_cursor`, Privacy mask toggle (che text + khóa copy/download), xóa trắng nội dung bảo vệ ngay khi Moderator bị thu hồi quyền, và so sánh S01 vs S02 sau End Meeting với **0** lần gọi thêm S01/Batch. | Chưa kiểm định với người vận hành thật trên nhiều trình duyệt/thiết bị di động. |
| **2. Software Tests (Node/React & Python)** | **PASS** | `apps/backend/tests/multitrack-live-demo.test.mjs`, `apps/frontend/tests/live-asr-demo.test.mjs`, cùng toàn bộ bộ test Node/React (166/166) và Python (134/134). Kiểm tra đầy đủ RBAC (từ chối participant dù đang có speaking grant, thu hồi quyền Moderator), idempotent retry cùng `request_id` (2 `exchange_id` riêng cùng trỏ về 1 snapshot bất biến), `since_cursor`, `CONNECTION_ABORTED`, lỗi ghi lịch sử quan sát không làm hỏng `/pilot/:id/ml/snapshot`, overlap, late join, unvalidated clock, truy vấn S01 gia tăng qua bảng index `latest_events`, và tách telemetry khỏi transcript/credential/cursor. | Các bài test chạy trên fixture kỹ thuật cục bộ. |
| **3. Actual ML Integration** | **BLOCKED** | Khảo sát toàn bộ repository (`apps/backend/live/analyzer.js`, `live/routes.js`, `packages/intelligence/`) xác nhận `live/analyzer.js` hiện chỉ nhận sự kiện `audio:transcript` của luồng Legacy. Chưa có client thuộc Module ML thật gọi `POST /pilot/:id/ml/snapshot`. Các client gọi endpoint này trong repo đều là fixture (`browser-fixture-ml`, `analyzer`). Hệ thống đã gắn observer tại `POST /pilot/:id/ml/snapshot` và `POST /pilot/:id/ml/receipt`, phân biệt rõ `SNAPSHOT_CREATED`, `HTTP_RESPONSE_FINISHED`, `CONNECTION_ABORTED`, `FIXTURE_RECEIPT_CONFIRMED` và `DELIVERED_TO_ML`. | Cần kết nối dịch vụ Module ML thật và xác nhận biên nhận payload (`request_id` + SHA-256 khớp từ log/receipt của client ML thật) để chuyển từ `HTTP_RESPONSE_FINISHED` sang `DELIVERED_TO_ML`. |
| **4. Physical Microphones** | **BLOCKED** | Chưa có thiết bị micro vật lý độc lập, phiên đồng thuận người thật, mạng HTTPS/TURN thực tế, chứng cứ đồng bộ âm thanh vật lý hay văn bản tham chiếu chuẩn (`wer_cer: "NOT_MEASURED"`). | Cần thực hiện checklist pilot vật lý 2 và 6 micro độc lập, thu âm 50–60 phút wall-clock và đo WER/CER với ground truth đã kiểm chứng. |

---

## 2. Kiến trúc & Hợp đồng đã triển khai

### 2.1. ML Transcript Inspector (Mode A & Mode B)
- **Bảng SQLite `exchanges` & `snapshots` (`apps/backend/multitrack/streaming.js`, `liveDemo.js`):**
  - Mọi response của `snapshot()` được lưu bất biến trong `snapshots(identity, k, args, response)`.
  - Tại `POST /pilot/:id/ml/snapshot` (Mode B), ngay sau `serviceIdentity()`, mỗi lượt HTTP tạo một `exchange_id` riêng trong bảng `exchanges`, lưu thời điểm, `mode='ML_SERVICE'`, `identity`, `is_fixture`, `request_id`, `snapshot_key`, window/cursor, `policy`, HTTP status, latency, `payload_sha256` (SHA-256 trên đúng chuỗi `rawJson` lưu trong `snapshots.response` và gửi xuống HTTP wire), thống kê coverage và `delivery_status`.
  - Hai lần retry cùng `request_id` và cùng tham số tạo **hai dòng `exchange_id` độc lập** (ghi nhận thời điểm, latency và trạng thái truyền tải riêng) nhưng cùng tham chiếu tới một `snapshot_key` và cùng `payload_sha256`.
  - Trạng thái truyền tải tách biệt: `SNAPSHOT_CREATED` → `HTTP_RESPONSE_FINISHED` (khi `res.finish` và `res.writableEnded`), `CONNECTION_ABORTED` (khi kết nối đứt trước khi gửi xong), `FIXTURE_RECEIPT_CONFIRMED` (khi client fixture xác nhận qua `POST /pilot/:id/ml/receipt`), `DELIVERED_TO_ML` (chỉ khi service không phải fixture xác nhận nhận đúng `request_id` và `payload_sha256`).
  - Mọi lỗi ghi bảng `exchanges` được bắt riêng và ghi vào `observation_error`, tuyệt đối không làm hỏng response ML hoặc kích hoạt chạy lại `snapshot()` / inference.
- **Ba endpoint Demo & một endpoint Telemetry dưới `/pilot/:id/demo` (`apps/backend/multitrack/liveDemo.js`):**
  - Chỉ mở khi `MULTITRACK_LIVE_DEMO_ENABLED='true'`. Mọi request đi qua `refreshRoles()` và kiểm tra lại `operator(id, email)` (chỉ Host hoặc Moderator hiện hành của đúng meeting).
  - `POST /pilot/:id/demo/preview` (Mode A): dùng identity riêng `preview:<operator_email>` (tách biệt hoàn toàn khỏi ML service identity để không xung đột HMAC cursor và khóa idempotency), gọi `snapshot()`, ghi lịch sử với `mode='PREVIEW_ONLY'`, `delivery_status='PREVIEW_ONLY'`.
  - `GET /pilot/:id/demo/exchanges`: chỉ trả danh sách metadata có phân trang (`limit` 1..50, `before_seq`, `mode`), không kèm payload transcript hay raw cursor.
  - `GET /pilot/:id/demo/exchanges/:exchangeId`: đọc trực tiếp `snapshots.response` theo `(identity, snapshot_key)`, **không gọi lại `snapshot()`**, tính lại SHA-256 và trả `{ exchange, raw_json, snapshot, actual_sha256, hash_verified }`.
  - `GET /pilot/:id/demo/evaluation`: xuất JSON telemetry không chứa transcript text, raw payload, bearer token hay signed cursor.

### 2.2. Tối ưu truy vấn S01 trực tiếp & Đường ACK ngắn
- **Bảng index `latest_events` (`apps/backend/multitrack/streaming.js`, `service.js`):**
  - Cập nhật `latest_events(segment PRIMARY KEY, id, track, rev, status, row)` có index `latest_events_id ON latest_events(id DESC)` ngay trong transaction `commit()` (và backfill tự động nếu mở DB cũ).
  - `GET /pilot/:id/streaming` bỏ truy vấn quét bảng `GROUP BY segment`, hỗ trợ tải đầu theo index (`mode: 'LATEST'`), tải gia tăng `?since_id=<head_event_id>` (`mode: 'DELTA'`) và phân trang lịch sử `?before_id=<min_event_id>`.
- **Đường ACK ngắn (`store.js`, `liveDemo.js`):**
  - Trong `persistChunk` và `StreamingWorker.pump`, telemetry chỉ ghi số thực vào ring buffer cố định 512 phần tử trong bộ nhớ (`O(1)`). Không hash transcript, không quét SQLite, không tính percentile và không quét kích thước thư mục trên đường nhận PCM.

---

## 3. Kết quả thực nghiệm & Benchmark Overhead

Artifact chi tiết: `experiments/participant_tracks_phase3_1/private_evidence/live_demo-1795354349354/LIVE_DEMO_ACCEPTANCE.json`.

### 3.1. Kiểm định giao diện Chrome thật (`ui_verification`)
- **Đối chiếu hash bất biến qua UI:** Client ML gọi `POST /pilot/:id/ml/snapshot` (`request_id: "ui-ml-req-1"`), nhận payload có SHA-256 `2077b822bbbbaba45ae4de8edd77717b11b04089accab01ae173a545e3d1e809`. Sau khi journal S01 phát thêm revision mới, rút lại (`RETRACTED`) một PARTIAL và tăng `sync_revision` của đồng hồ, Host mở lại exchange `de5851ff-7db5-46ba-bd7d-c835f6f7ed34` trên Chrome: `ui_raw_json_byte_exact = true`, `ui_hash_verified = "VERIFIED_SHA256_MATCH"`, `ui_delivery_status = "HTTP_RESPONSE_FINISHED"`.
- **Mode A Preview & Cursor:** Nút `Request ML Transcript (Preview)` và `Fetch next (next_cursor)` hoạt động đúng với nhãn `PREVIEW_ONLY`.
- **Privacy & RBAC động:** Bật `Privacy mask: ON` che toàn bộ text S01, S02, snapshot, Raw JSON và disable cả 3 nút copy/download. Participant có speaking grant không thấy dashboard; Moderator bị thu hồi quyền ngay lập tức bị xóa trắng dashboard trên DOM.
- **Không sinh thêm inference:** Mở dashboard, làm mới lịch sử, mở chi tiết exchange và tải evaluation JSON sau khi kết thúc họp phát sinh **0** lệnh gọi S01 worker và **0** lần enqueue Batch S02.

### 3.2. Benchmark Overhead (Dashboard OFF vs Dashboard ON có Host đang poll)
Cùng cấu hình: 2 track mono 48 kHz, 12 s paced (100 ms/chunk), layout `segmented-v1`, S01 đã prewarm. Ở lượt `dashboard_on`, tiến trình Host thực hiện 25 chu kỳ poll liên tục (`/status`, `/streaming?since_id=...`, `/demo/exchanges`, `/demo/evaluation`).

| Chỉ số | Dashboard OFF (`liveDemoEnabled=false`) | Dashboard ON (`liveDemoEnabled=true`, 25 chu kỳ poll) |
|---|---:|---:|
| **Durable Store ACK p50 / p95 / p99** | 4.58 / 7.03 / 7.95 ms | 4.32 / 6.74 / 7.61 ms |
| **S01 PARTIAL latency (`n=30`) p50 / p95** | 47.15 / 68.50 ms | 47.37 / 64.18 ms |
| **S01 FINAL latency (`n=4`) p50 / p95** | 192.51 / 217.76 ms | 191.22 / 220.98 ms |
| **Node Event-Loop Delay p99** | 24.36 ms | 23.67 ms |
| **Node Peak RSS** | 91,916 KiB | 91,916 KiB |

---

## 4. Lệnh tái lập (Reproduction)

```powershell
Set-Location C:\file\mia-phase3-1-integration
$env:VIRTUAL_ENV='C:\file\meeting-intelligence-assistant\.venv'
$env:MULTITRACK_RUNTIME_VENV=$env:VIRTUAL_ENV
$env:MIA_ASR_MODELS_DIR='C:\file\VAD_ASR_Diarization\ASR_Benchmark\Models'
$env:MIA_VAD_ASR_SOURCE_ROOT='C:\file\VAD_ASR_Diarization'

node --test --test-concurrency=1 apps/backend/tests/*.test.mjs apps/frontend/tests/*.test.mjs
node experiments/participant_tracks_phase3_1/live_demo_acceptance.mjs
```
