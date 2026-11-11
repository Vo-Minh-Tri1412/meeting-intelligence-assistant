import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, Brain, FolderKanban, UploadCloud } from "lucide-react";
import ModalFrame from "../common/ModalFrame";
import { formatFileSize } from "../../lib/format";
import { mediaLimits, uploadMedia, mediaError } from "../../service/mediaApi";
import { localInputToIsoWithOffset } from "../../service/actionsApi";
import { listProjects } from "../../service/projectsApi";
import { useT } from "../../i18n/I18nProvider";
import { t as i18nT } from "../../i18n/I18nProvider";

const EXTENSIONS = /\.(mp3|wav|m4a|mp4|webm|mov|ogg|flac)$/i;

export default function UploadModal({ open, onClose, projects = [], defaultProjectId = "" }) {
  const t = useT();
  const navigate = useNavigate();
  const inputRef = useRef(null), abortRef = useRef(null);
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState("");
  const [invokeLlm, setInvokeLlm] = useState(true);
  const [selectedProjectId, setSelectedProjectId] = useState(defaultProjectId || "");
  const [loadedProjects, setLoadedProjects] = useState(projects);
  const [meetingStartedLocal, setMeetingStartedLocal] = useState("");
  const [expectedSpeakers, setExpectedSpeakers] = useState("");
  const [maxBytes, setMaxBytes] = useState(2 * 1024 ** 3);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setFile(null);
    setTitle("");
    setError("");
    setProgress(0);
    setBusy(false);
    setInvokeLlm(true);
    setSelectedProjectId(defaultProjectId || "");
    setMeetingStartedLocal("");
    setExpectedSpeakers("");
    if (projects?.length) {
      setLoadedProjects(projects);
    } else {
      listProjects()
        .then((items) => { if (!cancelled) setLoadedProjects(items || []); })
        .catch(() => {});
    }
    mediaLimits()
      .then(({ maxBytes: limit }) => { if (!cancelled) setMaxBytes(limit); })
      .catch((requestError) => { if (!cancelled) setError(mediaError(requestError)); });
    return () => { cancelled = true; };
  }, [open, defaultProjectId, projects]);

  const pick = (selected) => {
    if (!selected) return;
    if (!EXTENSIONS.test(selected.name)) {
      setError(t("Please select an mp4, webm, mov, mp3, wav, m4a, ogg, or flac file."));
      return;
    }
    if (selected.size > maxBytes || !selected.size) {
      setError(i18nT("File is empty or exceeds the {formatFileSize} limit.", { formatFileSize: formatFileSize(maxBytes) }));
      return;
    }
    setError("");
    setFile(selected);
    setTitle(selected.name.replace(/\.[^.]+$/, ""));
  };

  const start = async () => {
    if (!file || busy) return;
    setBusy(true);
    setError("");
    setProgress(0);
    abortRef.current = new AbortController();
    try {
      const activeProject = selectedProjectId
        ? loadedProjects.find((p) => p.id === selectedProjectId)
        : null;
      const projectParticipants = activeProject
        ? (activeProject.members || [])
            .map((m) => (m.email ? `${m.name} <${m.email}>` : m.name))
            .filter(Boolean)
        : undefined;
      const media = await uploadMedia(file, {
        title,
        invokeLlm,
        profile: "deep",
        projectId: selectedProjectId || undefined,
        participants: projectParticipants,
        meetingStartedAt: localInputToIsoWithOffset(meetingStartedLocal),
        expectedSpeakers: expectedSpeakers ? Number(expectedSpeakers) : null,
        signal: abortRef.current.signal,
        onProgress: setProgress,
      });
      onClose();
      navigate(`/media/${media.id}${invokeLlm ? "?tab=analysis" : ""}`);
    } catch (requestError) {
      if (!abortRef.current.signal.aborted) setError(mediaError(requestError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame open={open} onClose={onClose} title={t("Upload meeting recording")} titleId="upload-title" closeDisabled={busy}>
      <div className="space-y-4">
        <button
          type="button"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => { event.preventDefault(); if (!busy) pick(event.dataTransfer.files?.[0]); }}
          className="flex w-full flex-col items-center gap-2.5 rounded-2xl border-2 border-dashed border-base-300 p-6 hover:bg-primary-50"
        >
          <UploadCloud size={30} className="text-primary" />
          <span className="max-w-full break-all text-sm font-medium">
            {file ? file.name : i18nT("Drag & drop a recording here or click to browse")}
          </span>
          <span className="text-xs text-base-content/60">
            {file ? formatFileSize(file.size) : i18nT("Video or audio · up to {formatFileSize}", { formatFileSize: formatFileSize(maxBytes) })}
          </span>
        </button>
        <input
          ref={inputRef}
          type="file"
          accept=".mp4,.webm,.mov,.mp3,.wav,.m4a,.ogg,.flac"
          className="hidden"
          onChange={(event) => pick(event.target.files?.[0])}
        />

        {file && (
          <>
            <label className="form-control">
              <span className="label-text mb-1 text-xs font-semibold">{t("Title")}</span>
              <input
                value={title}
                maxLength={200}
                onChange={(event) => setTitle(event.target.value)}
                disabled={busy}
                className="input input-bordered input-sm"
              />
            </label>

            <label className="form-control text-xs">
              <span className="label-text mb-1 inline-flex items-center gap-1 font-semibold">
                <FolderKanban size={13} className="text-primary" /> {t("Project context (maintains team & Gmail state)")}
              </span>
              <select
                value={selectedProjectId}
                disabled={busy}
                onChange={(e) => setSelectedProjectId(e.target.value)}
                className="select select-bordered select-sm"
              >
                <option value="">{t("Personal workspace (no shared project)")}</option>
                {loadedProjects.map((proj) => (
                  <option key={proj.id} value={proj.id}>
                    {proj.name} ({(proj.members || []).length} {t("members)")}
                  </option>
                ))}
              </select>
            </label>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="form-control text-xs">
                <span className="label-text mb-1">{t("Speakers in recording (optional)")}</span>
                <select
                  value={expectedSpeakers}
                  disabled={busy}
                  onChange={(e) => setExpectedSpeakers(e.target.value)}
                  className="select select-bordered select-sm"
                >
                  <option value="">{t("Auto")}</option>
                  <option value="1">{t("1 speaker")}</option>
                  <option value="2">{t("2 speakers")}</option>
                  <option value="3">{t("3 speakers")}</option>
                  <option value="4">{t("4 speakers")}</option>
                  <option value="5">{t("5 speakers")}</option>
                  <option value="6">{t("6 speakers")}</option>
                </select>
              </label>

              <label className="form-control text-xs">
                <span className="label-text mb-1">{t("Meeting start time (optional)")}</span>
                <input
                  type="datetime-local"
                  value={meetingStartedLocal}
                  disabled={busy}
                  onChange={(event) => setMeetingStartedLocal(event.target.value)}
                  className="input input-bordered input-sm"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <label className="flex items-center gap-2.5 text-sm">
                <input
                  type="checkbox"
                  checked={invokeLlm}
                  onChange={(event) => setInvokeLlm(event.target.checked)}
                  disabled={busy}
                  className="checkbox checkbox-sm"
                />
                {t("Synthesize meeting plan & actions")}
              </label>

              {invokeLlm && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
                  <Brain size={13} /> {t("Gemini 3.5 Flash · HIGH Thinking")}
                </span>
              )}
            </div>
          </>
        )}

        {busy && (
          <div aria-live="polite">
            <p className="text-sm">
              {progress < 100 ? i18nT("Uploading… {progress}%", { progress }) : i18nT("Uploaded; starting ASR & AI synthesis…")}
            </p>
            <progress className="progress progress-primary w-full" value={progress} max={100} aria-label={t("Upload progress")} />
          </div>
        )}
        {error && (
          <div role="alert" className="flex gap-2 rounded-xl bg-error/10 p-3 text-sm text-error">
            <AlertTriangle size={18} className="shrink-0" />
            {error}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button className="btn btn-ghost" disabled={busy} onClick={onClose}>{t("Cancel")}</button>
          <button className="btn btn-primary" disabled={!file || busy} onClick={start}>
            {busy ? i18nT("Uploading…") : i18nT("Upload & analyze")}
          </button>
        </div>
      </div>
    </ModalFrame>
  );
}
