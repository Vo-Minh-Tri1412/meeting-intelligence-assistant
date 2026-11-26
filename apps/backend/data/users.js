import { users } from "../config/mongoCollections.js";
import { validEmail, validPassword } from "../utils/validatiton.js";
import hash from "../utils/encryption.js";
import { randomUUID } from "node:crypto";

export function cleanDisplayName(raw) {
  if (raw === undefined || raw === null) return "";
  return String(raw).replace(/\s+/g, " ").trim().slice(0, 80);
}

export const getUser = async (email) => {
  email = validEmail(email);
  const usersCollection = await users();
  let user = await usersCollection.findOne({ emailId: email });
  if (user == null) {
    const notFoundError = new Error("User not found");
    notFoundError.code = "USER_NOT_FOUND";
    throw notFoundError;
  }
  user._id = user._id.toString();
  user.displayName = cleanDisplayName(user.displayName);
  return user;
};

export const addUser = async (email, password, displayName = "") => {
  email = validEmail(email);
  password = validPassword(password);
  password = await hash.generateHash(password);

  const usersCollection = await users();
  let user = await usersCollection.insertOne({
    emailId: email,
    displayName: cleanDisplayName(displayName),
    password: password,
    meetId: "",
  });

  if (!user.acknowledged || !user.insertedId) throw "Could not add user";
  return user.insertedId.toString();
};

export const updateUserProfile = async (email, { displayName } = {}) => {
  email = validEmail(email);
  const cleanName = cleanDisplayName(displayName);
  const usersCollection = await users();
  await usersCollection.updateOne(
    { emailId: email },
    { $set: { displayName: cleanName, updatedAt: new Date().toISOString() } },
  );
  return getUser(email);
};

// ---- Avatar + profile color ---------------------------------------------------
// The browser crops/resizes the picture to a small square before upload; we only
// accept small PNG / JPEG / WebP data URLs and serve them back by email + version.
export const AVATAR_MAX_BYTES = 200 * 1024;
const AVATAR_DATA_URL = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export const cleanProfileColor = (raw) => (HEX_COLOR.test(String(raw || "")) ? String(raw).toLowerCase() : null);

/** Public avatar/colour fields of a user row (never the image bytes). */
export const publicProfileFields = (user) => ({
  avatarVersion: user?.avatar?.updatedAt || null,
  profileColor: cleanProfileColor(user?.profileColor),
});

/** Parse an uploaded data URL; throws an Error with a user-facing message when invalid. */
export function parseAvatarDataUrl(dataUrl) {
  const match = AVATAR_DATA_URL.exec(String(dataUrl || ""));
  if (!match) throw new Error("Upload a PNG, JPEG or WebP image.");
  const bytes = Buffer.from(match[2], "base64");
  if (!bytes.length) throw new Error("Upload a PNG, JPEG or WebP image.");
  if (bytes.length > AVATAR_MAX_BYTES) throw new Error("The picture is too large.");
  return { type: match[1], data: match[2], size: bytes.length };
}

export const MAX_RECENT_AVATARS = 6;

/** Upload a new picture: it becomes the avatar and the newest of the recent avatars (max 6). */
export const updateUserAvatar = async (email, { dataUrl, profileColor } = {}, usersCollectionFn = users) => {
  email = validEmail(email);
  const { type, data } = parseAvatarDataUrl(dataUrl);
  const now = new Date().toISOString();
  const color = cleanProfileColor(profileColor);
  const col = await usersCollectionFn();
  const row = await col.findOne({ emailId: email });
  let history = Array.isArray(row?.avatarHistory) ? row.avatarHistory : [];
  // A picture uploaded before the history existed is kept as the first "recent" entry.
  if (!history.length && row?.avatar?.data) {
    history = [{ id: randomUUID(), type: row.avatar.type, data: row.avatar.data,
      color: cleanProfileColor(row.profileColor), createdAt: row.avatar.updatedAt || now }];
  }
  const item = { id: randomUUID(), type, data, color, createdAt: now };
  const avatarHistory = [item, ...history].slice(0, MAX_RECENT_AVATARS);
  await col.updateOne(
    { emailId: email },
    { $set: { avatar: { type, data, updatedAt: now, recentId: item.id }, profileColor: color, avatarHistory, updatedAt: now } },
  );
  return { avatarVersion: now, profileColor: color };
};

/** The signed-in user's recent avatars, newest first, without image bytes. */
export const listRecentAvatars = async (email, usersCollectionFn = users) => {
  const row = await (await usersCollectionFn()).findOne({ emailId: String(email || "").trim().toLowerCase() });
  return (row?.avatarHistory || []).map(({ id, color, createdAt }) => ({ id, color: color || null, createdAt }));
};

export const getRecentAvatar = async (email, id, usersCollectionFn = users) => {
  const row = await (await usersCollectionFn()).findOne({ emailId: String(email || "").trim().toLowerCase() });
  const item = (row?.avatarHistory || []).find((entry) => entry.id === id);
  return item ? { type: item.type, buffer: Buffer.from(item.data, "base64"), createdAt: item.createdAt } : null;
};

/** Switch back to one of the recent avatars (and its colour); it moves to the front of the list. */
export const useRecentAvatar = async (email, id, usersCollectionFn = users) => {
  email = validEmail(email);
  const col = await usersCollectionFn();
  const row = await col.findOne({ emailId: email });
  const history = row?.avatarHistory || [];
  const item = history.find((entry) => entry.id === id);
  if (!item) throw new Error("That picture is no longer available.");
  const now = new Date().toISOString();
  const avatarHistory = [item, ...history.filter((entry) => entry.id !== id)];
  await col.updateOne(
    { emailId: email },
    { $set: { avatar: { type: item.type, data: item.data, updatedAt: now, recentId: item.id },
      profileColor: cleanProfileColor(item.color), avatarHistory, updatedAt: now } },
  );
  return { avatarVersion: now, profileColor: cleanProfileColor(item.color) };
};

export const clearUserAvatar = async (email, usersCollectionFn = users) => {
  email = validEmail(email);
  const col = await usersCollectionFn();
  await col.updateOne({ emailId: email }, { $set: { avatar: null, updatedAt: new Date().toISOString() } });
};

export const updateUserProfileColor = async (email, profileColor, usersCollectionFn = users) => {
  email = validEmail(email);
  const col = await usersCollectionFn();
  await col.updateOne({ emailId: email }, { $set: { profileColor: cleanProfileColor(profileColor) } });
  return cleanProfileColor(profileColor);
};

/** The stored avatar for an email ({ type, buffer, updatedAt }) or null. */
export const getUserAvatar = async (email, usersCollectionFn = users) => {
  const col = await usersCollectionFn();
  const row = await col.findOne({ emailId: String(email || "").trim().toLowerCase() });
  if (!row?.avatar?.data) return null;
  return { type: row.avatar.type, buffer: Buffer.from(row.avatar.data, "base64"), updatedAt: row.avatar.updatedAt };
};

/** email (lowercase) → { name, avatarVersion, profileColor } for every known account. */
export const getProfilesByEmails = async (emails = [], usersCollectionFn = users) => {
  const unique = Array.from(new Set((emails || []).map((e) => (e ? String(e).trim().toLowerCase() : "")).filter(Boolean)));
  if (!unique.length) return {};
  try {
    // Leave the image bytes out: only names, versions and colours are needed here.
    const rows = await (await usersCollectionFn())
      .find({ emailId: { $in: unique } }, { projection: { "avatar.data": 0, avatarHistory: 0, password: 0 } })
      .toArray();
    const map = {};
    for (const row of rows) {
      if (!row?.emailId) continue;
      map[row.emailId.toLowerCase()] = { name: cleanDisplayName(row.displayName), ...publicProfileFields(row) };
    }
    return map;
  } catch {
    return {};
  }
};

export const getDisplayNamesByEmails = async (emails = [], usersCollectionFn = users) => {
  const unique = Array.from(
    new Set(
      (emails || [])
        .map((item) => (item ? String(item).trim().toLowerCase() : ""))
        .filter(Boolean),
    ),
  );
  if (!unique.length) return {};
  try {
    const col = await usersCollectionFn();
    const rows = await col
      .find({ emailId: { $in: unique } })
      .toArray();
    const map = {};
    for (const row of rows) {
      if (row?.emailId && cleanDisplayName(row.displayName)) {
        map[row.emailId.toLowerCase()] = cleanDisplayName(row.displayName);
      }
    }
    return map;
  } catch {
    return {};
  }
};
