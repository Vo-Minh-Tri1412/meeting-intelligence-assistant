import { randomUUID } from "node:crypto";
import { projects as defaultProjectsCollection, users as defaultUsersCollection } from "../config/mongoCollections.js";
import { cleanDisplayName, getDisplayNamesByEmails } from "./users.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class ProjectError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function normalizeProjectMembers(rawMembers, ownerEmail = "", ownerDisplayName = "") {
  const list = Array.isArray(rawMembers) ? rawMembers : [];
  const normalized = [];
  const seenEmails = new Set();

  for (const item of list.slice(0, 30)) {
    if (!item || typeof item !== "object") continue;
    const name = cleanDisplayName(item.name || item.displayName || "");
    const rawEmail = String(item.email || item.emailId || "").trim().toLowerCase();
    const email = rawEmail ? rawEmail.slice(0, 120) : "";
    if (email && !EMAIL_RE.test(email)) {
      throw new ProjectError(400, `Invalid member email format: ${email}`);
    }
    if (!name && !email) continue;
    if (email && seenEmails.has(email)) continue;
    if (email) seenEmails.add(email);

    normalized.push({
      id: item.id ? String(item.id).slice(0, 64) : randomUUID(),
      name: name || (email ? email.split("@")[0] : "Member"),
      email: email || null,
      aliases: item.aliases ? String(item.aliases).replace(/\s+/g, " ").trim().slice(0, 240) : "",
      role: item.role ? String(item.role).replace(/\s+/g, " ").trim().slice(0, 120) : "",
    });
  }

  const cleanOwner = String(ownerEmail || "").trim().toLowerCase();
  if (cleanOwner && !seenEmails.has(cleanOwner)) {
    normalized.unshift({
      id: randomUUID(),
      name: cleanDisplayName(ownerDisplayName) || cleanOwner.split("@")[0],
      email: cleanOwner,
      aliases: "",
      role: "Owner",
    });
  }

  return normalized;
}

export function canAccessProject(project, email) {
  // A soft-deleted project (inside its undo window) is invisible to everyone.
  if (!project || !email || project.deletedAt) return false;
  const target = String(email).trim().toLowerCase();
  if (String(project.ownerEmail || "").toLowerCase() === target) return true;
  return (project.members || []).some(
    (member) => member?.email && String(member.email).toLowerCase() === target,
  );
}

export function cleanPublicProject(project, nameMap = {}) {
  if (!project) return null;
  const copy = { ...project };
  delete copy._id;
  copy.members = (project.members || []).map((member) => {
    const emailKey = member.email ? member.email.toLowerCase() : "";
    const accountName = emailKey ? nameMap[emailKey] : "";
    return {
      ...member,
      name: member.name || accountName || (member.email ? member.email.split("@")[0] : "Member"),
      accountDisplayName: accountName || undefined,
    };
  });
  return copy;
}

export async function listAccessibleProjects(
  email,
  { projectsCollection = defaultProjectsCollection, usersCollection = defaultUsersCollection } = {},
) {
  if (!email) return [];
  const col = await projectsCollection();
  const all = await col.find({}).sort({ updatedAt: -1 }).limit(200).toArray();
  const accessible = all.filter((proj) => canAccessProject(proj, email));
  const allEmails = accessible.flatMap((proj) =>
    (proj.members || []).map((m) => m.email).filter(Boolean),
  );
  const nameMap = usersCollection ? await getDisplayNamesByEmails(allEmails, usersCollection) : {};
  return accessible.map((proj) => cleanPublicProject(proj, nameMap));
}

export function formatSpeakerIdentity(email, displayName = "") {
  const cleanEmail = String(email || "").trim();
  const cleanName = cleanDisplayName(displayName);
  if (cleanName && cleanEmail && cleanName.toLowerCase() !== cleanEmail.toLowerCase()) {
    return `${cleanName} <${cleanEmail}>`;
  }
  return cleanName || cleanEmail;
}

export async function buildMemberDirectory(
  emails = [],
  projectsList = [],
  usersCollection = defaultUsersCollection,
) {
  const projectEmails = projectsList.flatMap((p) => (p.members || []).map((m) => m.email).filter(Boolean));
  const combinedEmails = Array.from(new Set([...emails, ...projectEmails].filter(Boolean)));
  const accountNames = usersCollection
    ? await getDisplayNamesByEmails(combinedEmails, usersCollection)
    : {};

  const directory = {};
  for (const email of combinedEmails) {
    const lower = String(email).toLowerCase();
    if (accountNames[lower]) {
      directory[lower] = {
        name: accountNames[lower],
        email: lower,
        aliases: "",
        role: "",
      };
    }
  }

  for (const proj of projectsList) {
    for (const member of proj.members || []) {
      if (!member?.email) continue;
      const lower = member.email.toLowerCase();
      const prev = directory[lower] || { name: "", email: lower, aliases: "", role: "" };
      directory[lower] = {
        name: member.name || prev.name || accountNames[lower] || lower.split("@")[0],
        email: lower,
        aliases: member.aliases || prev.aliases || "",
        role: member.role || prev.role || "",
      };
    }
  }
  return directory;
}
