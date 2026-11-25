import axios from "axios";
import { resolveBackendOrigin } from "./backendOrigin";
import { t, tServerNow } from "../i18n/translate.js";

const api = axios.create({ baseURL: resolveBackendOrigin(), withCredentials: true, timeout: 20000 });

export const liveError = (error) =>
  error?.response?.data?.msg ? tServerNow(error.response.data.msg) : t("Couldn't reach the server. Please try again.");

/** Live LLM proposals recorded during a meeting: { isHost, cards }. */
export async function getMeetingLiveProposals(meetingId) {
  return (await api.get(`/live/meetings/${encodeURIComponent(meetingId)}/proposals`)).data;
}

export async function listCalendarDrafts() {
  return (await api.get("/live/calendar-drafts")).data.drafts || [];
}

/** status: "applied" | "dismissed" | "pending". Host only. */
export async function decideLiveProposal(meetingId, cardId, status) {
  const path = `/live/meetings/${encodeURIComponent(meetingId)}/proposals/${encodeURIComponent(cardId)}/decision`;
  return (await api.post(path, { status })).data;
}

/** What an ended meeting produced: { title, isHost, summary, tasks, events, pending }. */
export async function getMeetingOutcome(meetingId) {
  return (await api.get(`/meeting/${encodeURIComponent(meetingId)}/outcome`)).data;
}
