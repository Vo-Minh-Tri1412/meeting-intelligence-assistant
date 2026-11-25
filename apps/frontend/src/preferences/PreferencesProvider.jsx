import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MotionConfig } from "motion/react";
import { useAuth } from "../components/conextAPI/authContext";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { fetchPreferences, savePreferences } from "../service/preferencesApi";
import {
  DEFAULT_PREFS, accentVars, mergePrefs, normalizePrefs, prefsForNewAccount, resolveMode, resolveReducedMotion,
} from "./prefsModel.js";

const CACHE_KEY = "mia.prefs";
const LEGACY_SOUND_KEY = "mia.live.sound";
const SAVE_DELAY_MS = 600;
const PrefsContext = createContext(null);

function readCache() {
  try {
    const cached = localStorage.getItem(CACHE_KEY);
    if (cached) return normalizePrefs(JSON.parse(cached));
    const legacySoundOff = localStorage.getItem(LEGACY_SOUND_KEY) === "off";
    return mergePrefs(DEFAULT_PREFS, { notifications: { sound: !legacySoundOff } });
  } catch {
    return normalizePrefs(DEFAULT_PREFS);
  }
}

function writeCache(prefs) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(prefs));
  } catch {
    /* storage blocked: preferences still live in memory and on the account */
  }
}

/** Account-backed UI preferences with a localStorage cache for instant first paint. */
export function PreferencesProvider({ children }) {
  const { loggedIn } = useAuth();
  const [prefs, setPrefs] = useState(readCache);
  const [saveState, setSaveState] = useState("idle"); // idle | saving | saved | error
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  const systemReduce = useMediaQuery("(prefers-reduced-motion: reduce)");
  const saveTimer = useRef(null);
  const pending = useRef(null);
  const changedLocally = useRef(false);
  const saving = useRef(false);

  const flush = useCallback(async function flushLatest() {
    if (saving.current) return;
    const value = pending.current;
    pending.current = null;
    if (!value) return;
    saving.current = true;
    setSaveState("saving");
    try {
      await savePreferences(value);
      setSaveState("saved");
    } catch {
      setSaveState("error");
    } finally {
      saving.current = false;
      if (pending.current) void flushLatest();
    }
  }, []);

  const scheduleSave = useCallback((value) => {
    if (!loggedIn) return;
    pending.current = value;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(flush, SAVE_DELAY_MS);
  }, [flush, loggedIn]);

  // Account values win over the local cache. A brand-new account adopts the cached look,
  // but always starts in English (the language is a per-account choice).
  useEffect(() => {
    if (!loggedIn) {
      changedLocally.current = false;
      return undefined;
    }
    let cancelled = false;
    fetchPreferences()
      .then((remote) => {
        if (cancelled || changedLocally.current) return;
        if (Object.keys(remote).length) {
          const next = normalizePrefs(remote);
          setPrefs(next);
          writeCache(next);
        } else {
          const next = prefsForNewAccount(readCache());
          setPrefs(next);
          writeCache(next);
          scheduleSave(next);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [loggedIn, scheduleSave]);

  useEffect(() => () => window.clearTimeout(saveTimer.current), []);

  const update = useCallback((patch) => {
    changedLocally.current = true;
    setPrefs((prev) => {
      const next = mergePrefs(prev, patch);
      writeCache(next);
      scheduleSave(next);
      return next;
    });
  }, [scheduleSave]);

  const reset = useCallback(() => {
    changedLocally.current = true;
    const next = normalizePrefs(DEFAULT_PREFS);
    setPrefs(next);
    writeCache(next);
    scheduleSave(next);
  }, [scheduleSave]);

  const webMode = resolveMode(prefs.web.mode, systemDark);
  const meetingMode = resolveMode(prefs.meeting.mode, systemDark);
  const reducedMotion = resolveReducedMotion(prefs.motion, systemReduce);

  // Apply the web theme to <html> so daisyUI, Tailwind and plain CSS all follow it.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = webMode === "dark" ? "meeting-dark" : "meeting";
    root.dataset.miaMode = webMode;
    root.dataset.motion = reducedMotion ? "reduce" : "full";
    root.style.colorScheme = webMode;
    const vars = accentVars(prefs.web.accent);
    for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
    root.style.setProperty("--p", vars["--mia-accent-oklch"]);
    root.style.setProperty("--pc", vars["--mia-accent-content-oklch"]);
  }, [webMode, reducedMotion, prefs.web.accent]);

  const value = useMemo(() => ({
    prefs, update, reset, saveState, webMode, meetingMode, reducedMotion,
  }), [prefs, update, reset, saveState, webMode, meetingMode, reducedMotion]);

  return (
    <PrefsContext.Provider value={value}>
      <MotionConfig reducedMotion={reducedMotion ? "always" : "never"}>{children}</MotionConfig>
    </PrefsContext.Provider>
  );
}

export function usePreferences() {
  const ctx = useContext(PrefsContext);
  if (!ctx) throw new Error("usePreferences must be used inside <PreferencesProvider>");
  return ctx;
}
