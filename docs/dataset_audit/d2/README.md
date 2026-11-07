# D2 — Công cụ nghe và review trên máy

## Mở và dừng trên Windows

1. Trong File Explorer mở `C:\file\meeting-intelligence-assistant\scripts`.
2. Nhấp đúp **`start_dataset_review_d2.cmd`**. Giữ cửa sổ lệnh đang chạy; trình duyệt mặc định sẽ mở `http://127.0.0.1:8765`.
3. Từ đây chỉ dùng giao diện: nghe, chọn kết luận, nhập nội dung, lưu, chuyển mẫu hoặc tải export. Không cần tìm audio, sửa CSV/JSON hay chạy lệnh cho từng mẫu.
4. Khi xong, quay lại cửa sổ lệnh và bấm **Ctrl+C**. Nếu Windows hỏi dừng batch job, chọn **Y**. Review đã bấm Lưu vẫn còn sau khi mở lại.

Cần môi trường `uv` và `.venv` đã có trong repo. Launcher dùng `--locked --no-sync`, không cài thêm dependency. Nếu port 8765 đang được sử dụng, đóng phiên D2 trước đó. Nếu môi trường thiếu hoặc đường dẫn D1 bị chuyển, app báo lỗi; không tự tải dữ liệu hoặc đổi nguồn.

Lệnh tương đương, dùng khi cần chẩn đoán hoặc đổi port:

```powershell
cd C:\file\meeting-intelligence-assistant
uv run --locked --no-sync py -m apps.dataset_review.main
# Ví dụ port khác, không tự mở trình duyệt:
uv run --locked --no-sync py -m apps.dataset_review.main --port 8767 --no-browser
```

## Cách review

- Mặc định **20 mẫu bắt đầu**. Bạn có thể chuyển sang **Toàn bộ D1 — 160 mẫu** bất cứ lúc nào; không phải làm đủ 160.
- Nghe audio bằng nút phát, tua, nghe lại và tốc độ. File phát là đúng byte từ manifest; không thay file, không resample/transcode.
- Đọc transcript. Khi có các bản khác nhau, chọn bản dùng để đối chiếu. **A/B áp dụng cho bản đang chọn**; các reference khác vẫn hiển thị.
- **A — Khớp:** bạn nghe và thấy nội dung đúng với reference đang chọn.
- **B — Sai/thiếu:** có lỗi, thiếu hoặc thêm nội dung đáng kể.
- **C — Không nghe rõ/chưa xác minh:** không đủ cơ sở; không cần đoán.
- **D — Khác:** nhập câu trả lời của bạn. Nội dung không được để trống. Dấu, xuống dòng, dấu câu và khoảng trắng được giữ nguyên sau khi nhập vào ô trình duyệt.
- **Ghi chú thêm** dùng được cho cả bốn lựa chọn và độc lập với câu trả lời D. Nếu chuyển từ D sang A/B/C, nội dung D vẫn còn, kèm thông báo rằng nó không phải kết luận hiện tại; bạn có thể chủ động sửa/xóa.
- Bấm **Lưu nhận xét**, kiểm tra dòng **Đã lưu nhận xét**, rồi chuyển mẫu. Khi có thay đổi chưa lưu, điều hướng hỏi **Ở lại** hoặc **Bỏ thay đổi**. Đóng/refresh trang khi đang sửa cũng có cảnh báo của trình duyệt. Bản nháp chưa bấm Lưu không được bảo đảm phục hồi sau crash.
- App mở lại đúng bộ/vị trí trước đó, hoặc mẫu chưa có review nếu chưa có vị trí lưu. Có thể quay lại để sửa review; sửa không tạo thêm một sample trùng.

Nếu audio lỗi, chọn C/D và mô tả lỗi nếu cần. Nếu chưa có transcript, không chọn A; C/D thích hợp để ghi rõ tình huống. Nếu SHA audio đổi so với D1, app chặn phát file đã đổi. Review cũ có nguồn/reference khác được đánh dấu **có thể lỗi thời**, không tự điền thành kết luận mới. Kiểm tra lại trước khi lưu.

## Lưu trữ và xuất

- Review thật: `runtime/dataset_review_d2/reviews.sqlite`. Không nằm trong dữ liệu nguồn hoặc thư mục D1.
- Mỗi review gồm sample ID, audio hash và nguồn gốc hash, hash reference bundle, reference được chọn, bộ mẫu lúc lưu, verdict, custom response, notes, thời gian UTC, schema version và revision.
- Nếu file không đọc được, vẫn lưu hash D1 và đánh dấu rõ `D1_MANIFEST_SOURCE_UNREADABLE`; không giả vờ đã đo hash mới.
- Vị trí xem được lưu riêng; mở/nghe mẫu không tạo verdict.
- Nút **CSV/JSON/JSONL** xuất mọi review đã lưu, không chỉ bộ đang mở. JSON/JSONL giữ nguyên văn bản. CSV UTF-8 BOM thêm dấu `'` trước ô có nguy cơ thành công thức; đó là lớp bảo vệ export, không sửa nội dung trong SQLite. Dùng JSON/JSONL khi cần round-trip chính xác.
- Khi chuyển starter/full, cùng một sample dùng chung review; `review_set_id` là bộ tại lần lưu gần nhất. Export có cờ `potentially_stale` được đối chiếu với nguồn hiện tại.

## Phạm vi sử dụng

Phát hiện D1 là tự động; review là nhận xét do người dùng tự báo cáo. Review của một người không tự trở thành ground truth được chứng nhận hoặc giấy phép dùng dataset. Tool không sửa nhãn gốc, không đổi quyết định D1, không chạy model/benchmark và không kích hoạt route production.

App chỉ bind `127.0.0.1`, không có telemetry, CDN, font/API ngoài hoặc cloud service. Thiết kế dành cho chủ máy và môi trường local đáng tin, không phải dịch vụ nhiều người dùng trên LAN/Internet. Native browser có thể không hỗ trợ một số codec; lỗi được hiển thị để ghi nhận, không âm thầm thay audio.

## Bằng chứng bàn giao

- `IMPLEMENTATION_REPORT.md`, `RELEASE_GATE.md`: phạm vi, kết quả và giới hạn.
- `TEST_MATRIX.md`, `TEST_LOGS.txt`, `TEST_RESULTS.xml`: kiểm thử và lệnh thực tế.
- `STARTER_SELECTION.json`: 20 sample ID, seed và thành phần thực tế, không có text transcript.
- `UI_FIXTURE.png`: ảnh kiểm thử giao diện bằng dữ liệu **tổng hợp**, không phải kết quả review D1.
- `D2_GIT_DIFF.txt`, `GIT_STATE.json`, `OUTPUT_MANIFEST.json`: thay đổi riêng D2, trạng thái Git và checksum deliverables.

Các server dùng để kiểm thử đã được dừng sau xác minh. **Chưa thực hiện human review trên queue thật; database thật có 0 review tại bàn giao.**
