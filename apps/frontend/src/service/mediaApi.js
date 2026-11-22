import axios from "axios";
import { resolveBackendOrigin } from "./backendOrigin";
import { t, tServerNow } from "../i18n/translate.js";

const origin = resolveBackendOrigin();
const api = axios.create({ baseURL: origin, withCredentials: true, timeout: 15000 });
const normalize = (media) => ({ ...media, src: new URL(media.src, origin).href });
export const mediaResultsUrl = (id) => new URL(`/media/${encodeURIComponent(id)}/export.zip`, origin).href;

export const mediaError = (error) =>
  error.response?.data?.msg ? tServerNow(error.response.data.msg) : t("Unable to connect to the media service. Please try again.");

export async function mediaLimits() {
  return (await api.get("/media/limits")).data;
}

export async function listMedia() {
  return (await api.get("/media")).data.map(normalize);
}

export async function getMedia(id) {
  return normalize((await api.get(`/media/${encodeURIComponent(id)}`)).data);
}

export async function retryMedia(id, options = {}) {
  return normalize((await api.post(`/media/${encodeURIComponent(id)}/retry`, options)).data);
}

/** Soft-delete media (owner/host only). Returns { ids, undoUntil, undoWindowMs }. */
export async function trashMedia(ids) {
  return (await api.post("/media/trash", { ids })).data;
}

/** Undo a delete within its window. */
export async function restoreMedia(ids) {
  return (await api.post("/media/restore", { ids })).data;
}

export async function updateMediaMeta(id, patch = {}) {
  return normalize((await api.patch(`/media/${encodeURIComponent(id)}`, patch)).data);
}

export async function uploadMedia(
  file,
  {
    title,
    invokeLlm,
    profile = "deep",
    projectId,
    meetId,
    meetingStartedAt,
    expectedSpeakers,
    participants,
    agendaNote,
    deferEnqueue = false,
    onProgress,
    signal,
  },
) {
  const params = { title, invoke_llm: invokeLlm, profile };
  if (projectId) params.project_id = projectId;
  if (meetId) params.meet_id = meetId;
  if (meetingStartedAt) params.meeting_started_at = meetingStartedAt;
  if (expectedSpeakers) params.expected_speakers = expectedSpeakers;
  if (participants?.length) {
    params.participants = Array.isArray(participants) ? participants.join(",") : participants;
  }
  if (agendaNote) params.agenda_note = agendaNote;
  if (deferEnqueue) params.defer_enqueue = "true";

  const response = await api.post("/media/uploads", file, {
    timeout: 0,
    signal,
    params,
    headers: {
      "Content-Type": "application/octet-stream",
      "X-File-Name": encodeURIComponent(file.name),
    },
    onUploadProgress: (event) =>
      onProgress?.(Math.round((100 * event.loaded) / (event.total || file.size || 1))),
  });
  return normalize(response.data);
}

/**
 * Uploads a master recording plus isolated per-speaker microphone files,
 * then finalizes the job so ASR attributes exact speaker_id per track.
 */
export async function uploadMultiTrackMedia(
  masterFile,
  speakerTracks = [],
  options = {},
) {
  const validTracks = speakerTracks.filter((t) => t?.file && t.file.size > 0);
  if (!validTracks.length) {
    return uploadMedia(masterFile, options);
  }

  const created = await uploadMedia(masterFile, {
    ...options,
    expectedSpeakers: options.expectedSpeakers || validTracks.length,
    deferEnqueue: true,
    onProgress: (pct) => options.onProgress?.(Math.round(pct * 0.5)),
  });

  for (let i = 0; i < validTracks.length; i += 1) {
    const track = validTracks[i];
    await api.post(`/media/${encodeURIComponent(created.id)}/speaker-track`, track.file, {
      timeout: 0,
      signal: options.signal,
      params: {
        speaker_id: track.speakerId || `Speaker ${i + 1}`,
        offset_ms: Math.max(0, Math.round(track.offsetMs || 0)),
      },
      headers: {
        "Content-Type": "application/octet-stream",
        "X-File-Name": encodeURIComponent(track.file.name || `speaker_${i}.webm`),
      },
      onUploadProgress: (ev) => {
        const share = 50 / validTracks.length;
        const pct = 50 + i * share + (share * ev.loaded) / (ev.total || track.file.size || 1);
        options.onProgress?.(Math.min(99, Math.round(pct)));
      },
    });
  }

  const finalized = await api.post(`/media/${encodeURIComponent(created.id)}/finalize`, {}, {
    signal: options.signal,
  });
  options.onProgress?.(100);
  return normalize(finalized.data);
}
