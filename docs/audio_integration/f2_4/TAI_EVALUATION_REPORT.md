# Báo cáo Kiểm thử & Phân tích Lỗi ASR / Diarization (Họp dài & Phỏng vấn 19p)

- **Người thực hiện:** Nguyễn Tấn Tài (`JinnXD`)
- **Ngày cập nhật:** 2026-11-18
- **Phạm vi:** Kiểm thử thủ công trên `841` thẻ (`734` thẻ Livestream/Họp dài + `107` thẻ Phỏng vấn xin việc 19p) và đối chiếu với bản gán nhãn đa người nói Label Studio mới (`791` thẻ, `6` người nói, `43` cặp chồng lời).

---

## 1. Tổng quan Dữ liệu & Điểm khớp từ thủ công

| Bộ dữ liệu | Thời lượng | Số thẻ GT chấm (`crop`) | Điểm khớp trung bình | Cấu trúc người nói (Label Studio) | Ghi chú trạng thái |
|---|---:|---:|---:|---|---|
| **Livestream · Họp dài** (`Alex Viễn`) | `1559.65 s` (~26p) | `734 / 734` | **`85.48%`** | Bản cũ: `100% S1` (`734` câu)<br>Bản chuẩn hóa mới (Task 13): **`791` câu, 6 người nói** (`S1: 307, S2: 433, S3: 15, S4: 6, S5: 3, S6: 1, Unknown: 26`) | Có `39` thẻ `< 50%` (`12` thẻ `0%`). Bản Label Studio mới đã thêm `59` lượt lời ngắn/đè lời (gồm `8RTC7`), sửa text `60` câu, chỉnh biên `20` câu. |
| **Interview · Phỏng vấn xin việc** (`19p`) | `1144.93 s` (~19p) | `107 / 107` | **`67.62%`** | **4 người nói đã verify** (`S3: 53, S2: 40, S1: 8, S4: 6`) | Có `20` thẻ `< 50%` (`12` thẻ `0%`), `25` thẻ `< 60%`. |

> **Lưu ý phương pháp:** Kết quả trong `tai_livestream_crop_export.json` và `tai_interview_crop_export.json` được chạy ở chế độ `isolated S02 crop` (`S02_OFF_INT8_T4` với `80 ms` pre/post-roll trên từng khoảng `[start, end]` của GT, không bật VAD/diarization nên `displayed_speaker = UNKNOWN`).

---

## 2. Đối chiếu trực tiếp với 3 lỗi đại diện Quân nêu

1. **`live_0035` (`52.466s–53.800s`, nhóm lỗi tên riêng / từ lóng domain):**
   - **GT:** `"hôm nay hôm nay tôi cam ăn thử thách"` (`S1`)
   - **S02 Prediction:** `"HÔM NAY HÔM NAY TÔI CHO ĂN THỬ THÁCH"` (`8/9` từ khớp = `88.89%`).
   - **Nguyên nhân:** Tên riêng/nickname `"cam"` (và tương tự là `"tabi"`, `"Huy"`, `"Hiếu"`, `"Vũ Thị Hiền"`, `"Bảo Lâm"`, `"Unilever"`, `"OMO"`, `"Comfort"`, `"XHR"`) nằm ngoài phân phối ngữ cảnh phổ thông của bộ decoder greedy `S02_OFF_INT8_T4`, bị kéo về từ đồng âm có xác suất ngôn ngữ cao hơn (`"cam"` → `"CHO"`, `"tabi"` → `"TA ĐI"` / `"TAMBI"`).

2. **`live_0309` (`653.533s–656.533s`, nhóm lỗi lượt đáp / từ chuyển lượt):**
   - **GT:** `"chưa đúng không vâng em chỉ vào xem SAO"` (`S1`)
   - **S02 Prediction:** `"CHƯA ĐÚNG KHÔNG VÀ EM CHỈ CÓ XEM SAO"` (`7/9` từ khớp = `77.78%`).
   - **Nguyên nhân:** Khi có chuyển lượt hoặc từ đệm đáp lời nhanh (`"vâng em chỉ vào"`), âm đầu bị nuốt hoặc nối âm nhanh khiến S02 biến `"vâng ... vào"` thành `"VÀ ... CÓ"`.

3. **`8RTC7` (`293.857s–294.952s`, nhóm lỗi ngắt lời / chồng lời giữa 2 người nói):**
   - **GT trong Label Studio Task 13:** `"không anh"` (`S1`, thời lượng `1.095 s`), nằm **lọt hoàn toàn bên trong** câu `b6G30` (`292.923s–296.980s`, `S3`: `"đấy là cái khác thôi còn đâu là ý là livestream của anh hiếu"`).
   - **Nguyên nhân hệ thống:** Trong toàn bộ Task 13 có **`43` cặp câu chồng lấp thời gian** và **`59` lượt lời ngắn** (median `1.64 s`, ngắn nhất `0.37 s`) mới được tách ra khi gán nhãn đa người nói. Trên một kênh âm thanh trộn duy nhất (single-channel mix), cả cửa sổ trượt cố định (`W = 2.0 s, S = 1.5 s`) lẫn VAD đơn kênh đều gộp chung tiếng của `S3` và tiếng chêm `"không anh"` của `S1` vào cùng một cửa sổ/segment. Khi chỉnh padding/chunking trên 1 kênh để bắt được câu chêm ngắn như `8RTC7`, biên cửa sổ trượt của các câu dài liền kề bị xê dịch và sinh regression như Quân đã gặp.

---

## 3. Năm nhóm lỗi cốt lõi phát hiện từ 2 bộ dữ liệu

### Nhóm 1: Tràn biên / Lệch timestamp giữa các câu liên tiếp (đặc biệt nặng ở `pv_xin_viec_19p`)
Khi biên GT cắt hơi sớm hoặc trễ ở các câu nói liền hơi, phần đầu của câu sau bị hút vào cuối prediction của câu trước, còn câu sau bị cắt ngang âm tiết đầu gây đoán sai dây chuyền:
- `pv_0029` → `pv_0030`: cụm `"RỒI LÀ VỀ CÁC CHI TIẾT VỀ SẢN PHẨM"` của `pv_0030` bị nằm ở cuối prediction `pv_0029`; sang `pv_0030` chỉ còn `"BÂY GIỜ CHƯƠNG TRÌNH DIỄN RA THEO TỪNG TUẦN"` (`41.2%`).
- `pv_0054` → `pv_0055`: cụm `"VÀ CÁC KỸ NĂNG VỀ"` bị hút vào cuối `pv_0054`, làm `pv_0055` mất đầu câu (`57.8%`).
- `pv_0062` → `pv_0063`: 10 từ đầu của `pv_0063` (`"EM CẢM THẤY BẢN THÂN CỦA MÌNH LÀ MỘT NGƯỜI"`) nằm ở cuối `pv_0062`; câu `pv_0063` bị cắt đúng giữa chữ `"năng động"` nên S02 đoán thành `"SAO KHÔNG LAO ĐỘNG"` (`57.6%`).
- `pv_0026` (`198.65–199.14s`, GT: `"Dạ vâng."`) bị lệch hẳn sang `pv_0027` (`199.19–200.22s`, S02 ra `"DẠ VÂNG"`), còn `pv_0026` nhận đuôi `"CỦA EM"` của câu trước (`0%`).

### Nhóm 2: Lượt đáp cực ngắn (`< 1.2s`) và ảo giác phụ đề (Subtitle Hallucination)
- **Ở `họp dài`:** `24 / 39` câu có điểm `< 50%` là các đoạn ngắn `< 1.2s` (`live_0033` `"nọ"` → `"RỒI"`, `live_0164` `"nhanh"` → `"NHÂN TÌNH"`, `live_0272` `"cái cái"` → `"GHÊ"`).
- **Ở `pv_xin_viec_19p`:** Các lượt đáp ngắn (`"Dạ."`, `"Vâng ạ."`, `"Ok."`) hoặc khoảng ngập ngừng bị S02 đoán thành các cụm từ quen thuộc trong phụ đề YouTube:
  - `pv_0078` (`845.72–853.95s`, khoảng ngập ngừng trước khi ứng viên trả lời ở đầu `pv_0079`) → S02 xuất **`"ĐĂNG KÝ KÊNH"`** (`0%`).
  - `pv_0003` (`"Vâng, em cảm ơn ạ."`) → **`"START"`** (`0%`).
  - `pv_0039` (`"Dạ."`) → **`"THỜI GIAN GÌ EM"`** (`0%`).
  - `pv_0090` (`"Ok."`) → **`"ĐỒNG CHÍ"`** (`0%`).

### Nhóm 3: Ký tự rác `<` ở cuối câu của S02 Zipformer (`17` câu trong `họp dài`)
S02 sinh ký tự `<` ở cuối câu hoặc nuốt trọn câu ngắn:
- `live_0014` (`0.80s`, `"thuần túy FC thuần túy"`) → `"<"` (`0%`)
- `live_0049` (`"...LẤY CÁI ĐÔ<"`), `live_0073` (`"...LÀM NHƯ<"`), `live_0077` (`"...VÒNG VÒNG<"`), `live_0206`, `live_0226`, `live_0244`, `live_0248`, `live_0324`, `live_0332`, `live_0358`, `live_0416`, `live_0495`, `live_0503`, `live_0561`, `live_0618`, `live_0687`.

### Nhóm 4: Tên riêng, thương hiệu và từ mượn tiếng Anh
- **Họp dài:** `"short"` → `"SHOP"` (`live_0012`), `"FC"` → `"SCT"` (`live_0013`), `"donate"` → `"ĐẤY"` (`live_0077`), `"content"` → `"QUAN TÂM"` / `"CON ĐEN"` (`live_0086`, `live_0117`), `"building"` → `"BIUT TIM"` (`live_0276`), `"source"` → `"SỤC"` / `"XUỘC"` (`live_0269`, `live_0271`), `"Facebook Gaming"` → `"FACEBOOK GÂY MINH"` / `"EM MINH"` (`live_0582`, `live_0583`), `"BA shot"` → `"MA SÓT"` (`live_0510`).
- **Phỏng vấn:** `"Vũ Thị Hiền"` → `"EM XIN ANH VỀ"` (`pv_0008`), `"Tiếp thị Bảo Lâm"` → `"KHÔNG LẤY GÌ"` (`pv_0023`), `"OMO và Comfort của Unilever"` → `"SẢN PHẨM Ô"` (`pv_0024`), `"PG ... Unilever"` → `"PC ... NHÀ CŨNG NHƯ"` (`pv_0029`), `"XHR"` → `"Y"` (`pv_0031`), `"upsell"` → `"THEO SALE"` (`pv_0055`), `"anh Đồng"` → `"THÊM"` (`pv_0056`).

### Nhóm 5: Sai lệch từ nhãn CapCut cũ đã được khắc phục trong bản Label Studio 791 câu
Có ít nhất `6` câu trong `họp dài` bị điểm thấp trên bản `734` câu chỉ vì nhãn CapCut gốc sai, và sau khi chuẩn hóa lại trong Task 13 (`791` câu) thì độ khớp tăng `>= 20%`:
- `live_0044`: GT CapCut cũ `"check 50% Ra đi ăn"` (`40%`) → GT Label Studio mới `"trích 50% Ra đi ăn"` (`80%` so với S02 `"TRÍCH NĂM PHẦN TRĂM RA LÀ ĐI ĂN"`).
- `live_0086`: `"thần Thúy"` (`40%`) → `"thuần túy"` (`60%`).
- `live_0517`: `"rồi và mình"` (`33.3%`) → `"rồi"` (`100%`).

---

## 4. Kết luận cho hướng tiếp cận Multi-Track Pilot & Bước tiếp theo

1. **Vì sao thu âm đa kênh (Multi-Track per participant) giải quyết tận gốc bài toán Diarization & `8RTC7`:**
   - Trên luồng 1 kênh trộn (`họp dài` có 6 người nói và `43` cặp chồng lời), câu chêm ngắn như `8RTC7` (`"không anh"`) bị đè lên giọng người đang nói chính (`b6G30`), làm cả vector embedding 256-D lẫn VAD 1 kênh bị nhiễu.
   - Khi thu riêng từng kênh mic như bản pilot 6-track (`f8b3d8e`), mỗi kênh chỉ chứa giọng của 1 người: VAD và cửa sổ cắt (`<= 20 s`) trên từng kênh hoạt động độc lập, không còn hiện tượng sửa câu chêm của người A làm hỏng cửa sổ trượt của người B.
2. **Các điểm cần xử lý ngay cho buổi test Pilot 6 kênh và pipeline ASR:**
   - **Hậu xử lý token rác `<` và lọc ảo giác khoảng lặng (`"ĐĂNG KÝ KÊNH"`, `"START"`):** Cần strip ký tự `<` bất thường từ decoder S02 và kiểm tra năng lượng âm thanh (RMS/VAD speech ratio) trên các đoạn ngắn để chặn hallucination khi người nói chỉ ngập ngừng/thở.
   - **Kiểm soát lọt âm loa ngoài (Crosstalk) trong ma trận 6 thiết bị:** Khi test các trường hợp dùng `mic + loa ngoài` (người 2, 4, 5, 6), cần kiểm tra xem tiếng phát ra từ loa có vượt ngưỡng VAD của mic người đó hay không (nếu có sẽ sinh câu trùng lặp giữa 2 track).
