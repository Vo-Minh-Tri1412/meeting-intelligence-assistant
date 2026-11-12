import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import express from "express";
import session from "express-session";
import {
  ACCOUNTS_COOKIE, MAX_SAVED_ACCOUNTS, createAccountTokens, forgetAccount, rememberAccount, savedAccountsRouter,
} from "../accounts/savedAccounts.js";

function memory() {
  const rows = [];
  const match = (row, q) => Object.entries(q).every(([k, v]) => row[k] === v);
  return { rows, get: async () => ({
    insertOne: async (row) => rows.push({ ...row }),
    findOne: async (q) => rows.find((r) => match(r, q)) || null,
    deleteOne: async (q) => { const i = rows.findIndex((r) => match(r, q)); if (i >= 0) rows.splice(i, 1); },
  }) };
}
const users = { "a@x.test": "Alice", "b@x.test": "Bob", "c@x.test": "Cara", "d@x.test": "Dan", "e@x.test": "Eve", "f@x.test": "Finn" };
const getUser = async (email) => {
  if (!users[email]) throw Object.assign(Error("missing"), { code: "USER_NOT_FOUND" });
  return { emailId: email, displayName: users[email], _id: email };
};

async function fixture() {
  let clock = 1_000_000;
  const store = memory();
  const tokens = createAccountTokens({ collection: store.get, now: () => clock });
  const app = express(); app.use(express.json());
  app.use(session({ secret: "test", resave: false, saveUninitialized: false, name: "AuthCookie" }));
  app.post("/user/login", async (req, res) => {           // stand-in for the real password check
    req.session.user = { emailId: req.body.emailId };
    await rememberAccount(tokens, req, res, req.body.emailId);
    res.json({ ok: true });
  });
  app.get("/user/logout", async (req, res) => {
    await forgetAccount(tokens, req, res, req.session.user.emailId);
    req.session.destroy(() => res.json({ ok: true }));
  });
  app.get("/user/me", (req, res) => res.json({ emailId: req.session?.user?.emailId || null }));
  app.use("/user", savedAccountsRouter({ tokens, getUser }));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/user`;
  const jar = new Map();
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json",
      cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") }, body: body && JSON.stringify(body) });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";"); const [k, v] = pair.split("=");
      if (/Expires=Thu, 01 Jan 1970/.test(line) || v === "") jar.delete(k); else jar.set(k, v);
    }
    return { status: res.status, body: await res.json() };
  };
  return { call, jar, store, setClock: (t) => { clock = t; }, close: () => new Promise((r) => server.close(r)) };
}

test("logging into two accounts lists both and switching changes the session without a password", async () => {
  const f = await fixture();
  try {
    await f.call("POST", "/login", { emailId: "a@x.test" });
    await f.call("POST", "/login", { emailId: "b@x.test" });
    const { body } = await f.call("GET", "/accounts");
    assert.deepEqual(body.accounts.map((a) => [a.emailId, a.current]), [["b@x.test", true], ["a@x.test", false]]);
    assert.ok(!JSON.stringify(f.store.rows).includes(f.jar.get(ACCOUNTS_COOKIE)), "only hashes are stored");
    const switched = await f.call("POST", "/switch", { emailId: "a@x.test" });
    assert.equal(switched.status, 200); assert.equal(switched.body.user.displayName, "Alice");
    assert.equal((await f.call("GET", "/me")).body.emailId, "a@x.test");
  } finally { await f.close(); }
});

test("unknown, tampered or expired saved accounts cannot be switched to", async () => {
  const f = await fixture();
  try {
    await f.call("POST", "/login", { emailId: "a@x.test" });
    assert.equal((await f.call("POST", "/switch", { emailId: "z@x.test" })).status, 401);
    const good = f.jar.get(ACCOUNTS_COOKIE);
    const forged = Buffer.from(JSON.stringify([{ e: "b@x.test", t: "guess" }])).toString("base64url");
    f.jar.set(ACCOUNTS_COOKIE, forged);
    assert.equal((await f.call("POST", "/switch", { emailId: "b@x.test" })).status, 401);
    f.jar.set(ACCOUNTS_COOKIE, "%%%not-json");
    assert.equal((await f.call("POST", "/switch", { emailId: "a@x.test" })).status, 401);
    f.jar.set(ACCOUNTS_COOKIE, good);
    f.setClock(1_000_000 + 31 * 24 * 3600 * 1000);
    assert.equal((await f.call("POST", "/switch", { emailId: "a@x.test" })).status, 401);
  } finally { await f.close(); }
});

test("sign out forgets only the current account; forget removes another; list is capped", async () => {
  const f = await fixture();
  try {
    for (const email of Object.keys(users)) await f.call("POST", "/login", { emailId: email });
    let list = (await f.call("GET", "/accounts")).body.accounts;
    assert.equal(list.length, MAX_SAVED_ACCOUNTS); assert.equal(list[0].emailId, "f@x.test");
    assert.ok(!list.some((a) => a.emailId === "a@x.test"), "oldest dropped");
    assert.equal(f.store.rows.length, MAX_SAVED_ACCOUNTS, "dropped token revoked");
    assert.equal((await f.call("POST", "/accounts/forget", { emailId: "f@x.test" })).status, 409, "current needs sign out");
    await f.call("POST", "/accounts/forget", { emailId: "c@x.test" });
    await f.call("GET", "/logout");
    list = (await f.call("GET", "/accounts")).body.accounts;
    assert.deepEqual(list.map((a) => a.emailId), ["e@x.test", "d@x.test", "b@x.test"]);
    assert.ok(list.every((a) => !a.current));
    assert.equal((await f.call("POST", "/switch", { emailId: "d@x.test" })).status, 200, "switch works after sign out");
  } finally { await f.close(); }
});
