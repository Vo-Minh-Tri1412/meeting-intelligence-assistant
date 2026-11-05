// Màu theo loại event: 🔴 có sẵn · 🟢 AI đã duyệt · 🔵 AI đề xuất (chưa duyệt)

export const EVENT_TYPE_STYLES = {
  existing: {
    label: "Sự kiện có sẵn",
    dot: "bg-error",
    chip: "bg-error/10 text-error",
  },
  approved: {
    label: "AI đã duyệt",
    dot: "bg-success",
    chip: "bg-success/10 text-green-700",
  },
  preview: {
    label: "AI đang đề xuất",
    dot: "bg-info motion-safe:animate-pulse",
    chip: "bg-blue-100 text-blue-700 motion-safe:animate-pulse",
  },
};

export const EVENT_TYPE_ORDER = ["existing", "approved", "preview"];

export function eventTimeLabel(event) {
  if (!event.start) return "Cả ngày";
  return event.end ? `${event.start}–${event.end}` : event.start;
}
