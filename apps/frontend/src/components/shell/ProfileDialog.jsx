import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Camera, Check, Loader2, Palette, Pencil, Trash2, X } from "lucide-react";
import { removeAvatarApiCall, reuseAvatarApiCall, updateProfileApiCall, uploadAvatarApiCall } from "../../service/apiCalls";
import { announceProfile, luminance, renderCrop } from "../../lib/avatarImage";
import { AvatarCropper, AvatarPicker } from "./AvatarEditor";
import { useI18n } from "../../i18n/I18nProvider";
import UserAvatar from "./UserAvatar";
import { accountLabel } from "./accounts";
import "./profile.css";

const FALLBACK_COLOR = "#8b83ed";

/**
 * Profile card: change the avatar (hover the picture → upload a new one or reuse a recent one → choose the
 * area shown in the circle), rename yourself (click the name), and pick the card colour (defaults to the
 * most common colour inside the avatar circle). The same picture + colour are what other people see on
 * your meeting tile while your camera is off.
 */
export default function ProfileDialog({ open, onClose, profile, onChange }) {
  const { t, tServer } = useI18n();
  const nameRef = useRef(null);
  const viewRef = useRef("profile");
  const colorTimer = useRef(null);
  const [preview, setPreview] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [color, setColor] = useState(profile?.profileColor || "");
  const [busy, setBusy] = useState(""); // "avatar" | "name" | "color" | ""
  const [message, setMessage] = useState({ kind: "", text: "" });
  const [view, setViewState] = useState("profile"); // "profile" | "pick" | "crop"
  const [cropFile, setCropFile] = useState(null);
  const [busyRecent, setBusyRecent] = useState("");
  const setView = (next) => { viewRef.current = next; setViewState(next); };

  const email = profile?.emailId || "";
  const name = accountLabel(profile || {});
  const bannerColor = color || profile?.profileColor || FALLBACK_COLOR;
  const darkBanner = luminance(bannerColor) < 0.45;

  useEffect(() => {
    if (!open) return undefined;
    setColor(profile?.profileColor || "");
    setEditingName(false);
    setPreview("");
    setMessage({ kind: "", text: "" });
    setView("profile");
    setCropFile(null);
    // Esc steps back out of the picture editor first, then closes the card.
    const onKey = (e) => {
      if (e.key !== "Escape" || document.activeElement?.classList.contains("profile-name-input")) return;
      if (viewRef.current !== "profile") setView(viewRef.current === "crop" ? "pick" : "profile");
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => { if (editingName) nameRef.current?.select(); }, [editingName]);
  useEffect(() => () => window.clearTimeout(colorTimer.current), []);

  const apply = (patch) => {
    const next = { ...profile, ...patch };
    onChange?.(next);
    announceProfile(next);
  };
  const fail = (error, fallback) => {
    const msg = error?.response?.data?.msg;
    setMessage({ kind: "error", text: msg ? tServer(msg) : t(error?.message || fallback) });
  };

  // Crop editor → upload: the colour is the most common one inside the chosen circle.
  const applyCrop = async ({ img, crop, color: shown }) => {
    setBusy("avatar");
    setMessage({ kind: "", text: "" });
    try {
      const rendered = renderCrop(img, crop);
      const { dataUrl } = rendered;
      const picked = shown || rendered.color; // the colour the editor's swatch showed
      const { user } = await uploadAvatarApiCall(dataUrl, picked);
      setPreview(dataUrl);
      setColor(user.profileColor || picked);
      apply({ avatarVersion: user.avatarVersion, profileColor: user.profileColor });
      setMessage({ kind: "ok", text: t("Profile picture updated.") });
      setView("profile");
      setCropFile(null);
    } catch (error) {
      fail(error, "Couldn't update the picture.");
    } finally {
      setBusy("");
    }
  };

  const chooseRecent = async (item) => {
    setBusyRecent(item.id);
    setMessage({ kind: "", text: "" });
    try {
      const { user } = await reuseAvatarApiCall(item.id);
      setPreview("");
      setColor(user.profileColor || "");
      apply({ avatarVersion: user.avatarVersion, profileColor: user.profileColor });
      setMessage({ kind: "ok", text: t("Profile picture updated.") });
      setView("profile");
    } catch (error) {
      fail(error, "Couldn't update the picture.");
    } finally {
      setBusyRecent("");
    }
  };

  const removePicture = async () => {
    setBusy("avatar");
    try {
      await removeAvatarApiCall();
      setPreview("");
      apply({ avatarVersion: null });
      setMessage({ kind: "ok", text: t("Profile picture removed.") });
    } catch (error) {
      fail(error, "Couldn't remove the picture.");
    } finally {
      setBusy("");
    }
  };

  const startRename = () => { setNameDraft(profile?.displayName || name); setEditingName(true); };
  const saveName = async () => {
    const trimmed = nameDraft.replace(/\s+/g, " ").trim();
    setEditingName(false);
    if (!trimmed || trimmed === (profile?.displayName || "")) return;
    if (trimmed.length < 2) { setMessage({ kind: "error", text: t("Display name must be at least 2 characters.") }); return; }
    setBusy("name");
    try {
      const { user } = await updateProfileApiCall({ displayName: trimmed });
      apply({ displayName: user.displayName });
      setMessage({ kind: "ok", text: t("Name updated.") });
    } catch (error) {
      fail(error, "Unable to update display name.");
    } finally {
      setBusy("");
    }
  };

  // Colour: preview instantly, save once the user stops dragging the picker.
  const changeColor = (value) => {
    setColor(value);
    window.clearTimeout(colorTimer.current);
    colorTimer.current = window.setTimeout(async () => {
      setBusy("color");
      try {
        const { user } = await updateProfileApiCall({ profileColor: value });
        apply({ profileColor: user.profileColor });
      } catch (error) {
        fail(error, "Couldn't save the color.");
      } finally {
        setBusy("");
      }
    }, 450);
  };

  const avatarNode = preview
    ? <span className="user-avatar" style={{ width: "100%", height: "100%" }}><img src={preview} alt="" /></span>
    : <UserAvatar email={email} name={name} avatarVersion={profile?.avatarVersion} profileColor={bannerColor} size="100%" />;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div key="profile" className="profile-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <motion.section role="dialog" aria-modal="true" aria-label={t("Your profile")} className="profile-card"
            style={{ "--profile-color": bannerColor }}
            initial={{ opacity: 0, y: 22, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.98 }} transition={{ type: "spring", stiffness: 420, damping: 32 }}>
            <AnimatePresence mode="wait" initial={false}>
            {view === "profile" ? (
            <motion.div key="profile" initial={{ opacity: 0, x: -16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -16 }}
              transition={{ duration: 0.16 }}>
            <div className={`profile-banner ${darkBanner ? "is-dark" : ""}`}>
              <label className="profile-color-chip" title={t("Card color")}>
                <Palette size={14} />
                <span>{t("Color")}</span>
                <input type="color" value={bannerColor} onChange={(e) => changeColor(e.target.value)} aria-label={t("Card color")} />
              </label>
              <button type="button" className="profile-close" onClick={onClose} aria-label={t("Close")}><X size={16} /></button>
            </div>

            <div className="profile-head">
              <button type="button" className={`profile-avatar ${busy === "avatar" ? "is-busy" : ""}`}
                onClick={() => { setMessage({ kind: "", text: "" }); setView("pick"); }} disabled={busy === "avatar"}
                aria-label={t("Change profile picture")}>
                {avatarNode}
                <span className="profile-avatar-overlay">
                  {busy === "avatar" ? <Loader2 size={22} className="animate-spin" /> : <Camera size={22} />}
                  <small>{busy === "avatar" ? t("Uploading…") : t("Change")}</small>
                </span>
              </button>
              {profile?.avatarVersion && !preview && (
                <button type="button" className="profile-remove" onClick={removePicture} disabled={Boolean(busy)}>
                  <Trash2 size={13} /> {t("Remove picture")}
                </button>
              )}
            </div>

            <div className="profile-body">
              {editingName ? (
                <input ref={nameRef} className="profile-name-input" value={nameDraft} maxLength={80}
                  aria-label={t("Display name")}
                  onChange={(e) => setNameDraft(e.target.value)} onBlur={saveName}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") { e.preventDefault(); saveName(); }
                    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setEditingName(false); }
                  }} />
              ) : (
                <button type="button" className="profile-name" onClick={startRename} title={t("Click to rename")}>
                  <span>{name}</span>
                  {busy === "name" ? <Loader2 size={15} className="animate-spin" /> : <Pencil size={15} className="profile-name-pen" />}
                </button>
              )}
              <p className="profile-email">{email}</p>

              <div className="profile-section">
                <p className="profile-section-title">{t("In meetings")}</p>
                <div className="profile-tile-preview">
                  <span className="profile-tile-avatar">{avatarNode}</span>
                  <span className="profile-tile-name">{name}</span>
                </div>
                <p className="profile-hint">{t("Shown on your tile while your camera is off. The color comes from your picture; change it with the Color button.")}</p>
              </div>

              <p className={`profile-status ${message.kind === "error" ? "is-error" : ""}`} role="status">
                {message.kind === "ok" && <Check size={13} />}
                {message.text || (busy === "color" ? t("Saving…") : "")}
              </p>
            </div>
            </motion.div>
            ) : (
            <motion.div key={view} className="avatar-step-wrap" initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 16 }} transition={{ duration: 0.16 }}>
              {view === "pick" ? (
                <AvatarPicker hasAvatar={Boolean(profile?.avatarVersion)} busyId={busyRecent}
                  onBack={() => setView("profile")} onRecent={chooseRecent}
                  onFile={(file) => { setMessage({ kind: "", text: "" }); setCropFile(file); setView("crop"); }} />
              ) : (
                <AvatarCropper file={cropFile} saving={busy === "avatar"} onCancel={() => setView("pick")} onApply={applyCrop} />
              )}
              {message.kind === "error" && <p className="profile-status is-error avatar-step-error" role="alert">{message.text}</p>}
              <button type="button" className="profile-close" onClick={onClose} aria-label={t("Close")}><X size={16} /></button>
            </motion.div>
            )}
            </AnimatePresence>
          </motion.section>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
