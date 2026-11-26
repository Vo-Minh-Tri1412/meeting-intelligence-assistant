// Quick account switching ("signed-in accounts" in the avatar menu).
// Each login gets a random token kept in an httpOnly cookie (never readable by page scripts); MongoDB
// stores only its SHA-256 hash with an expiry. Passwords are never stored. Switching verifies the token
// and regenerates the express session for that account.
import { createHash, randomBytes } from "node:crypto";
import { Router } from "express";

export const ACCOUNTS_COOKIE = "MiaAccounts";
export const MAX_SAVED_ACCOUNTS = 5;
export const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const normalize = (email) => String(email || "").trim().toLowerCase();

/** Parse the saved-accounts cookie: [{ e: email, t: token }]. Invalid content is treated as empty. */
export function readSavedAccounts(req) {
  const header = req.headers?.cookie || "";
  const raw = header.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${ACCOUNTS_COOKIE}=`));
  if (!raw) return [];
  try {
    const list = JSON.parse(Buffer.from(decodeURIComponent(raw.slice(ACCOUNTS_COOKIE.length + 1)), "base64url").toString());
    return Array.isArray(list)
      ? list.filter((item) => typeof item?.e === "string" && typeof item?.t === "string").slice(0, MAX_SAVED_ACCOUNTS)
      : [];
  } catch {
    return [];
  }
}

export function writeSavedAccounts(req, res, list) {
  const options = { httpOnly: true, sameSite: "lax", path: "/", secure: Boolean(req.secure) };
  if (!list.length) return res.clearCookie(ACCOUNTS_COOKIE, options);
  const value = Buffer.from(JSON.stringify(list.slice(0, MAX_SAVED_ACCOUNTS))).toString("base64url");
  return res.cookie(ACCOUNTS_COOKIE, value, { ...options, maxAge: TOKEN_TTL_MS });
}

export function createAccountTokens({ collection, now = Date.now }) {
  return {
    async issue(emailId) {
      const token = randomBytes(32).toString("base64url");
      const db = await collection();
      await db.insertOne({ tokenHash: sha256(token), emailId: normalize(emailId),
        createdAt: new Date(now()).toISOString(), expiresAt: now() + TOKEN_TTL_MS });
      return token;
    },
    async verify(token, emailId) {
      if (!token) return false;
      const row = await (await collection()).findOne({ tokenHash: sha256(token) });
      return Boolean(row) && row.emailId === normalize(emailId) && row.expiresAt > now();
    },
    async revoke(token) {
      if (token) await (await collection()).deleteOne({ tokenHash: sha256(token) });
    },
  };
}

/**
 * Remember the account that just signed in (called from the login handler). The newest account goes
 * first; the oldest is dropped (and revoked) beyond MAX_SAVED_ACCOUNTS.
 */
export async function rememberAccount(tokens, req, res, emailId) {
  const email = normalize(emailId);
  const current = readSavedAccounts(req);
  const previous = current.find((item) => item.e === email);
  if (previous) await tokens.revoke(previous.t);
  const next = [{ e: email, t: await tokens.issue(email) }, ...current.filter((item) => item.e !== email)];
  for (const dropped of next.slice(MAX_SAVED_ACCOUNTS)) await tokens.revoke(dropped.t);
  writeSavedAccounts(req, res, next);
}

/** Sign the browser out of one saved account (used by logout and "remove account"). */
export async function forgetAccount(tokens, req, res, emailId) {
  const email = normalize(emailId);
  const current = readSavedAccounts(req);
  for (const item of current.filter((entry) => entry.e === email)) await tokens.revoke(item.t);
  writeSavedAccounts(req, res, current.filter((item) => item.e !== email));
}

/** GET /accounts, POST /switch, POST /accounts/forget — mounted under /user. */
export function savedAccountsRouter({ tokens, getUser }) {
  const router = Router();
  const fail = (res, status, msg) => res.status(status).json({ msg });

  router.get("/accounts", async (req, res) => {
    try {
      const sessionEmail = normalize(req.session?.user?.emailId);
      const valid = [];
      for (const item of readSavedAccounts(req)) {
        if (await tokens.verify(item.t, item.e)) valid.push(item);
      }
      if (sessionEmail && !valid.some((item) => item.e === sessionEmail)) {
        // Signed in before saved accounts existed: remember this session too.
        valid.unshift({ e: sessionEmail, t: await tokens.issue(sessionEmail) });
      }
      writeSavedAccounts(req, res, valid);
      const accounts = [];
      for (const item of valid) {
        const user = await getUser(item.e).catch(() => null);
        if (user) {
          accounts.push({
            emailId: user.emailId,
            displayName: user.displayName || "",
            avatarVersion: user.avatar?.updatedAt || null,
            profileColor: user.profileColor || null,
            current: item.e === sessionEmail,
          });
        }
      }
      res.json({ accounts });
    } catch {
      fail(res, 503, "Unable to load saved accounts.");
    }
  });

  router.post("/switch", async (req, res) => {
    const email = normalize(req.body?.emailId);
    const entry = readSavedAccounts(req).find((item) => item.e === email);
    try {
      if (!entry || !(await tokens.verify(entry.t, email))) {
        if (entry) await forgetAccount(tokens, req, res, email);
        return fail(res, 401, "This account's saved sign-in has expired. Please sign in again.");
      }
      const user = await getUser(email);
      req.session.regenerate((error) => {
        if (error) return fail(res, 500, "Could not switch account.");
        req.session.user = { emailId: user.emailId, id: user._id, displayName: user.displayName || "" };
        req.session.save(() => res.json({ user: { emailId: user.emailId, displayName: user.displayName || "" } }));
      });
    } catch {
      fail(res, 503, "Could not switch account.");
    }
  });

  router.post("/accounts/forget", async (req, res) => {
    const email = normalize(req.body?.emailId);
    if (!email) return fail(res, 400, "Missing account.");
    if (email === normalize(req.session?.user?.emailId)) return fail(res, 409, "Use Sign out for the current account.");
    await forgetAccount(tokens, req, res, email);
    res.json({ forgotten: email });
  });

  return router;
}
