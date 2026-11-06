# Kiểm tra Windows/browser sau bugfix

1. Nếu cửa sổ D2 cũ đang chạy, lưu review đang nhập trước. Bấm Ctrl+C trong cửa sổ launcher để dừng; nếu hỏi dừng batch chọn Y. Không xóa `runtime/dataset_review_d2/reviews.sqlite`.
2. Nhấp đúp `C:\file\meeting-intelligence-assistant\scripts\start_dataset_review_d2.cmd`. Mở `http://127.0.0.1:8765`; nếu trang cũ còn cache, dùng Ctrl+F5.
3. Chọn bộ “Bắt đầu — 20 mẫu”. App có thể resume vị trí trước; dùng Mẫu trước để về **1/20**, kiểm tên `FPTOpenSpeechData_Set002_V0.1_010570.mp3`.
4. Chờ “Audio sẵn sàng phát”. Ở mẫu này phải thấy cảnh báo D1 RMS/peak bằng 0. Bấm phát/replay: thanh tiến độ có thể chạy nhưng **không kỳ vọng nghe lời nói từ nguồn đã đo zero**. Không tăng gain hay chọn A chỉ vì thấy transcript.
5. Chuyển tới **4/20**, kiểm tên `FPTOpenSpeechData_Set001_V0.1_001456.mp3`. Mẫu này có tín hiệu khác zero trong cả decoder Python và browser. Kiểm nút trong app không tắt tiếng, đặt âm lượng phù hợp, rồi phát/pause/tua/nghe lại.
6. Nếu mẫu 4 vẫn không nghe, kiểm tra đúng loa/tai nghe của Windows và Volume mixer: đúng ứng dụng browser không bị mute/âm lượng 0; kiểm tra tab browser có bị mute không. Các trạng thái trong app không đo được tai nghe hoặc mức volume hệ điều hành. Chưa thể kết luận lỗi player chung chỉ từ mẫu 1.
7. Reference phải ở cạnh player trên desktop (hoặc ngay bên dưới trên màn hình nhỏ). Với nhiều bản, không bản nào được tự chọn làm đúng. Nghe và chọn reference đang đối chiếu trước A/B. Không xác minh được thì dùng C/D; D cần text riêng, notes là trường độc lập.
8. Kiểm save/resume/export bằng một review **do chính bạn muốn thực hiện**. Agent chỉ mô phỏng các verdict trên fixture, không yêu cầu bạn gán thử nhãn giả cho dataset. Review là nhận xét cá nhân, chưa phải certified ground truth.

Lỗi tải/codec phải hiện “Không phát được” kèm hướng dẫn, không đổi file khác. Alias `.mp3 1/2/3` có MIME đúng sau restart; chúng không được thêm thành sample độc lập vào starter/full queue. Không cần chạy model hoặc cài ffmpeg.
