import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import Splitter from "./Splitter.jsx";
import { PanelFrame, TabbedPanel } from "./PanelFrame.jsx";
import "./MeetingLayout.css";
import { useT } from "../../../i18n/I18nProvider";

const SPRING = { type: "spring", stiffness: 380, damping: 34 };
const panelIn = {
  initial: { opacity: 0, x: 24 },
  animate: { opacity: 1, x: 0 },
  exit: { opacity: 0, x: 24 },
};
const stripIn = {
  initial: { opacity: 0, y: 24 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: 24 },
};

/**
 * Arranges the video stage and the LLM / transcript panels according to
 * prefs.meeting.layout. `panels.llm` / `panels.script` describe each panel:
 * { title, icon, badge, actions, content }. A panel left out of `panels` is never shown.
 */
export default function MeetingLayout({ layout, drawer, onLayoutChange, onDrawerChange, stage, panels }) {
  const t = useT();
  const rootRef = useRef(null);
  const sidebarRef = useRef(null);
  const [draft, setDraft] = useState({});
  const [dragging, setDragging] = useState(false);
  const sizes = { ...layout, ...draft };
  const panelIds = ["llm", "script"].filter((id) => panels[id]);
  const shown = (name) => Boolean(panels[name] && layout.show[name]);

  // Drop the drag draft once the persisted value catches up.
  useEffect(() => { if (!dragging) setDraft({}); }, [dragging, layout.sidePct, layout.bottomPct, layout.splitPct]);

  const sizeProps = (key, extra) => ({
    value: sizes[key],
    onDrag: (pct) => setDraft((d) => ({ ...d, [key]: pct })),
    onCommit: (pct) => { setDraft((d) => ({ ...d, [key]: pct })); onLayoutChange({ [key]: pct }); },
    onDraggingChange: setDragging,
    ...extra,
  });

  const hide = (name) => () => onLayoutChange({ show: { [name]: false } });
  const frame = (name) => {
    const p = panels[name];
    return (
      <PanelFrame title={p.title} icon={p.icon} badge={p.badge} actions={p.actions} onHide={hide(name)}>
        {p.content}
      </PanelFrame>
    );
  };
  const tabbed = (onHide) => (
    <TabbedPanel
      tabs={panelIds.map((id) => ({ id, ...panels[id] }))}
      active={layout.tab}
      onSelect={(tab) => (layout.preset === "focus" ? onDrawerChange(tab) : onLayoutChange({ tab }))}
      onHide={onHide}
    />
  );
  const animateLayout = dragging ? false : true;
  const xFromRight = (rect, e) => ((rect.right - e.clientX) / rect.width) * 100;

  if (layout.preset === "focus") {
    return (
      <div ref={rootRef} className="mt-layout mt-layout--focus">
        <div className="mt-stage">{stage}</div>
        <AnimatePresence>
          {drawer && (
            <motion.aside key="drawer" className="mt-drawer" {...panelIn} transition={SPRING}>
              {panelIds.length === 1 ? (
                <PanelFrame {...panels[panelIds[0]]} onHide={() => onDrawerChange(null)}>{panels[panelIds[0]].content}</PanelFrame>
              ) : <TabbedPanel
                tabs={panelIds.map((id) => ({ id, ...panels[id] }))}
                active={drawer}
                onSelect={onDrawerChange}
                onHide={() => onDrawerChange(null)}
              />}
            </motion.aside>
          )}
        </AnimatePresence>
      </div>
    );
  }

  if (layout.preset === "bottom") {
    return (
      <div ref={rootRef} className="mt-layout mt-layout--bottom">
        <motion.div layout={animateLayout} className="mt-top" transition={SPRING}>
          <div className="mt-stage">{stage}</div>
          {shown("llm") && (
            <Splitter axis="x" containerRef={rootRef} min={18} max={50} label={t("Drag to resize the LLM panel")}
              toPct={xFromRight} {...sizeProps("sidePct")} />
          )}
          <AnimatePresence initial={false}>
            {shown("llm") && (
              <motion.aside key="llm" className="mt-side" style={{ width: `${sizes.sidePct}%` }}
                layout={animateLayout} {...panelIn} transition={SPRING}>
                {frame("llm")}
              </motion.aside>
            )}
          </AnimatePresence>
        </motion.div>
        {shown("script") && (
          <Splitter axis="y" containerRef={rootRef} min={15} max={50} label={t("Drag to resize the transcript")}
            toPct={(rect, e) => ((rect.bottom - e.clientY) / rect.height) * 100} {...sizeProps("bottomPct")} />
        )}
        <AnimatePresence initial={false}>
          {shown("script") && (
            <motion.section key="script" className="mt-bottom mt-subtitles" style={{ height: `${sizes.bottomPct}%` }}
              layout={animateLayout} {...stripIn} transition={SPRING}>
              {frame("script")}
            </motion.section>
          )}
        </AnimatePresence>
      </div>
    );
  }

  // preset "side"
  const sidebarOpen = shown("llm") || shown("script");
  const stacked = !layout.merged && shown("llm") && shown("script");
  return (
    <div ref={rootRef} className="mt-layout mt-layout--side">
      <motion.div layout={animateLayout} className="mt-stage" transition={SPRING}>{stage}</motion.div>
      {sidebarOpen && (
        <Splitter axis="x" containerRef={rootRef} min={18} max={50} label={t("Drag to resize the right column")}
          toPct={xFromRight} {...sizeProps("sidePct")} />
      )}
      <AnimatePresence initial={false}>
        {sidebarOpen && (
          <motion.aside key="sidebar" ref={sidebarRef} className="mt-side" style={{ width: `${sizes.sidePct}%` }}
            layout={animateLayout} {...panelIn} transition={SPRING}>
            {layout.merged ? tabbed(() => onLayoutChange({ show: { llm: false, script: false } })) : (
              <>
                {shown("llm") && (
                  <div className="mt-slot" style={stacked ? { flexBasis: `${sizes.splitPct}%` } : undefined}>
                    {frame("llm")}
                  </div>
                )}
                {stacked && (
                  <Splitter axis="y" containerRef={sidebarRef} min={20} max={80} keyDir={-1}
                    label={t("Drag to split LLM / transcript height")}
                    toPct={(rect, e) => ((e.clientY - rect.top) / rect.height) * 100} {...sizeProps("splitPct")} />
                )}
                {shown("script") && <div className="mt-slot mt-slot--fill">{frame("script")}</div>}
              </>
            )}
          </motion.aside>
        )}
      </AnimatePresence>
    </div>
  );
}
