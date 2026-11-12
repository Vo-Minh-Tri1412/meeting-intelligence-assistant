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
import { createSoftDelete } from "../data/softDelete.js";

/**
 * Soft delete for projects. On purge the project goes away but its meetings, recordings, tasks and
 * events stay in the owners' workspaces; only their projectId link is cleared.
 */
export function createProjectTrash({ collection, linkedCollections = {}, ...options }) {
  return createSoftDelete({
    collection, idField: "id", ...options,
    onPurge: async (id) => {
      for (const getCollection of Object.values(linkedCollections)) {
        if (getCollection) await (await getCollection()).updateMany({ projectId: id }, { $set: { projectId: null } });
      }
    },
  });
}

export function projectsRouter({
  projectsCollection,
  usersCollection,
  trash = createProjectTrash({ collection: projectsCollection }),
}) {
  const router = express.Router();
  const ownerOf = (project, email) =>
    String(project?.ownerEmail || "").toLowerCase() === String(email).toLowerCase();
  const parseIds = (body) => {
    const ids = Array.isArray(body?.ids) ? [...new Set(body.ids.map(String))] : [];
    if (!ids.length || ids.length > 100) throw new ProjectError(400, "Select between 1 and 100 projects.");
    return ids;
  };
  const trashProjects = async (email, ids) => {
    const col = await projectsCollection();
    for (const id of ids) {
      const existing = await col.findOne({ id });
      if (!existing || !canAccessProject(existing, email)) throw new ProjectError(404, "Project not found.");
      if (!ownerOf(existing, email)) throw new ProjectError(403, `Only the creator can delete the project “${existing.name}”.`);
    }
    const { undoUntil } = await trash.trash(ids);
    return { ids, undoUntil, undoWindowMs: trash.undoWindowMs };
  };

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

  // Delete = soft delete with an undo window (see createProjectTrash).
  router.delete("/:id", route(async (req, res) => {
    const result = await trashProjects(req.session.user.emailId, [req.params.id]);
    res.json({ deleted: true, id: req.params.id, ...result });
  }));

  router.post("/trash", route(async (req, res) => {
    res.json(await trashProjects(req.session.user.emailId, parseIds(req.body)));
  }));

  router.post("/restore", route(async (req, res) => {
    const email = req.session.user.emailId;
    const ids = parseIds(req.body);
    const col = await projectsCollection();
    for (const id of ids) {
      if (!ownerOf(await col.findOne({ id }), email)) throw new ProjectError(404, "Project not found.");
    }
    const restored = await trash.restore(ids);
    if (restored.length < ids.length) throw new ProjectError(410, "The undo window has passed; the project was deleted.");
    res.json({ ids: restored });
  }));

  return router;
}
