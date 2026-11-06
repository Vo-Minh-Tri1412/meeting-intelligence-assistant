import express from "express";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { MediaError } from "./jobs.js";

const EXTENSIONS = new Set([".mp4", ".webm", ".mov", ".wav", ".mp3", ".m4a", ".ogg", ".flac"]);
const BUSY = new Set(["queued", "preparing", "transcribing", "analyzing"]);

export function mediaRouter({ jobs, collection, maxBytes = 2 * 1024 ** 3 }) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (!req.session?.user?.emailId) return res.status(403).json({ msg: "Vui lòng đăng nhập để tải/xem media." });
    next();
  });
  const route = (handler) => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      if (!res.headersSent) res.status(error.status || 503).json({
        msg: error instanceof MediaError ? error.message : "Dịch vụ media chưa sẵn sàng. Hãy thử lại.",
      });
    }
  };
  const owned = async (req) => {
    jobs.directory(req.params.id);
    const db = await collection();
    const document = await db.findOne({ id: req.params.id, ownerEmail: req.session.user.emailId });
    if (!document) throw new MediaError(404, "Không tìm thấy media.");
    return { db, document };
  };
  router.get("/limits", route(async (_, res) => res.json({ maxBytes })));
  router.post("/uploads", route(async (req, res) => {
    jobs.assertAvailable();
    let name;
    try { name = decodeURIComponent(req.headers["x-file-name"] || ""); }
    catch { throw new MediaError(400, "Tên tệp không hợp lệ."); }
    const extension = path.extname(name).toLowerCase();
    if (!EXTENSIONS.has(extension)) throw new MediaError(415, "Định dạng media chưa được hỗ trợ.");
    const length = Number(req.headers["content-length"]);
    if (length > maxBytes) throw new MediaError(413, "Tệp vượt dung lượng đã cấu hình.");
    const profile = req.query.profile || "fast";
    if (!["fast", "deep"].includes(profile)) throw new MediaError(400, "Profile không hợp lệ.");
    const db = await collection();
    const id = randomUUID();
    const sourceFile = `source${extension}`;
    const directory = jobs.directory(id);
    fs.mkdirSync(directory);
    let sizeBytes = 0;
    try {
      const budget = new Transform({ transform(chunk, _, callback) {
        sizeBytes += chunk.length;
        callback(sizeBytes > maxBytes ? new MediaError(413, "Tệp vượt dung lượng đã cấu hình.") : null, chunk);
      } });
      await pipeline(req, budget, fs.createWriteStream(path.join(directory, sourceFile), { flags: "wx" }));
      if (!sizeBytes) throw new MediaError(400, "Tệp trống.");
      const document = {
        id, sourceFile, ownerEmail: req.session.user.emailId,
        title: String(req.query.title || name).slice(0, 200),
        kind: [".mp4", ".webm", ".mov"].includes(extension) ? "video" : "audio",
        sizeBytes, uploadedAt: new Date().toISOString(), profile,
        invokeLlm: req.query.invoke_llm === "true",
      };
      jobs.write(id, "request.json", { sourceFile, invokeLlm: document.invokeLlm, profile });
      await db.insertOne(document);
      jobs.enqueue(id);
      res.status(202).json(jobs.view(document));
    } catch (error) {
      await db.deleteOne({ id, ownerEmail: req.session.user.emailId });
      jobs.remove(id);
      throw error;
    }
  }));
  router.get("/", route(async (req, res) => {
    const db = await collection();
    const documents = await db.find({ ownerEmail: req.session.user.emailId }).sort({ uploadedAt: -1 }).limit(50).toArray();
    res.json(documents.map((document) => jobs.view(document, false)));
  }));
  router.get("/:id/content", route(async (req, res) => {
    const { document } = await owned(req);
    res.set("Cache-Control", "private, no-store");
    res.sendFile(path.join(jobs.directory(document.id), document.sourceFile), (error) => {
      if (error && !res.headersSent) res.status(404).end();
    });
  }));
  router.get("/:id", route(async (req, res) => {
    const { document } = await owned(req);
    res.set("Cache-Control", "no-store").json(jobs.view(document));
  }));
  router.post("/:id/retry", route(async (req, res) => {
    const { db, document } = await owned(req);
    if (BUSY.has(jobs.state(document.id).status)) throw new MediaError(409, "Media đang được xử lý.");
    jobs.assertAvailable(document.id);
    const profile = req.body.profile || document.profile;
    if (!["fast", "deep"].includes(profile)) throw new MediaError(400, "Profile không hợp lệ.");
    const analysisOnly = req.body.analysisOnly === true;
    if (analysisOnly && !jobs.read(document.id, "result.json")) throw new MediaError(409, "Cần có transcript trước khi phân tích AI.");
    const invokeLlm = analysisOnly || document.invokeLlm;
    jobs.write(document.id, "request.json", { sourceFile: document.sourceFile, invokeLlm, profile });
    await db.updateOne({ id: document.id }, { $set: { profile, invokeLlm } });
    jobs.enqueue(document.id, analysisOnly);
    res.status(202).json(jobs.view({ ...document, profile, invokeLlm }));
  }));
  return router;
}
