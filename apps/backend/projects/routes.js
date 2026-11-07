import express from "express";
import { randomUUID } from "node:crypto";
import {
  ProjectError,
  canAccessProject,
  cleanPublicProject,
  listAccessibleProjects,
  normalizeProjectMembers,
} from "../data/projects.js";
import { cleanDisplayName, getDisplayNamesByEmails } from "../data/users.js";

export function projectsRouter({
  projectsCollection,
  usersCollection,
}) {
  const router = express.Router();

  router.use((req, res, next) => {
    if (!req.session?.user?.emailId) {
      return res.status(403).json({ msg: "Please sign in to manage projects." });
    }
    next();
  });

  const route = (handler) => async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (!res.headersSent) {
        res.status(error.status || 503).json({
          msg: error instanceof ProjectError ? error.message : "Project service is temporarily unavailable.",
        });
      }
    }
  };

  router.get("/", route(async (req, res) => {
    const list = await listAccessibleProjects(req.session.user.emailId, {
      projectsCollection,
      usersCollection,
    });
    res.set("Cache-Control", "no-store").json({ projects: list });
  }));

  router.post("/", route(async (req, res) => {
    const ownerEmail = req.session.user.emailId;
    const ownerDisplayName = cleanDisplayName(req.session.user.displayName || "");
    const body = req.body || {};
    const name = String(body.name || "").replace(/\s+/g, " ").trim().slice(0, 160);
    if (!name) throw new ProjectError(400, "Project name is required.");
    const description = body.description
      ? String(body.description).trim().slice(0, 4000)
      : "";
    const members = normalizeProjectMembers(body.members, ownerEmail, ownerDisplayName);
    const now = new Date().toISOString();
    const record = {
      id: randomUUID(),
      name,
      description,
      ownerEmail,
      members,
      createdAt: now,
      updatedAt: now,
    };
    const col = await projectsCollection();
    await col.insertOne(record);
    const nameMap = usersCollection
      ? await getDisplayNamesByEmails(members.map((m) => m.email).filter(Boolean), usersCollection)
      : {};
    res.status(201).json({ project: cleanPublicProject(record, nameMap) });
  }));

  router.patch("/:id", route(async (req, res) => {
    const email = req.session.user.emailId;
    const col = await projectsCollection();
    const existing = await col.findOne({ id: req.params.id });
    if (!existing || !canAccessProject(existing, email)) {
      throw new ProjectError(404, "Project not found.");
    }
    const body = req.body || {};
    const updates = { updatedAt: new Date().toISOString() };
    if (body.name !== undefined) {
      const name = String(body.name || "").replace(/\s+/g, " ").trim().slice(0, 160);
      if (!name) throw new ProjectError(400, "Project name cannot be empty.");
      updates.name = name;
    }
    if (body.description !== undefined) {
      updates.description = body.description ? String(body.description).trim().slice(0, 4000) : "";
    }
    if (body.members !== undefined) {
      updates.members = normalizeProjectMembers(body.members, existing.ownerEmail);
    }
    await col.updateOne({ id: existing.id }, { $set: updates });
    const merged = { ...existing, ...updates };
    const nameMap = usersCollection
      ? await getDisplayNamesByEmails((merged.members || []).map((m) => m.email).filter(Boolean), usersCollection)
      : {};
    res.json({ project: cleanPublicProject(merged, nameMap) });
  }));

  router.delete("/:id", route(async (req, res) => {
    const email = req.session.user.emailId;
    const col = await projectsCollection();
    const existing = await col.findOne({ id: req.params.id });
    if (!existing || !canAccessProject(existing, email)) {
      throw new ProjectError(404, "Project not found.");
    }
    if (String(existing.ownerEmail || "").toLowerCase() !== String(email).toLowerCase()) {
      throw new ProjectError(403, "Only the project creator can delete this project.");
    }
    await col.deleteOne({ id: existing.id });
    res.json({ deleted: true, id: existing.id });
  }));

  return router;
}
