/**
 * Normalize lookups and updates against `workspace.memberDirectory`.
 *
 * Backend `buildMemberDirectory()` stores entries keyed by lowercase email as
 * `{ name, email, aliases, role }`, while optimistic UI updates or legacy payloads
 * may pass plain strings or nullish values. These helpers guarantee string-safe
 * resolution across Workspace and MeetingRoom without throwing in render paths.
 */

export function lookupDirectoryName(directory, email) {
  if (!directory || typeof directory !== "object" || !email) return "";
  const key = String(email).trim().toLowerCase();
  if (!key) return "";
  const entry = directory[key];
  if (typeof entry === "string") return entry.trim();
  if (entry && typeof entry === "object") {
    if (typeof entry.name === "string" && entry.name.trim()) {
      return entry.name.trim();
    }
    if (typeof entry.displayName === "string" && entry.displayName.trim()) {
      return entry.displayName.trim();
    }
  }
  return "";
}

export function formatDirectoryEmailLabel(directory, email) {
  if (!email) return "Unknown user";
  const cleanEmail = String(email).trim();
  if (!cleanEmail) return "Unknown user";
  const key = cleanEmail.toLowerCase();
  const mappedName = lookupDirectoryName(directory, cleanEmail);
  if (mappedName && mappedName.toLowerCase() !== key) {
    return `${mappedName} (${cleanEmail})`;
  }
  return cleanEmail;
}

/** Name only, never the email: the directory name, else the part of the email before "@". */
export function formatDirectoryName(directory, email) {
  const cleanEmail = String(email || "").trim();
  if (!cleanEmail) return "Unknown user";
  const mappedName = lookupDirectoryName(directory, cleanEmail);
  if (mappedName && mappedName.toLowerCase() !== cleanEmail.toLowerCase()) return mappedName;
  return cleanEmail.split("@")[0] || "Unknown user";
}

export function upsertDirectoryDisplayName(directory, email, displayName) {
  const base = directory && typeof directory === "object" ? { ...directory } : {};
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanName = String(displayName || "").trim();
  if (!cleanEmail || !cleanName) return base;
  const prev = base[cleanEmail];
  base[cleanEmail] = {
    ...(prev && typeof prev === "object" ? prev : {}),
    name: cleanName,
    email: cleanEmail,
  };
  return base;
}
