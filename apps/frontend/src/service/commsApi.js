import axios from "axios";
import { io } from "socket.io-client";
import { resolveBackendOrigin } from "./backendOrigin";
import { t, tServerNow } from "../i18n/translate.js";

const origin = resolveBackendOrigin();
const api = axios.create({ baseURL: origin, withCredentials: true, timeout: 15000 });
const enc = encodeURIComponent;

export const commsError = (error) =>
  error?.response?.data?.msg ? tServerNow(error.response.data.msg) : t("Connection problem. Please try again.");

export async function listNotifications() {
  return (await api.get("/notifications")).data;
}

/** Mark the given ids (or everything when omitted) as read. */
export async function markNotificationsRead(ids) {
  return (await api.post("/notifications/read", ids ? { ids } : {})).data;
}

export async function listConversations() {
  return (await api.get("/chat/conversations")).data;
}

export async function listMessages(conversationId, before = "") {
  return (await api.get(`/chat/conversations/${enc(conversationId)}/messages`, { params: before ? { before } : {} })).data;
}

export async function sendMessage(conversationId, text) {
  return (await api.post(`/chat/conversations/${enc(conversationId)}/messages`, { text })).data.message;
}

export async function markConversationRead(conversationId) {
  return (await api.post(`/chat/conversations/${enc(conversationId)}/read`)).data;
}

/** One socket for the workspace: live notifications and chat messages. */
export function openCommsSocket() {
  return io(origin, { withCredentials: true });
}
