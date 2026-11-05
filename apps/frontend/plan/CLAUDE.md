# CLAUDE.md — Meeting Intelligence Assistant (chỉ làm UI)

## Mục tiêu dự án
Web họp online / upload audio. Một model AI (gắn qua API) tóm tắt cuộc họp, đưa ra gợi ý, đề xuất Task / Event để người dùng duyệt, và lên lịch cá nhân.

## Phạm vi của Claude trong repo này: CHỈ XÂY DỰNG UI
- Chỉ tạo/sửa file trong `apps/frontend/src/` (components, hooks, mock, styles) và `tailwind.config.js`, `index.html`.
- **Không** viết backend, ASR, LLM, WebRTC signaling, database, schema SQL, API thật.
- Mọi dữ liệu lấy từ `apps/frontend/src/mock/*.js`. Khi cần gọi AI/ASR, tạo hàm giả trả về mock, ghi chú `// TODO: nối API thật`.
- Không đổi file trong `packages/`, `apps/server/`, `docs/*.tex`.
- Không cài thư viện mới nếu chưa hỏi người dùng (đã có: React, Vite, Tailwind, DaisyUI, lucide-react).

## Nguồn thiết kế (đọc trước khi làm)
- `ai-panel-design.md` là chuẩn duy nhất về layout, thành phần và class của AI Panel, thanh kéo, màu sắc. Nếu mâu thuẫn với gợi ý của Claude, theo file này.
- `ui-pages-plan.md` là kế hoạch cho trang Menu (Lịch, Lịch sử họp), trang phát Video/Audio, hộp thoại Tạo cuộc họp / Upload, các giai đoạn làm và cấu trúc file. Làm theo thứ tự giai đoạn trong file này.

## Các trang
| Route | Trang |
|---|---|
| `/calendar` | Menu · Lịch / Events |
| `/history` | Menu · Lịch sử họp (tab: cuộc họp online, video/audio đã tải lên) |
| `/meeting/:meetingId` | Cuộc họp online + AI Panel |
| `/media/:mediaId` | Trang phát video/audio + AI Panel (`mode="media"`, đồng bộ transcript với trình phát) |

Bấm cuộc họp online trong lịch sử → mở rộng hiện các event đã tạo. Bấm video/audio đã tải lên → chuyển `/media/:id`.

## Stack
React + Vite, JSX, Tailwind CSS, DaisyUI (theme `meeting`), lucide-react cho icon.
Router: `react-router-dom` **chưa được phép cài** cho đến khi người dùng xác nhận (xem câu hỏi 1 trong `ui-pages-plan.md`). Chưa xác nhận thì dùng router đơn giản bằng state.

## Màu chủ đạo
- Primary `#2F3C7E`, Slate/Neutral `#2B3440`.
- Nền cuộc gọi `#1B2029`; nút trên khay `#3A4455`; nút kết thúc `#E53935`.
- Trên nền tối dùng `primary-300` (`#8A97D8`) cho icon/chữ nhấn, không dùng `#2F3C7E`.
- Dùng token DaisyUI (`bg-primary`, `bg-neutral`, `btn-success`...) trước; chỉ dùng HEX tùy ý khi chưa có token. Không hard-code màu rải rác.

## Layout
- Hai cột: Cuộc gọi | Sidebar, mặc định 70/30, **kéo được** qua `ResizableSplitter` (min sidebar 320px, max 60%, lưu `localStorage`, double-click reset, hỗ trợ phím mũi tên, `role="separator"`).
- < 1024px: Sidebar thành drawer.
- Sidebar: tab switcher (cố định) / nội dung (cuộn) / AI Status Bar (cố định đáy).

- TopBar dùng chung mọi trang: `bg-neutral text-neutral-content`, gồm ☰/logo, ô nhập mã tham gia, nút "Tạo cuộc họp mới", nút "Upload", menu tài khoản. Sidebar Menu có 2 mục (Lịch/Events, Lịch sử họp) dạng icon trong viên thuốc + nhãn.
- Trang `/media`: cột trái là trình phát, cột phải là AI Panel; cùng `ResizableSplitter` với `/meeting`.

## Hình dạng thành phần (tham khảo Google Meet / Zoom / Skype)
- Khay điều khiển nổi, bo tròn hoàn toàn; mic/cam là split-button (▲ chọn thiết bị + icon); nút Kết thúc là viên thuốc đỏ.
- Tab dạng pill; nút `rounded-full`; thẻ và ô video `rounded-2xl`.
- Khi tắt camera: avatar tròn chữ cái đầu.

## Quy ước code
- Mỗi component một file, `PascalCase.jsx`; hook `useXxx.js`.
- Chỉ function component + hooks. Props rõ ràng, không nhét logic nghiệp vụ vào UI.
- Giao diện tiếng Việt; tên biến/hàm tiếng Anh.
- Truy cập: nút icon có `aria-label`, thao tác bằng phím được, tương phản đủ, tôn trọng `prefers-reduced-motion`.
- Responsive từ 360px; kiểm tra cả khi kéo splitter về min/max.
- Không `console.log` còn sót; không comment code chết.

## Lệnh
- `npm run dev` — chạy thử
- `npm run lint` — kiểm tra lint
- `npm run build` — build kiểm tra lỗi

## Cách làm việc
1. Đọc `ai-panel-design.md` + mock liên quan.
2. Làm từng component nhỏ, chạy `npm run lint` sau mỗi nhóm file.
3. Báo ngắn gọn: file đã tạo/sửa và phần còn thiếu.
4. Việc ngoài UI → dừng lại và hỏi người dùng, không tự làm.
