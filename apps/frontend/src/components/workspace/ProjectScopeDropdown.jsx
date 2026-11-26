import { useEffect, useId, useRef, useState } from "react";
import { FiCheck, FiChevronDown } from "react-icons/fi";

/**
 * Sidebar "Project scope" picker. Replaces a native <select> so the option list
 * can unfold top-to-bottom; it expands in place (pushes the nav down) so the
 * sidebar's scroll container never clips it.
 */
export default function ProjectScopeDropdown({ projects, value, onChange, allLabel, ariaLabel }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const listId = useId();

  const options = [
    { id: "", label: `${allLabel}${projects.length})` },
    ...projects.map((p) => ({ id: p.id, label: `${p.name} (${(p.members || []).length})` })),
  ];
  const current = options.find((o) => o.id === value) || options[0];

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (e) => { if (!rootRef.current?.contains(e.target)) setOpen(false); };
    const onKey = (e) => {
      if (e.key === "Escape") { setOpen(false); triggerRef.current?.focus(); }
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const choose = (id) => {
    setOpen(false);
    triggerRef.current?.focus();
    if (id !== value) onChange(id);
  };

  // Arrow keys move between options while the list is open.
  const onListKeyDown = (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...rootRef.current.querySelectorAll(".scope-option")];
    const at = items.indexOf(document.activeElement);
    const next = e.key === "ArrowDown" ? Math.min(items.length - 1, at + 1) : Math.max(0, at - 1);
    items[next]?.focus();
  };

  return (
    <div ref={rootRef} className={`scope-dropdown ${open ? "is-open" : ""}`}>
      <button
        ref={triggerRef}
        type="button"
        className="scope-trigger"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) { e.preventDefault(); setOpen(true); }
        }}
      >
        <span className="scope-trigger-label">{current.label}</span>
        <FiChevronDown className="scope-chevron" aria-hidden="true" />
      </button>
      <div className="scope-panel" aria-hidden={!open}>
        <ul id={listId} role="listbox" aria-label={ariaLabel} className="scope-list" onKeyDown={onListKeyDown}>
          {options.map((o, i) => (
            <li key={o.id || "all"} role="presentation" style={{ "--i": i }}>
              <button
                type="button"
                role="option"
                aria-selected={o.id === value}
                className={`scope-option ${o.id === value ? "is-current" : ""}`}
                tabIndex={open ? 0 : -1}
                onClick={() => choose(o.id)}
              >
                <span>{o.label}</span>
                {o.id === value && <FiCheck aria-hidden="true" />}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
