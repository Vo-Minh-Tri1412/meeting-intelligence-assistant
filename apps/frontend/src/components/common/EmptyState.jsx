/**
 * EmptyState — minh hoạ nhỏ cho danh sách rỗng / lỗi / không tìm thấy.
 *
 * @param {{ icon: React.ComponentType, title: string, description?: string, action?: React.ReactNode, tone?: "default" | "error" }} props
 */
export default function EmptyState({ icon: Icon, title, description, action, tone = "default" }) {
  const iconTone = tone === "error" ? "bg-error/10 text-error" : "bg-primary-50 text-primary";

  return (
    <div className="flex flex-col items-center px-4 py-12 text-center" role={tone === "error" ? "alert" : undefined}>
      {Icon && (
        <div className={`mb-4 grid h-16 w-16 place-items-center rounded-full ${iconTone}`}>
          <Icon size={28} strokeWidth={1.75} aria-hidden />
        </div>
      )}
      <p className="font-semibold text-base-content">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-base-content/60">{description}</p>}
      {action && <div className="mt-5 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}
