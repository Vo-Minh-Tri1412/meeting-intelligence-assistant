import express from "express";
import { extname } from "node:path";
import { canAccessProject, isProjectAdmin } from "../data/projects.js";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const SUPPORTED_EXTENSIONS = new Set([".pdf", ".docx", ".txt"]);
const PARSE_ERRORS = {
  empty: "No readable text was found. Upload a PDF with selectable text, a DOCX, or a UTF-8 TXT file.",
  unreadable: "This document could not be read. Check that the file is valid and unlocked.",
  too_long: "This document has too many pages or too much text.",
};

export function projectDocumentsRouter({ loadProject, store, extractDocument }) {
  const router = express.Router();
  const canDelete = (project, email, document) => isProjectAdmin(project, email) || document.owner === email;
  const toPublic = (project, email, { id, name, size, createdAt, owner }) => ({
    id, name, size, createdAt, canDelete: canDelete(project, email, { owner }),
  });
  const authorize = async (req, res, next) => {
    const email = req.session?.user?.emailId?.toLowerCase();
    if (!email) return res.status(401).json({ msg: "Please sign in to manage projects." });
    try {
      const project = await loadProject(req.params.projectId);
      if (!canAccessProject(project, email)) return res.sendStatus(404);
      res.locals.project = project;
      res.locals.email = email;
      return next();
    } catch (error) {
      return next(error);
    }
  };
  const route = (handler) => async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      await handler(req, res, res.locals.project, res.locals.email);
    } catch (error) {
      next(error);
    }
  };
  const collection = "/:projectId/documents";
  const item = collection + "/:documentId";

  router.get(collection, authorize, route((req, res, project, email) => {
    const documents = store.list(project.id).map((document) => toPublic(project, email, document));
    res.json({ documents });
  }));

  router.post(collection, authorize, express.raw({
    type: "application/octet-stream", limit: MAX_UPLOAD_BYTES, inflate: false,
  }), route(async (req, res, project, email) => {
    const name = typeof req.query.name === "string" ? req.query.name.normalize("NFC").trim() : "";
    const extension = extname(name).toLowerCase();
    if (name.length > 180 || /[\\/\p{Cc}]/u.test(name) || !SUPPORTED_EXTENSIONS.has(extension)) {
      return res.status(400).json({ msg: "Choose a PDF, DOCX, or TXT file with a valid name." });
    }
    if (!Buffer.isBuffer(req.body) || !req.body.length) {
      return res.status(400).json({ msg: "Choose a non-empty document to upload." });
    }
    const parsed = await extractDocument({ extension, content: req.body.toString("base64") });
    if (parsed.error) return res.status(422).json({ msg: PARSE_ERRORS[parsed.error] ?? PARSE_ERRORS.unreadable });
    if (!parsed.chunks?.length) throw new Error("Missing extracted text");
    if (!canAccessProject(await loadProject(project.id), email)) return res.sendStatus(404);
    const result = store.add(project.id, { owner: email, name, content: req.body, chunks: parsed.chunks });
    if (result.error === "duplicate") {
      return res.status(409).json({ msg: "A document with this name already exists. Rename the file to add a new version." });
    }
    if (result.error === "capacity") {
      return res.status(409).json({ msg: "This project can hold up to 20 documents." });
    }
    res.status(result.created ? 201 : 200).json({ document: toPublic(project, email, result.document) });
  }));

  router.get(item + "/text", authorize, route((req, res, project) => {
    if (!store.get(project.id, req.params.documentId)) return res.sendStatus(404);
    return res.json({ passages: store.passages(project.id, req.params.documentId) });
  }));

  router.get(item, authorize, route((req, res, project) => {
    const file = store.file(project.id, req.params.documentId);
    if (!file) return res.sendStatus(404);
    return res.attachment(file.name)
      .type("application/octet-stream")
      .set("X-Content-Type-Options", "nosniff")
      .send(Buffer.from(file.content));
  }));

  router.delete(item, authorize, route((req, res, project, email) => {
    const document = store.get(project.id, req.params.documentId);
    if (!document || !canDelete(project, email, document)) return res.sendStatus(404);
    store.remove(project.id, document.id);
    return res.sendStatus(204);
  }));

  router.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.status === 413) return res.status(413).json({ msg: "Documents must be 5 MB or smaller." });
    const status = [400, 415, 504].includes(error.status) ? error.status : 503;
    return res.status(status).json({ msg: "The document service is temporarily unavailable. Try again." });
  });
  return router;
}
