import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { FileText, X } from "lucide-react";
import { useT } from "../../i18n/I18nProvider";
import {
  deleteProjectDocument, listProjectDocuments, projectDocumentUrl, projectsError, uploadProjectDocument,
} from "../../service/projectsApi";

export default function ProjectDocumentsDialog({ project, onClose }) {
  const t = useT();
  const [documents, setDocuments] = useState(null);
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [confirmId, setConfirmId] = useState("");
  const dialog = useRef(null);
  const input = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    listProjectDocuments(project.id, controller.signal).then(setDocuments).catch((err) => {
      if (!controller.signal.aborted) {
        setDocuments([]);
        setError(projectsError(err));
      }
    });
    return () => controller.abort();
  }, [project.id]);

  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  async function upload(event) {
    event.preventDefault();
    if (!file || busy) return;
    if (file.size > 5 * 1024 * 1024) {
      setError(t("Documents must be 5 MB or smaller."));
      return;
    }
    setBusy("upload");
    setError("");
    try {
      const added = await uploadProjectDocument(project.id, file);
      setDocuments((rows) => [added, ...rows.filter(({ id }) => id !== added.id)]);
      setFile(null);
      if (input.current) input.current.value = "";
    } catch (err) {
      setError(projectsError(err));
    } finally {
      setBusy("");
    }
  }

  async function remove(documentId) {
    setBusy(documentId);
    setError("");
    try {
      await deleteProjectDocument(project.id, documentId);
      setDocuments((rows) => rows.filter(({ id }) => id !== documentId));
      setConfirmId("");
    } catch (err) {
      setError(projectsError(err));
    } finally {
      setBusy("");
    }
  }

  return (
    <dialog ref={dialog} className="project-documents-dialog" aria-labelledby="project-documents-title"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <div className="meeting-modal">
        <button type="button" className="modal-close" onClick={onClose} aria-label={t("Close")}><X size={17} /></button>
        <h2 id="project-documents-title">{t("Project documents")} · {project.name}</h2>
        <p>{t("Project members can open these files. To use one in a meeting, ask “Trợ lý ơi, theo tài liệu…” or say the filename with its extension.")}</p>
        <form className="my-4 flex flex-wrap items-end gap-2" onSubmit={upload}>
          <label className="min-w-0 flex-1 text-sm font-semibold">
            {t("Select a PDF, DOCX, or TXT file (up to 5 MB)")}
            <input ref={input} type="file" accept=".pdf,.docx,.txt" className="mt-2 block w-full"
              disabled={Boolean(busy)} onChange={(event) => {
                setFile(event.target.files?.[0] || null);
                setError("");
              }} />
          </label>
          <button type="submit" className="new-meeting-button" disabled={!file || Boolean(busy) || !documents}>
            {t("Upload")}
          </button>
        </form>
        {busy === "upload" && <p role="status">{t("Processing document…")}</p>}
        {error && <p className="chat-error" role="alert">{error}</p>}
        {documents === null && <p role="status">{t("Loading project documents…")}</p>}
        {documents?.length === 0 && !error && busy !== "upload" && <p>{t("No project documents yet.")}</p>}
        {Boolean(documents?.length) && (
          <ul className="members-list mt-3">
            {documents.map(({ id, name, canDelete }) => (
              <li key={id} className="member-row">
                <FileText size={17} className="shrink-0" aria-hidden="true" />
                <div className="member-row-main min-w-0">
                  <a href={projectDocumentUrl(project.id, id)} className="break-words underline">{name}</a>
                </div>
                {canDelete && (confirmId === id ? (
                  <span className="notif-actions">
                    <button type="button" className="notif-decline" disabled={Boolean(busy)} onClick={() => remove(id)}>
                      {t("Confirm delete")}
                    </button>
                    <button type="button" className="notif-decline" disabled={Boolean(busy)} onClick={() => setConfirmId("")}>
                      {t("Cancel")}
                    </button>
                  </span>
                ) : (
                  <button type="button" className="notif-decline" disabled={Boolean(busy)} onClick={() => setConfirmId(id)}>
                    {t("Delete")}
                  </button>
                ))}
              </li>
            ))}
          </ul>
        )}
      </div>
    </dialog>
  );
}
