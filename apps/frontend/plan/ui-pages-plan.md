# Kế hoạch UI — Trang Menu & Trang phát Video/Audio

> Phạm vi: chỉ giao diện (React + Tailwind + DaisyUI, theme `meeting`), dữ liệu mock.
> Bám theo `ai-panel-design.md` (v3) cho màu sắc, nút bấm, thanh kéo và 4 tab bên phải.
> Phác thảo gốc: 3 bản vẽ tay của bạn (menu-lịch, menu-lịch sử, trang phát) + giao diện Google Meet làm tham chiếu.

---

## 1. Sơ đồ trang và route

```
/                     → chuyển hướng sang /calendar
/calendar             → Menu · Lịch / Events
/history              → Menu · Lịch sử họp  (2 tab con)
   ├─ ?tab=online     →   Cuộc họp online đã diễn ra
   └─ ?tab=uploads    →   Video/Audio đã tải lên
/meeting/:meetingId   → Trang cuộc họp online (đã có thiết kế trong ai-panel-design.md)
/media/:mediaId       → Trang phát video/audio (+ AI Panel bên phải)
```

Luồng chính:

```
Menu ── Tạo cuộc họp mới ──► (modal: tên, dự án) ──► /meeting/:id
Menu ── Upload ──► (modal: chọn file, tên, dự án, tiến trình) ──► /media/:id
Lịch sử ─ thẻ cuộc họp online ─ bấm ─► mở rộng, hiện các event đã tạo trong cuộc họp
Lịch sử ─ thẻ video/audio ──── bấm ─► /media/:id
Lịch ─ bấm ngày ─► danh sách event của ngày (panel dưới lịch)
```

> **Cần bạn quyết định (xem mục 9):** dùng `react-router-dom` (phải cài thêm) hay tự làm router đơn giản bằng state.

---

## 2. Khung chung của trang Menu (AppShell)

Theo bản vẽ: thanh trên cùng gồm các ô, sidebar trái 2 nút, vùng nội dung bên phải.

```
┌───────────────────────────────────────────────────────────────────────────────┐
│ ☰ Logo │ [ ⌨ Nhập mã hoặc đường liên kết   (Tham gia) ] │ (+ Tạo cuộc họp mới) │ (⬆ Upload) │ 👤 tai.khoan@... │
├────────┬──────────────────────────────────────────────────────────────────────┤
│  📅    │                                                                      │
│ Lịch/  │              VÙNG NỘI DUNG (thay đổi theo route)                     │
│ Events │                                                                      │
│        │                                                                      │
│  🕐    │                                                                      │
│ Lịch sử│                                                                      │
│  họp   │                                                                      │
└────────┴──────────────────────────────────────────────────────────────────────┘
```

**Thanh trên (TopBar)** — nền `bg-neutral` (#2B3440), chữ `neutral-content`, cao 56px, dùng chung cho cả Menu, Cuộc họp và Trang phát để cùng một nhận diện.

| Ô (theo bản vẽ) | Thành phần | Ghi chú |
|---|---|---|
| Ô nhỏ trái | Nút ☰ + logo | Bấm ☰ để thu/mở sidebar |
| Ô rộng giữa | Ô nhập mã / đường liên kết + nút "Tham gia" | Học theo Google Meet. *Giả định:* bản vẽ để trống ô này; nếu bạn muốn dùng việc khác hãy báo |
| "Tạo cuộc họp mới" | Nút viên thuốc, nền primary-400, icon video `+` | Mở `NewMeetingModal` |
| "Upload" | Nút viên thuốc viền (outline), icon mũi tên lên | Mở `UploadModal` |
| "Tài khoản của bạn @" | Avatar tròn + email, bấm mở menu (Cài đặt, Đăng xuất) | `dropdown dropdown-end` |

**Sidebar trái (SideNav)** — rộng 88px, nền `base-100`, viền phải `base-300`. Mỗi mục là icon trong **viên thuốc** + nhãn nhỏ phía dưới (giống Meet "Cuộc họp / Cuộc gọi").

| Mục | Icon | Trạng thái chọn |
|---|---|---|
| Lịch / Events | `CalendarDays` | Viên thuốc `bg-primary-100 text-primary`, nhãn đậm |
| Lịch sử họp | `History` | Như trên |

- Không chọn: icon `text-base-content/60`, hover `bg-primary-50`.
- Màn hình < 1024px: sidebar thành **thanh tab dưới đáy** (2 mục), TopBar ẩn ô nhập mã và gom "Upload"/"Tạo cuộc họp mới" thành nút `+` có menu.

---

## 3. Trang Lịch / Events (`/calendar`)

Theo bản vẽ thứ hai: vùng nội dung có ô tìm kiếm ở góc trên phải và **Lịch** ở giữa.

```
┌──────────────────────────────────────────────────────────────────┐
│  ‹  Tháng 11/2026  ›    (Hôm nay)         [Tháng | Tuần]   🔍 Tìm… │
├──────────────────────────────────────────────────────────────────┤
│  T2    T3    T4    T5    T6    T7    CN                          │
│  ┌──┐  ┌──┐  ┌──┐  ┌──┐  ┌──┐  ┌──┐  ┌──┐                       │
│  │2 │  │3 │  │4 │  │5 │  │(6)│ │7 │  │8 │   ← hôm nay: tròn primary│
│  │🔴│  │🟢│  │  │  │  │  │🔴│  │  │  │  │                       │
│  └──┘  └──┘  └──┘  └──┘  └──┘  └──┘  └──┘                       │
├──────────────────────────────────────────────────────────────────┤
│  Thứ 6, 06/11 — 2 sự kiện                                        │
│  🟢 14:00 Họp review sprint   [AI] · từ "Họp nhóm 05/11"         │
│  🔴 18:00 Sinh hoạt lớp                                          │
└──────────────────────────────────────────────────────────────────┘
```

- Dùng lại logic chấm màu từ `PersonalCalendar` của AI Panel (🟢 AI đã duyệt, 🔴 có sẵn, 🔵 đề xuất chưa duyệt). Tách thành component dùng chung có prop `size="compact" | "full"`.
- Bấm ngày → panel danh sách event bên dưới; bấm event do AI tạo → có liên kết "Mở cuộc họp/Video nguồn" (về `/meeting/:id` hoặc `/media/:id`).
- Chuyển Tháng/Tuần bằng nút phân đoạn `join` (viên thuốc). Bản đầu chỉ làm **Tháng**, Tuần để giai đoạn sau.
- Thanh tìm kiếm lọc event theo tên (client-side, trên dữ liệu mock).
- Trạng thái: đang tải (skeleton), ngày không có event ("Không có sự kiện nào"), lỗi.

---

## 4. Trang Lịch sử họp (`/history`)

Theo bản vẽ thứ nhất: tiêu đề "History" bên trái, thanh tìm kiếm bên phải, dưới là danh sách thẻ (tên cuộc họp ở trái, thời gian ở phải); thẻ cuối đang mở rộng hiện các event.

```
┌──────────────────────────────────────────────────────────────────┐
│  Lịch sử họp                                   🔍 Tìm kiếm…      │
│  ( Cuộc họp online · 12 )  ( Video/Audio đã tải lên · 5 )        │  ← 2 tab dạng pill
├──────────────────────────────────────────────────────────────────┤
│  ┌────────────────────────────────────────────────────────────┐  │
│  │ 💬 Họp nhóm tuần 9                       05/11 · 14:00     │  │  ← thẻ cuộc họp (đóng)
│  └────────────────────────────────────────────────────────────┘  │
│  ┌────────────────────────────────────────────────────────────┐  │
│  │ 💬 Review sprint 3                  ▾    04/11 · 09:30     │  │  ← thẻ đang mở
│  │  ├─ 📋 Hoàn thiện báo cáo BE · Long        T6 07/11        │  │
│  │  ├─ 📅 Họp review sprint                   T4 05/11 14:00  │  │
│  │  └─ 📋 Viết tài liệu API · Thị B           10/11           │  │
│  │                                   [Mở lại cuộc họp →]      │  │
│  └────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────┘
```

### Tab 1 — Cuộc họp online
- Thẻ **accordion** (DaisyUI `collapse`): đóng → tên + thời gian + số người + số event; mở → danh sách event/task **đã được tạo (duyệt) trong cuộc họp đó**.
- Mỗi dòng event: icon TASK/EVENT, tiêu đề, người phụ trách/giờ, badge trạng thái (`Đã duyệt`, `Đã sửa`).
- Cuộc họp không có event: hiện "Cuộc họp này chưa có event nào được tạo".
- Nút "Mở lại cuộc họp" → `/meeting/:id` (xem transcript và lịch sử).

### Tab 2 — Video/Audio đã tải lên
- Thẻ phẳng (không mở rộng): icon loại file (video/audio), **tên**, **thời gian upload** ở bên phải (đúng yêu cầu), thời lượng, badge trạng thái xử lý.
- **Bấm cả thẻ → `/media/:id`.**
- Trạng thái: `Đang tải lên` · `Đang chuyển thành văn bản` · `Đang phân tích` · `Sẵn sàng` · `Lỗi` (có nút "Thử lại").
- Thẻ ở trạng thái đang xử lý vẫn bấm được nhưng trang phát sẽ hiện tiến trình.

### Chung cho 2 tab
- Thanh tìm kiếm lọc theo tên (và theo tên event ở tab Online).
- Sắp xếp mặc định mới nhất trước; nút đổi thứ tự.
- Nhóm theo mốc: *Hôm nay / Tuần này / Trước đó* (tiêu đề nhóm nhỏ, `text-base-content/60`).
- Danh sách rỗng: minh họa nhỏ + nút "Tạo cuộc họp mới" hoặc "Upload".
- Phân trang kiểu "Tải thêm" (mock 10 mục/lần).

---

## 5. Trang phát Video/Audio (`/media/:mediaId`)

Theo bản vẽ thứ ba: thanh trên cùng, **trái là Video/Audio**, **phải là panel** (transcript, proposal, history, lịch) giống ai-panel-design.md. Cột giữa có thanh kéo đổi độ rộng như trang cuộc họp.

```
┌──────────────────────────────────────────────────────────────────────┐
│ ‹ Quay lại │ Review sprint 3 (video)  · Tải lên 04/11 10:12 · ✅ Sẵn sàng │   TopBar
├─────────────────────────────────────────┬─┬──────────────────────────┤
│                                         │ │ (📝)(🤖 2)(🕐)(📅)        │
│          VIDEO  /  AUDIO                │▐│  Transcript đồng bộ      │
│          (nền #1B2029, rounded-2xl)     │▐│  ▸ 00:12 Văn A: "Chốt…"  │
│                                         │ │  ▶ 00:28 Thị B: "Ai…"    │  ← dòng đang phát
│                                         │↔│    00:41 Văn A: "Long…"  │
│                                         │ │                          │
│  ○────●━━━━━━━━○─────────────  04:12/32:40 │ ├──────────────────────────┤
│ ( ⏪10 ▶ 10⏩ )  1.0× 🔊──  ⛶  CC  ⋮      │ │ 🟢 Đã phân tích xong      │  AI Status Bar
└─────────────────────────────────────────┴─┴──────────────────────────┘
```

### 5.1. Khu vực phát (cột trái)

**Video:** khung 16:9, `rounded-2xl`, nền `call-bg`; bấm vào khung để phát/tạm dừng; hiện nút ▶ lớn khi dừng.

**Audio:** khung cùng kích thước nhưng hiển thị **dạng sóng âm** (waveform) tĩnh + con trỏ phát, kèm icon tai nghe lớn và tên file. Vẽ bằng `canvas`/SVG từ dữ liệu mock (mảng biên độ), không cần xử lý âm thực ở giai đoạn UI.

**Thanh điều khiển** — dùng cùng ngôn ngữ hình dạng với khay cuộc gọi (khay `bg-call-surface`, bo tròn hoàn toàn, nút tròn 44px `bg-call-control`):

| Nút | Hình dạng | Ghi chú |
|---|---|---|
| Phát / Tạm dừng | Tròn, nền `primary`, icon trắng | Nút nổi bật nhất |
| Lùi 10s / Tiến 10s | Tròn | Phím `←` / `→` |
| Thanh tua (SeekBar) | Thanh dài, rãnh bo tròn | Có **vạch đánh dấu** (xem 5.2) |
| Thời gian | `04:12 / 32:40` | Số đơn cách (`tabular-nums`) |
| Tốc độ | Pill dropdown 0.5× – 2× | Mặc định 1.0× |
| Âm lượng | Nút tròn + thanh trượt ngang khi hover | Phím `M` tắt tiếng |
| Phụ đề (CC) | Tròn, bật/tắt dòng chữ transcript hiện dưới video | Chỉ video |
| Toàn màn hình | Tròn | Chỉ video; phím `F` |

Phím tắt: `Space` phát/dừng, `←/→` ±5s (Shift ±10s), `J/L` ∓10s, `M` tắt tiếng, `F` toàn màn hình, `,` `.` đổi tốc độ.

### 5.2. Tính năng cốt lõi: đồng bộ transcript ↔ trình phát

Đây là phần giúp người dùng "nắm chắc buổi họp":

1. **Dòng đang phát** trong Transcript được tô nổi (`bg-primary-50 border-l-2 border-primary`) và tự cuộn vào giữa; người dùng cuộn tay thì dừng tự cuộn và hiện nút "↧ Về chỗ đang phát".
2. **Bấm một dòng transcript → tua tới đúng thời điểm** (`start_ms`).
3. **SeekBar có vạch đánh dấu** tại thời điểm AI trích dẫn evidence cho mỗi proposal (chấm `bg-warning`); rê chuột hiện tooltip tiêu đề proposal.
4. **Bấm "bằng chứng" (evidence) trong thẻ Proposal → tua tới đó và phát.**
5. **Bấm event/task đã duyệt trong History → tua tới đoạn nguồn.**

### 5.3. Panel bên phải — dùng lại `AIAssistantPanel` với `mode="media"`

| Phần | Khác biệt so với trang cuộc họp |
|---|---|
| Transcript | Toàn bộ nội dung đã xử lý, không con trỏ nhấp nháy; có đồng bộ phát (5.2); có ô tìm trong transcript |
| Proposals | Giống hệt (duyệt / sửa / bỏ, cảnh báo xung đột lịch); thêm nút "▶ Nghe lại đoạn này" |
| History | Giống hệt |
| Lịch | Giống hệt |
| AI Status Bar | Hiện `Đã phân tích xong` (xanh lá) / `Đang phân tích… 60%` (vàng, thanh tiến trình) / `Lỗi — Thử lại`; có nút "Phân tích lại"; **không** có sóng âm "đang lắng nghe" và nút tạm dừng |

> Thanh kéo, quy tắc min/max, phím, `localStorage` giống ai-panel-design.md; dùng chung khoá `ai-panel:sidebar-width`.

### 5.4. Trạng thái của trang

| Trạng thái | Hiển thị |
|---|---|
| Đang tải file | Skeleton khung phát + panel |
| Đang chuyển văn bản / phân tích | Trình phát vẫn dùng được; panel Transcript/Proposals hiện thanh tiến trình và "Kết quả sẽ xuất hiện khi xong" |
| Sẵn sàng | Đầy đủ |
| Lỗi giải mã / định dạng không hỗ trợ | Thẻ lỗi trong khung phát + nút "Thử lại" / "Tải file khác" |
| Không tìm thấy `mediaId` | Trang 404 nhỏ + nút về Lịch sử |
| Màn hình < 1024px | Panel thành drawer; trình phát chiếm toàn chiều rộng |

---

## 6. Hai hộp thoại (modal)

**NewMeetingModal** (`Tạo cuộc họp mới`)
- Trường: Tên cuộc họp (bắt buộc), Dự án (select), Thành viên (tùy chọn).
- Nút: `Bắt đầu họp` (primary) → `/meeting/:id`; `Hủy`.

**UploadModal** (`Upload`)
- Vùng thả file (dropzone): nét đứt, bo `rounded-2xl`, hover `bg-primary-50`; chấp nhận `audio/*`, `video/*` (mp3, wav, m4a, mp4, webm, mov). Giới hạn dung lượng chỉ hiển thị thông báo mock.
- Sau khi chọn: hiện tên file, loại, dung lượng; ô sửa tên; chọn Dự án; thanh tiến trình tải lên (mock bằng timer).
- Nút: `Tải lên & phân tích` → khi xong chuyển `/media/:id`; `Hủy`.
- Lỗi: sai định dạng, quá dung lượng, mất kết nối (có nút "Thử lại").

Cả hai: `modal` của DaisyUI, `modal-box rounded-2xl`, đóng bằng `Esc`, trả focus về nút mở, `aria-labelledby`.

---

## 7. Màu sắc & hình dạng (áp dụng ai-panel-design.md)

| Vùng | Quy định |
|---|---|
| TopBar (mọi trang) | `bg-neutral text-neutral-content` |
| Nền trang Menu | `bg-base-200`; thẻ `bg-base-100 border border-base-300 rounded-2xl` |
| SideNav | `bg-base-100`; mục chọn là viên thuốc `bg-primary-100 text-primary` |
| Nút chính | `btn btn-primary rounded-full` (hover `primary-400`) |
| Nút phụ | `btn btn-outline btn-primary rounded-full` |
| Tab con (Lịch sử) | Pill: chọn `bg-primary text-primary-content`, không chọn `btn-ghost` |
| Khung phát / khay điều khiển | `call-bg`, `call-surface`, `call-control` (như trang cuộc họp) |
| Icon/chữ nhấn trên nền tối | `primary-300` (không dùng `#2F3C7E`) |
| Badge trạng thái xử lý | Sẵn sàng `badge-success`, Đang xử lý `badge-warning`, Lỗi `badge-error`, Đang tải `badge-info` |

---

## 8. Cấu trúc file sẽ tạo

```
apps/frontend/src/
├── app/
│   ├── App.jsx                       ← router + AppShell
│   └── routes.jsx                    ← bảng route ở mục 1
├── layouts/
│   ├── AppShell.jsx                  ← TopBar + SideNav + <Outlet/>
│   └── SplitLayout.jsx               ← dùng ResizableSplitter, chia cho /meeting và /media
├── components/
│   ├── shell/
│   │   ├── TopBar.jsx
│   │   ├── JoinByCodeInput.jsx
│   │   ├── AccountMenu.jsx
│   │   └── SideNav.jsx
│   ├── common/
│   │   ├── SearchBar.jsx
│   │   ├── EmptyState.jsx
│   │   └── StatusBadge.jsx
│   ├── calendar/
│   │   ├── MonthCalendar.jsx         ← tách từ PersonalCalendar, prop size
│   │   └── DayEventList.jsx
│   ├── history/
│   │   ├── HistoryTabs.jsx
│   │   ├── MeetingHistoryCard.jsx    ← accordion + danh sách event
│   │   └── UploadHistoryCard.jsx
│   ├── modals/
│   │   ├── NewMeetingModal.jsx
│   │   └── UploadModal.jsx
│   └── media/
│       ├── MediaPlayer.jsx           ← khung + điều khiển
│       ├── VideoSurface.jsx
│       ├── AudioWaveform.jsx
│       ├── PlayerControlBar.jsx
│       └── SeekBar.jsx               ← có vạch đánh dấu evidence
├── hooks/
│   ├── useMediaPlayer.js             ← play/pause/seek/rate/volume, phím tắt
│   ├── useTranscriptSync.js          ← currentTime → dòng đang phát + tự cuộn
│   └── useUploadSimulation.js        ← tiến trình tải giả
├── pages/
│   ├── CalendarPage.jsx
│   ├── HistoryPage.jsx
│   ├── MeetingPage.jsx               ← (Call.jsx hiện có)
│   └── MediaPlayerPage.jsx
└── mock/
    ├── historyMock.js                ← 6 cuộc họp online + 5 media (đủ các trạng thái)
    ├── mediaMock.js                  ← transcript có start_ms/end_ms, dạng sóng, mốc evidence
    ├── eventsMock.js                 ← event theo cuộc họp / media nguồn
    └── (transcriptMock, proposalsMock, calendarMock đã có)
```

Hình dạng dữ liệu mock (tham khảo):

```js
// historyMock.js
export const meetings = [{
  id: "mtg-001", title: "Review sprint 3", startedAt: "2026-11-04T09:30:00+07:00",
  participants: 4,
  events: [{ id: "ev-1", kind: "task", title: "Hoàn thiện báo cáo BE", owner: "Long",
             due: "2026-11-07", status: "approved" }],
}];
export const uploads = [{
  id: "med-001", title: "Họp nhóm tuần 8", kind: "video", // "audio" | "video"
  uploadedAt: "2026-11-04T10:12:00+07:00", durationSec: 1960,
  status: "ready", // uploading | transcribing | analyzing | ready | failed
  progress: 100,
}];
```

---

## 9. Câu hỏi cần bạn xác nhận

1. **Router:** `react-router-dom` chưa có trong danh sách thư viện đã cài. Tôi đề xuất cài nó (cấu hình agent đang chặn `npm install`, nên bạn tự cài hoặc cho phép). Nếu không muốn cài, tôi làm router đơn giản bằng state + `location.hash`.
2. **Ô rộng ở giữa TopBar:** tôi đặt là ô "Nhập mã/đường liên kết + Tham gia" theo Meet. Đúng ý bạn chưa, hay bạn muốn thanh tìm kiếm chung nằm ở đây?
3. **Tóm tắt AI:** bạn từng nhắc việc tóm tắt nội dung. Tôi đề xuất thêm thẻ "Tóm tắt" thu gọn được ở **đầu tab Transcript** (cả trang họp lẫn trang phát), không thêm tab thứ 5. Đồng ý không?
4. **Lịch:** chỉ làm xem Tháng trước, Tuần để sau — ổn chứ?
5. **Trang phát với video đang xử lý:** cho phép xem video ngay trong lúc AI còn phân tích (như mục 5.4), hay chặn đến khi xong?

---

## 10. Các giai đoạn thực hiện

| GĐ | Nội dung | Kết quả kiểm tra được |
|---|---|---|
| **0. Nền tảng** | Cấu hình theme `meeting` trong `tailwind.config.js`; router; `AppShell`, `TopBar`, `SideNav` (chưa có chức năng) | Điều hướng giữa 2 mục sidebar; TopBar đúng màu; co lại ở < 1024px |
| **1. Lịch sử họp** | `HistoryPage`, 2 tab, `MeetingHistoryCard` (accordion), `UploadHistoryCard`, tìm kiếm, nhóm theo mốc, các trạng thái rỗng/lỗi | Mở rộng thẻ hiện event; bấm thẻ upload chuyển `/media/:id`; tìm kiếm lọc đúng |
| **2. Lịch / Events** | Tách `MonthCalendar`, `DayEventList`, `CalendarPage` | Chuyển tháng; bấm ngày hiện event; chấm màu đúng loại |
| **3. Hộp thoại** | `NewMeetingModal`, `UploadModal` + mô phỏng tiến trình | Upload giả xong thì tự sang `/media/:id`; `Esc` đóng; focus trả về |
| **4. Trình phát (lõi)** | `MediaPlayer`, `VideoSurface`, `AudioWaveform`, `PlayerControlBar`, `SeekBar`, `useMediaPlayer` | Phát/dừng/tua/tốc độ/âm lượng/phím tắt chạy với file mẫu |
| **5. Trang phát + panel** | `SplitLayout` + `ResizableSplitter`, `AIAssistantPanel mode="media"`, `useTranscriptSync`, vạch evidence, đồng bộ hai chiều | Bấm dòng transcript tua đúng; dòng hiện tại tự cuộn; bấm evidence trong thẻ proposal tua đúng |
| **6. Hoàn thiện** | Trạng thái tải/lỗi/404, responsive 360px, trợ năng (aria, focus, bàn phím), `prefers-reduced-motion`, rà soát màu và tương phản | `npm run lint`, `npm run build` sạch; duyệt tay ở 360 / 768 / 1280px |

Thứ tự đề xuất: 0 → 1 → 2 → 3 (menu hoàn chỉnh), rồi 4 → 5 → 6. Giai đoạn 4 độc lập với 1–3 nên có thể làm song song nếu chia người.

### Tiêu chí hoàn thành chung
- Mọi màu lấy từ token theme; không rải HEX.
- Mọi nút icon có `aria-label`; thao tác được hoàn toàn bằng bàn phím; focus ring thấy rõ.
- Không có dữ liệu thật hay lời gọi API; mọi hàm giả có `// TODO: nối API thật`.
- Kéo thanh chia ở min/max không vỡ bố cục (cả `/meeting` và `/media`).
