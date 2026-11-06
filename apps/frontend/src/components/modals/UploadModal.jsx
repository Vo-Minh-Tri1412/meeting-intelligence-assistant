import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, UploadCloud } from "lucide-react";
import ModalFrame from "../common/ModalFrame";
import { formatFileSize } from "../../lib/format";
import { mediaLimits, uploadMedia, mediaError } from "../../service/mediaApi";
import { localInputToIsoWithOffset } from "../../service/actionsApi";

const EXTENSIONS = /\.(mp3|wav|m4a|mp4|webm|mov|ogg|flac)$/i;

export default function UploadModal({ open, onClose }) {
  const navigate = useNavigate();
  const inputRef = useRef(null), abortRef = useRef(null);
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState("");
  const [invokeLlm, setInvokeLlm] = useState(true);
  const [profile, setProfile] = useState("fast");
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
    setMeetingStartedLocal("");
    setExpectedSpeakers("");
    mediaLimits()
      .then(({ maxBytes: limit }) => { if (!cancelled) setMaxBytes(limit); })
      .catch((requestError) => { if (!cancelled) setError(mediaError(requestError)); });
    return () => { cancelled = true; };
  }, [open]);

  const pick = (selected) => {
    if (!selected) return;
    if (!EXTENSIONS.test(selected.name)) {
      setError("Please select an mp4, webm, mov, mp3, wav, m4a, ogg, or flac file.");
      return;
    }
    if (selected.size > maxBytes || !selected.size) {
      setError(`File is empty or exceeds the ${formatFileSize(maxBytes)} limit.`);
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
      const media = await uploadMedia(file, {
        title,
        invokeLlm,
        profile,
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
    <ModalFrame open={open} onClose={onClose} title="Upload meeting recording" titleId="upload-title" closeDisabled={busy}>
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
            {file ? file.name : "Drag & drop a recording here or click to browse"}
          </span>
          <span className="text-xs text-base-content/60">
            {file ? formatFileSize(file.size) : `Video or audio · up to ${formatFileSize(maxBytes)}`}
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
              <span className="label-text mb-1 text-xs font-semibold">Title</span>
              <input
                value={title}
                maxLength={200}
                onChange={(event) => setTitle(event.target.value)}
                disabled={busy}
                className="input input-bordered input-sm"
              />
            </label>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="form-control text-xs">
                <span className="label-text mb-1">Speakers in recording (optional)</span>
                <select
                  value={expectedSpeakers}
                  disabled={busy}
                  onChange={(e) => setExpectedSpeakers(e.target.value)}
                  className="select select-bordered select-sm"
                >
                  <option value="">Auto</option>
                  <option value="1">1 speaker</option>
                  <option value="2">2 speakers</option>
                  <option value="3">3 speakers</option>
                  <option value="4">4 speakers</option>
                  <option value="5">5 speakers</option>
                  <option value="6">6 speakers</option>
                </select>
              </label>

              <label className="form-control text-xs">
                <span className="label-text mb-1">Meeting start time (optional)</span>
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
                Synthesize meeting plan & actions
              </label>

              {invokeLlm && (
                <select
                  aria-label="Gemini profile"
                  value={profile}
                  disabled={busy}
                  onChange={(event) => setProfile(event.target.value)}
                  className="select select-bordered select-xs"
                >
                  <option value="fast">Fast</option>
                  <option value="deep">Deep</option>
                </select>
              )}
            </div>
          </>
        )}

        {busy && (
          <div aria-live="polite">
            <p className="text-sm">
              {progress < 100 ? `Uploading… ${progress}%` : "Uploaded; starting ASR & AI synthesis…"}
            </p>
            <progress className="progress progress-primary w-full" value={progress} max={100} aria-label="Upload progress" />
          </div>
        )}
        {error && (
          <div role="alert" className="flex gap-2 rounded-xl bg-error/10 p-3 text-sm text-error">
            <AlertTriangle size={18} className="shrink-0" />
            {error}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!file || busy} onClick={start}>
            {busy ? "Uploading…" : "Upload & analyze"}
          </button>
        </div>
      </div>
    </ModalFrame>
  );
}
