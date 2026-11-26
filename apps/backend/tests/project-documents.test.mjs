import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { mentionsProjectDocument } from "../projects/documentQuery.js";
import { projectDocumentsRouter } from "../projects/documentRoutes.js";
import { createProjectDocumentStore } from "../projects/documentStore.js";

test("document lookup requires an explicit document reference", () => {
  for (const question of [
    "Theo tài liệu đã tải lên, mốc kiểm thử là khi nào?",
    "Hãy đọc giúp tôi tệp kế hoạch",
    "Kế hoạch chấm PDF ghi hạn nào?",
    "What's the rollout date in the uploaded document?",
  ]) assert.equal(mentionsProjectDocument(question), true, question);
  for (const question of [
    "Nãy nhóm chốt mốc kiểm thử khi nào?",
    "Ai sẽ gửi tài liệu cho sếp?",
    "Mình nên tạo PDF hay làm một trang web?",
  ]) assert.equal(mentionsProjectDocument(question), false, question);
});

test("project document uploads, downloads, and search are scoped to the authorized project", async (t) => {
  const owner = "owner@example.test";
  const member = "member@example.test";
  const pending = "pending@example.test";
  const project = (id) => ({
    id, ownerEmail: owner, members: [{ email: member, status: "accepted" }, { email: pending, status: "pending" }],
  });
  const projects = new Map([["p1", project("p1")], ["p2", project("p2")]]);
  const store = createProjectDocumentStore(":memory:");
  let extractions = 0;
  const app = express();
  app.use((req, res, next) => {
    const emailId = req.get("X-Test-User");
    if (emailId) req.session = { user: { emailId } };
    next();
  });
  app.use("/api/projects", projectDocumentsRouter({
    store, loadProject: async (id) => projects.get(id),
    extractDocument: async ({ content }) => {
      extractions++;
      const text = Buffer.from(content, "base64").toString("utf8");
      return text.trim() ? { chunks: [{ kind: "line", start: 1, end: 1, text }] } : { error: "empty" };
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const baseUrl = "http://127.0.0.1:" + server.address().port + "/api/projects";
  const send = (id, email, { item = "", ...options } = {}) =>
    fetch(baseUrl + "/" + id + "/documents" + item, {
      ...options, headers: { ...(email ? { "X-Test-User": email } : {}), ...options.headers },
    });
  const upload = (id, email, name, text) => send(id, email, {
    item: "?name=" + encodeURIComponent(name), method: "POST", body: text,
    headers: { "Content-Type": "application/octet-stream" },
  });

  assert.equal((await send("p1")).status, 401);
  assert.equal((await upload("p1", pending, "Lịch.txt", "Kiểm thử thứ Sáu")).status, 404);
  assert.equal(extractions, 0);
  assert.equal((await upload("p1", owner, "trống.txt", " ")).status, 422);
  const response = await upload("p1", owner, "Lịch.txt", "Hạn kiểm thử là thứ Sáu");
  assert.equal(response.status, 201);
  const { document } = await response.json();
  const item = "/" + document.id;
  assert.equal((await upload("p1", owner, "Lịch.txt", "Hạn kiểm thử là thứ Sáu")).status, 200);
  assert.equal((await upload("p1", owner, "Lịch.txt", "Hạn kiểm thử là thứ Ba")).status, 409);
  assert.equal((await upload("p2", owner, "Lịch.txt", "Hạn kiểm thử là thứ Hai")).status, 201);
  assert.equal((await send("p2", member, { item })).status, 404);
  assert.equal((await send("p1", pending, { item })).status, 404);
  const download = await send("p1", member, { item });
  assert.match(download.headers.get("content-disposition"), /^attachment;/);
  assert.equal(await download.text(), "Hạn kiểm thử là thứ Sáu");

  const question = "Theo Lịch chấm TXT, han kiem thu la khi nao?";
  assert.deepEqual(store.search("p1", question).map(({ text }) => text), ["Hạn kiểm thử là thứ Sáu"]);
  assert.deepEqual(store.search("p2", question).map(({ text }) => text), ["Hạn kiểm thử là thứ Hai"]);
  assert.deepEqual(store.search("p1", "Theo tệp không tồn tại.txt, hạn kiểm thử là khi nào?"), []);
  assert.equal((await send("p1", member, { item, method: "DELETE" })).status, 404);
  assert.equal((await send("p1", owner, { item, method: "DELETE" })).status, 204);
  assert.deepEqual(store.search("p1", question), []);
  store.purgeProject("p2");
  assert.deepEqual(store.list("p2"), []);
});
