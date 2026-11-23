# Kiểm thử Live ASR trên PR #25

## Hai WAV qua trình duyệt và worker native

Chạy từ thư mục gốc repository với Node 24, Chrome, các npm dependency của hai app, Python venv có Sherpa-ONNX, VAD, S02 và model local. Hai đối số cuối là hai file WAV tiếng nói khác nhau. Chọn file người kiểm thử có quyền sử dụng. Harness dùng cổng loopback 19052 và tạo một thư mục riêng cho mỗi lần chạy.

```powershell
$env:MULTITRACK_RUNTIME_VENV = (Resolve-Path (Read-Host 'Thu muc venv ASR')).Path
$env:MIA_ASR_MODELS_DIR = (Resolve-Path (Read-Host 'Thu muc models chua S01_Zipformer_30M va S02')).Path
$env:MIA_VAD_ASR_SOURCE_ROOT = (Resolve-Path (Read-Host 'Thu muc source VAD_ASR_Diarization')).Path
$env:MULTITRACK_S01_PREWARM = 'true'
$wavA = (Resolve-Path (Read-Host 'File WAV A')).Path
$wavB = (Resolve-Path (Read-Host 'File WAV B')).Path
node experiments/participant_tracks_phase3_1/native_room_qa.mjs "$wavA" "$wavB"
```

Có thể đặt `MIA_CHROME_EXECUTABLE` nếu Chrome nằm ngoài đường dẫn mặc định. Mỗi tiến trình Chrome nhận một WAV làm microphone ảo, có session fixture riêng và mở cùng URL `/meet/<meeting_id>`. Dữ liệu đi qua AudioWorklet, socket, commit PCM, native S01 và StreamingJournal. Harness so từng dòng DOM với track, segment ID, revision và text journal. Sau End Meeting, harness đối chiếu individual S02 với audio đã seal và phát từng track trên trình duyệt host và kiểm tra đồng hồ phát tiến lên. Hai tài khoản fixture chỉ tồn tại trong server loopback của lần chạy.

Kết quả đạt khi lệnh thoát 0. Mở `result.json` và `room.png` trong thư mục `private_evidence/room-…` mà lệnh in ra. JSON chứa executable Python do worker báo, hash đầu vào, các dòng S01 quan sát được, trạng thái và hash từng track S02. Dữ liệu, profile Chrome và ảnh chỉ lưu cục bộ. Text có thể thay đổi theo audio và điểm dừng ghi. Chạy regression cho snapshot và recovery bằng lệnh sau.

```powershell
$env:VIRTUAL_ENV = $env:MULTITRACK_RUNTIME_VENV
node --test --test-concurrency=1 apps/backend/tests/*.test.mjs apps/frontend/tests/*.test.mjs
py -m pytest -o addopts= -q
```

## Hai tài khoản và hai microphone vật lý

1. Dùng cấu hình web trong README của repository, MongoDB và session đăng nhập thật. Đặt các đường dẫn model/venv ở trên cho tiến trình backend, cấp thư mục ghi đủ dung lượng, và đặt `MULTITRACK_MIC_CAPACITY` ít nhất 2. Muốn xem thêm panel snapshot/coverage thì đặt `MULTITRACK_LIVE_DEMO_ENABLED=true` trước khi chạy backend. Tạo meeting mới khi capture bị tắt phải trả lỗi. Thiếu native model phải hiện lỗi S01 trong phòng. Upload Audio vẫn có entrypoint riêng.
2. Host tạo một meeting từ workspace chuẩn. Từ hai profile trình duyệt hoặc hai thiết bị, đăng nhập hai tài khoản có membership và mở cùng liên kết mời. So UUID trên cả hai giao diện. Kiểm tra hai phía nghe được nhau và thấy trạng thái peer. Nếu không, lưu UUID, URL, kết quả `GET /meeting/<id>/capture-mode` và lỗi join/signaling đã bỏ thông tin nhạy cảm. Ghi `MODULE1_SHARED_ROOM=FAIL` nếu tái hiện được trên hai tài khoản. Chỉ một UUID được dùng trong toàn bài.
3. Mỗi người dùng `Join audio meeting`, `Raise hand`. host phê duyệt. Mỗi người chọn đúng microphone, cấp quyền trình duyệt qua HTTPS hoặc localhost, xác nhận consent rồi chọn `Authorize and start recording`. Nói hai câu khác nhau, có một đoạn chồng tiếng và một khoảng nghỉ. Trên màn hình host, ghi lại hai track ID, owner, PARTIAL → FINAL, revision, nội dung, backlog và gaps. Participant thường chỉ thấy thông tin recording được cấp quyền.
4. Thử ngắt kết nối một người đang nói và vào lại bằng cùng tài khoản. Kiểm tra cảnh báo epoch cũ, grant/consent mới, sample bounds và các khoảng thiếu. So các FINAL sau reconnect theo segment ID và revision. Audio đã ACK phải còn truy xuất được. Clock chưa xác minh có thể chặn merge.
5. Host chọn `End Meeting`. Đợi Batch rời QUEUED/RUNNING. Đọc individual transcript và thử playback của cả hai track. Track lỗi phải có trạng thái riêng. Chỉ chấp nhận timeline merged khi có bằng chứng clock hợp lệ. Lưu kết quả nghe/nhìn theo từng thiết bị trước khi đánh dấu `REAL_MICROPHONES` và `MODULE1_SHARED_ROOM`.
6. Với credential thật và được phép gửi nội dung cuộc họp, host dùng nút phân tích trong panel ML. Đối chiếu source refs và revision của proposal, request ID và hash của receipt, cùng trạng thái external inference. Preview, fixture receipt hoặc chỉ có `DELIVERED_TO_ML` chưa chứng minh Gemini chạy. Không có key thì panel hiển thị `GEMINI_NOT_CONFIGURED`. Việc tạo task/event cần host phê duyệt.

## Phạm vi bằng chứng

Hai WAV qua hai browser chứng minh đường capture, model và hiển thị trên chính route của ứng dụng. Ghi riêng kết quả microphone vật lý, đăng nhập/roster/peer media thực và Gemini có credential. Bài này không đo WER, throughput tối đa, latency dài hạn hay sức chịu tải nhiều giờ.
