import { randomUUID } from "node:crypto";
import { projects as defaultProjectsCollection, users as defaultUsersCollection } from "../config/mongoCollections.js";
import { cleanDisplayName, getDisplayNamesByEmails, getProfilesByEmails } from "./users.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class ProjectError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Project roles: one Admin (project.ownerEmail) and Members. A member added by the Admin is
// "pending" until they accept the invitation; pending people get no access and the AI ignores them.
export const MEMBER_STATUS = { pending: "pending", accepted: "accepted" };
// Old free-text roles that only described rank, not what the person works on.
const RANK_WORDS = new Set(["owner", "member", "admin", "project lead", "lead", "host"]);
const lowerEmail = (value) => String(value || "").trim().toLowerCase();

/** What the person works on (shown to the AI as `role`); legacy free-text roles are reused. */
export function memberResponsibility(member) {
  if (member?.responsibility !== undefined) return String(member.responsibility || "");
  const legacy = String(member?.role || "").trim();
  return RANK_WORDS.has(legacy.toLowerCase()) ? "" : legacy;
}

/** Members without a status (created before invitations existed) count as accepted. */
export const isAcceptedMember = (member) => (member?.status || MEMBER_STATUS.accepted) === MEMBER_STATUS.accepted;

/**
 * Clean the roster sent by the Admin. Statuses are never taken from the client: people already in
 * `previousMembers` keep theirs, the Admin is always accepted, new people with an email are pending.
 */
export function normalizeProjectMembers(rawMembers, ownerEmail = "", ownerDisplayName = "", previousMembers = []) {
  const list = Array.isArray(rawMembers) ? rawMembers : [];
  const normalized = [];
  const seenEmails = new Set();
  const cleanOwner = lowerEmail(ownerEmail);
  const previous = new Map((previousMembers || []).filter((m) => m?.email).map((m) => [lowerEmail(m.email), m]));

  for (const item of list.slice(0, 30)) {
    if (!item || typeof item !== "object") continue;
    const name = cleanDisplayName(item.name || item.displayName || "");
    const rawEmail = lowerEmail(item.email || item.emailId);
    const email = rawEmail ? rawEmail.slice(0, 120) : "";
    if (email && !EMAIL_RE.test(email)) {
      throw new ProjectError(400, `Invalid member email format: ${email}`);
    }
    if (!name && !email) continue;
    if (email && seenEmails.has(email)) continue;
    if (email) seenEmails.add(email);

    const before = email ? previous.get(email) : null;
    const status = !email || email === cleanOwner
      ? MEMBER_STATUS.accepted
      : (before ? (before.status || MEMBER_STATUS.accepted) : MEMBER_STATUS.pending);
    normalized.push({
      id: item.id ? String(item.id).slice(0, 64) : (before?.id || randomUUID()),
      name: name || (email ? email.split("@")[0] : "Member"),
      email: email || null,
      aliases: item.aliases ? String(item.aliases).replace(/\s+/g, " ").trim().slice(0, 240) : "",
      responsibility: String(item.responsibility ?? memberResponsibility(item)).replace(/\s+/g, " ").trim().slice(0, 120),
      status,
      ...(status === MEMBER_STATUS.pending ? { invitedAt: before?.invitedAt || new Date().toISOString() } : {}),
    });
  }

  if (cleanOwner && !seenEmails.has(cleanOwner)) {
    const before = previous.get(cleanOwner);
    normalized.unshift({
      id: before?.id || randomUUID(),
      name: before?.name || cleanDisplayName(ownerDisplayName) || cleanOwner.split("@")[0],
      email: cleanOwner,
      aliases: before?.aliases || "",
      responsibility: before ? memberResponsibility(before) : "",
      status: MEMBER_STATUS.accepted,
    });
  }

  return normalized;
}

export const isProjectAdmin = (project, email) =>
  Boolean(email) && lowerEmail(project?.ownerEmail) === lowerEmail(email);

/** Admin or an accepted member. Pending invitees and soft-deleted projects have no access. */
export function canAccessProject(project, email) {
  if (!project || !email || project.deletedAt) return false;
  const target = lowerEmail(email);
  if (isProjectAdmin(project, target)) return true;
  return (project.members || []).some(
    (member) => member?.email && lowerEmail(member.email) === target && isAcceptedMember(member),
  );
}

/** The viewer has an open invitation to this project. */
export function hasPendingInvite(project, email) {
  if (!project || !email || project.deletedAt) return false;
  const target = lowerEmail(email);
  return (project.members || []).some(
    (member) => lowerEmail(member?.email) === target && !isAcceptedMember(member),
  );
}

/**
 * Public shape: `members` = accepted people only (what the AI, chat, tasks and meetings use);
 * `pendingMembers` only for the Admin; `isAdmin` for the viewer.
 */
export function cleanPublicProject(project, nameMap = {}, viewerEmail = "", profileMap = {}) {
  if (!project) return null;
  const copy = { ...project };
  delete copy._id;
  const shape = (member) => {
    const emailKey = member.email ? member.email.toLowerCase() : "";
    const accountName = emailKey ? nameMap[emailKey] : "";
    const { role, ...rest } = member;
    return {
      ...rest,
      // The account's current display name wins over the name saved when the member was added,
      // so a rename shows up for everyone; people without an account keep the typed name.
      name: accountName || member.name || (member.email ? member.email.split("@")[0] : "Member"),
      responsibility: memberResponsibility(member),
      isAdmin: isProjectAdmin(project, member.email),
      status: member.status || MEMBER_STATUS.accepted,
      accountDisplayName: accountName || undefined,
      avatarVersion: (emailKey && profileMap[emailKey]?.avatarVersion) || null,
      profileColor: (emailKey && profileMap[emailKey]?.profileColor) || null,
    };
  };
  const all = (project.members || []).map(shape);
  copy.members = all.filter(isAcceptedMember);
  const admin = isProjectAdmin(project, viewerEmail);
  copy.pendingMembers = admin ? all.filter((m) => !isAcceptedMember(m)) : [];
  copy.isAdmin = admin;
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
  const profileMap = usersCollection ? await getProfilesByEmails(allEmails, usersCollection) : {};
  const nameMap = Object.fromEntries(
    Object.entries(profileMap).filter(([, p]) => p.name).map(([key, p]) => [key, p.name]),
  );
  return accessible.map((proj) => cleanPublicProject(proj, nameMap, email, profileMap));
}

/** Projects that invited `email` and are waiting for an answer (name, Admin, inviter). */
export async function listPendingInvites(
  email,
  { projectsCollection = defaultProjectsCollection, usersCollection = defaultUsersCollection } = {},
) {
  if (!email) return [];
  const col = await projectsCollection();
  const all = await col.find({}).sort({ updatedAt: -1 }).limit(200).toArray();
  const invites = all.filter((proj) => hasPendingInvite(proj, email));
  const nameMap = usersCollection
    ? await getDisplayNamesByEmails(invites.map((p) => p.ownerEmail).filter(Boolean), usersCollection)
    : {};
  return invites.map((proj) => ({
    id: proj.id,
    name: proj.name,
    adminEmail: proj.ownerEmail,
    adminName: nameMap[lowerEmail(proj.ownerEmail)] || lowerEmail(proj.ownerEmail).split("@")[0],
    invitedAt: (proj.members || []).find((m) => lowerEmail(m.email) === lowerEmail(email))?.invitedAt || null,
  }));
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
  const projectEmails = projectsList.flatMap((p) => (p.members || []).filter(isAcceptedMember).map((m) => m.email).filter(Boolean));
  const combinedEmails = Array.from(new Set([...emails, ...projectEmails].filter(Boolean)));
  const profiles = usersCollection
    ? await getProfilesByEmails(combinedEmails, usersCollection)
    : {};
  const accountNames = Object.fromEntries(
    Object.entries(profiles).filter(([, p]) => p.name).map(([email, p]) => [email, p.name]),
  );
  // Avatar version + profile colour travel with every directory entry (meeting tiles, menus).
  const look = (lower) => ({
    avatarVersion: profiles[lower]?.avatarVersion || null,
    profileColor: profiles[lower]?.profileColor || null,
  });

  const directory = {};
  for (const email of combinedEmails) {
    const lower = String(email).toLowerCase();
    if (profiles[lower]) {
      directory[lower] = {
        name: accountNames[lower] || lower.split("@")[0],
        email: lower,
        aliases: "",
        role: "",
        ...look(lower),
      };
    }
  }

  for (const proj of projectsList) {
    for (const member of (proj.members || []).filter(isAcceptedMember)) {
      if (!member?.email) continue;
      const lower = member.email.toLowerCase();
      const prev = directory[lower] || { name: "", email: lower, aliases: "", role: "" };
      directory[lower] = {
        name: accountNames[lower] || member.name || prev.name || lower.split("@")[0],
        email: lower,
        aliases: member.aliases || prev.aliases || "",
        role: memberResponsibility(member) || prev.role || "",
        ...look(lower),
      };
    }
  }
  return directory;
}
