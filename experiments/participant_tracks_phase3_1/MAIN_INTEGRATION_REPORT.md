# MAIN INTEGRATION REPORT — MIA Mini Phase 3A / 3B / 3C

**Trạng thái rollout sản xuất: BLOCKED.** Toàn bộ cờ rollout (`MULTITRACK_CAPTURE_ENABLED`, `MULTITRACK_PRIMARY_ENABLED`, `MULTITRACK_LIVE_DEMO_ENABLED`) mặc định **OFF** (`false`). Không tự động merge vào `main`, không tự động push khi chưa được người dùng cấp phép, không triển khai production và không mở khóa xóa dữ liệu gốc (`raw_gc: "BLOCKED"`).

---

## 1. Build completion

### 1.1. Mini Phase 3A (BUILD — Live ASR Demo & ML Transcript Inspector)
- **Backend (`apps/backend/multitrack/`):**
  - `liveDemo.js` *(mới)*:
    - Gắn observer tại `POST /pilot/:id/ml/snapshot` để ghi nhận mỗi lần trao đổi HTTP thành một bản ghi bất biến trong bảng `exchanges` (`streaming.sqlite`), liên kết khóa ngoại logic tới `snapshots(identity, k)` và trả đúng chuỗi `rawJson` mà `snapshot()` đã lưu (bảo toàn 100% mã trạng thái HTTP, lỗi `400/401/403/409`, idempotent retry theo `request_id` và xử lý `CONNECTION_ABORTED`).
    - Bổ sung `POST /pilot/:id/ml/receipt` (xác thực bearer dịch vụ theo meeting) phân biệt rạch ròi `FIXTURE_RECEIPT_CONFIRMED` (khi `service.fixture === true` hoặc `request.fixture === true`) với `DELIVERED_TO_ML` (chỉ khi tiến trình ML thật gửi biên nhận khớp `request_id` và `payload_sha256`).
    - Bổ sung các route operator dưới `/pilot/:id/demo` (yêu cầu đồng thời `MULTITRACK_LIVE_DEMO_ENABLED === 'true'` và quyền Host/Moderator còn hiệu lực từ `authorizeRoom`):
      - `POST /pilot/:id/demo/preview`: gọi `snapshot()` dưới danh tính cô lập `preview:<email>` và ghi `exchanges` với `mode = 'PREVIEW_ONLY'`, không làm lệch cursor hay lịch sử `request_id` của client ML.
      - `GET /pilot/:id/demo/exchanges`: trả danh sách phân trang metadata (`limit`, `before_seq`), không nạp cột `snapshots.response` vào bộ nhớ.
      - `GET /pilot/:id/demo/exchanges/:exchangeId`: đọc lại đúng `snapshots.response` bất biến từ SQLite (không gọi lại `snapshot()`), tự động kiểm tra lại `sha256(raw_json) === payload_sha256`.
      - `GET /pilot/:id/demo/evaluation`: xuất báo cáo JSON phục vụ đánh giá kỹ thuật, không chứa transcript text, bearer token hay giá trị `next_cursor`/`since_cursor` đã ký HMAC.
    - Bộ đệm vòng (ring buffer) `O(1)` kích thước cố định 512 mẫu cho telemetry (`durable_ack_ms`, `client_ack_rtt_ms`, `s01_partial_lag_ms`, `s01_final_lag_ms`) nằm hoàn toàn ngoài đường găng `persistChunk` → ACK.
  - `streaming.js`: Bổ sung bảng `latest_events` (kèm index `latest_events_id` giảm dần và cơ chế backfill tự động cho DB cũ) và bảng `exchanges` vào `StreamingJournal`; cập nhật `latest_events` trong cùng transaction `commit()`; bổ sung bộ đếm `callCount` trên `StreamingWorker`.
  - `snapshots.js`: Export `captureGaps`, giữ thuộc tính `fixture` trong `serviceIdentity`, kiểm tra lại `cached()` trước khi chèn `snapshots` cho các request đồng thời có cùng `request_id`.
  - `service.js`, `store.js`, `segmentIndex.js`, `jobs.js`, `app.js`: Thêm cờ `MULTITRACK_LIVE_DEMO_ENABLED` (mặc định `false`), trả `demo_enabled` theo quyền Host/Moderator thực tế, nâng cấp `GET /pilot/:id/streaming` sử dụng `latest_events` (`mode: 'LATEST'`),增量 `?since_id=` (`mode: 'DELTA'`) và phân trang `?before_id=`, bổ sung trường tiến độ track (`persisted_samples`, `saved_source_end`, `segment_count`, `clock_uncertainty_ms`) và xử lý preflight `OPTIONS`.
- **Frontend (`apps/frontend/src/`):**
  - `hooks/multiTrackCapture.js`: Đính kèm `prev_ack_rtt_ms` của chunk trước lên gói `pilot:chunk` kế tiếp với chi phí `O(1)`, không thêm socket event trên đường thu âm.
  - `components/meeting/liveAsrDemoState.mjs` *(mới)*, `components/meeting/LiveAsrDemoPanel.jsx` *(mới)*, `components/meeting/MultiTrackRoom.jsx`:
    - Panel **Live ASR Monitor & ML Transcript Inspector** chỉ hiển thị khi `status.demo_enabled === true` (Host/Moderator), tích hợp:
      1. Tiến độ Capture & S01 theo từng track/epoch (`persisted_samples` tách biệt với `saved_source_end`, cảnh báo gap trong backlog S01, trạng thái clock và độ bất định).
      2. Luồng S01 trực tiếp theo thời gian thực với polling增量 `?since_id=`, phân biệt rõ `PARTIAL (FINAL PENDING)` (provisional, có thể đổi/thu hồi), `PARTIAL / RETRACTED` và `FINAL` (đã chốt từ VAD crop).
      3. **ML Transcript Inspector** với 2 chế độ: **Mode A — Request Preview Snapshot (`PREVIEW_ONLY`)** (hỗ trợ `window` hoặc `since_cursor`, dùng `next_cursor` để lấy trang tiếp theo) và **Mode B — Observed ML Requests** (đọc lại đúng snapshot bất biến đã giao tại ranh giới ASR–ML qua `exchange_id`, hiển thị Readable Transcript tách biệt với Raw JSON byte-exact, SHA-256 verification badge, coverage/gaps/unmapped và trạng thái giao nhận).
      4. Đối chiếu **S01 Live Stream vs S02 Batch Transcript** cạnh nhau sau khi `End Meeting` hoàn tất (chỉ đọc từ journal S01 và artifact S02 đã có, không chạy lại S01 hay Batch).
      5. Nút **Privacy mask (`Mask transcript text`)** che nội dung text trên màn hình và khóa thao tác Copy/Download Raw JSON khi đang bật, cùng cơ chế xóa trắng tức thì toàn bộ state nhạy cảm khi Moderator bị thu hồi quyền (`403`).

### 1.2. Mini Phase 3B (TEST — Acceptance & Overhead Benchmark)
- **4 trạng thái cổng nghiệm thu độc lập:**
  - `ui`: **PASS** (đã kiểm định trên 3 context Chrome thật Host/Moderator/Speaker bằng `experiments/participant_tracks_phase3_1/live_demo_acceptance.mjs`; bằng chứng lưu tại `private_evidence/live_demo-1795354349354/LIVE_DEMO_ACCEPTANCE.json`).
  - `software_tests`: **PASS** (**166/166** test Node/React và **948/948** test Python toàn repo + **134/134** test Python tập mục tiêu với coordinator ngoài).
  - `actual_ml_integration`: **BLOCKED** (chưa có tiến trình Module ML thật kết nối trực tiếp tới `POST /pilot/:id/ml/snapshot` trong môi trường chạy thực tế; hợp đồng schema ASR–ML đã được kiểm chứng bằng contract test).
  - `physical_microphones`: **BLOCKED** (chưa có buổi thu với 2/6 micro vật lý độc lập, đồng bộ âm thanh vật lý, mạng HTTPS/TURN thực tế hay bản chép lời tham chiếu chuẩn `wer_cer: "NOT_MEASURED"`).
- **Benchmark Overhead (2 track × 48 kHz, 12 s paced, `segmented-v1`, S01 đã prewarm, Dashboard OFF vs Dashboard ON với 25 chu kỳ Host poll):**
  - **Dashboard OFF (`liveDemoEnabled=false`):** Durable ACK p50/p95/p99 = `4.58 / 7.03 / 7.95 ms`; S01 PARTIAL (`n=30`) p50/p95 = `47.15 / 68.50 ms`; S01 FINAL (`n=4`) p50/p95 = `192.51 / 217.76 ms`; Event-loop p99 = `24.36 ms`.
  - **Dashboard ON (`liveDemoEnabled=true`, Host đang mở dashboard):** Durable ACK p50/p95/p99 = `4.32 / 6.74 / 7.61 ms`; S01 PARTIAL (`n=30`) p50/p95 = `47.37 / 64.18 ms`; S01 FINAL (`n=4`) p50/p95 = `191.22 / 220.98 ms`; Event-loop p99 = `23.67 ms`; số lần gọi thêm S01/Batch do dashboard gây ra = **0**.

---

## 2. Architecture compatibility

### 2.1. Luồng dữ liệu thực tế từ ASR sang Module ML (Module 3)
Hiện tại trong repository có 2 nhánh tiêu thụ transcript cho Module ML (`packages/intelligence` — `GeminiProposalAnalyzer`):
1. **Nhánh Legacy / Transcript Lab (`apps/backend/live/analyzer.js` → `apps/api/src/meeting_api/transcript_job.py` → `GeminiProposalAnalyzer`):**
   - Trong cuộc họp Legacy, `apps/backend/websocket/audioHandlers.js` phát sự kiện `audio:transcript` và gọi `live.onSegment(segment)` (`apps/backend/live/analyzer.js:121`).
   - `live/analyzer.js` gom các đoạn `is_final: true` vào `room.segments` theo `segment_id` và `revision`, sau đó spawn tiến trình Python `apps/api/src/meeting_api/transcript_job.py` (`runJob`), truyền JSON qua `stdin` gồm `{ meetingId, profile, meetingStartedAt, workspaceContext, segments }`.
   - `transcript_job.py:parse_transcript_input` chuyển đổi danh sách `segments` (hoặc `rawText`) thành danh sách `TranscriptSegment` chuẩn (`packages/contracts/src/meeting_contracts/models/transcript.py`), rồi gọi `GeminiProposalAnalyzer.analyze_meeting()` (`packages/intelligence/src/meeting_intelligence/adapters/llm/providers/proposals.py:102`).
   - `normalize_proposal_batch()` (`packages/intelligence/src/meeting_intelligence/tools/handlers/validator.py`) đối chiếu `source_refs[].segment_id` của từng proposal do Gemini sinh ra với danh sách `TranscriptSegment` đầu vào và ghi đè `source_refs[].revision` bằng revision có thẩm quyền từ ASR.
2. **Nhánh Multi-track Primary (`POST /pilot/:id/ml/snapshot` → `snapshots.js` / `liveDemo.js`):**
   - Cung cấp snapshot theo cửa sổ nửa mở `[start_ms, end_ms)` hoặc cursor增量 `since_cursor` đã ký HMAC-SHA256, kèm chính sách `FINAL_ONLY` hoặc `INCLUDE_PARTIAL` và `overlap_policy: "PRESERVE_INDEPENDENT_UTTERANCES"`.
   - Trong Mini Phase 3C (Gate D3), `apps/api/src/meeting_api/transcript_job.py` (`parse_transcript_input` và `analyze_transcript_payload`) đã được căn chỉnh để tiêu thụ trực tiếp cả payload response từ `POST /pilot/:id/ml/snapshot` (hoặc chuỗi Raw JSON copy từ **ML Transcript Inspector**):
     - Chấp nhận cả `meeting_id` (snake_case từ `/ml/snapshot`) và `meetingId` (camelCase từ `live/analyzer.js`).
     - Tự động loại bỏ các segment có `disposition: "RETRACTED"` (phát sinh trong phản hồi `since_cursor` khi S01 thu hồi đoạn `PARTIAL` cũ) để không đưa văn bản đã bị thu hồi vào prompt LLM.
     - Ánh xạ chính xác `status: "FINAL" | "PARTIAL"` sang `TranscriptSegment.is_final: bool`.
     - **Bảo toàn định danh nguồn & Mức độ xác minh người nói (`Speaker identity correctness`):** Giữ `TranscriptSegment.speaker_id = None` khi `speaker_id` trong S01/S02 là `null` (tuyệt đối không gán `participant_id` / chủ sở hữu track làm `speaker_id` đã xác minh giọng nói). Đồng thời trong `dialogue` truyền vào `GeminiProposalAnalyzer`, bảo toàn đầy đủ `track_id`, `track_owner_participant_id`, `recording_epoch`, `turn_id` và `speaker_attribution: "UNVERIFIED_TRACK_OWNER_ONLY"`.
     - **Nhận thức độ phủ & Không bịa đặt timestamp (`ASR–ML coverage awareness`):** Các đoạn có `clock_status != "VALIDATED_RELATIVE"` hoặc `start_ms: null` (`unmapped_segments`) không bao giờ bị gán timestamp giả (`idx * 5000`) trong `parse_transcript_input`. Hàm `extract_transcript_coverage()` trích xuất đầy đủ `transcript_coverage` (`snapshot_status`, `is_complete`, `has_audio_gaps`, `audio_gaps`, `uncovered_tracks`, `unvalidated_clock_tracks`, `provisional_segment_ids`, `unmapped_segments` với `start_ms: None, end_ms: None`) đưa vào `GeminiProposalAnalyzer` và `normalize_proposal_batch()` (`validator.py`), tự động hạ các proposal chỉ dựa trên đoạn `PARTIAL` (`is_final=False`) hoặc `unmapped_segments` xuống `status = "needs_clarification"` (kèm `"final_transcript"` hoặc `"validated_clock"` trong `missing_fields`).

### 2.2. Ma trận hợp đồng ASR–ML (ASR–ML Contract Matrix)

| Trường / Cơ chế | Phía phát ASR (`POST /pilot/:id/ml/snapshot`) | Phía tiêu thụ ML (`transcript_job.py` & `TranscriptSegment` & `GeminiProposalAnalyzer`) | Trạng thái tương thích | Bằng chứng kiểm thử |
|---|---|---|---|---|
| **Xác thực (Auth)** | `Authorization: Bearer <token>` (32–256 ký tự), đối chiếu `timingSafeEqual(sha256(token), service.sha256)` và phạm vi `service.meetings.includes(id)`. Từ chối session cookie thường (`401`). | Service client gửi bearer token theo meeting; fixture client đánh dấu `fixture: true`. | **COMPATIBLE** | `apps/backend/tests/multitrack-primary.test.mjs`, `apps/backend/tests/multitrack-live-demo.test.mjs` |
| **Định danh cuộc họp** | `meeting_id` (UUID string ở cấp envelope và từng segment). | `analyze_transcript_payload` đọc `payload.get("meetingId") or payload.get("meeting_id")`. | **COMPATIBLE** | `packages/intelligence/tests/adapters/test_proposals.py` |
| **Định danh đoạn & phiên bản** | `segment_id: "<track_id>:<key>"` (hoặc `"<track_id>:gap-<origin>:<key>"`), `revision >= 1` tăng đơn điệu theo segment. | `TranscriptSegment(segment_id=..., revision=...)`; `validator.py` gắn `source_refs[].revision` theo revision chuẩn của segment (kể cả khi tham chiếu `unmapped_segments`). | **COMPATIBLE** | `packages/intelligence/tests/adapters/test_proposals.py` |
| **Trạng thái `PARTIAL` / `FINAL` / `RETRACTED`** | `status: "PARTIAL" \| "FINAL"`, `disposition: "CURRENT" \| "RETRACTED"`, `end_provisional: boolean`. | `parse_transcript_input` bỏ qua `disposition == "RETRACTED"`, ánh xạ `status == "FINAL"` sang `is_final=True` và `status == "PARTIAL"` sang `is_final=False`. Proposal chỉ dẫn chiếu đoạn `is_final=False` bị hạ xuống `needs_clarification` (`missing_fields: ["final_transcript"]`). | **COMPATIBLE** | `packages/intelligence/tests/adapters/test_proposals.py` |
| **Thời gian, Độ phủ & Độ bất định clock** | `start_ms`, `end_ms`, `uncertainty_ms`, `clock_status: "VALIDATED_RELATIVE"` cho `segments`; `start_ms: null, end_ms: null` cho `unmapped_segments`; `coverage` chứa `covered`, `gaps`, `clock_status`. | `parse_transcript_input` chỉ tạo `TranscriptSegment` cho đoạn đã có timestamp hợp lệ (`clock_status == "VALIDATED_RELATIVE"`), tuyệt đối không tự tạo timestamp cho `unmapped_segments`. `extract_transcript_coverage` truyền `transcript_coverage` vào `GeminiProposalAnalyzer`; proposal dẫn chiếu `unmapped_segments` bị hạ xuống `needs_clarification` (`missing_fields: ["validated_clock"]`). | **COMPATIBLE** | `packages/intelligence/tests/adapters/test_proposals.py` |
| **Định danh track / người nói** | `track_id`, `participant_id` (email chủ track), `recording_epoch`, `turn_id`, `speaker_id: null`, `speaker_attribution: "UNVERIFIED_TRACK_OWNER_ONLY"`. | `TranscriptSegment.speaker_id` giữ nguyên `None` khi chưa xác minh giọng nói (không đồng nhất `participant_id` với `speaker_id`); `dialogue` gửi cho LLM giữ nguyên `speaker_id: None`, `track_id`, `track_owner_participant_id` và `speaker_attribution: "UNVERIFIED_TRACK_OWNER_ONLY"`. | **COMPATIBLE** | `packages/intelligence/tests/adapters/test_proposals.py` |
| **Cửa sổ, Cursor & Phân trang** | Half-open `[start_ms, end_ms)` hoặc `since_cursor` (HMAC-SHA256 trên `{id, identity, policy, page, namespace, sync, head}`), tối đa 1000 sự kiện/trang (`has_more`, `next_cursor`). Khi `sync_revision` đổi, trả `409 Clock revision changed`. | Client ML/Operator dùng `next_cursor` làm `since_cursor` cho lần gọi kế tiếp hoặc yêu cầu lại theo `window` khi nhận `409`. | **COMPATIBLE** | `apps/backend/tests/multitrack-primary.test.mjs`, `apps/backend/tests/multitrack-live-demo.test.mjs` |
| **Idempotency & Retry** | `request_id` (`^[-a-zA-Z0-9_]{1,96}$`) lưu `(identity, k, args, response)` trong `snapshots`. Gọi lại cùng `request_id` + cùng `args` trả lại đúng JSON đã lưu; khác `args` trả `409`. | Mỗi lần gọi retry tạo 1 dòng `exchanges` riêng nhưng cùng trỏ về `snapshot_key = request_id` và có `payload_sha256` trùng khớp tuyệt đối. | **COMPATIBLE** | `apps/backend/tests/multitrack-live-demo.test.mjs` |

---

## 3. Environment compatibility

### 3.1. Yêu cầu Runtime & Dependency theo môi trường (Module 1 API/UI, Module 2 ASR, Module 3 ML)

| Thành phần | Local Development (Windows 11) | CI (`ubuntu-latest` GitHub Actions) | Pilot Deployment (Single-Backend Host) | Ghi chú kỹ thuật |
|---|---|---|---|---|
| **Node.js & npm** | Node `v24.13.0` (`>=22.5` bắt buộc vì dùng `node:sqlite` `DatabaseSync` và `node:zlib` `zstdCompress`) | Node `24` (`actions/setup-node@v4` với `node-version: "24"`) | Node `24.x` LTS/Current | Lockfile `apps/backend/package-lock.json` và `apps/frontend/package-lock.json` đồng bộ với `npm ci`. |
| **Python & `uv`** | Python `3.12.12` (`.venv` tại `C:\file\meeting-intelligence-assistant\.venv`) | Python `3.12` quản lý bởi `Astral uv 0.11.7` (`uv sync --locked`) | Python `3.12.x` (`.venv` được trỏ qua `MULTITRACK_RUNTIME_VENV`) | `pyproject.toml` yêu cầu `>=3.12,<3.14`; `uv.lock` khóa toàn bộ dependency của 6 workspace packages. |
| **Native ASR (`sherpa-onnx`, `soundfile`, `scipy`)** | `sherpa-onnx 1.12.35`, `soundfile 0.13.1`, `scipy`, `torch 2.11.0+cu128` | Được cài từ `uv.lock`; các test cần model thật tự động `skip` nếu không có model directory | Bắt buộc có model S01/S02 tại `MIA_ASR_MODELS_DIR` | S01 dùng `sherpa-onnx-streaming-zipformer-vi-2025-04-01`; S02 dùng `sherpa-onnx-zipformer-vi-30M-int8-2026-02-09`. |
| **FFmpeg / FFprobe** | Có sẵn hoặc cấu hình qua `MEETING_AUDIO_FFMPEG_EXECUTABLE` / WinGet path | Không bắt buộc cho unit/contract test (test dùng mock/fixture WAV) | Bắt buộc cho nhánh Legacy WebM playback/upload (`apps/api/src/meeting_api/media_job.py`) | Nhánh Multi-track Primary ghi trực tiếp Float32 PCM và đọc qua `sourceReader.js` / `libsndfile`, không phụ thuộc FFmpeg trên đường thu âm. |
| **SQLite & Zstd** | Tích hợp sẵn trong Node 24 (`node:sqlite`, `node:zlib`) và Python `sqlite3` | Tích hợp sẵn trong Node 24 và Python 3.12 trên `ubuntu-latest` | Tích hợp sẵn trong Node 24 và Python 3.12 | Dùng WAL mode (`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL`) cho `source.sqlite` và `streaming.sqlite`. |
| **MongoDB & Redis** | MongoDB local (`127.0.0.1:27017`) và Redis tùy chọn (`ENABLE_REDIS=false` mặc định) | Không chạy service MongoDB/Redis; các test backend tự mock/inject collection hoặc chạy isolated store | Bắt buộc có MongoDB riêng cho pilot (`MONGODB_DATABASE=mia_isolated_primary_pilot`); Redis tùy chọn | Khi `ENABLE_REDIS=false`, `express-session` dùng in-memory store cho single-backend pilot. |
| **HTTPS / CORS / TURN** | Localhost (`http://127.0.0.1:3010` ↔ `http://127.0.0.1:8010`) | Kiểm thử qua HTTP local / unit test | Bắt buộc HTTPS origin cho `getUserMedia` từ máy khách từ xa + cấu hình `TURN_URLS` & `TURN_SHARED_SECRET` | WebRTC dùng ephemeral TURN credentials HMAC-SHA1 theo tài khoản (`controllers/meets.js`). |
| **Gemini API (Module 3)** | Cấu hình `GEMINI_API_KEY` trong `.env` local (gitignored) | Không cần secret `GEMINI_API_KEY`; toàn bộ test LLM dùng `httpx.MockTransport` | Cần `GEMINI_API_KEY` khi bật phân tích proposal trực tiếp hoặc sau họp | Không bao giờ bundle `GEMINI_API_KEY` hay `MULTITRACK_ML_SERVICES_JSON` vào frontend Vite. |

### 3.2. Tương thích đa nền tảng (Windows vs Linux `ubuntu-latest`) và giới hạn OS
1. **Khóa file mức hệ điều hành (`resumable_batch.py` & `batch_source.py`):**
   - Trước Mini Phase 3C: `resumable_batch.py` và `batch_source.py` gọi `import msvcrt` không điều kiện và luôn ghép tiền tố đường dẫn mở rộng Windows `\\?\` vào mọi đường dẫn, gây lỗi `ModuleNotFoundError: No module named 'msvcrt'` và sai đường dẫn trên Linux (`ubuntu-latest`).
   - Đã khắc phục trong Mini Phase 3C: chỉ áp dụng tiền tố `\\?\` và `msvcrt.locking(..., msvcrt.LK_NBLCK, 1)` khi `os.name == 'nt'`; trên hệ điều hành POSIX (`os.name != 'nt'`), sử dụng `fcntl.flock(..., fcntl.LOCK_EX | fcntl.LOCK_NB)` để giữ nguyên cơ chế khóa file độc quyền không chặn (non-blocking exclusive OS file lock) mà không làm yếu cơ chế an toàn.
2. **Trình khởi chạy Python từ Node (`jobs.js`, `streaming.js`, `storage_maintenance.mjs`):**
   - Trước Mini Phase 3C: mặc định gọi `'py'` (chỉ có trên Windows).
   - Đã khắc phục trong Mini Phase 3C: dùng `process.env.MULTITRACK_PY_LAUNCHER || (process.platform === 'win32' ? 'py' : 'python3')`, giữ nguyên `'py'` trên Windows và tự động dùng `'python3'` trên Linux.
3. **Giới hạn chỉ hỗ trợ Windows (`batch.py:memory_guard` — Windows Job Objects):**
   - Hàm `memory_guard()` trong `experiments/participant_tracks_phase3/batch.py` sử dụng Windows Job Object (`CreateJobObjectW`, `SetInformationJobObject` với `JOB_OBJECT_LIMIT_PROCESS_MEMORY = 3 GiB`) qua `ctypes.WinDLL('kernel32')`.
   - Khi chạy tiến trình worker Batch S02 đầy đủ trên hệ điều hành không phải Windows (`os.name != 'nt'`), `memory_guard()` chủ động từ chối với `RuntimeError('Native memory guard verified only on Windows; batch blocked')` và ghi trạng thái track là `BLOCKED` thay vì âm thầm bỏ qua giới hạn bộ nhớ 3 GiB. Đây là thiết kế an toàn có chủ đích: pilot native S02 hiện chỉ được chứng nhận runtime trên Windows; nếu triển khai worker S02 trên Linux trong tương lai, cần bổ sung kiểm định `resource.setrlimit(RLIMIT_AS)` / cgroup v2 tương đương.

### 3.3. Bảng kiểm kê biến môi trường (Environment-Variable Inventory)

*Lưu ý bảo mật: Không một giá trị bí mật thực tế nào từ `.env` được in hoặc sao chép vào báo cáo này.*

| VARIABLE | PURPOSE | REQUIRED / OPTIONAL | DEVELOPMENT | CI (`ubuntu-latest`) | PILOT | DEFAULT |
|---|---|---|---|---|---|---|
| `PORT` | Cổng lắng nghe HTTP/Socket.IO của backend Node | Optional | `8000` / `8010` | Ephemeral (`0`) | `8010` | `8000` |
| `HOST` | Địa chỉ IP bind của backend Node | Optional | `0.0.0.0` / `127.0.0.1` | `127.0.0.1` | `127.0.0.1` (sau reverse proxy) | `0.0.0.0` |
| `FRONTEND_ORIGIN` | Danh sách origin được phép gọi CORS tới backend | Optional | `http://localhost:3000,http://127.0.0.1:3010` | Test harness origin | Origin HTTPS của pilot | `http://localhost:3000,http://127.0.0.1:3000` |
| `PUBLIC_APP_URL` | URL công khai hiển thị trong lời mời/chia sẻ phòng họp | Optional | `http://localhost:3000` | Trống | URL HTTPS công khai | `""` |
| `MONGODB_URI` | Chuỗi kết nối MongoDB | Required (khi chạy server đầy đủ) | `mongodb://localhost:27017/` | Không kết nối DB thật | `mongodb://127.0.0.1:27017/` | `mongodb://localhost:27017/` |
| `MONGODB_DATABASE` | Tên cơ sở dữ liệu MongoDB | Optional | `video-conference-db` | Fixture in-memory | `mia_isolated_primary_pilot` | `video-conference-db` |
| `ENABLE_REDIS` | Bật/tắt Redis làm session store và cache | Optional | `false` | `false` | `false` (single-backend) | `false` |
| `REDIS_HOST` / `REDIS_PORT` | Địa chỉ kết nối Redis khi `ENABLE_REDIS=true` | Optional | `localhost` / `6379` | Không dùng | Không dùng | `localhost` / `6379` |
| `SESSION_SECRET` | Khóa ký cookie phiên đăng nhập `express-session` | Required in Pilot | Dev secret trong `.env` | Test secret ngẫu nhiên | Secret ngẫu nhiên >= 32 bytes | Fallback chuỗi dev cục bộ |
| `SAVED_ACCOUNT_SECRET` | Khóa HMAC-SHA256 ký token chuyển tài khoản nhanh | Optional | Kế thừa `SESSION_SECRET` | Test secret | Secret riêng hoặc `SESSION_SECRET` | `SESSION_SECRET` |
| `COOKIE_SECURE` / `COOKIE_SAME_SITE` | Thuộc tính bảo mật của session cookie (`Secure`, `SameSite`) | Optional | `false` / `lax` | `false` / `lax` | `true` / `lax` (trên HTTPS) | `false` / `lax` |
| `TRUST_PROXY` | Cấu hình `app.set('trust proxy', ...)` khi chạy sau tunnel/proxy | Optional | `false` | `false` | `1` (nếu qua HTTPS reverse proxy) | `false` |
| `STUN_URLS` | Danh sách máy chủ STUN cho WebRTC ICE | Optional | Google public STUN | Default STUN | STUN/TURN của pilot | `stun:stun.l.google.com:19302,...` |
| `TURN_URLS` | Danh sách máy chủ TURN relay cho WebRTC | Required khi `WEBRTC_FORCE_RELAY=true` | Trống | Fixture test | URL máy chủ `coturn` | `[]` |
| `TURN_SHARED_SECRET` | Khóa chia sẻ tạo thông tin xác thực TURN ngắn hạn (HMAC-SHA1) | Required khi dùng TURN động | Trống | Fixture secret | Secret khớp cấu hình `coturn` | `""` |
| `TURN_USERNAME` / `TURN_CREDENTIAL` | Thông tin xác thực TURN tĩnh (nếu không dùng `TURN_SHARED_SECRET`) | Optional | Trống | Trống | Trống (ưu tiên `TURN_SHARED_SECRET`) | `""` |
| `TURN_TTL_SECONDS` | Thời gian sống (giây) của credential TURN ngắn hạn | Optional | `3600` | `3600` | `3600` (clamped `60..86400`) | `3600` |
| `WEBRTC_FORCE_RELAY` | Ép WebRTC `iceTransportPolicy='relay'` qua TURN | Optional | `false` | Test दोनों nhánh | `true` khi kiểm thử mạng tách biệt | `false` |
| `MULTITRACK_CAPTURE_ENABLED` | Bật/tắt hạ tầng thu âm Multi-track (`/pilot/:id`) | Optional (Rollout Flag) | `false` (bật khi chạy pilot) | Test tự truyền `enabled:true` | `true` | **`false` (OFF)** |
| `MULTITRACK_PRIMARY_ENABLED` | Đặt Multi-track làm kiến trúc mặc định cho phòng họp mới | Optional (Rollout Flag) | `false` | `false` (trừ bài test primary) | `true` | **`false` (OFF)** |
| `MULTITRACK_LIVE_DEMO_ENABLED` | Bật/tắt bảng điều khiển Live ASR Demo & ML Transcript Inspector cho Host/Moderator | Optional (Pilot Flag) | `false` | `false` (bật trong `multitrack-live-demo.test.mjs`) | `true` (chỉ khi demo/inspect) | **`false` (OFF)** |
| `MULTITRACK_MIC_CAPACITY` | Số micro tối đa được cấp quyền nói đồng thời trong một phòng | Optional | `6` (hoặc `2` khi pilot 2 máy) | `2` / `5` / `6` theo test | `2` hoặc `6` | `6` (`1..16`) |
| `MULTITRACK_S01_MAX_STREAMS` | Số luồng giải mã S01 tối đa được nhận vào `StreamingWorker` | Optional | `16` | `16` | `16` | `16` |
| `MULTITRACK_STORAGE_ROOT` | Thư mục lưu trữ PCM, SQLite journal và artifact của Multi-track | Optional | `runtime/multitrack` | `os.tmpdir()` cô lập mỗi test | Thư mục riêng trên ổ đĩa pilot | `runtime/multitrack` |
| `MULTITRACK_MEETING_BYTES` | Hạn ngạch byte PCM thô tối đa cho 1 cuộc họp | Optional | `536870912` (512 MiB) | Theo fixture test | Tăng theo số mic × thời lượng | `536870912` (512 MiB) |
| `MULTITRACK_TOTAL_BYTES` | Hạn ngạch byte PCM thô tối đa cho toàn bộ `CaptureStore` | Optional | `2147483648` (2 GiB) | Theo fixture test | Tăng theo dung lượng ổ đĩa pilot | `2147483648` (2 GiB) |
| `MULTITRACK_DERIVATIVE_BYTES` | Ngân sách byte cho các file phái sinh (WAV tạm, ZIP, archive candidate) | Optional | `3 * maxTotalBytes` | `3 * maxTotalBytes` | Cấu hình theo ổ đĩa | `3 * maxTotalBytes` |
| `MULTITRACK_MIN_FREE_BYTES` | Ngưỡng dung lượng trống tối thiểu phải giữ lại trên ổ đĩa | Optional | `67108864` (64 MiB) | `67108864` | `>= 67108864` | `67108864` (64 MiB) |
| `MULTITRACK_SEGMENT_SECONDS` | Thời lượng tối đa (giây) của một file `seg-<seq>.pcm` trước khi xoay file | Optional | `45` | `1` / `45` theo test | `45` (`1..120`) | `45` |
| `MULTITRACK_RESERVE_SECONDS` | Ngưỡng cảnh báo thời lượng thu còn lại (`LOW` capacity) | Optional | `30` | `30` | `30` | `30` |
| `MULTITRACK_INDEX_BYTES_PER_TRACK` | Ngân sách kích thước `source.sqlite` (+ WAL) tối đa cho mỗi track | Optional | `134217728` (128 MiB) | `134217728` | `134217728` | `134217728` (128 MiB) |
| `MULTITRACK_EXPORT_BYTES_PER_SECOND` | Tốc độ đọc/ghi tối đa (bytes/s) khi đóng gói ZIP lúc đang có thu âm | Optional | `4000000` (4 MB/s) | `4000000` | `4000000` | `4000000` |
| `MULTITRACK_ACK_PRESSURE_MS` | Ngưỡng độ trễ ACK (ms) kích hoạt hãm nhịp tạo ZIP nền | Optional | `25` | `25` | `25` | `25` |
| `MULTITRACK_BATCH_BACKLOG_SECONDS` | Ngưỡng backlog S01 (giây) để trì hoãn chạy Batch S02 | Optional | `2` | `2` | `2` | `2` |
| `MULTITRACK_RETENTION_MS` | Thời hạn giữ bản ghi (ms) cho chế độ cũ (với `segmented-v1`, tự động xóa bị vô hiệu hóa) | Optional | `86400000` (24h) | `86400000` | `86400000` | `86400000` |
| `MULTITRACK_GROUPING_ENABLED` | Tạo thêm bản nhóm hiển thị `grouped_transcript.json/.txt` trong ZIP | Optional | `false` | Test riêng | `false` | `false` |
| `MULTITRACK_ML_SERVICES_JSON` | Danh sách JSON các client ML `[{identity, sha256, meetings, fixture?}]` được phép gọi `/ml/snapshot` và `/ml/receipt` | Optional | Trống hoặc fixture JSON | Truyền qua options trong test | JSON chứa SHA-256 digest của bearer token ML | `"[]"` |
| `MULTITRACK_PY_LAUNCHER` | Lệnh khởi chạy Python cho S01, S02 Batch và maintenance | Optional | `py` | `python3` | Đường dẫn `python.exe` trong `.venv` hoặc `py` | `py` (Windows) / `python3` (POSIX) |
| `MULTITRACK_RUNTIME_VENV` | Đường dẫn `.venv` truyền vào `VIRTUAL_ENV` khi spawn worker Python | Optional | `C:\file\meeting-intelligence-assistant\.venv` | `.venv` do `uv` tạo | Đường dẫn `.venv` đã cài `sherpa-onnx` | `<repo>/.venv` |
| `MIA_STORAGE_BACKUP_KEY` | Khóa AES-256-GCM (32-byte base64) cho `storage_backup.py` | Required khi chạy backup/restore | Sinh ngẫu nhiên trong drill | Không dùng | Lưu ở secret store tách biệt | Không có default (fail closed) |
| `MIA_ASR_MODELS_DIR` | Thư mục chứa model `sherpa-onnx` S01 và S02 | Required khi chạy inference thật | `C:\file\VAD_ASR_Diarization\ASR_Benchmark\Models` | Không có (test native tự skip) | Thư mục model trên máy chủ pilot | `<repo>/runtime/audio_models` |
| `MIA_VAD_ASR_SOURCE_ROOT` | Đường dẫn tới repo `VAD_ASR_Diarization` cho các bài test tích hợp coordinator bên ngoài | Optional | `C:\file\VAD_ASR_Diarization` | Không đặt (test tự dùng package nội bộ / skip) | Không bắt buộc | Không đặt |
| `MEETING_AUDIO_FFMPEG_EXECUTABLE` / `MEETING_AUDIO_FFPROBE_EXECUTABLE` | Đường dẫn tới binary `ffmpeg` / `ffprobe` cho nhánh media Legacy | Optional | Tự dò qua `PATH` / WinGet | Không cần cho unit test | Đường dẫn binary `ffmpeg` / `ffprobe` | Tự dò qua `shutil.which` |
| `GEMINI_API_KEY` | Khóa API Google Gemini cho Module 3 (`GeminiProposalAnalyzer`) | Required khi gọi LLM thật | Đặt trong `.env` (gitignored) | Không dùng (dùng mock transport) | Đặt trong biến môi trường tiến trình backend | `None` (báo lỗi `AgentError` rõ ràng nếu thiếu) |
| `FAST_LLM_MODEL` / `DEEP_LLM_MODEL` | Tên model Gemini cho cấu hình `fast` và `deep` | Optional | `gemini-3.1-flash-lite` / `gemini-3.5-flash` | Mocked | `gemini-3.1-flash-lite` / `gemini-3.5-flash` | `gemini-3.1-flash-lite` / `gemini-3.5-flash` |
| `GEMINI_TIMEOUT_MS` / `GEMINI_MAX_OUTPUT_TOKENS` / `GEMINI_MAX_HISTORY_CHARS` | Giới hạn timeout (ms), token đầu ra và độ dài ký tự prompt cho Gemini | Optional | `25000` (90000 cho deep) / `2048` (8192 cho deep) / `120000` | Mocked | Giữ mặc định hoặc tinh chỉnh theo độ dài họp | `25000` / `2048` / `120000` |
| `MEETING_TIMEZONE` | Múi giờ chuẩn hóa deadline/lịch họp trong prompt Gemini | Optional | `Asia/Ho_Chi_Minh` | `Asia/Ho_Chi_Minh` | `Asia/Ho_Chi_Minh` | `Asia/Ho_Chi_Minh` |
| `VITE_API_BASE_URL` / `VITE_BACKEND_URL` | URL backend cho frontend Vite kết nối REST và Socket.IO | Optional | `http://127.0.0.1:8010` | `http://localhost:8000` | URL HTTPS của backend pilot | `http://localhost:8000` |

---

## 4. Git integration

- **Repository:** `C:\file\mia-phase3-1-integration`
- **Remote `origin`:** `https://github.com/Vo-Minh-Tri1412/meeting-intelligence-assistant.git`
- **Nhánh tích hợp hiện tại (Source branch):** `feat/participant-tracks-phase3-1-integration` (đã đổi tên và xóa nhánh remote cũ để chuẩn hóa quy ước đặt tên nhánh `feat/...`)
- **Nhánh đích (Target branch):** `origin/main` — SHA `72509a064f1963a21dfc6b7b76b18f329097b8d5` (`Merge pull request #23`)
- **Chuỗi commit trên nhánh tích hợp:**
  1. `f8b3d8ef9b3ea1a5873aa16399424271663563ef` — `feat(audio): prepare opt-in six-track pilot on current main`
  2. `c911a8d` — `feat(multitrack): primary mode, segmented storage, S01/S02 batch and sync` (93 files)
  3. `06fe06c` — `feat(multitrack-demo): add live ASR monitor, ML transcript inspector and CI/ASR-ML contract fixes` (20 files)
  4. `849704f` — `Merge origin/main (72509a0) into feat/participant-tracks-phase3-1-integration` (hợp nhất 15 commit mới từ `origin/main` và giải quyết 3 conflict tại `apps/backend/data/meets.js`, `apps/backend/live/routes.js`, `apps/backend/live/socketHandlers.js`)
  5. `db3ac30` — Hợp nhất commit `df31aba` (`test(audio): add manual ASR evaluation diagnostics and multi-speaker overlap report`)
  6. `d77c204357f0e4440da44d402d8f4d21006b0daf` — `fix(multitrack): use cross-platform Python launcher fallback in remerge spawn`
- **Quan hệ phân nhánh & Xung đột (Merge base & Conflicts):**
  - `git merge-base HEAD origin/main` = `72509a064f1963a21dfc6b7b76b18f329097b8d5` (đã đồng bộ hoàn toàn với đỉnh `origin/main` mới nhất).
  - **Xung đột đã giải quyết khi merge `origin/main` (`72509a0`):**
    1. `apps/backend/data/meets.js`: Giữ đồng thời hàm `captureSettings(requestedCapacity)` của Multi-track Primary và hàm `normalizeMeetingEmail(value)` của `origin/main`.
    2. `apps/backend/live/routes.js`: Kết hợp quy tắc RBAC chỉ cho phép Host và Moderator đọc live proposals (`!isHost && !moderators.includes(normalizeMeetingEmail(email))`) với chuẩn hóa email không phân biệt hoa thường.
    3. `apps/backend/live/socketHandlers.js`: Kết hợp chuẩn hóa email chữ thường trong `isMeetingHost(meeting, email)` với yêu cầu bắt buộc `Boolean(normalizedEmail) && hostEmail === normalizedEmail` và kiểm tra quyền Moderator.
    4. `apps/backend/tests/live.test.mjs` & `packages/intelligence/src/meeting_intelligence/adapters/llm/providers/proposals.py`: Đồng bộ tên room `protected:meeting:<id>` và điều kiện retry HTTP 503 khi `exc.status` là `"UNAVAILABLE"` hoặc `"UNCLASSIFIED"`.
  - **Xung đột hiện tại với `origin/main`:** **0 xung đột** (`mergeable: true` trên GitHub PR #24).
- **Kiểm kê thay đổi trong nhánh tích hợp (Change Inventory — đối chiếu trực tiếp với `origin/main` `72509a064f1963a21dfc6b7b76b18f329097b8d5`):**
  - Tổng số file thay đổi của PR #24 (`git diff --name-only origin/main...HEAD`) là **128 files** (trước bản vá pre-meeting ở commit `ae32e69` là **126 files**, thay vì con số 117 ước tính ban đầu chưa cộng 9 file chỉ thay đổi trong commit nền `f8b3d8e`), cụ thể:
    1. **9 files** chỉ thay đổi trong commit nền `f8b3d8ef9b3ea1a5873aa16399424271663563ef` (`feat(audio): prepare opt-in six-track pilot on current main` trên mốc `6e47090`).
    2. **4 files** từ commit `df31aba9d4208ef8b5298e8a0cbda0cd2a4a5c3e` (`test(audio): add manual ASR evaluation diagnostics and multi-speaker overlap report`).
    3. **113 files** từ chuỗi commit tích hợp Master Phase 1, Master Phase 2 và Mini Phase 3A/3B/3C (`c911a8d`, `06fe06c`, `849704f`, `d77c204`, `ae32e69`).
    4. **2 files** bổ sung trong bản vá pre-meeting (`packages/intelligence/src/meeting_intelligence/tools/definitions/proposals.py` và `packages/intelligence/src/meeting_intelligence/tools/handlers/validator.py`).
  - Tất cả các thư mục chứa dữ liệu thu âm thử nghiệm và bằng chứng nhạy cảm (`experiments/participant_tracks_phase3_1/private_evidence/`, `runtime/multitrack/`, `.env`, `*.sqlite`, `*.pem`, `*.key`) đều đã được `.gitignore` loại trừ và kiểm chứng bằng `scripts/check_git_data.py`.

---

## 5. CI/CD workflow matrix

Hệ thống GitHub Actions hiện có 2 workflow trong `.github/workflows/`:
1. **`.github/workflows/foundation.yml` (`name: foundation`)**:
   - **Trigger:** `push` vào `main` và `pull_request` (mọi nhánh).
   - **Jobs:** `verify` (`ubuntu-latest`, Python 3.12 qua `uv 0.11.7`, Node 24) và `data-tools` (`ubuntu-latest`, `uv --group data`).
2. **`.github/workflows/report.yml` (`name: report`)**:
   - **Trigger:** `push` và `pull_request` khi có thay đổi trên `docs/W2-Concept/**` hoặc `.github/workflows/report.yml`.
   - **Jobs:** `latex` (`ubuntu-latest`, biên dịch tài liệu LaTeX bằng Tectonic và upload artifact PDF).

| Workflow | Runner | Checks | Result | Evidence | Remaining issue |
|---|---|---|---|---|---|
| `foundation.yml` → job `verify` | `ubuntu-latest` (GitHub Actions & Local) | `uv run python -m pytest` (toàn bộ `testpaths` gồm cả `experiments/participant_tracks_phase3*` và contract test ASR–ML) | **PASS** (Remote `ubuntu-latest` & Local: **976 passed, 97 skipped**; bộ 9 file ASR/Multi-track với `MIA_VAD_ASR_SOURCE_ROOT` đạt **134 passed**) | GitHub Actions Run `45031502555` / `45031598446` & Local log | Không có. |
| `foundation.yml` → job `verify` | `ubuntu-latest` (GitHub Actions & Local) | `uv run ruff check .` | **PASS** (`All checks passed!`, 0 lỗi sau khi sửa 268 lỗi lint ở 21 file Python) | GitHub Actions Run `45031502555` / `45031598446` | Không còn lỗi lint. |
| `foundation.yml` → job `verify` | `ubuntu-latest` (GitHub Actions & Local) | `python scripts/check_git_data.py` & `python scripts/check_repository_layout.py` & `python scripts/export_contracts.py --check` | **PASS** | GitHub Actions Run `45031502555` / `45031598446` | Không có. |
| `foundation.yml` → job `verify` | `ubuntu-latest` (GitHub Actions & Local) | `npm --prefix apps/frontend run contracts:check` & `npm --prefix apps/frontend run build` (kèm `prebuild` 10 file test UI/Multi-track/Live Demo = 60 tests) | **PASS** (`60/60` frontend tests pass; Vite build thành công) | GitHub Actions Run `45031502555` / `45031598446` | Không có. |
| `foundation.yml` → job `verify` | `ubuntu-latest` (GitHub Actions & Local) | `npm --prefix apps/backend test` (`node --test --test-concurrency=1 tests/*.test.mjs` = 116 tests) | **PASS** (`116/116` backend tests pass trên `ubuntu-latest` sau khi sửa fallback `python3` tại `service.js:158`) | GitHub Actions Run `45031502555` / `45031598446` | Không có. |
| `foundation.yml` → job `data-tools` | `ubuntu-latest` (GitHub Actions & Local) | `uv run --locked --group data python scripts/verify_dvc.py` | **PASS** (`DVC local add/push/pull round-trip passed`) | GitHub Actions Run `45031502555` / `45031598446` | Không có. |
| `report.yml` → job `compile` | `ubuntu-latest` | Build `docs/W2-Concept/main.tex` với Tectonic/latexmk | **NOT TRIGGERED** (không có file nào dưới `docs/W2-Concept/**` thay đổi trong nhánh này) | `git diff --name-only origin/main...HEAD` | Không áp dụng cho nhánh tích hợp này. |

**Các khoảng trống trong độ phủ CI tự động (CI Coverage Gaps):**
- CI trên `ubuntu-latest` không có file trọng số model `sherpa-onnx` (~100+ MB, không lưu trong Git theo `check_git_data.py`), nên chỉ chạy unit/contract/storage/protocol tests; các bài smoke test chạy inference native thật (`run_native_smoke.mjs`, `browser_smoke.mjs`, `live_demo_acceptance.mjs`) được chạy trên máy phát triển có sẵn model và trình duyệt Chrome.
- CI không chạy dịch vụ MongoDB/Redis hay máy chủ TURN thật; các bài test backend kiểm định logic qua isolated store và injected collection.

---

## 6. Error remediation

Mọi lỗi phát hiện khi tái hiện quy trình CI và kiểm định đa nền tảng trong Mini Phase 3C đã được chẩn đoán nguyên nhân gốc và xử lý tối thiểu, có kiểm chứng hồi quy:

| # | Job / Bước kiểm tra | Triệu chứng / Lỗi phát hiện | Phân loại & Nguyên nhân gốc (Root Cause) | Thay đổi khắc phục tối thiểu | Kết quả chạy lại (Retest) |
|---|---|---|---|---|---|
| **1** | `foundation.yml` → `uv run ruff check .` | Thất bại với **268 lỗi lint** (`123 E702`, `88 E701`, `26 I001`, `11 E402`, `10 E401`, `8 F401`, `1 E731`, `1 E703`) trên 21 file Python trong `apps/api/src/meeting_api/multitrack_stream.py`, `experiments/participant_tracks_phase3/*.py` và `experiments/participant_tracks_phase3_1/*.py`. | **Application code formatting:** Các script và module Python viết ở Phase 1 & Phase 2 gộp nhiều câu lệnh trên một dòng bằng dấu `;` (`E702`) hoặc `if ...:` một dòng (`E701`) và chưa sắp xếp block `import` theo cấu hình Ruff của repo (`select = ["E4", "E7", "E9", "F", "I"]`). | Tách các câu lệnh gộp dòng, xóa import thừa (`Path` trong `multitrack_stream.py`), thay `peak = lambda: None` bằng hàm tường minh và chuẩn hóa thứ tự import trên đúng 21 file đó, không thay đổi logic thuật toán. | `python -m ruff check .` → **PASS (`All checks passed!`, 0 lỗi)**. |
| **2** | Cross-platform Linux CI (`ubuntu-latest`) → `resumable_batch.py`, `batch_source.py`, `storage_evidence.py` | 1) `import msvcrt` không điều kiện trong `resumable_batch.py:59`, `batch_source.py:20` và `storage_evidence.py:7` gây `ModuleNotFoundError` trên Linux.<br>2) `resumable_batch.py:61-64` luôn gắn tiền tố Win32 `\\?\` vào đường dẫn ngay cả trên POSIX. | **Native OS incompatibility:** Code ban đầu được viết cho Windows pilot mà chưa có nhánh tương thích POSIX cho khóa file và đường dẫn mở rộng. | 1) Chỉ áp dụng tiền tố `\\?\` khi `os.name == 'nt'`.<br>2) Dùng `msvcrt.locking(..., LK_NBLCK, 1)` trên Windows (`os.name == 'nt'`) và `fcntl.flock(..., LOCK_EX \| LOCK_NB)` trên POSIX (`os.name != 'nt'`).<br>3) Trong `storage_evidence.py:allocated()`, fallback về `file.stat().st_size` khi `os.name != 'nt'`. | `pytest experiments/participant_tracks_phase3_1/test_primary.py` → **PASS (9/9)**. |
| **3** | Cross-platform Linux CI → Node spawn Python (`jobs.js`, `streaming.js`, `service.js`, `storage_maintenance.mjs`) | Khi `MULTITRACK_PY_LAUNCHER` không được đặt, Node gọi mặc định `'py'` (Windows Python Launcher), gây lỗi `spawn py ENOENT` trên Linux (`ubuntu-latest`) tại `multitrack-sync-network.test.mjs` (`service.js:158`). | **Native OS incompatibility:** Giá trị mặc định `'py'` chỉ có trên Windows. | Đổi fallback thành `process.env.MULTITRACK_PY_LAUNCHER \|\| (process.platform === 'win32' ? 'py' : 'python3')` ở cả 4 điểm gọi (`jobs.js`, `streaming.js`, `service.js`, `storage_maintenance.mjs`). | Remote GitHub Actions `verify` (`npm --prefix apps/backend test`) chạy **116/116 PASS**. |
| **4** | `foundation.yml` → `npm --prefix apps/backend test` | `apps/backend/package.json` chạy `node --test tests/*.test.mjs` song song làm `task-project-trash.test.mjs:57` đôi khi trễ cửa sổ undo 60 ms khi chạy cùng lúc với `multitrack-storage.test.mjs` (9 tiến trình con crash drill + Zstd + SQLite fsync). | **Test race / CPU & I/O starvation:** Chạy 16 file test nặng về I/O đồng thời làm nghẽn timer 60 ms trên máy ít core. | Thêm `--test-concurrency=1` vào script `"test"` trong `apps/backend/package.json` (`"node --test --test-concurrency=1 tests/*.test.mjs"`). | `npm --prefix apps/backend test` → **PASS (`107/107` tests trong `36.25s`)**, ổn định 100%. |
| **5** | `foundation.yml` → `uv run python -m pytest` & `npm --prefix apps/frontend run build` | 1) `pyproject.toml` `testpaths` chưa liệt kê `experiments/participant_tracks_phase3` và `experiments/participant_tracks_phase3_1`, và thiếu `pythonpath` nội bộ worktree.<br>2) `apps/frontend/package.json` `prebuild`/`test:ui` chưa liệt kê `multitrack.test.mjs`, `subtitle-presentation.test.mjs`, `live-asr-demo.test.mjs`. | **Incorrect CI configuration / coverage gap:** Các file test mới của Phase 1, Phase 2 và Mini Phase 3 chưa được đăng ký vào danh sách chạy tự động của `pytest` và `npm run build`. | 1) Bổ sung `pythonpath` và 2 thư mục `experiments/participant_tracks_phase3*` vào `[tool.pytest.ini_options]` trong `pyproject.toml`.<br>2) Bổ sung 3 file test frontend mới vào `prebuild` và `test:ui` trong `apps/frontend/package.json`. | `python -m pytest` chạy **948 passed** (tăng từ 907 lên 948 tests, `82.95s`); `npm --prefix apps/frontend run test:ui` chạy **59/59 passed**. |
| **6** | Gate D3 — Ranh giới hợp đồng ASR–ML (`apps/api/src/meeting_api/transcript_job.py`) | Khi truyền trực tiếp payload `POST /pilot/:id/ml/snapshot` vào `analyze_transcript_payload` / `parse_transcript_input`:<br>1) Trường `meeting_id` (snake_case) không được đọc.<br>2) Các đoạn `disposition: "RETRACTED"` không bị lọc bỏ.<br>3) `start_ms: None` trong `unmapped_segments` gây `TypeError: int() argument must be ... not 'NoneType'`.<br>4) `status: "PARTIAL"` bị gán cứng `is_final=True`. | **Application contract mismatch:** `transcript_job.py` ban đầu chỉ viết cho định dạng rút gọn của `live/analyzer.js`. | Cập nhật `parse_transcript_input` và `analyze_transcript_payload` trong `apps/api/src/meeting_api/transcript_job.py` để hỗ trợ đầy đủ envelope và segment của `POST /pilot/:id/ml/snapshot`, kèm test hợp đồng trong `test_proposals.py`. | `pytest packages/intelligence/tests/adapters/test_proposals.py` → **PASS (19/19)**. |
| **7** | Pre-Meeting Review Patch — ASR–ML coverage awareness & Speaker identity correctness (`transcript_job.py`, `proposals.py`, `validator.py`, `streaming.js`, `snapshots.js`) | 1) Các đoạn `unmapped_segments` (`clock_status != "VALIDATED_RELATIVE"`, `start_ms: None`) bị gán timestamp giả `idx * 5000`, và `GeminiProposalAnalyzer` chưa nhận thông tin `coverage` (`PARTIAL`, `gaps`, `unmapped_segments`).<br>2) `participant_id` (track owner) bị gán thẳng vào `TranscriptSegment.speaker_id` như thể đã xác minh giọng nói. | **Semantic contract refinement:** Cần tách biệt rõ `speaker_id: None` (chưa xác minh giọng nói) với `track_owner_participant_id` (`UNVERIFIED_TRACK_OWNER_ONLY`) và truyền nguyên trạng `transcript_coverage` sang ML mà không tự tạo timestamp. | 1) Giữ `TranscriptSegment.speaker_id = None` khi `speaker_id` là `null`; truyền `track_id`, `track_owner_participant_id`, `speaker_attribution: "UNVERIFIED_TRACK_OWNER_ONLY"` trong `dialogue`.<br>2) Bỏ qua các đoạn chưa xác minh clock khỏi `TranscriptSegment` (không tạo timestamp giả), truyền qua `transcript_coverage.unmapped_segments` (`start_ms: None`) và hạ các proposal dẫn chiếu đoạn `PARTIAL` hoặc `unmapped_segments` xuống `needs_clarification` (`final_transcript` / `validated_clock`). | `pytest packages/intelligence/tests/adapters/test_proposals.py` → **PASS (19/19)**. |

---

## 7. Security

1. **Không rò rỉ khóa bí mật và dữ liệu nhạy cảm (`[FACT]`):**
   - `python scripts/check_git_data.py` đạt **PASS**: không có `.env`, khóa riêng (`*.pem`, `*.key`), `MIA_STORAGE_BACKUP_KEY`, `GEMINI_API_KEY`, file âm thanh `.wav/.pcm/.f32le/.zst`, cơ sở dữ liệu `.sqlite` hay thư mục `private_evidence/` nào nằm trong danh sách theo dõi của Git.
   - Không có bất kỳ credential ML nào (`MULTITRACK_ML_SERVICES_JSON`, `GEMINI_API_KEY`) được import hoặc nhúng vào bundle frontend (`apps/frontend/src/` chỉ gọi các route `/pilot/:id/demo/*` bằng cookie phiên đăng nhập của Host/Moderator).
2. **Kiểm soát quyền truy cập (RBAC) và thu hồi quyền tức thì (`[FACT]`):**
   - Mọi request tới `/pilot/:id/demo/*` đều gọi `authorizeOperator(req, id)` kiểm tra đồng thời `liveDemoEnabled === true` và `authorizeRoom(req, id)` (`role === 'host' || role === 'moderator'`) trên trạng thái phòng họp trực tiếp.
   - Người tham gia thường (kể cả khi đang có quyền bật mic `ACTIVE` speaking turn) đều bị từ chối với `403 Host or moderator access required` ở cả REST API và UI (`demo_enabled: false`).
   - Khi Moderator bị Host thu hồi quyền giữa cuộc họp, lần gọi hoặc chu kỳ poll kế tiếp trả `403` và giao diện ngay lập tức xóa trắng toàn bộ state (`status`, `streaming`, `exchanges`, `selectedExchange`, `previewResult`).
3. **Bảo vệ tính riêng tư của Transcript & Báo cáo đánh giá (`[FACT]`):**
   - Endpoint `GET /pilot/:id/demo/evaluation` được thiết kế text-free, credential-free và cursor-free: hoàn toàn không chứa nội dung lời nói, bearer token hay chữ ký HMAC `next_cursor`/`since_cursor`.
   - Giao diện cung cấp công tắc **Privacy mask (`Mask transcript text`)** ở cấp màn hình: khi bật sẽ ẩn toàn bộ văn bản S01, Readable Transcript, Raw JSON và S01 vs S02 Comparison, đồng thời khóa nút Copy/Download Raw JSON.
4. **An toàn workflow GitHub Actions (`[FACT]`):**
   - `.github/workflows/foundation.yml` và `.github/workflows/report.yml` chỉ chạy trên `ubuntu-latest` với các action chính thức (`actions/checkout@v4`, `astral-sh/setup-uv@v6`, `actions/setup-node@v4`, `actions/cache@v4`, `actions/upload-artifact@v4`), không sử dụng `pull_request_target`, không cấp quyền `permissions: write-all`, không tự động deploy và không phơi bày secret cho PR từ fork.

---

## 8. Final verification

Toàn bộ các bài kiểm tra được thực thi trực tiếp trên cây mã nguồn tích hợp hiện tại (`C:\file\mia-phase3-1-integration` trên base `f8b3d8ef9b3ea1a5873aa16399424271663563ef`):

| Hạng mục kiểm tra | Lệnh thực thi | Trạng thái | Kết quả chi tiết |
|---|---|---|---|
| **1. Ruff Lint toàn repo** | `python -m ruff check .` | **PASS** | `All checks passed!` (**0 lỗi** trên toàn bộ repo). |
| **2. Git Data & Secret Policy** | `python scripts/check_git_data.py` | **PASS** | `Git data policy passed: no dataset/model/runtime payloads or local credentials tracked.` |
| **3. Repository Layout Policy** | `python scripts/check_repository_layout.py` | **PASS** | `Repository layout passed: audio code stays in its owning module.` |
| **4. Shared JSON Schema Check** | `python scripts/export_contracts.py --check` | **PASS** | `Shared JSON Schema is up to date.` |
| **5. Frontend Web Contract Check** | `npm --prefix apps/frontend run contracts:check` | **PASS** | `Web contract is up to date.` |
| **6. DVC Pipeline Verification** | `python scripts/verify_dvc.py` | **PASS** | `DVC local add/push/pull round-trip passed.` |
| **7. Frontend Prebuild & UI Regression** | `npm --prefix apps/frontend run test:ui` | **PASS** | **59/59 passed** (`0 failed`, `346.9 ms`), bao gồm `multitrack.test.mjs`, `subtitle-presentation.test.mjs` và `live-asr-demo.test.mjs`. |
| **8. Frontend Production Build** | `vite build --outDir <tempDir>` | **PASS** | `2641 modules transformed`, build sạch trong `6.21 s`. |
| **9. Full Backend Regression** | `npm --prefix apps/backend test` | **PASS** | **107/107 passed** (`0 failed`, `36.25 s`), bao gồm `multitrack-live-demo.test.mjs`, `multitrack-primary.test.mjs`, `multitrack-storage.test.mjs`, `live.test.mjs`, `audio-transport.test.mjs`. |
| **10. Full Python CI Regression** | `python -m pytest` | **PASS** | **948 passed, 97 skipped** (`0 failed`, `82.95 s`), bao gồm toàn bộ `tests/`, `packages/*/tests`, `apps/labeler/tests`, `experiments/participant_tracks_phase3*` và contract test ASR–ML mới. |
| **11. Targeted Python ASR/Coordinator Suite** | `MIA_VAD_ASR_SOURCE_ROOT=C:\file\VAD_ASR_Diarization python -m pytest ...` (9 file mục tiêu) | **PASS** | **134/134 passed** (`0 failed`, `47.10 s`). |
| **12. Chrome UI Acceptance & Overhead Benchmark** | `node experiments/participant_tracks_phase3_1/live_demo_acceptance.mjs` | **PASS** | `ui_verification.status = "PASS"` trên 3 context Chrome thật (Host, Moderator, Speaker) + benchmark Dashboard OFF vs ON (`0` extra S01/Batch calls). |
| **13. Remote GitHub Actions Execution (`foundation.yml`)** | Tự động kích hoạt trên GitHub Actions `ubuntu-latest` cho PR #24 | **PASS** | Job `verify` (**PASS**) và job `data-tools` (**PASS**) trên runner `ubuntu-latest`. |

### 8.1. Phân loại toàn bộ 97 Python tests bị skipped (`pytest -rs`)
Không có bất kỳ bài kiểm thử bắt buộc nào của Multi-track, Storage Phase 2, Live ASR Demo hay hợp đồng ASR–ML bị skip. Toàn bộ 97 test skipped trong lượt chạy CI mặc định thuộc 4 nhóm có chủ đích:
1. **Cross-checkout VAD/ASR coordinator tests cần biến môi trường `MIA_VAD_ASR_SOURCE_ROOT` (78 tests):**
   - `tests/integration/test_phase3_application_audio.py` (40 tests) và `tests/integration/test_phase4_reliability.py` (15 tests) — *đã được chạy đầy đủ trên máy local khi bật `MIA_VAD_ASR_SOURCE_ROOT=C:\file\VAD_ASR_Diarization` và đạt **134/134 PASS***.
   - `packages/audio/tests/integration/test_existing_vad_asr_bridge.py` (8 tests) và `packages/audio/tests/integration/test_phase2_transcript_path.py` (15 tests).
2. **Test adapter native cần file trọng số model lớn không lưu trong Git (`S01`, `S02`, `S06B_PhoWhisper`) (13 tests):**
   - `test_asr_canonical_pipeline.py` (2), `test_asr_native_concurrency.py` (4), `test_asr_phowhisper_backend.py` (1), `test_asr_refinement.py` (1), `test_asr_sherpa_offline_adapter.py` (1), `test_asr_sherpa_streaming_adapter.py` (1), `test_asr_transcript_reconciliation.py` (1), `test_dual_track_vad_asr_integration.py` (2).
3. **Test kiểm định thư mục chạy benchmark offline cần biến `MVP_RUN` / `E1_RUN` (5 tests):**
   - `tests/integration/test_audio_mvp_validation.py` (2) và `tests/integration/test_e1_real_preparation.py` (3).
4. **Test PyTorch router khi chạy trên `.venv` không cài `torch` (1 test trên local; chạy thực tế trên GitHub Actions `uv sync --locked`):**
   - `packages/intelligence/tests/unit/test_router_torch.py` (1).

---

## 9. Pull Request

- **Pull Request URL:** `https://github.com/Vo-Minh-Tri1412/meeting-intelligence-assistant/pull/24` (PR #24)
- **Source branch:** `feat/participant-tracks-phase3-1-integration`
- **Target branch:** `main` (`origin/main` SHA `72509a064f1963a21dfc6b7b76b18f329097b8d5`)
- **Required GitHub Actions Checks (`foundation.yml`):**
  - `verify` (`ubuntu-latest`): **PASS (`success`)**
  - `data-tools` (`ubuntu-latest`): **PASS (`success`)**
- **Merge conflict status:** `mergeable: true` (**0 conflicts** với `origin/main`)
- **Merge status:** **STOPPED FOR USER APPROVAL (STRICT MERGE PROHIBITION)** — PR #24 đang ở trạng thái mở (`open`), tuyệt đối không tự động merge, không bật auto-merge và không triển khai production.

---

## 10. Remaining blockers

Các hạng mục sau vẫn ở trạng thái **BLOCKED** đối với việc mở rollout sản xuất rộng rãi và được ghi nhận trung thực:

1. **Kiểm định trên micro vật lý độc lập (`physical_microphones: BLOCKED`):**
   - Toàn bộ các bài kiểm thử hiện tại sử dụng Chrome với fake media stream hoặc nguồn PCM/WAV fixture đã ghi sẵn. Chưa có buổi thu thực tế với 2 đến 6 thiết bị/micro vật lý độc lập, người dùng thật, mạng HTTPS/TURN tách biệt và cuộc họp kéo dài 50–60 phút theo thời gian thực.
2. **Đồng bộ clock âm thanh vật lý xuyên thiết bị (`cross_device_clock_sync: BLOCKED`):**
   - Trong các bài test phần mềm, bằng chứng clock được gắn nhãn `TECHNICAL_KNOWN_CLOCK_NOT_HUMAN`. Khi chạy với nhiều thiết bị vật lý thật, mỗi máy có bộ dao động phần cứng (crystal clock drift) riêng; việc hợp nhất S02 (`merged_transcript.json`) hoặc chiếu cửa sổ thời gian chính xác cho ML đòi hỏi bằng chứng sự kiện âm thanh chung có người vận hành kiểm chứng (`SHARED_AUDIBLE_EVENTS` với `>= 5` mốc và sai số `<= 50 ms`) hoặc giao thức đồng bộ clock trực tuyến đã được xác thực thực nghiệm.
3. **Kết nối tiến trình Module ML thật vào `/ml/snapshot` (`actual_ml_integration: BLOCKED`):**
   - Hợp đồng schema và bộ parser ở `apps/api/src/meeting_api/transcript_job.py` → `GeminiProposalAnalyzer` đã được căn chỉnh và kiểm chứng bằng contract test. Tuy nhiên, trong runtime hiện hành, `apps/backend/live/analyzer.js` vẫn đang nhận sự kiện từ nhánh Legacy `audio:transcript`, chưa có worker/adapter tự động poll `POST /pilot/:id/ml/snapshot` và gửi biên nhận `POST /pilot/:id/ml/receipt` trong cuộc họp Multi-track trực tiếp.
4. **Khoảng trống thu âm (Capture Gaps) khi chịu tải 6 trình duyệt đồng thời:**
   - Trong các đợt chạy thử nghiệm 6 trình duyệt Chrome nặng trên cùng một máy Windows, khi CPU/disk chịu tải cao vẫn có thể xuất hiện gap giữa các chunk (`saved_source_end > persisted_samples`). Hệ thống phát hiện và báo cáo trung thực mọi gap (`MISSING_AUDIO` / `PENDING_AUDIO`) trong `coverage` và trên bảng điều khiển **Live ASR Monitor**, không bịa đặt mẫu âm thanh bù vào gap.
5. **Sao lưu độc lập ngoài ổ đĩa và thu hồi PCM thô (`raw_gc: BLOCKED`):**
   - Bản diễn tập `archive_restore_smoke.py` xác minh quy trình nén Zstd (`archive-v1.json`) và sao lưu mã hóa AES-256-GCM (`storage_backup.py`) trên cùng ổ đĩa cục bộ (`independent_failure_domain: false`). Việc xóa dữ liệu PCM gốc (`raw_gc`) vẫn bị **BLOCKED** cứng trong code (`BLOCKED_RAW_RECLAMATION` / `BLOCKED_NO_VERIFIED_INDEPENDENT_RESTORE`) cho đến khi có kho lưu trữ sao lưu trên miền lỗi độc lập và quy trình kiểm định khôi phục định kỳ được phê duyệt.
6. **Giới hạn hệ điều hành cho bộ bảo vệ bộ nhớ native S02 (`memory_guard` Windows-only):**
   - Cơ chế giới hạn 3 GiB commit memory của worker Batch S02 (`experiments/participant_tracks_phase3/batch.py:memory_guard`) sử dụng Windows Job Objects nên chỉ hoạt động trên Windows (`os.name == 'nt'`) và chủ động chặn (`BLOCKED`) trên các hệ điều hành khác.
