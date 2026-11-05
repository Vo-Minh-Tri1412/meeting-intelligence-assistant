import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, FileAudio, FileVideo, RefreshCw, UploadCloud } from "lucide-react";
import ModalFrame from "../common/ModalFrame";
import { projectsMock } from "../../mock/historyMock";
import { useUploadSimulation } from "../../hooks/useUploadSimulation";
import { formatFileSize } from "../../lib/format";

const ACCEPTED_EXTENSIONS = ["mp3", "wav", "m4a", "mp4", "webm", "mov"];
const ACCEPT_ATTR = "audio/*,video/*,.mp3,.wav,.m4a,.mp4,.webm,.mov";
const MAX_SIZE_BYTES = 500 * 1024 ** 2; // giới hạn mô phỏng

function getExtension(name) {
  return name.split(".").pop()?.toLowerCase() ?? "";
}

function validateFile(file) {
  const ext = getExtension(file.name);
  const mimeOk = file.type.startsWith("audio/") || file.type.startsWith("video/");
  if (!mimeOk && !ACCEPTED_EXTENSIONS.includes(ext)) {
    return "Định dạng không hỗ trợ. Hãy chọn tệp mp3, wav, m4a, mp4, webm hoặc mov.";
  }
  if (file.size > MAX_SIZE_BYTES) {
    return `Tệp quá lớn (${formatFileSize(file.size)}). Giới hạn là 500 MB.`;
  }
  return "";
}

function detectKind(file) {
  if (file.type.startsWith("audio/")) return "audio";
  if (file.type.startsWith("video/")) return "video";
  return ["mp3", "wav", "m4a"].includes(getExtension(file.name)) ? "audio" : "video";
}

/**
 * UploadModal — chọn/thả file, đặt tên, chọn dự án, theo dõi tiến trình tải lên.
 * Khi xong chuyển sang /media/:id.
 * TODO: nối API thật — upload multipart và nhận mediaId từ server
 *
 * @param {{ open: boolean, onClose: () => void }} props
 */
export default function UploadModal({ open, onClose }) {
  const navigate = useNavigate();
  const inputRef = useRef(null);
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState("");
  const [projectId, setProjectId] = useState(projectsMock[0].id);
  const [fileError, setFileError] = useState("");
  const [dragging, setDragging] = useState(false);
  const upload = useUploadSimulation();
  const { status: uploadStatus, reset: resetUpload } = upload;

  useEffect(() => {
    if (open) {
      setFile(null);
      setTitle("");
      setProjectId(projectsMock[0].id);
      setFileError("");
      setDragging(false);
      resetUpload();
    }
  }, [open, resetUpload]);

  // Tải xong → chuyển sang trang phát
  useEffect(() => {
    if (uploadStatus !== "done" || !file) return;
    const id = `med-${Date.now().toString(36)}`;
    // URL tạm để phát file vừa chọn ngay trên trình duyệt
    const src = URL.createObjectURL(file);
    onClose();
    navigate(`/media/${id}`, {
      state: {
        upload: {
          id,
          title: title.trim() || file.name,
          kind: detectKind(file),
          projectId,
          uploadedAt: new Date().toISOString(),
          sizeBytes: file.size,
          src,
        },
      },
    });
  }, [uploadStatus]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickFile = (picked) => {
    if (!picked) return;
    const error = validateFile(picked);
    setFileError(error);
    if (error) return;
    setFile(picked);
    setTitle(picked.name.replace(/\.[^.]+$/, ""));
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    pickFile(e.dataTransfer.files?.[0]);
  };

  const isUploading = upload.status === "uploading";
  const FileIcon = file && detectKind(file) === "audio" ? FileAudio : FileVideo;

  return (
    <ModalFrame open={open} onClose={onClose} title="Upload video / audio" titleId="upload-title" closeDisabled={isUploading}>
      <div className="space-y-4">
        {!file ? (
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            className={[
              "flex w-full flex-col items-center gap-2 rounded-2xl border-2 border-dashed px-4 py-10 text-center transition-colors duration-150",
              "outline-none hover:bg-primary-50 focus-visible:ring-2 focus-visible:ring-primary-300",
              dragging ? "border-primary bg-primary-50" : "border-base-300",
            ].join(" ")}
          >
            <span className="grid h-14 w-14 place-items-center rounded-full bg-primary-50 text-primary">
              <UploadCloud size={28} strokeWidth={1.75} aria-hidden />
            </span>
            <span className="font-medium text-base-content">Kéo thả tệp vào đây hoặc bấm để chọn</span>
            <span className="text-xs text-base-content/60">mp3, wav, m4a, mp4, webm, mov · tối đa 500 MB</span>
          </button>
        ) : (
          <div className="flex items-center gap-3 rounded-2xl border border-base-300 bg-base-200 p-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary-50 text-primary">
              <FileIcon size={22} strokeWidth={1.75} aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{file.name}</p>
              <p className="text-xs text-base-content/60">
                {detectKind(file) === "audio" ? "Audio" : "Video"} · {formatFileSize(file.size)}
              </p>
            </div>
            {!isUploading && (
              <button type="button" onClick={() => setFile(null)} className="btn btn-ghost btn-xs rounded-full text-primary">
                Đổi tệp
              </button>
            )}
          </div>
        )}

        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT_ATTR}
          className="hidden"
          onChange={(e) => {
            pickFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />

        {fileError && (
          <div role="alert" className="flex items-start gap-2 rounded-xl border-l-2 border-error bg-error/10 px-3 py-2 text-sm text-error">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
            {fileError}
          </div>
        )}

        {file && (
          <>
            <label className="form-control w-full">
              <span className="label-text mb-1 font-medium">Tên hiển thị</span>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                disabled={isUploading}
                className="input input-bordered w-full rounded-xl"
              />
            </label>
            <label className="form-control w-full">
              <span className="label-text mb-1 font-medium">Dự án</span>
              <select
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                disabled={isUploading}
                className="select select-bordered w-full rounded-xl"
              >
                {projectsMock.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}

        {(isUploading || upload.status === "done") && (
          <div className="space-y-1" aria-live="polite">
            <div className="flex justify-between text-xs text-base-content/70">
              <span>Đang tải lên…</span>
              <span className="tabular-nums">{Math.round(upload.progress)}%</span>
            </div>
            <progress className="progress progress-primary w-full" value={upload.progress} max={100} aria-label="Tiến trình tải lên" />
          </div>
        )}

        {upload.status === "error" && (
          <div role="alert" className="flex items-center gap-2 rounded-xl border-l-2 border-error bg-error/10 px-3 py-2 text-sm text-error">
            <AlertTriangle size={16} className="shrink-0" aria-hidden />
            <span className="flex-1">{upload.error}</span>
            <button type="button" onClick={upload.start} className="btn btn-error btn-outline btn-xs rounded-full">
              <RefreshCw size={12} aria-hidden /> Thử lại
            </button>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} disabled={isUploading} className="btn btn-ghost rounded-full">
            Huỷ
          </button>
          <button
            type="button"
            onClick={upload.start}
            disabled={!file || isUploading || upload.status === "done"}
            className="btn btn-primary rounded-full hover:bg-primary-400"
          >
            {isUploading ? <span className="loading loading-spinner loading-sm" aria-hidden /> : <UploadCloud size={18} strokeWidth={1.75} aria-hidden />}
            Tải lên &amp; phân tích
          </button>
        </div>
      </div>
    </ModalFrame>
  );
}
