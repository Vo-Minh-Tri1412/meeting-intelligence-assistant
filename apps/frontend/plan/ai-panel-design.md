# Thiết kế giao diện AI Panel — v3

> Thay đổi so với v2: (1) cột trái/phải có **thanh kéo chỉnh độ rộng** thay vì cố định 70/30,
> (2) viết lại toàn bộ **Màu sắc & DaisyUI** theo tông xanh `#2F3C7E` + `#2B3440`,
> (3) hình dạng nút / thanh công cụ tham khảo Google Meet, Zoom, Skype.

## Layout tổng thể (mặc định 70 / 30, kéo được)

```
┌──────────────────────────────────────────────────────────────────────┐
│  Welcome                                          Name@gmail.com     │
├────────────────────────────────────────┬─┬───────────────────────────┤
│                                        │ │                           │
│       GIAO DIỆN CUỘC GỌI               │▐│       SIDEBAR             │
│       (mặc định 70%)                   │▐│       (mặc định 30%)      │
│                                        │ │                           │
│  ┌─────────────────────┬────────────┐  │↔│  ┌─────────────────────┐  │
│  │                     │ Thành viên │  │ │  │   Thanh công cụ     │  │
│  │  Màn hình chính     │ cuộc họp   │  │ │  │  (Transcript /      │  │
│  │  (screen share /    │            │  │ │  │   Proposals /       │  │
│  │   video người       │ 👤 Văn A   │  │ │  │   History / Lịch)   │  │
│  │   trình bày)        │ 👤 Thị B   │  │ │  ├─────────────────────┤  │
│  │                     │ 👤 Long    │  │ │  │  Nội dung tab       │  │
│  └─────────────────────┴────────────┘  │ │  │  (cuộn được)        │  │
│  ┌────────────────────────────────────┐│ │  ├─────────────────────┤  │
│  │ ( 🎤▾ )( 🎥▾ ) ⬆ 😊 🈂 ✋ ⋮  (📞)  ││ │  │   AI Status Bar     │  │
│  └────────────────────────────────────┘│ │  └─────────────────────┘  │
└────────────────────────────────────────┴─┴───────────────────────────┘
                                          ▲
                                   Thanh kéo (splitter)
```

---

## Thanh kéo chỉnh độ rộng (Resizable Splitter)

Giữa cột cuộc gọi và Sidebar có một **thanh kéo dọc**. Người dùng kéo trái/phải để đổi độ rộng; 70/30 chỉ là giá trị mặc định lần đầu.

| Thuộc tính | Giá trị |
|---|---|
| Mặc định | Cuộc gọi 70% — Sidebar 30% |
| Sidebar tối thiểu | `320px` |
| Sidebar tối đa | `60%` chiều rộng cửa sổ |
| Cuộc gọi tối thiểu | `480px` |
| Vùng bắt chuột | 12px (vạch hiển thị chỉ 4px) |
| Lưu lại | `localStorage` key `ai-panel:sidebar-width` (lưu theo %) |
| Double-click thanh kéo | Reset về 70 / 30 |
| Bàn phím | Focus vào thanh kéo → `←` `→` đổi 2%, `Shift` + phím đổi 10%, `Home`/`End` = min/max |
| Thu gọn Sidebar | Nút `›` trên thanh kéo — ẩn Sidebar, bấm lại để mở |
| Màn hình < 1024px | Tắt thanh kéo, Sidebar thành drawer trượt từ phải |

**Hành vi khi kéo**
- Dùng Pointer Events (`setPointerCapture`) để kéo mượt cả khi chuột ra ngoài vùng; thêm `select-none` + chặn `iframe/video` bắt sự kiện trong lúc kéo.
- Cập nhật bằng CSS variable `--sidebar-w` qua `requestAnimationFrame`, không re-render cả cây React mỗi pixel.
- Con trỏ: `cursor-col-resize`. Lúc hover/kéo vạch đổi sang màu primary.
- Trục truy cập: `role="separator" aria-orientation="vertical" aria-valuenow aria-valuemin aria-valuemax tabindex="0"`.

**Trạng thái thanh kéo**

```
Thường :  │  vạch 4px, màu #CBD0DC (mờ)
Hover  :  ┃  vạch 4px, màu #5767B8
Đang kéo: ┃  vạch 4px, màu #2F3C7E + tooltip "70% | 30%"
```

---

## Chi tiết SIDEBAR

Sidebar chia thành 3 lớp cố định theo chiều dọc:

```
┌─────────────────────────────────┐
│  THANH CÔNG CỤ (Tab switcher)   │  ← cố định, không cuộn
├─────────────────────────────────┤
│                                 │
│  NỘI DUNG TAB (cuộn được)      │  ← thay đổi theo tab
│                                 │
├─────────────────────────────────┤
│  AI STATUS BAR                  │  ← cố định ở đáy
└─────────────────────────────────┘
```

Khi Sidebar hẹp (< 380px): tab chỉ hiện icon, ẩn chữ.

---

## Thanh công cụ — 4 Tab

Hình dạng tab tham khảo thanh công cụ Zoom/Meet: **viên thuốc (pill)**, icon + nhãn, tab chọn tô đầy màu primary.

```
┌───────────────────────────────────────────────────────┐
│ (📝 Transcript) 🤖 Proposals  🕐 History  📅 Lịch     │
└───────────────────────────────────────────────────────┘
   ↑ tab chọn: pill xanh #2F3C7E, chữ trắng
```

| Tab | Icon | Nội dung |
|---|---|---|
| **Transcript** | 📝 | Live Transcript realtime từ Team 1 ASR |
| **Proposals** | 🤖 | Đề xuất AI chưa xử lý (pending) — kèm badge số lượng |
| **History** | 🕐 | Lịch sử Duyệt / Từ chối / Sửa trong phiên |
| **Lịch** | 📅 | Lịch cá nhân của user hiện tại |

---

## Thanh điều khiển cuộc gọi (Call Control Bar)

Tham khảo thanh điều khiển của Google Meet: một **khay bo tròn nổi** ở đáy khu vực video, các nút là hình tròn / split-button, nút kết thúc là **viên thuốc đỏ**.

```
┌────────────────────────────────────────────────────────────────┐
│ ┌──┬────┐ ┌──┬────┐  ◯     ◯     ◯     ◯    ◯     ╭──────╮   │
│ │▲ │ 🎤 │ │▲ │ 🎥 │  ⬆    😊    ✋    ⋮    ⋯     │  📞  │   │
│ └──┴────┘ └──┴────┘ chia   cảm  giơ   thêm       │ Kết  │   │
│  split-button       sẻ    xúc   tay              │ thúc │   │
│                                                   ╰──────╯   │
└────────────────────────────────────────────────────────────────┘
   khay: bg #2B3440, bo tròn hoàn toàn, đổ bóng nhẹ
```

| Nút | Hình dạng | Trạng thái |
|---|---|---|
| Mic / Camera | **Split-button**: nửa trái `▲` (chọn thiết bị) + nửa phải icon | **Bật**: nền xám `#3A4455`, icon trắng. **Tắt**: nửa phải nền hồng nhạt `#FDE2E2`, icon gạch chéo đỏ đậm `#8B1A1A`, nửa trái nền đỏ sẫm `#5A1414` |
| Chia sẻ màn hình, Cảm xúc, Giơ tay, Dịch, Thêm | **Tròn** 44px | Mặc định xám `#3A4455`; đang bật → nền `primary` |
| Kết thúc | **Viên thuốc** 64×44px | Đỏ `#E53935`, icon điện thoại úp trắng |
| Chat / Người tham gia / Khoá | Tròn 40px, đặt **góc dưới phải** | Giống Meet |

Khu vực video: bo góc `rounded-2xl`, nền tối `#1B2029`, tên người nói ở góc dưới trái dạng nhãn nền mờ (kiểu Meet), icon mic-tắt nhỏ ở góc trên phải ô video.

Ô thành viên (tham khảo Skype/Zoom): ảnh tắt camera → hiện **avatar tròn có chữ cái đầu** (ví dụ `ET`, `EP`) trên nền gradient nhẹ.

---

## Tab 1: Live Transcript

```
┌─────────────────────────────────┐
│  📝 Transcript          [Xoá]  │
├─────────────────────────────────┤
│  Nguyễn Văn A · 10:32:15        │
│  "Chúng ta chốt deadline vào    │
│   thứ 6 tuần sau nhé."          │
│                                 │
│  Trần Thị B · 10:32:28          │
│  "Ok, ai phụ trách backend?"    │
│                                 │
│  Nguyễn Văn A · 10:32:41        │  ← đang ghi, nhấp nháy
│  "Anh Long sẽ làm..."  ▌        │
└─────────────────────────────────┘
```

- Câu `is_final: false` → text mờ + cursor `▌` nhấp nháy
- Câu `is_final: true` → text đậm, màu đầy đủ
- Câu được AI trích dẫn làm evidence → `bg-yellow-50 border-l-2 border-yellow-400`
- Tự động cuộn xuống dòng mới nhất; nếu user cuộn lên đọc lại thì dừng auto-scroll và hiện nút "↓ Về cuối"
- Bong bóng tin nhắn kiểu Skype/Zoom chat: bo `rounded-2xl`, tên + giờ nhỏ phía trên

---

## Tab 2: AI Proposals

Danh sách thẻ đề xuất chưa xử lý.

### Thẻ Task
```
┌─────────────────────────────────┐
│  🔵 TASK  ·  ✅ Sẵn sàng       │
│  📋 Hoàn thiện báo cáo BE      │
│  👤 Long  ·  📅 T6, 07/11     │
│                                 │
│  💬 "Anh Long sẽ làm backend,  │
│     xong trước thứ 6."         │
│                                 │
│  [✓ Duyệt]  [✎ Sửa]  [✗ Bỏ]  │
└─────────────────────────────────┘
```

### Thẻ Event — có xung đột lịch
```
┌─────────────────────────────────┐
│  🟣 EVENT  ·  ⚠️ Xung đột lịch │
│  📅 Họp review sprint           │
│  🕐 14:00–15:00, T4 05/11      │
│  👥 Văn A, Thị B, Long         │
│                                 │
│  ⚠️ Trùng: "Sinh hoạt lớp"    │  ← cảnh báo đỏ
│                                 │
│  💬 "Chiều thứ 4 họp lại nhé, │
│     từ 2 đến 3 giờ."           │
│                                 │
│  [📅 Xem lịch] [✓ Vẫn duyệt] [✗ Bỏ] │
└─────────────────────────────────┘
```

> Khi AI đề xuất Event, hệ thống **tự so sánh** với lịch cá nhân user. Nếu có xung đột, hiển thị cảnh báo đỏ ngay trên thẻ. Nút **"Xem lịch"** chuyển sang Tab Lịch để kiểm tra trước khi quyết định.

---

## Tab 3: History (Lịch sử phiên họp)

Ghi lại mọi quyết định của user với AI Proposals trong phiên.

```
┌─────────────────────────────────┐
│  🕐 Lịch sử phiên họp này       │
├─────────────────────────────────┤
│  ✅ Đã duyệt  ·  10:35          │
│  📋 Hoàn thiện báo cáo BE      │
│  → Long  ·  T6 07/11           │
│─────────────────────────────────│
│  ✗  Từ chối  ·  10:38           │
│  📅 Họp review sprint           │
│  → Lý do: Trùng lịch           │
│─────────────────────────────────│
│  ✎  Sửa & duyệt  ·  10:41      │
│  📋 Viết tài liệu API           │
│  → Deadline đổi: 10/11          │
└─────────────────────────────────┘
```

Mỗi mục ghi:
- Hành động: `✅ Duyệt` / `✗ Từ chối` / `✎ Sửa & Duyệt`
- Thời điểm trong phiên họp
- Tóm tắt task/event + giá trị đã áp dụng sau khi sửa

---

## Tab 4: Lịch cá nhân (Personal Calendar)

Mỗi user có **1 trang lịch tháng riêng**. Dùng để kiểm tra trước khi duyệt Event AI đề xuất.

```
┌──────────────────────────────────────────────────┐
│  ‹ Tháng 10    |   Tháng 11/2026   |  Tháng 12 ›  │
├──────┬──────┬──────┬──────┬──────┬──────┬─────────┤
│  T2  │  T3  │  T4  │  T5  │  T6  │  T7  │   CN    │
├──────┼──────┼──────┼──────┼──────┼──────┼─────────┤
│      │      │      │      │      │      │    1    │
├──────┼──────┼──────┼──────┼──────┼──────┼─────────┤
│ [2]  │   3  │   4  │   5  │   6  │   7  │    8    │  ← hôm nay highlight
│      │  🔴  │  🟠  │      │  🔴  │      │         │
│      │[LAB] │[SHL] │      │[GTV] │      │         │
├──────┼──────┼──────┼──────┼──────┼──────┼─────────┤
│   9  │  10  │  11  │  12  │  13  │  14  │   15    │
│      │      │      │      │  🔴  │      │         │
│      │      │      │      │[GTV] │      │         │
└──────┴──────┴──────┴──────┴──────┴──────┴─────────┘
```

**Loại event trên lịch:**

| Chấm màu | Nghĩa |
|---|---|
| 🟢 Xanh lá | Event do AI Proposal đã được user duyệt |
| 🔴 Đỏ | Sự kiện cũ đã có sẵn (import lịch cá nhân) |
| 🔵 Xanh lam nhấp nháy | Event AI đang đề xuất (preview — chưa duyệt) |

**Tương tác:**
- Bấm vào ô ngày → hiện danh sách event của ngày đó bên dưới lịch
- Event do AI tạo ra → có tag `[AI]` màu primary
- Khi user đang ở Tab Proposals và bấm **"Xem lịch"** → tự động nhảy sang Tab Lịch, **highlight ngày của event đang xét**

---

## AI Status Bar (cố định đáy Sidebar)

```
┌────────────────────────────────────────┐
│  🟢 ● AI đang lắng nghe               │
│  ▁▂▄▂▁▃▅▃▁  (sóng âm động)           │
│  (⏸ Tạm dừng)     (⚙ Cài đặt)       │
└────────────────────────────────────────┘
```

| Trạng thái | Màu dot | Hiệu ứng |
|---|---|---|
| Đang lắng nghe | 🟢 xanh lá | Sóng âm animation |
| Đang phân tích | 🟡 vàng | Spinner loading |
| Đã tắt / Paused | ⚫ xám | Nút "Bật lại" |

---

## Màu sắc & DaisyUI classes

### 1. Bảng màu gốc

Hai màu chủ đạo: **Royal Navy `#2F3C7E`** (hành động chính, tab chọn, nhấn) và **Slate `#2B3440`** (khay điều khiển, nền tối, chữ chính). `#2B3440` cũng chính là màu `neutral` mặc định của DaisyUI nên các class `bg-neutral`, `text-neutral` ăn khớp sẵn.

| Token | HEX | Dùng cho |
|---|---|---|
| `primary` | `#2F3C7E` | Nút chính, tab chọn, hôm nay trên lịch, vạch splitter khi kéo |
| `primary-content` | `#FFFFFF` | Chữ trên nền primary |
| `primary-400` | `#5767B8` | Hover primary, vạch splitter khi hover |
| `primary-300` | `#8A97D8` | **Icon / chữ nhấn trên nền tối** (primary gốc quá tối trên `#2B3440`) |
| `primary-100` | `#D9DDF2` | Nền badge nhẹ, viền focus |
| `primary-50` | `#EEF0FA` | Nền hover trên vùng sáng, nền tab không chọn khi hover |
| `neutral` / `secondary` | `#2B3440` | Khay điều khiển, header, chữ tiêu đề |
| `neutral-content` | `#E6E9F0` | Chữ trên nền neutral |
| `call-bg` | `#1B2029` | Nền khu vực cuộc gọi (tối hơn neutral để khay nổi lên) |
| `call-surface` | `#2B3440` | Khay nút, ô thành viên |
| `call-control` | `#3A4455` | Nút tròn mặc định trên khay |
| `base-100` | `#FFFFFF` | Nền Sidebar, thẻ |
| `base-200` | `#F3F4F8` | Nền nội dung tab, ô lịch |
| `base-300` | `#E2E5EE` | Viền, đường kẻ, vạch splitter thường |
| `success` | `#22C55E` | Duyệt, AI đang lắng nghe, event đã duyệt |
| `warning` | `#F59E0B` | AI đang phân tích, cảnh báo nhẹ |
| `error` | `#E53935` | Từ chối, xung đột lịch, nút Kết thúc |
| `info` | `#3B82F6` | Badge TASK, event AI preview |
| `accent` | `#7C5CFC` | Badge EVENT |

Quy tắc tương phản: trên nền `#2B3440` / `#1B2029` **không** dùng `#2F3C7E` làm màu chữ/icon (tỉ lệ tương phản thấp) — dùng `primary-300`.

### 2. Khai báo theme DaisyUI (`tailwind.config.js`)

```js
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        primary: {
          DEFAULT: "#2F3C7E",
          50: "#EEF0FA", 100: "#D9DDF2", 300: "#8A97D8", 400: "#5767B8",
        },
        call: {
          bg: "#1B2029",
          surface: "#2B3440",
          control: "#3A4455",
          "mic-off": "#FDE2E2",
          "mic-off-fg": "#8B1A1A",
          "mic-off-side": "#5A1414",
        },
      },
      width: { splitter: "12px" },
    },
  },
  plugins: [require("daisyui")],
  daisyui: {
    themes: [
      {
        meeting: {
          primary: "#2F3C7E",
          "primary-content": "#FFFFFF",
          secondary: "#2B3440",
          "secondary-content": "#E6E9F0",
          accent: "#7C5CFC",
          neutral: "#2B3440",
          "neutral-content": "#E6E9F0",
          "base-100": "#FFFFFF",
          "base-200": "#F3F4F8",
          "base-300": "#E2E5EE",
          "base-content": "#2B3440",
          info: "#3B82F6",
          success: "#22C55E",
          warning: "#F59E0B",
          error: "#E53935",
          "--rounded-box": "1rem",
          "--rounded-btn": "9999px",   // nút dạng viên thuốc như Meet/Zoom
          "--rounded-badge": "9999px",
          "--btn-focus-scale": "0.97",
          "--tab-radius": "9999px",
        },
      },
    ],
    darkTheme: false,
  },
};
```

`index.html`: `<html data-theme="meeting">`.

### 3. Bảng class theo thành phần

**Layout & splitter**

| Thành phần | Class |
|---|---|
| Khung trang | `flex h-screen flex-col bg-base-200 text-base-content` |
| Header | `flex h-12 items-center justify-between bg-neutral px-4 text-neutral-content` |
| Cột cuộc gọi | `bg-call-bg min-w-[480px] overflow-hidden` (width qua `style={{width:'calc(100% - var(--sidebar-w))'}}`) |
| Sidebar | `flex flex-col bg-base-100 border-l border-base-300 min-w-[320px]` |
| Vùng bắt chuột splitter | `group relative w-splitter shrink-0 cursor-col-resize select-none touch-none` |
| Vạch splitter (thường) | `mx-auto h-full w-1 bg-base-300 transition-colors` |
| Vạch splitter (hover) | `group-hover:bg-primary-400` |
| Vạch splitter (đang kéo) | `bg-primary` (thêm khi `isDragging`) |
| Nút thu gọn Sidebar | `btn btn-circle btn-xs absolute top-1/2 -translate-y-1/2 border-base-300 bg-base-100 opacity-0 group-hover:opacity-100` |
| Tooltip tỉ lệ khi kéo | `badge badge-neutral badge-sm absolute -top-6` |

**Thanh điều khiển cuộc gọi**

| Thành phần | Class |
|---|---|
| Khay điều khiển | `mx-auto mb-4 flex w-fit items-center gap-2 rounded-full bg-call-surface px-3 py-2 shadow-lg` |
| Nút tròn mặc định | `btn btn-circle h-11 w-11 min-h-0 border-0 bg-call-control text-white hover:bg-primary-400/40` |
| Nút tròn đang bật | `btn btn-circle h-11 w-11 min-h-0 border-0 bg-primary text-primary-content` |
| Split-button (mic/cam) | `join` bao ngoài; nửa trái `btn join-item h-11 min-h-0 w-7 border-0 bg-call-control text-white px-0`, nửa phải `btn join-item h-11 min-h-0 w-12 border-0 bg-call-control text-white` |
| Mic/cam đang tắt | nửa phải `bg-call-mic-off text-call-mic-off-fg`, nửa trái `bg-call-mic-off-side text-white` |
| Nút Kết thúc | `btn h-11 w-16 min-h-0 rounded-full border-0 bg-error text-white hover:brightness-110` |
| Nhóm Chat/Người tham gia (góc dưới phải) | `flex gap-1 rounded-full bg-call-surface p-1` |
| Ô video | `relative overflow-hidden rounded-2xl bg-call-surface` |
| Nhãn tên người nói | `absolute bottom-2 left-2 rounded-md bg-black/50 px-2 py-0.5 text-sm text-white backdrop-blur` |
| Icon mic tắt trên ô video | `absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-full bg-call-mic-off-side text-white` |
| Avatar chữ cái đầu | `avatar placeholder` > `div.w-20 rounded-full bg-primary-50 text-primary text-2xl font-bold` |

**Sidebar & tab**

| Thành phần | Class |
|---|---|
| Thanh tab (pill) | `flex gap-1 border-b border-base-300 bg-base-100 p-2` |
| Tab đang chọn | `btn btn-sm rounded-full border-0 bg-primary text-primary-content hover:bg-primary-400` |
| Tab không chọn | `btn btn-sm btn-ghost rounded-full text-base-content/60 hover:bg-primary-50 hover:text-primary` |
| Badge đếm proposal trên tab | `badge badge-error badge-xs` |
| Nội dung tab | `flex-1 overflow-y-auto bg-base-200 p-3` |
| Bong bóng transcript | `rounded-2xl bg-base-100 px-3 py-2 shadow-sm` |
| Transcript chưa final | `opacity-60` + cursor `animate-pulse` |
| Evidence box | `bg-yellow-50 border-l-2 border-yellow-400 text-sm italic` |

**Thẻ Proposal & nút hành động**

| Thành phần | Class |
|---|---|
| Thẻ | `card card-compact bg-base-100 border border-base-300 shadow-sm` |
| Badge TASK | `badge badge-info badge-outline` |
| Badge EVENT | `badge badge-accent badge-outline` |
| Badge trạng thái sẵn sàng | `badge badge-success badge-sm` |
| Nút Duyệt | `btn btn-success btn-xs text-white` |
| Nút Từ chối | `btn btn-error btn-outline btn-xs` |
| Nút Sửa | `btn btn-ghost btn-xs text-primary` |
| Nút Xem lịch | `btn btn-outline btn-primary btn-xs` |
| Conflict warning | `bg-red-50 border-l-2 border-red-400 text-red-700 text-xs` |
| History — dòng duyệt | `border-l-4 border-success bg-base-100` |
| History — dòng từ chối | `border-l-4 border-error bg-base-100` |
| History — dòng sửa | `border-l-4 border-primary bg-base-100` |

**Lịch cá nhân**

| Thành phần | Class |
|---|---|
| Ô ngày | `aspect-square rounded-lg bg-base-100 hover:bg-primary-50` |
| Hôm nay trên lịch | `bg-primary text-primary-content rounded-full` |
| Ngày đang xét (highlight từ "Xem lịch") | `ring-2 ring-primary ring-offset-1` |
| Chấm event đã có | `bg-error` |
| Chấm event AI đã duyệt | `bg-success` |
| AI event preview | `bg-blue-100 text-blue-700 animate-pulse` |
| Tag `[AI]` | `badge badge-primary badge-xs` |

**AI Status Bar**

| Thành phần | Class |
|---|---|
| Khung | `border-t border-base-300 bg-neutral px-3 py-2 text-neutral-content` |
| Dot lắng nghe | `status status-success animate-pulse` |
| Dot phân tích | `status status-warning` |
| Dot tạm dừng | `status bg-gray-400` |
| Nút Tạm dừng / Bật lại | `btn btn-xs rounded-full border-0 bg-call-control text-white` |
| Nút Cài đặt | `btn btn-xs btn-ghost btn-circle text-primary-300` |
| Sóng âm | `text-primary-300` (SVG/bar dùng `currentColor`) |

### 4. Quy ước khác
- Bo góc: thẻ/ô video `rounded-2xl`, nút `rounded-full`, input `rounded-xl`.
- Bóng: khay điều khiển `shadow-lg`, thẻ `shadow-sm`.
- Focus: `focus-visible:ring-2 focus-visible:ring-primary-300`.
- Chuyển động: `transition-colors duration-150`; tôn trọng `prefers-reduced-motion` (tắt `animate-pulse` & sóng âm).
- Icon: dùng một bộ duy nhất (`lucide-react`), `stroke-width` 1.75, kích thước 20px (khay) / 16px (card).

---

## File sẽ tạo

```
apps/frontend/src/
├── mock/
│   ├── transcriptMock.js      ← 8 dòng transcript mẫu (is_final: true/false)
│   ├── proposalsMock.js       ← 1 task + 2 event (1 có conflict)
│   └── calendarMock.js        ← lịch tháng 11/2026 của developer@meeting.ai
├── hooks/
│   └── useResizablePanel.js   ← logic kéo: pointer events, clamp, localStorage, phím mũi tên
└── components/
    ├── layout/
    │   └── ResizableSplitter.jsx  ← thanh kéo + nút thu gọn + tooltip tỉ lệ
    ├── call/
    │   └── CallControlBar.jsx     ← khay nút: split-button mic/cam, chia sẻ, giơ tay, kết thúc
    └── ai/
        ├── AIAssistantPanel.jsx   ← container + tab switcher (pill) + layout tổng
        ├── AIStatusBar.jsx        ← đáy cố định (listening / processing / idle)
        ├── LiveTranscript.jsx     ← tab cuộn transcript
        ├── ProposalCard.jsx       ← 1 thẻ đề xuất (task hoặc event)
        ├── ProposalHistory.jsx    ← tab lịch sử Duyệt/Từ chối/Sửa
        └── PersonalCalendar.jsx   ← tab lịch cá nhân theo tháng
tailwind.config.js                 ← theme DaisyUI "meeting" (mục 2 ở trên)
```

`Call.jsx` bọc `<CallColumn />` và `<AIAssistantPanel />` trong `ResizableSplitter` (cột trái là cuộc gọi, cột phải là Sidebar).
Sidebar cũ (gọi điện, tìm kiếm) được gộp lên phần giao diện cuộc gọi, nằm trong `CallControlBar`.
