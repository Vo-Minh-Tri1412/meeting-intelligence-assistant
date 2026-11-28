// Per-account UI preferences (theme, meeting layout, notifications, motion).
// Only whitelisted keys/values are stored; the frontend fills in defaults.
import { users } from "../config/mongoCollections.js";

export const ACCENTS = ["navy", "indigo", "blue", "teal", "green", "amber", "rose", "violet"];
const MODES = ["light", "dark", "system"];

const pick = (value, allowed) => (allowed.includes(value) ? value : undefined);
const bool = (value) => (typeof value === "boolean" ? value : undefined);
const pct = (value, min, max) =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value * 10) / 10)) : undefined;

function compact(obj) {
  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) continue;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const inner = compact(value);
      if (Object.keys(inner).length) out[key] = inner;
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function sanitizePreferences(raw) {
  const p = raw && typeof raw === "object" ? raw : {};
  const web = p.web || {};
  const meeting = p.meeting || {};
  const layout = meeting.layout || {};
  const show = layout.show || {};
  const notifications = p.notifications || {};
  return compact({
    web: { mode: pick(web.mode, MODES), accent: pick(web.accent, ACCENTS) },
    meeting: {
      mode: pick(meeting.mode, MODES),
      accent: pick(meeting.accent, ACCENTS),
      transcriptSize: pick(meeting.transcriptSize, ["sm", "md", "lg", "xl"]),
      layout: {
        preset: pick(layout.preset, ["side", "focus"]),
        merged: bool(layout.merged),
        tab: pick(layout.tab, ["llm", "script"]),
        show: { llm: bool(show.llm), script: bool(show.script) },
        sidePct: pct(layout.sidePct, 18, 50),
        bottomPct: pct(layout.bottomPct, 15, 50),
        splitPct: pct(layout.splitPct, 20, 80),
      },
    },
    notifications: {
      sound: bool(notifications.sound), toasts: bool(notifications.toasts),
      assistantReactions: bool(notifications.assistantReactions),
    },
    motion: pick(p.motion, ["full"]),
    language: pick(p.language, ["en", "vi"]),
  });
}

export async function getPreferences(email, usersCollection = users) {
  const col = await usersCollection();
  const user = await col.findOne({ emailId: email }, { projection: { preferences: 1 } });
  return sanitizePreferences(user?.preferences);
}

export async function savePreferences(email, raw, usersCollection = users) {
  const preferences = sanitizePreferences(raw);
  const col = await usersCollection();
  await col.updateOne(
    { emailId: email },
    { $set: { preferences, preferencesUpdatedAt: new Date().toISOString() } },
  );
  return preferences;
}
