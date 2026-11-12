import { Search, X } from "lucide-react";
import { useT } from "../../i18n/I18nProvider";

/**
 * SearchBar — rounded search input with clear button.
 *
 * @param {{ value: string, onChange: (v: string) => void, placeholder?: string, label?: string, className?: string }} props
 */
export default function SearchBar({ value, onChange, placeholder = "Search…", label = "Search", className = "" }) {
  const t = useT();
  return (
    <label
      className={[
        "flex h-10 items-center gap-2 rounded-full border border-base-300 bg-base-100 px-3",
        "focus-within:border-primary focus-within:ring-2 focus-within:ring-primary-100",
        className,
      ].join(" ")}
    >
      <Search size={16} strokeWidth={1.75} className="shrink-0 text-base-content/50" aria-hidden />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        className="w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-base-content/40 [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label={t("Clear search")}
          className="btn btn-ghost btn-circle btn-xs text-base-content/50"
        >
          <X size={14} aria-hidden />
        </button>
      )}
    </label>
  );
}
