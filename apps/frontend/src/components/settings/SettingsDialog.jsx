import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Check, Cloud, CloudOff, Loader2, RotateCcw, X } from "lucide-react";
import { usePreferences } from "../../preferences/PreferencesProvider";
import {
  ACCENTS, LAYOUT_PRESETS, MODES, MOTION, TRANSCRIPT_SIZES,
} from "../../preferences/prefsModel.js";

const TABS = [
  { id: "web", label: "Giao diện web" },
  { id: "meeting", label: "Phòng họp" },
  { id: "other", label: "Thông báo & chuyển động" },
];

function Segmented({ value, options, onChange, label }) {
  return (
    <div className="join" role="radiogroup" aria-label={label}>
      {Object.entries(options).map(([key, text]) => (
        <button key={key} type="button" role="radio" aria-checked={value === key}
          className={`btn join-item btn-sm ${value === key ? "btn-primary" : "btn-ghost border-base-300"}`}
          onClick={() => onChange(key)}>
          {text}
        </button>
      ))}
    </div>
  );
}

function AccentPicker({ value, onChange, label }) {
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={label}>
      {Object.entries(ACCENTS).map(([key, { label: name, hex }]) => (
        <button key={key} type="button" role="radio" aria-checked={value === key} title={name} aria-label={name}
          onClick={() => onChange(key)}
          className="grid h-8 w-8 place-items-center rounded-full ring-offset-2 ring-offset-base-100 hover:scale-110"
          style={{ background: hex, boxShadow: value === key ? `0 0 0 2px ${hex}` : "none" }}>
          {value === key && <Check size={15} color="#fff" strokeWidth={3} />}
        </button>
      ))}
    </div>
  );
}

/** Tiny diagram of each meeting layout preset. */
function LayoutThumb({ preset }) {
  const box = "rounded-sm bg-base-content/20";
  const accent = "rounded-sm bg-primary/60";
  return (
    <div className="flex h-14 w-24 gap-1 rounded-md border border-base-300 bg-base-200 p-1">
      {preset === "side" && (<><div className={`${box} flex-1`} /><div className="flex w-7 flex-col gap-1"><div className={`${accent} flex-1`} /><div className={`${box} flex-1`} /></div></>)}
      {preset === "bottom" && (
        <div className="flex flex-1 flex-col gap-1">
          <div className="flex flex-1 gap-1"><div className={`${box} flex-1`} /><div className={`${accent} w-7`} /></div>
          <div className={`${box} h-3`} />
        </div>
      )}
      {preset === "focus" && <div className={`${box} flex-1`} />}
    </div>
  );
}

function Row({ title, hint, children }) {
  return (
    <div className="flex flex-col gap-2 border-b border-base-300 py-4 last:border-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-sm font-semibold">{title}</p>
        {hint && <p className="text-xs text-base-content/60">{hint}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function SaveBadge({ state }) {
  if (state === "saving") return <span className="flex items-center gap-1 text-xs text-base-content/60"><Loader2 size={13} className="animate-spin" /> Đang lưu…</span>;
  if (state === "error") return <span className="flex items-center gap-1 text-xs text-error"><CloudOff size={13} /> Chưa lưu được lên tài khoản</span>;
  if (state === "saved") return <span className="flex items-center gap-1 text-xs text-success"><Cloud size={13} /> Đã lưu vào tài khoản</span>;
  return null;
}

export default function SettingsDialog({ open, onClose, initialTab = "web" }) {
  const { prefs, update, reset, saveState } = usePreferences();
  const [tab, setTab] = useState(initialTab);
  const closeRef = useRef(null);
  const meeting = prefs.meeting;
  const layout = meeting.layout;

  useEffect(() => { if (open) setTab(initialTab); }, [open, initialTab]);
  useEffect(() => {
    if (!open) return undefined;
    closeRef.current?.focus();
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const setLayout = (patch) => update({ meeting: { layout: patch } });

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div key="settings" className="fixed inset-0 z-[100] grid place-items-center bg-black/50 p-4"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
          <motion.div role="dialog" aria-modal="true" aria-labelledby="settings-title"
            className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-base-100 text-base-content shadow-2xl"
            initial={{ opacity: 0, y: 24, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.98 }} transition={{ type: "spring", stiffness: 420, damping: 34 }}
            onClick={(e) => e.stopPropagation()}>
            <header className="flex items-center justify-between gap-3 border-b border-base-300 px-5 py-4">
              <div>
                <h2 id="settings-title" className="text-lg font-bold">Cài đặt cá nhân</h2>
                <SaveBadge state={saveState} />
              </div>
              <button ref={closeRef} type="button" className="btn btn-circle btn-ghost btn-sm" onClick={onClose} aria-label="Đóng cài đặt">
                <X size={18} />
              </button>
            </header>
            <nav className="flex gap-1 overflow-x-auto border-b border-base-300 px-4 pt-2" role="tablist">
              {TABS.map((t) => (
                <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
                  className={`relative whitespace-nowrap px-3 py-2 text-sm font-medium ${tab === t.id ? "text-primary" : "text-base-content/60 hover:text-base-content"}`}>
                  {t.label}
                  {tab === t.id && <motion.span layoutId="settings-tab" className="absolute inset-x-1 -bottom-px h-0.5 rounded-full bg-primary" />}
                </button>
              ))}
            </nav>
            <div className="min-h-0 flex-1 overflow-y-auto px-5">
              <AnimatePresence mode="wait" initial={false}>
                <motion.div key={tab} initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -12 }} transition={{ duration: 0.16 }}>
                  {tab === "web" && (
                    <>
                      <Row title="Chế độ màu" hint="Áp dụng cho workspace, trang media, đăng nhập.">
                        <Segmented label="Chế độ màu web" value={prefs.web.mode} options={MODES} onChange={(mode) => update({ web: { mode } })} />
                      </Row>
                      <Row title="Màu nhấn" hint="Màu của nút, tab và điểm nhấn trên web.">
                        <AccentPicker label="Màu nhấn web" value={prefs.web.accent} onChange={(accent) => update({ web: { accent } })} />
                      </Row>
                    </>
                  )}
                  {tab === "meeting" && (
                    <>
                      <Row title="Chế độ màu phòng họp" hint="Tách riêng với phần còn lại của web.">
                        <Segmented label="Chế độ màu phòng họp" value={meeting.mode} options={MODES} onChange={(mode) => update({ meeting: { mode } })} />
                      </Row>
                      <Row title="Màu nhấn phòng họp">
                        <AccentPicker label="Màu nhấn phòng họp" value={meeting.accent} onChange={(accent) => update({ meeting: { accent } })} />
                      </Row>
                      <Row title="Bố cục" hint="Có thể kéo đường chia trong phòng họp để đổi kích thước.">
                        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Bố cục phòng họp">
                          {Object.entries(LAYOUT_PRESETS).map(([key, { label }]) => (
                            <button key={key} type="button" role="radio" aria-checked={layout.preset === key}
                              onClick={() => setLayout({ preset: key })}
                              className={`flex flex-col items-center gap-1 rounded-xl border-2 p-2 text-xs ${layout.preset === key ? "border-primary" : "border-transparent hover:border-base-300"}`}>
                              <LayoutThumb preset={key} />
                              {label}
                            </button>
                          ))}
                        </div>
                      </Row>
                      <Row title="Gộp LLM và transcript thành 1 cột" hint="Có tab để chuyển qua lại (bố cục “Video trái, panel phải”).">
                        <input type="checkbox" className="toggle toggle-primary" checked={layout.merged}
                          disabled={layout.preset !== "side"} onChange={(e) => setLayout({ merged: e.target.checked })} />
                      </Row>
                      <Row title="Cỡ chữ transcript">
                        <Segmented label="Cỡ chữ transcript" value={meeting.transcriptSize} options={TRANSCRIPT_SIZES}
                          onChange={(transcriptSize) => update({ meeting: { transcriptSize } })} />
                      </Row>
                    </>
                  )}
                  {tab === "other" && (
                    <>
                      <Row title="Âm báo khi LLM có đề xuất">
                        <input type="checkbox" className="toggle toggle-primary" checked={prefs.notifications.sound}
                          onChange={(e) => update({ notifications: { sound: e.target.checked } })} />
                      </Row>
                      <Row title="Hiện popup thông báo" hint="Khi tắt, chỉ còn badge đếm trên nút ✨.">
                        <input type="checkbox" className="toggle toggle-primary" checked={prefs.notifications.toasts}
                          onChange={(e) => update({ notifications: { toasts: e.target.checked } })} />
                      </Row>
                      <Row title="Chuyển động" hint="“Giảm chuyển động” tắt gần hết animation.">
                        <Segmented label="Chuyển động" value={prefs.motion} options={MOTION} onChange={(value) => update({ motion: value })} />
                      </Row>
                    </>
                  )}
                </motion.div>
              </AnimatePresence>
            </div>
            <footer className="flex items-center justify-between border-t border-base-300 px-5 py-3">
              <button type="button" className="btn btn-ghost btn-sm" onClick={reset}><RotateCcw size={14} /> Khôi phục mặc định</button>
              <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>Xong</button>
            </footer>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
