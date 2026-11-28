import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, FileText } from "lucide-react";
import { useT } from "../../../i18n/I18nProvider";
import { uiLocale } from "../../../i18n/locale.js";
import { formatDateTime, toISODate } from "../../../lib/format";
import { listProjectDocuments, projectDocumentUrl, projectsError, uploadProjectDocument } from "../../../service/projectsApi";

function useResource(url, refreshKey) {
  const [state, setState] = useState({});
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    fetch(url, { credentials: "include", signal: controller.signal }).then(async (res) => {
      if (!res.ok) throw Error();
      const data = await res.json();
      if (!controller.signal.aborted) setState({ url, data });
    }).catch(() => { if (!controller.signal.aborted) setState({ url, error: true }); });
    return () => controller.abort();
  }, [url, refreshKey]);
  return state.url === url ? state : {};
}

export function RoomCalendar({ origin, meetingId, cards, focus, onReview }) {
  const t = useT();
  const calendarDrafts = Object.values(cards).filter(({ status, proposal }) =>
    status === "pending" && proposal && (
      proposal.start || proposal.deadline || proposal.operation?.endsWith("_event")
      || proposal.missing_fields?.includes("deadline")
    ));
  const drafts = calendarDrafts.map(({ id, proposal }) => ({
    id, title: proposal.title, start: proposal.start || proposal.deadline, end: proposal.end, draft: true,
  }));
  const datedDrafts = drafts.filter(({ start }) => Number.isFinite(Date.parse(start)));
  const undatedDrafts = drafts.filter(({ start }) => !Number.isFinite(Date.parse(start)));
  const [day, setDay] = useState(() => {
    const initial = focus?.date || datedDrafts[0]?.start;
    return Number.isFinite(Date.parse(initial)) ? new Date(initial) : new Date();
  });
  useEffect(() => {
    if (Number.isFinite(Date.parse(focus?.date))) setDay(new Date(focus.date));
  }, [focus]);
  const year = day.getFullYear(), month = day.getMonth();
  const first = new Date(year, month, 1), next = new Date(year, month + 1, 1);
  const params = new URLSearchParams({ start: first.toISOString(), end: next.toISOString() });
  const { data, error } = useResource(`${origin}/meeting/${meetingId}/calendar?${params}`, cards);
  const entries = [...(data?.events || []), ...(data?.tasks || []).map(row => ({ ...row, start: row.deadline })), ...datedDrafts]
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const onDay = date => entries.filter(row => Date.parse(row.start) < new Date(year, month, date + 1).getTime()
    && (row.end ? Date.parse(row.end) > new Date(year, month, date).getTime()
      : toISODate(new Date(row.start)) === toISODate(new Date(year, month, date))));
  const selected = onDay(day.getDate());
  const selectedDraftIds = new Set(selected.filter(({ draft }) => draft).map(({ id }) => id));
  const otherDatedDrafts = datedDrafts.filter(({ id }) => !selectedDraftIds.has(id));
  const weekdays = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, i + 1).toLocaleDateString(uiLocale(), { weekday: "short" }));
  return <div className="room-resource">
    <div className="room-month"><button onClick={() => setDay(new Date(year, month - 1, 1))} aria-label={t("Previous month")}><ChevronLeft size={16}/></button>
      <strong>{day.toLocaleDateString(uiLocale(), { month: "long", year: "numeric" })}</strong>
      <button onClick={() => setDay(next)} aria-label={t("Next month")}><ChevronRight size={16}/></button></div>
    <div className="room-days">{weekdays.map(d => <small key={d}>{d}</small>)}
      {Array.from({ length: (first.getDay() + 6) % 7 }, (_, i) => <span key={"pad" + i}/>)}
      {Array.from({ length: new Date(year, month + 1, 0).getDate() }, (_, i) => {
        const n = i + 1, items = onDay(n);
        return <button key={n} aria-label={t("{day} · {count} items", { day: toISODate(new Date(year, month, n)), count: items.length })}
          aria-pressed={n === day.getDate()} onClick={() => setDay(new Date(year, month, n))}>{n}{items.length > 0 && <i/>}</button>;
      })}</div>
    <h3>{day.toLocaleDateString(uiLocale(), { weekday: "long", day: "numeric", month: "long" })}</h3>
    {error ? <p role="alert">{t("Could not load the project calendar.")}</p> : !data ? <p>{t("Loading…")}</p>
      : !selected.length && <p>{t("No events or tasks on this date")}</p>}
    {selected.map(row => <article key={row.id} className={row.id === focus?.id ? "room-calendar-focus" : undefined}><small>{formatDateTime(row.start)} · {t(row.draft ? "Pending review" : row.deadline ? "Task" : "Event")}</small>
      <strong>{row.title}</strong>{row.draft && <button onClick={() => onReview(row.id)}>{t("Review proposal")}</button>}</article>)}
    {otherDatedDrafts.length > 0 && <h3>{t("Proposals on other dates")}</h3>}
    {otherDatedDrafts.map(({ id, title, start }) => <article key={id}>
      <strong>{title}</strong>
      <button onClick={() => setDay(new Date(start))}>{formatDateTime(start)}</button>
    </article>)}
    {undatedDrafts.length > 0 && <h3>{t("Proposals waiting for a date or time")}</h3>}
    {undatedDrafts.map(({ id, title }) => <article key={id}><strong>{title}</strong>
      <button onClick={() => onReview(id)}>{t("Review proposal")}</button>
    </article>)}
  </div>;
}

export function RoomDocuments({ projectId, documents, selected, onSelect }) {
  const t = useT();
  const [listed, setListed] = useState(null);
  const [file, setFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState("");
  const input = useRef(null);
  const { data, error } = useResource(selected && projectDocumentUrl(projectId, selected.id) + "/text");
  useEffect(() => {
    const controller = new AbortController();
    listProjectDocuments(projectId, controller.signal).then(setListed).catch((err) => {
      if (!controller.signal.aborted) setMessage(projectsError(err));
    });
    return () => controller.abort();
  }, [projectId]);
  useEffect(() => {
    if (data && selected?.start) document.getElementById("room-source-" + selected.start)?.scrollIntoView({ block: "nearest" });
  }, [data, selected]);

  async function upload(event) {
    event.preventDefault();
    if (!file || uploading) return;
    if (file.size > 5 * 1024 * 1024) {
      setMessage(t("Documents must be 5 MB or smaller."));
      return;
    }
    setUploading(true);
    setMessage("");
    try {
      const added = await uploadProjectDocument(projectId, file);
      setListed((rows) => [added, ...(rows ?? documents).filter(({ id }) => added.id !== id)]);
      setFile(null);
      if (input.current) input.current.value = "";
    } catch (err) {
      setMessage(projectsError(err));
    } finally {
      setUploading(false);
    }
  }

  const rows = listed ?? documents;
  if (!selected) return <div className="room-resource">
    <form className="room-document-upload" onSubmit={upload}>
      <label>{t("Select a PDF, DOCX, or TXT file (up to 5 MB)")}
        <input ref={input} type="file" accept=".pdf,.docx,.txt" disabled={uploading} onChange={(event) => {
          setFile(event.target.files?.[0] || null);
          setMessage("");
        }} />
      </label>
      <button type="submit" disabled={!file || uploading || listed === null}>{t("Upload")}</button>
    </form>
    {uploading && <p role="status">{t("Processing document…")}</p>}
    {message && <p role="alert">{message}</p>}
    {!rows.length && !message && !uploading && <p>{t(listed ? "No project documents yet." : "Loading project documents…")}</p>}
    {rows.map(doc => <button className="room-document" key={doc.id} onClick={() => onSelect(doc)}><FileText size={16}/>{doc.name}</button>)}
  </div>;
  return <div className="room-resource"><button onClick={() => onSelect(null)}>{t("Project documents")}</button><h3>{selected.name}</h3>
    {error ? <p role="alert">{t("Could not open this document.")}</p> : !data ? <p>{t("Loading…")}</p>
      : data.passages.map((p, i, rows) => <section key={i}>
        {(i === 0 || p.start !== rows[i-1].start) && <small id={"room-source-" + p.start}>{t(p.kind === "page" ? "Page {start}" : p.kind === "paragraph" ? "Paragraph {start}" : "Line {start}", { start: p.start })}</small>}
        <p>{p.text}</p></section>)}
    <a href={projectDocumentUrl(projectId, selected.id)}>{t("Download")}</a>
  </div>;
}
