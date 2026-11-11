import axios from "axios";
import { resolveBackendOrigin } from "./backendOrigin";

const api = axios.create({ baseURL: resolveBackendOrigin(), withCredentials: true, timeout: 20000 });

export const liveError = (error) =>
  error?.response?.data?.msg || "Không kết nối được tới máy chủ. Vui lòng thử lại.";

/** Live LLM proposals recorded during a meeting: { isHost, cards }. */
export async function getMeetingLiveProposals(meetingId) {
  return (await api.get(`/live/meetings/${encodeURIComponent(meetingId)}/proposals`)).data;
}

/** status: "applied" | "dismissed" | "pending". Host only. */
export async function decideLiveProposal(meetingId, cardId, status) {
  const path = `/live/meetings/${encodeURIComponent(meetingId)}/proposals/${encodeURIComponent(cardId)}/decision`;
  return (await api.post(path, { status })).data;
}
