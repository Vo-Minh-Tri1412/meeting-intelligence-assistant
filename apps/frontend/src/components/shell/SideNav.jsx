import { NavLink } from "react-router-dom";
import { CalendarDays, History } from "lucide-react";

const NAV_ITEMS = [
  { to: "/calendar", label: "Lịch / Events", shortLabel: "Lịch", icon: CalendarDays },
  { to: "/history", label: "Lịch sử họp", shortLabel: "Lịch sử", icon: History },
];

/** Một mục: icon trong viên thuốc + nhãn nhỏ (kiểu Google Meet). */
function NavItem({ to, label, icon: Icon, compact }) {
  return (
    <NavLink
      to={to}
      className="group flex flex-1 flex-col items-center gap-1 rounded-xl py-2 outline-none focus-visible:ring-2 focus-visible:ring-primary-300 lg:flex-none"
    >
      {({ isActive }) => (
        <>
          <span
            className={[
              "grid h-8 w-14 place-items-center rounded-full transition-colors duration-150",
              isActive ? "bg-primary-100 text-primary" : "text-base-content/60 group-hover:bg-primary-50 group-hover:text-primary",
            ].join(" ")}
          >
            <Icon size={20} strokeWidth={1.75} aria-hidden />
          </span>
          <span
            className={[
              "text-center text-xs leading-tight",
              isActive ? "font-semibold text-primary" : "text-base-content/70",
              compact ? "" : "px-1",
            ].join(" ")}
          >
            {label}
          </span>
        </>
      )}
    </NavLink>
  );
}

/**
 * SideNav — ≥1024px: cột trái 88px; <1024px: thanh tab dưới đáy.
 *
 * @param {{ collapsed?: boolean }} props
 */
export default function SideNav({ collapsed = false }) {
  return (
    <>
      <nav
        aria-label="Menu chính"
        className={[
          "hidden w-[88px] shrink-0 flex-col gap-2 border-r border-base-300 bg-base-100 px-1 py-4",
          collapsed ? "" : "lg:flex",
        ].join(" ")}
      >
        {NAV_ITEMS.map((item) => (
          <NavItem key={item.to} {...item} />
        ))}
      </nav>

      <nav
        aria-label="Menu chính"
        className="fixed inset-x-0 bottom-0 z-30 flex h-16 border-t border-base-300 bg-base-100 px-2 lg:hidden"
      >
        {NAV_ITEMS.map((item) => (
          <NavItem key={item.to} {...item} label={item.shortLabel} compact />
        ))}
      </nav>
    </>
  );
}
