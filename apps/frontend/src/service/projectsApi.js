import axios from "axios";
import { resolveBackendOrigin } from "./backendOrigin";
import { t, tServerNow } from "../i18n/translate.js";

const origin = resolveBackendOrigin();
const api = axios.create({ baseURL: origin, withCredentials: true, timeout: 15000 });
const projectsPath = "/api/projects";
const documentsPath = (projectId) => `${projectsPath}/${encodeURIComponent(projectId)}/documents`;

export function projectDocumentUrl(projectId, documentId) {
  return `${origin}${documentsPath(projectId)}/${encodeURIComponent(documentId)}`;
}

export async function listProjectDocuments(projectId, signal) {
  return (await api.get(documentsPath(projectId), { signal })).data.documents;
}

export async function uploadProjectDocument(projectId, file) {
  const response = await api.post(documentsPath(projectId), file, {
    headers: { "Content-Type": "application/octet-stream" },
    params: { name: file.name },
    timeout: 60_000,
  });
  return response.data.document;
}

export async function deleteProjectDocument(projectId, documentId) {
  await api.delete(`${documentsPath(projectId)}/${encodeURIComponent(documentId)}`);
}

export const projectsError = (error) => {
  const response = error.response;
  if (response?.data?.msg) return tServerNow(response.data.msg);
  if (response?.status === 401 || response?.status === 403) return t("Please sign in to manage projects.");
  if (!response || response.status >= 500) return t("The project server is unavailable. Check the preview link and try again.");
  return t("Unable to reach the project service. Please try again.");
};

export async function listProjects() {
  return (await api.get(projectsPath)).data.projects || [];
}

export async function createProject(payload) {
  return (await api.post(projectsPath, payload)).data.project;
}

export async function updateProject(id, payload) {
  return (await api.patch(`${projectsPath}/${encodeURIComponent(id)}`, payload)).data.project;
}

/** Soft-delete projects (creator only). Returns { ids, undoUntil, undoWindowMs }. */
export async function trashProjects(ids) {
  return (await api.post(`${projectsPath}/trash`, { ids })).data;
}

export async function restoreProjects(ids) {
  return (await api.post(`${projectsPath}/restore`, { ids })).data;
}

export async function deleteProject(id) {
  return (await api.delete(`${projectsPath}/${encodeURIComponent(id)}`)).data;
}

/** Invitations waiting for my answer: [{ id, name, adminName, adminEmail, invitedAt }]. */
export async function listInvites() {
  return (await api.get(`${projectsPath}/invites`)).data.invites || [];
}

export async function acceptInvite(id) {
  return (await api.post(`${projectsPath}/${encodeURIComponent(id)}/accept`)).data.project;
}

export async function declineInvite(id) {
  return (await api.post(`${projectsPath}/${encodeURIComponent(id)}/decline`)).data;
}

export async function leaveProject(id) {
  return (await api.post(`${projectsPath}/${encodeURIComponent(id)}/leave`)).data;
}

/** Admin hands the Admin role to an accepted member. */
export async function transferAdmin(id, email) {
  return (await api.post(`${projectsPath}/${encodeURIComponent(id)}/transfer`, { email })).data.project;
}
