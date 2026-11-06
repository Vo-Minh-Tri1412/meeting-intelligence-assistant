import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, UploadCloud } from "lucide-react";
import ModalFrame from "../common/ModalFrame";
import { formatFileSize } from "../../lib/format";
import { mediaLimits, uploadMedia, mediaError } from "../../service/mediaApi";

const EXTENSIONS = /\.(mp3|wav|m4a|mp4|webm|mov|ogg|flac)$/i;
export default function UploadModal({ open, onClose }) {
  const navigate = useNavigate();
  const inputRef = useRef(null), abortRef = useRef(null);
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState("");
  const [invokeLlm, setInvokeLlm] = useState(false);
  const [profile, setProfile] = useState("fast");
  const [maxBytes, setMaxBytes] = useState(2 * 1024 ** 3);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setFile(null); setTitle(""); setError(""); setProgress(0); setBusy(false); setInvokeLlm(false);
    mediaLimits().then(({ maxBytes }) => { if (!cancelled) setMaxBytes(maxBytes); })
      .catch((requestError) => { if (!cancelled) setError(mediaError(requestError)); });
    return () => { cancelled = true; };
  }, [open]);
  const pick = (selected) => {
    if (!selected) return;
    if (!EXTENSIONS.test(selected.name)) { setError('Chọn tệp mp4, webm, mov, mp3, wav, m4a, ogg hoặc flac.'); return; }
    if (selected.size > maxBytes || !selected.size) { setError(`Tệp trống hoặc vượt giới hạn ${formatFileSize(maxBytes)}.`); return; }
    setError(""); setFile(selected); setTitle(selected.name.replace(/\.[^.]+$/, ''));
  };
  const start = async () => {
    if (!file || busy) return;
    setBusy(true); setError(""); setProgress(0);
    abortRef.current = new AbortController();
    try {
      const media = await uploadMedia(file, { title, invokeLlm, profile,
        signal: abortRef.current.signal, onProgress: setProgress });
      onClose(); navigate(`/media/${media.id}`);
    } catch (requestError) {
      if (!abortRef.current.signal.aborted) setError(mediaError(requestError));
    } finally { setBusy(false); }
  };
  return (
    <ModalFrame open={open} onClose={onClose} title="Upload video / audio" titleId="upload-title" closeDisabled={busy}>
      <div className="space-y-4">
        <button type="button" disabled={busy} onClick={() => inputRef.current?.click()}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => { event.preventDefault(); if (!busy) pick(event.dataTransfer.files?.[0]); }}
          className="flex w-full flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-base-300 p-7 hover:bg-primary-50">
          <UploadCloud size={32} className="text-primary" />
          <span className="max-w-full break-all font-medium">{file ? file.name : 'Kéo thả tệp vào đây hoặc bấm để chọn'}</span>
          <span className="text-xs text-base-content/60">{file ? formatFileSize(file.size) : `Video hoặc âm thanh · tối đa ${formatFileSize(maxBytes)}`}</span>
        </button>
        <input ref={inputRef} type="file" accept=".mp4,.webm,.mov,.mp3,.wav,.m4a,.ogg,.flac" className="hidden"
          onChange={(event) => pick(event.target.files?.[0])} />
        {file && <>
          <label className="form-control"><span className="label-text mb-1">Tên hiển thị</span>
            <input value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} disabled={busy} className="input input-bordered" /></label>
          <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={invokeLlm} onChange={(event) => setInvokeLlm(event.target.checked)} disabled={busy} className="checkbox checkbox-sm" />Phân tích bằng Gemini sau ASR</label>
          {invokeLlm && <label className="flex items-center gap-3 text-sm">Profile Gemini
            <select value={profile} disabled={busy} onChange={(event) => setProfile(event.target.value)} className="select select-bordered select-sm"><option value="fast">Fast</option><option value="deep">Deep</option></select></label>}
          <p className="text-xs text-base-content/60">File được lưu để bạn mở lại sau. Khi bật Gemini, transcript sẽ được gửi đến nhà cung cấp để phân tích.</p>
        </>}
        {busy && <div aria-live="polite"><p className="text-sm">{progress < 100 ? `Đang tải lên… ${progress}%` : 'Đã gửi file; đang lưu và xếp hàng xử lý…'}</p>
          <progress className="progress progress-primary w-full" value={progress} max={100} aria-label="Tiến trình tải lên" /></div>}
        {error && <div role="alert" className="flex gap-2 rounded-xl bg-error/10 p-3 text-sm text-error"><AlertTriangle size={18} className="shrink-0" />{error}</div>}
        <div className="flex justify-end gap-2"><button className="btn btn-ghost" disabled={busy} onClick={onClose}>Đóng</button>
          <button className="btn btn-primary" disabled={!file || busy} onClick={start}>{busy ? 'Đang tải lên…' : 'Tải lên và xử lý'}</button></div>
      </div>
    </ModalFrame>
  );
}
