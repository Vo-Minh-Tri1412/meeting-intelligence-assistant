import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import express from "express";
import { sanitizePreferences } from "../data/preferences.js";
import { preferencesHandlers } from "../controllers/preferences.js";

test("sanitizePreferences keeps only whitelisted values and clamps sizes", () => {
  const clean = sanitizePreferences({
    web: { mode: "dark", accent: "teal", evil: "<script>" },
    meeting: {
      mode: "neon", accent: "rose", transcriptSize: "lg",
      layout: { preset: "bottom", merged: "yes", tab: "llm", show: { llm: false, script: true }, sidePct: 90, bottomPct: 22.37 },
    },
    notifications: { sound: false },
    motion: "reduce",
    extra: 1,
  });
  assert.deepEqual(clean, {
    web: { mode: "dark", accent: "teal" },
    meeting: {
      accent: "rose", transcriptSize: "lg",
      // The "Transcript below" layout and the Motion setting were removed: old values are dropped.
      layout: { tab: "llm", show: { llm: false, script: true }, sidePct: 50, bottomPct: 22.4 },
    },
    notifications: { sound: false },
  });
  assert.deepEqual(sanitizePreferences(null), {});
});

test("GET/PUT /user/preferences stores per account and requires login", async () => {
  const rows = new Map([["a@x.com", { emailId: "a@x.com" }]]);
  const usersCollection = async () => ({
    findOne: async ({ emailId }) => rows.get(emailId) || null,
    updateOne: async ({ emailId }, { $set }) => Object.assign(rows.get(emailId), $set),
  });
  const handlers = preferencesHandlers(usersCollection);
  const app = express();
  app.use(express.json());
  app.use((req, _, next) => { req.session = { user: { emailId: req.headers["x-user"] } }; next(); });
  app.route("/user/preferences").get(handlers.get).put(handlers.put);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/user/preferences`;
  try {
    assert.equal((await fetch(url)).status, 403);
    const put = await fetch(url, {
      method: "PUT", headers: { "content-type": "application/json", "x-user": "a@x.com" },
      body: JSON.stringify({ preferences: { web: { mode: "dark" }, motion: "full" } }),
    });
    assert.deepEqual((await put.json()).preferences, { web: { mode: "dark" }, motion: "full" });
    const got = await (await fetch(url, { headers: { "x-user": "a@x.com" } })).json();
    assert.deepEqual(got.preferences, { web: { mode: "dark" }, motion: "full" });
  } finally {
    server.close();
  }
});
