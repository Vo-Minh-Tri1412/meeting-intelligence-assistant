import { X } from "lucide-react";
import { useT } from "../../../i18n/I18nProvider";
import { t as i18nT } from "../../../i18n/I18nProvider";

/** One titled panel (LLM or transcript) inside the meeting layout. */
export function PanelFrame({ title, icon, badge, actions, onHide, children, className = "" }) {
  const t = useT();
  return (
    <section className={`mt-panel ${className}`} aria-label={title}>
      <header className="mt-panel-head">
        <strong>{icon}{title}{badge}</strong>
        <div className="mt-panel-actions">
          {actions}
          {onHide && (
            <button type="button" onClick={onHide} aria-label={t("Hide {title}", { title })} title={t("Hide panel")}>
              <X size={15} />
            </button>
          )}
        </div>
      </header>
      <div className="mt-panel-body">{children}</div>
    </section>
  );
}

/**
 * Several panels merged into one column with tabs. Inactive tabs stay mounted
 * (hidden) so their scroll position, inner tabs and DOM (transcript rows) survive.
 */
export function TabbedPanel({ tabs, active, onSelect, onHide, className = "" }) {
  const current = tabs.find((t) => t.id === active) || tabs[0];
  return (
    <section className={`mt-panel mt-panel--tabs ${className}`}>
      <header className="mt-panel-head">
        <div className="mt-panel-tabs" role="tablist">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={tab.id === current.id}
              onClick={() => onSelect(tab.id)}
            >
              {tab.icon}{tab.title}{tab.badge}
            </button>
          ))}
        </div>
        <div className="mt-panel-actions">
          {current.actions}
          {onHide && (
            <button type="button" onClick={onHide} aria-label={i18nT("Hide column")} title={i18nT("Hide column")}>
              <X size={15} />
            </button>
          )}
        </div>
      </header>
      {tabs.map((tab) => (
        <div
          key={tab.id}
          role="tabpanel"
          className={`mt-panel-body ${tab.id === current.id ? "mt-tab-in" : ""}`}
          hidden={tab.id !== current.id}
        >
          {tab.content}
        </div>
      ))}
    </section>
  );
}
