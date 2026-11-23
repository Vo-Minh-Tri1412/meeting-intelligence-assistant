import axios from "axios";
import { resolveBackendOrigin } from "./backendOrigin";
import { t, tServerNow } from "../i18n/translate.js";

const origin = resolveBackendOrigin();
const api = axios.create({ baseURL: origin, withCredentials: true, timeout: 15000 });

export const projectsError = (error) =>
  error.response?.data?.msg ? tServerNow(error.response.data.msg) : t("Unable to reach the project service. Please try again.");

export async function listProjects() {
  return (await api.get("/projects")).data.projects || [];
}

export async function createProject(payload) {
  return (await api.post("/projects", payload)).data.project;
}

export async function updateProject(id, payload) {
  return (await api.patch(`/projects/${encodeURIComponent(id)}`, payload)).data.project;
}

/** Soft-delete projects (creator only). Returns { ids, undoUntil, undoWindowMs }. */
export async function trashProjects(ids) {
  return (await api.post("/projects/trash", { ids })).data;
}

export async function restoreProjects(ids) {
  return (await api.post("/projects/restore", { ids })).data;
}

export async function deleteProject(id) {
  return (await api.delete(`/projects/${encodeURIComponent(id)}`)).data;
}

/** Invitations waiting for my answer: [{ id, name, adminName, adminEmail, invitedAt }]. */
export async function listInvites() {
  return (await api.get("/projects/invites")).data.invites || [];
}

export async function acceptInvite(id) {
  return (await api.post(`/projects/${encodeURIComponent(id)}/accept`)).data.project;
}

export async function declineInvite(id) {
  return (await api.post(`/projects/${encodeURIComponent(id)}/decline`)).data;
}

export async function leaveProject(id) {
  return (await api.post(`/projects/${encodeURIComponent(id)}/leave`)).data;
}

/** Admin hands the Admin role to an accepted member. */
export async function transferAdmin(id, email) {
  return (await api.post(`/projects/${encodeURIComponent(id)}/transfer`, { email })).data.project;
}
