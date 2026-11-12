import axios from "axios";
import { resolveBackendOrigin } from "./backendOrigin";
import { t, tServerNow } from "../i18n/translate.js";

const origin = resolveBackendOrigin();
const api = axios.create({ baseURL: origin, withCredentials: true, timeout: 20000 });

export const actionsError = (error) =>
  error.response?.data?.msg ? tServerNow(error.response.data.msg) : t("Unable to reach the workspace action service. Please try again.");

export function localInputToIsoWithOffset(localValue) {
  if (!localValue || !String(localValue).trim()) return null;
  const date = new Date(localValue);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (num) => String(Math.trunc(Math.abs(num))).padStart(2, "0");
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const hours = pad(offsetMinutes / 60);
  const minutes = pad(offsetMinutes % 60);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${hours}:${minutes}`
  );
}

export function isoToLocalInput(isoValue) {
  if (!isoValue || !String(isoValue).trim()) return "";
  const date = new Date(isoValue);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (num) => String(num).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

export async function getActionsState() {
  return (await api.get("/actions/state")).data;
}

export async function applyProposal(payload) {
  return (await api.post("/actions/proposals/apply", payload)).data;
}

export async function updateTaskItem(id, patch) {
  return (await api.patch(`/actions/tasks/${encodeURIComponent(id)}`, patch)).data;
}

/** Soft-delete tasks (task owner / project owner). Returns { ids, undoUntil, undoWindowMs }. */
export async function trashTasks(ids) {
  return (await api.post("/actions/tasks/trash", { ids })).data;
}

export async function restoreTasks(ids) {
  return (await api.post("/actions/tasks/restore", { ids })).data;
}

export async function updateEventItem(id, patch) {
  return (await api.patch(`/actions/events/${encodeURIComponent(id)}`, patch)).data;
}

export async function analyzeTranscriptRun(payload) {
  return (await api.post("/actions/analyze-transcript", payload, { timeout: 125000 })).data;
}
