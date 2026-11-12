import { useLayoutEffect, useState } from "react";
import { gsap } from "gsap";
import {
  Edit3, FolderKanban, Plus, Sparkles, Trash2, Users, Video, CheckCircle2, Calendar, Film,
} from "lucide-react";
import {
  createProject, updateProject, trashProjects, restoreProjects, projectsError,
} from "../../service/projectsApi";

function emptyMember() {
  return { name: "", email: "", aliases: "", role: "" };
}

import { showUndo } from "../../service/undoBus";
import { trashLabel } from "../../service/mediaTrash";
import { pruneSelection, selectableIds, toggleAll, toggleId } from "./mediaSelection";
import { SelectBox, SelectionToolbar } from "./SelectionControls";
import { useT } from "../../i18n/I18nProvider";
import { t as i18nT } from "../../i18n/I18nProvider";
import { tn } from "../../i18n/I18nProvider";

export default function ProjectsPanel({
  projects = [],
  tasks = [],
  events = [],
  uploads = [],
  meetings = [],
  currentUser = null,
  selectedProjectId = "",
  onSelectProject,
  onProjectsChanged,
  onStartProjectMeeting,
  notify,
}) {
  const t = useT();
  const [modalOpen, setModalOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [deleting, setDeleting] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [members, setMembers] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [closingModal, setClosingModal] = useState(false);

  const closeProjectModal = () => {
    if (saving || closingModal) return;
    const backdrop = document.querySelector(".workspace-modal-backdrop");
    const modal = backdrop?.querySelector("form");
    if (!backdrop || !modal || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setModalOpen(false);
      return;
    }
    setClosingModal(true);
    gsap.timeline({
      onComplete: () => {
        setModalOpen(false);
        setClosingModal(false);
      },
    })
      .to(modal, { opacity: 0, y: 12, scale: 0.98, duration: 0.2, ease: "power2.in" })
      .to(backdrop, { opacity: 0, duration: 0.16, ease: "power1.in" }, "-=0.1");
  };

  useLayoutEffect(() => {
    const backdrop = document.querySelector(".workspace-modal-backdrop");
    const modal = backdrop?.querySelector("form");
    if (!modalOpen || !backdrop || !modal || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
    const context = gsap.context(() => {
      gsap.fromTo(backdrop, { opacity: 0 }, { opacity: 1, duration: 0.2, ease: "power2.out" });
      gsap.fromTo(modal, { opacity: 0, y: 26, scale: 0.95 }, {
        opacity: 1,
        y: 0,
        scale: 1,
        duration: 0.38,
        ease: "back.out(1.35)",
        delay: 0.04,
      });
    }, backdrop);
    return () => context.revert();
  }, [modalOpen]);

  const openCreate = () => {
    setEditingId(null);
    setName("");
    setDescription("");
    setMembers([
      {
        name: currentUser?.displayName || (currentUser?.emailId || "").split("@")[0] || "",
        email: currentUser?.emailId || "",
        aliases: "",
        role: "Project Lead",
      },
      emptyMember(),
    ]);
    setError("");
    setModalOpen(true);
  };

  const openEdit = (proj) => {
    setEditingId(proj.id);
    setName(proj.name || "");
    setDescription(proj.description || "");
    setMembers(
      (proj.members || []).length
        ? proj.members.map((m) => ({
            id: m.id,
            name: m.name || "",
            email: m.email || "",
            aliases: m.aliases || "",
            role: m.role || "",
          }))
        : [emptyMember()],
    );
    setError("");
    setModalOpen(true);
  };

  const updateMemberField = (idx, field, value) => {
    setMembers((prev) =>
      prev.map((row, i) => (i === idx ? { ...row, [field]: value } : row)),
    );
  };

  const addMemberRow = () => {
    setMembers((prev) => [...prev, emptyMember()]);
  };

  const removeMemberRow = (idx) => {
    setMembers((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));
  };

  const handleSave = async (event) => {
    event.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    setError("");
    try {
      const cleanMembers = members
        .map((m) => ({
          id: m.id,
          name: m.name.trim(),
          email: m.email.trim(),
          aliases: m.aliases.trim(),
          role: m.role.trim(),
        }))
        .filter((m) => m.name || m.email);

      if (editingId) {
        await updateProject(editingId, {
          name: name.trim(),
          description: description.trim(),
          members: cleanMembers,
        });
        notify?.(t("Project team & AI context updated."));
      } else {
        const created = await createProject({
          name: name.trim(),
          description: description.trim(),
          members: cleanMembers,
        });
        if (created?.id) onSelectProject?.(created.id);
        notify?.(t("Project created. Gemini will now maintain its team & task context."));
      }
      setModalOpen(false);
      await onProjectsChanged?.();
    } catch (err) {
      setError(projectsError(err));
    } finally {
      setSaving(false);
    }
  };

  const isOwnerOf = (proj) =>
    String(proj.ownerEmail || "").toLowerCase() === String(currentUser?.emailId || "").toLowerCase();
  const projectRows = projects.map((proj) => ({ id: proj.id, isHost: isOwnerOf(proj) }));
  const exitSelecting = () => { setSelecting(false); setSelectedIds(new Set()); };

  // Delete (single or selected) without a confirm dialog: the toast offers undo for a few seconds.
  // Meetings, recordings, tasks and events of the project stay; only their project link is removed.
  const deleteProjects = async (ids) => {
    if (!ids.length || deleting) return;
    setDeleting(true);
    setError("");
    try {
      const result = await trashProjects(ids);
      const names = ids.map((id) => projects.find((p) => p.id === id)?.name || "");
      if (ids.includes(selectedProjectId)) onSelectProject?.("");
      await onProjectsChanged?.();
      showUndo({
        label: trashLabel(names, "projects"),
        durationMs: result.undoWindowMs,
        restoredLabel: "Project restored.",
        undo: async () => { await restoreProjects(ids); await onProjectsChanged?.(); },
      });
      exitSelecting();
    } catch (err) {
      setError(projectsError(err));
    } finally {
      setDeleting(false);
    }
  };
  const handleDelete = (proj) => deleteProjects([proj.id]);

  const totalUniqueEmails = new Set(
    projects.flatMap((p) => (p.members || []).map((m) => m.email || m.name).filter(Boolean)),
  ).size;

  return (
    <div className="space-y-6">
      <section className="status-strip">
        <div className="status-intro">
          <span className={`live-pulse ${projects.length ? "" : "offline"}`} />
          <div>
            <strong>
              {projects.length
                ? tn(projects.length, "{count} active project maintaining AI state", "{count} active projects maintaining AI state")
                : i18nT("No project configured yet")}
            </strong>
            <span>
              {t("Define team members, Gmail addresses, spoken nicknames, and project context so Gemini 3.5 Flash resolves every owner accurately")}
            </span>
          </div>
        </div>
        <div className="status-metric">
          <span>{t("PROJECTS")}</span>
          <strong>{projects.length}</strong>
        </div>
        <div className="status-metric">
          <span>{t("TEAM MEMBERS")}</span>
          <strong>{totalUniqueEmails}</strong>
        </div>
        <div className="toolbar-controls" style={{ marginLeft: "auto" }}>
          <SelectionToolbar
            selecting={selecting} selectedCount={pruneSelection(selectedIds, projectRows).size}
            selectableCount={selectableIds(projectRows).length} deleting={deleting}
            onStart={() => setSelecting(true)} onCancel={exitSelecting}
            onDelete={() => deleteProjects([...pruneSelection(selectedIds, projectRows)])}
            onToggleAll={() => setSelectedIds((current) => toggleAll(current, projectRows))}
            emptyHint={i18nT("You haven't created any projects")}
          />
          <button type="button" className="approve-button" onClick={openCreate}>
            <Plus size={14} /> {t("New project")}
          </button>
        </div>
      </section>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
          {error}
        </div>
      )}

      {projects.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {projects.map((proj) => {
            const projTasks = tasks.filter((t) => t.projectId === proj.id && t.status !== "cancelled");
            const openCount = projTasks.filter((t) => t.status === "open").length;
            const projEvents = events.filter((e) => e.projectId === proj.id && e.status === "scheduled");
            const projMedia = uploads.filter((u) => u.projectId === proj.id);
            const projMeets = meetings.filter((m) => m.projectId === proj.id);
            const isSelected = selectedProjectId === proj.id;
            const isOwner =
              String(proj.ownerEmail || "").toLowerCase() ===
              String(currentUser?.emailId || "").toLowerCase();

            return (
              <article
                key={proj.id}
                className={`rounded-2xl border bg-white p-5 shadow-sm transition ${
                  isSelected ? "border-indigo-500 ring-2 ring-indigo-500/15" : "border-slate-200"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      {selecting && (
                        <SelectBox checked={selectedIds.has(proj.id)} disabled={!isOwner}
                          disabledHint={i18nT("Only the creator can delete this project")}
                          onToggle={() => setSelectedIds((current) => toggleId(current, proj.id))} />
                      )}
                      <span className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-50 px-2.5 py-1 text-xs font-bold text-indigo-700">
                        <FolderKanban size={13} />
                        {t("PROJECT")}
                      </span>
                      {isSelected && (
                        <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                          {t("Active workspace filter")}
                        </span>
                      )}
                      <span className="text-xs text-slate-400">
                        {tn((proj.members || []).length, "{count} member", "{count} members")}
                      </span>
                    </div>
                    <h3 className="mt-2 text-lg font-bold text-slate-900">{proj.name}</h3>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openEdit(proj)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Edit3 size={13} /> {t("Edit")}
                    </button>
                    {isOwner && (
                      <button
                        type="button"
                        onClick={() => handleDelete(proj)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50"
                        title={t("Delete project (can be undone for a few seconds)")}
                        disabled={deleting}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>

                <p className="mt-2 text-xs leading-relaxed text-slate-600">
                  {proj.description || i18nT("No additional project context note added yet. Click Edit to describe modules, deliverables, or team conventions for Gemini.")}
                </p>

                <div className="mt-4 rounded-xl border border-slate-100 bg-slate-50/80 p-3">
                  <div className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <Users size={12} /> {t("Team Roster & Spoken Aliases (")}{(proj.members || []).length})
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {(proj.members || []).map((member, i) => (
                      <div
                        key={member.id || `${member.email}-${i}`}
                        className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-2 text-xs"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <strong className="truncate text-slate-900">{member.name}</strong>
                          {member.role && (
                            <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                              {member.role}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-slate-500">
                          {member.email || i18nT("No Gmail linked yet")}
                        </div>
                        {member.aliases && (
                          <div className="mt-1 truncate text-[10px] font-medium text-indigo-600">
                            {t("Aliases:")} {member.aliases}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                    <span className="inline-flex items-center gap-1">
                      <CheckCircle2 size={13} className="text-indigo-600" />
                      <strong>{openCount}</strong> {t("open tasks")}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Calendar size={13} className="text-emerald-600" />
                      <strong>{projEvents.length}</strong> {t("events")}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Film size={13} className="text-violet-600" />
                      <strong>{projMedia.length + projMeets.length}</strong> {t("meetings/recordings")}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectProject?.(isSelected ? "" : proj.id)}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                        isSelected
                          ? "border-slate-300 bg-slate-100 text-slate-700"
                          : "border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                      }`}
                    >
                      {isSelected ? i18nT("Clear filter (Show all)") : i18nT("Filter workspace")}
                    </button>
                    <button
                      type="button"
                      onClick={() => onStartProjectMeeting?.(proj.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                    >
                      <Video size={13} /> {t("New project meeting")}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <section className="empty-state-panel">
          <div className="empty-icon"><FolderKanban /></div>
          <h2>{t("Create your first Project")}</h2>
          <p>
            {t("Add your project name, modules, and every teammate’s Display Name, Gmail, and spoken nicknames (e.g. “Cơm Rang”, “Ông Long”) so Gemini maintains state across every meeting, task board, and calendar.")}
          </p>
          <button type="button" className="new-meeting-button" onClick={openCreate}>
            <Sparkles size={15} /> {t("Create project & team roster")}
          </button>
        </section>
      )}

      {(modalOpen || closingModal) && (
        <div
          className={`workspace-modal-backdrop ${closingModal ? "is-closing" : ""}`}
          onMouseDown={(e) => e.target === e.currentTarget && closeProjectModal()}
        >
          <form
            onSubmit={handleSave}
            className="relative max-h-[90vh] w-[min(760px,calc(100%-28px))] overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                  <Sparkles size={13} /> {t("Persistent AI Project Context")}
                </span>
                <h2 className="mt-1 text-xl font-bold text-slate-900">
                  {editingId ? i18nT("Edit Project & Team Roster") : i18nT("Create New Project")}
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  {t("All team members whose Gmail is listed below automatically gain shared access to this project’s tasks, calendar, and meetings.")}
                </p>
              </div>
              <button
                type="button"
                onClick={closeProjectModal}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                ✕
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <label className="block text-xs font-semibold text-slate-700">
                {t("Project Name *")}
                <input
                  required
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t("e.g. Meeting Intelligence Assistant (CSC10014)")}
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
              </label>

              <label className="block text-xs font-semibold text-slate-700">
                {t("Project Description, Modules & Context (passed to Gemini across meetings)")}
                <textarea
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t("e.g. 4-member team building a WebRTC + Vietnamese ASR + Gemini 3.5 Flash post-meeting assistant. Report has 3 modules: Audio ASR, LLM Intelligence, and Web App.")}
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs leading-relaxed text-slate-900"
                />
              </label>

              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700">
                    {t("Project Team Members (")}{members.length}{t(") — include members even if they miss a call")}
                  </span>
                  <button
                    type="button"
                    onClick={addMemberRow}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                  >
                    <Plus size={13} /> {t("Add member")}
                  </button>
                </div>

                <div className="space-y-2">
                  {members.map((row, idx) => (
                    <div
                      key={row.id || idx}
                      className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5 sm:grid-cols-12"
                    >
                      <input
                        value={row.name}
                        onChange={(e) => updateMemberField(idx, "name", e.target.value)}
                        placeholder={t("Full / Display Name *")}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 sm:col-span-3"
                      />
                      <input
                        type="email"
                        value={row.email}
                        onChange={(e) => updateMemberField(idx, "email", e.target.value)}
                        placeholder={t("Gmail (e.g. cmm@gmail.com)")}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 sm:col-span-4"
                      />
                      <input
                        value={row.aliases}
                        onChange={(e) => updateMemberField(idx, "aliases", e.target.value)}
                        placeholder={t("Nicknames (e.g. Cơm Rang, Ông Long)")}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 sm:col-span-3"
                      />
                      <div className="flex items-center gap-1 sm:col-span-2">
                        <input
                          value={row.role}
                          onChange={(e) => updateMemberField(idx, "role", e.target.value)}
                          placeholder={t("Role")}
                          className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900"
                        />
                        {members.length > 1 && (
                          <button
                            type="button"
                            onClick={() => removeMemberRow(idx)}
                            className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            title={t("Remove member")}
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {error && (
              <div role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800">
                {error}
              </div>
            )}

            <div className="mt-5 flex justify-end gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={saving}
                onClick={closeProjectModal}
                className="cancel-button"
              >
                {t("Cancel")}
              </button>
              <button type="submit" disabled={saving} className="approve-button">
                {saving ? i18nT("Saving…") : editingId ? i18nT("Save changes") : i18nT("Create project")}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
