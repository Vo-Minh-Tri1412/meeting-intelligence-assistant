import express from "express";
import { randomUUID } from "node:crypto";
import {
  MEMBER_STATUS,
  ProjectError,
  canAccessProject,
  cleanPublicProject,
  hasPendingInvite,
  isAcceptedMember,
  isProjectAdmin,
  listAccessibleProjects,
  listPendingInvites,
  normalizeProjectMembers,
} from "../data/projects.js";
import { cleanDisplayName, getDisplayNamesByEmails } from "../data/users.js";
import { createSoftDelete } from "../data/softDelete.js";
import { addedMemberEmails, safeNotify } from "../notifications/service.js";

/**
 * Soft delete for projects. On purge the project goes away but its meetings, tasks and
 * events stay in the owners' workspaces; only their projectId link is cleared.
 */
export function createProjectTrash({ collection, linkedCollections = {}, purgeDocuments, ...options }) {
  return createSoftDelete({
    collection, idField: "id", ...options,
    onPurge: async (id) => {
      await purgeDocuments?.(id);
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
  notifier = null,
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
      if (!ownerOf(existing, email)) throw new ProjectError(403, `Only the project admin can delete the project “${existing.name}”.`);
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

  const me = (req) => String(req.session.user.emailId).toLowerCase();
  const notify = (req, recipients, type, project) => safeNotify(notifier, recipients, {
    type,
    title: project.name,
    actorEmail: req.session.user.emailId,
    actorName: req.session.user.displayName || "",
    projectId: project.id,
    link: "/workspace?view=projects",
  });
  // Invitations go only to people who are new AND pending (never to the Admin themself).
  const notifyInvited = (req, project, before, after) => notify(
    req,
    addedMemberEmails(before, after.filter((m) => m.status === MEMBER_STATUS.pending)).filter((e) => e !== me(req)),
    "project_added",
    project,
  );
  const publicFor = async (req, record) => {
    const nameMap = usersCollection
      ? await getDisplayNamesByEmails((record.members || []).map((m) => m.email).filter(Boolean), usersCollection)
      : {};
    return cleanPublicProject(record, nameMap, req.session.user.emailId);
  };
  const loadProject = async (id) => {
    const existing = await (await projectsCollection()).findOne({ id });
    if (!existing || existing.deletedAt) throw new ProjectError(404, "Project not found.");
    return existing;
  };
  const saveMembers = async (project, members) => {
    const updates = { members, updatedAt: new Date().toISOString() };
    await (await projectsCollection()).updateOne({ id: project.id }, { $set: updates });
    return { ...project, ...updates };
  };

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

  // Invitations waiting for my answer.
  router.get("/invites", route(async (req, res) => {
    const invites = await listPendingInvites(req.session.user.emailId, { projectsCollection, usersCollection });
    res.set("Cache-Control", "no-store").json({ invites });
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
    notifyInvited(req, record, [], members);
    res.status(201).json({ project: await publicFor(req, record) });
  }));

  // Only the Admin edits the name, description and roster.
  router.patch("/:id", route(async (req, res) => {
    const email = req.session.user.emailId;
    const existing = await loadProject(req.params.id);
    if (!canAccessProject(existing, email)) throw new ProjectError(404, "Project not found.");
    if (!isProjectAdmin(existing, email)) throw new ProjectError(403, "Only the project admin can edit this project.");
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
      updates.members = normalizeProjectMembers(body.members, existing.ownerEmail, "", existing.members);
    }
    await (await projectsCollection()).updateOne({ id: existing.id }, { $set: updates });
    const merged = { ...existing, ...updates };
    if (updates.members) notifyInvited(req, merged, existing.members, updates.members);
    res.json({ project: await publicFor(req, merged) });
  }));

  // Answer an invitation.
  router.post("/:id/accept", route(async (req, res) => {
    const project = await loadProject(req.params.id);
    if (!hasPendingInvite(project, me(req))) throw new ProjectError(404, "This invitation is no longer available.");
    const members = project.members.map(({ invitedAt, ...m }) => (String(m.email || "").toLowerCase() === me(req)
      ? { ...m, status: MEMBER_STATUS.accepted, joinedAt: new Date().toISOString() }
      : { ...m, ...(invitedAt ? { invitedAt } : {}) }));
    const saved = await saveMembers(project, members);
    notify(req, [project.ownerEmail], "invite_accepted", project);
    res.json({ project: await publicFor(req, saved) });
  }));

  router.post("/:id/decline", route(async (req, res) => {
    const project = await loadProject(req.params.id);
    if (!hasPendingInvite(project, me(req))) throw new ProjectError(404, "This invitation is no longer available.");
    await saveMembers(project, project.members.filter((m) => String(m.email || "").toLowerCase() !== me(req)));
    notify(req, [project.ownerEmail], "invite_declined", project);
    res.json({ declined: true, id: project.id });
  }));

  // A member leaves. The Admin must hand the project over first.
  router.post("/:id/leave", route(async (req, res) => {
    const project = await loadProject(req.params.id);
    if (!canAccessProject(project, me(req))) throw new ProjectError(404, "Project not found.");
    if (isProjectAdmin(project, me(req))) {
      throw new ProjectError(400, "Make another member admin before leaving this project.");
    }
    await saveMembers(project, project.members.filter((m) => String(m.email || "").toLowerCase() !== me(req)));
    notify(req, [project.ownerEmail], "member_left", project);
    res.json({ left: true, id: project.id });
  }));

  // The Admin hands the Admin role to an accepted member and becomes a regular member.
  router.post("/:id/transfer", route(async (req, res) => {
    const project = await loadProject(req.params.id);
    if (!canAccessProject(project, me(req))) throw new ProjectError(404, "Project not found.");
    if (!isProjectAdmin(project, me(req))) throw new ProjectError(403, "Only the project admin can do this.");
    const target = String(req.body?.email || "").trim().toLowerCase();
    const member = (project.members || []).find((m) => String(m.email || "").toLowerCase() === target);
    if (!member || !isAcceptedMember(member) || target === me(req)) {
      throw new ProjectError(400, "Choose a member who has joined the project.");
    }
    const updates = { ownerEmail: target, updatedAt: new Date().toISOString() };
    await (await projectsCollection()).updateOne({ id: project.id }, { $set: updates });
    notify(req, [target], "admin_transferred", project);
    res.json({ project: await publicFor(req, { ...project, ...updates }) });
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
