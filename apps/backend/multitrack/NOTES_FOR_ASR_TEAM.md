# Ghi chú cho nhóm ASR — màn hình call multi-track mới

Từ commit này, `/meet/:id` của cuộc họp `MULTITRACK` mở **màn hình call mới**
(`apps/frontend/src/components/meeting/call/MultiTrackCall.jsx`). Màn hình QA cũ vẫn giữ nguyên.

## Màn hình QA cũ (MultiTrackRoom)
- Mở bằng **`/meet/:id?qa=1`** — giữ nguyên toàn bộ: Raise hand / Approve / consent / Start recording,
  S01 progress, tracks/epoch/chunk, gaps, clock evidence import, ML panel, demo panel, S02, export ZIP.
- Một tài khoản chỉ được **một** session pilot mỗi phòng → muốn dùng `?qa=1` thì rời màn hình call trước.

## Thay đổi backend (`apps/backend/multitrack`)
1. **Mở mic tự động** — socket event mới `pilot:open-mic {meeting_id}` → `{turn_id, approved}`:
   - Tạo turn như `pilot:request-turn` (đánh dấu `auto: true`) và **tự cấp quyền** khi còn slot mic
     (`micCapacity` của phòng và `MULTITRACK_MIC_CAPACITY` toàn server). Hết slot → turn chờ.
   - Khi turn kết thúc (`end-turn`, `pilot:flush`, disconnect) → `promoteWaiting()` cấp cho turn chờ lâu nhất.
   - Mic tắt = client `flush` (turn kết thúc `FLUSHED`). Mỗi lần bật mic = turn mới + track/epoch mới.
   - `pilot:request-turn` / `pilot:approve-turn` **không đổi** (màn hình QA vẫn dùng).
   - Hàm thuần mới: `openMic`, `promoteWaiting`, `activeGrants` trong `turns.js`.
2. **Quyền xem transcript trực tiếp** (quyết định sản phẩm): `GET /pilot/:id/streaming` giờ cho **mọi người
   trong roster** (trước đây chỉ host/moderator). `/transcripts`, `/export.zip`, `/audio/*`, `/clock-audio/*`,
   demo endpoints **vẫn chỉ operator**. Mọi người trong phòng join `protected:meeting:<id>` để thấy đề xuất AI;
   duyệt/bỏ đề xuất vẫn chỉ host (`live/socketHandlers.js`). Test cũ đã sửa theo:
   `multitrack-cutover-qa`, `multitrack-live-demo`, `multitrack-network`.
3. `pilot:status` có thêm `mic_on`, `waiting`, `moderators`; `roster` trả cho mọi người (để hiện danh sách).
4. Hook `onJobStatus(id, status, state)` khi batch S02 tới trạng thái cuối → web gửi thông báo cho host.

## Giao diện mới dùng gì
- WebRTC: thêm **video** (camera chỉ gửi cho người khác, **không ghi**); audio chỉ gửi khi đang ghi.
- Thu âm vẫn dùng `MultiTrackCapture` (`hooks/multiTrackCapture.js`) như cũ, không sửa.
- Phụ đề: poll `/pilot/:id/streaming` mỗi 2s. Host có panel **Diagnostics** (tracks, epoch, clock, gaps, job).

## Lỗi S01 đã gặp khi chạy thật (2026-11-24)
- `BLOCKED: … 'sherpa-onnx' is not installed` → máy host phải chạy
  `uv sync --locked --all-packages --extra asr --group data` (bước 1 README).
- `BLOCKED: FileNotFoundError … 'Tư duy t\xadnh toán'` → worker S01 đọc stdin ở chế độ text (cp1252 trên
  Windows) nên hỏng đường dẫn có dấu. Đã sửa: `streaming.js` chạy Python với `-X utf8` (giống batch S02/remerge).
