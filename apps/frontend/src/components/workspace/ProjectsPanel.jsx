import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { gsap } from "gsap";
import {
  Edit3, FileText, FolderKanban, LogOut, Plus, Trash2, Users, Video, CheckCircle2, Calendar, MessageCircle,
} from "lucide-react";
import { useComms } from "../comms/CommsProvider";
import { projectConversationId } from "../comms/commsModel.mjs";
import UserAvatar from "../shell/UserAvatar";
import ProjectMembersDialog from "./ProjectMembersDialog";
import ProjectDocumentsDialog from "./ProjectDocumentsDialog";
import {
  createProject, updateProject, trashProjects, restoreProjects, projectsError, leaveProject,
} from "../../service/projectsApi";

function emptyMember() {
  return { name: "", email: "", aliases: "", responsibility: "" };
}

import { showUndo } from "../../service/undoBus";
import { trashLabel } from "../../service/trashLabel";
import { pruneSelection, selectableIds, toggleAll, toggleId } from "./selection";
import { SelectBox, SelectionToolbar } from "./SelectionControls";
import { useT } from "../../i18n/I18nProvider";
import { t as i18nT } from "../../i18n/I18nProvider";
import { tn } from "../../i18n/I18nProvider";

export default function ProjectsPanel({
  projects = [],
  tasks = [],
  events = [],
  meetings = [],
  currentUser = null,
  selectedProjectId = "",
  onSelectProject,
  onProjectsChanged,
  onStartProjectMeeting,
  notify,
}) {
  const t = useT();
  const comms = useComms();
  const myEmail = String(currentUser?.emailId || "").toLowerCase();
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
  const [membersOf, setMembersOf] = useState("");
  const [documentsOf, setDocumentsOf] = useState("");
  const [leavingId, setLeavingId] = useState("");
  const [answering, setAnswering] = useState("");
  const backdropRef = useRef(null);

  const closeProjectModal = () => {
    if (saving || closingModal) return;
    const backdrop = backdropRef.current;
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
    const backdrop = backdropRef.current;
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
        responsibility: "",
        isAdmin: true,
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
    // Pending invitations are part of the roster too, otherwise saving would drop them.
    const roster = [...(proj.members || []), ...(proj.pendingMembers || [])];
    setMembers(
      roster.length
        ? roster.map((m) => ({
            id: m.id,
            name: m.name || "",
            email: m.email || "",
            aliases: m.aliases || "",
            responsibility: m.responsibility || "",
            isAdmin: Boolean(m.isAdmin),
            pending: m.status === "pending",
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
          responsibility: m.responsibility.trim(),
        }))
        .filter((m) => m.name || m.email);

      if (editingId) {
        await updateProject(editingId, {
          name: name.trim(),
          description: description.trim(),
          members: cleanMembers,
        });
        notify?.(t("Project updated."));
      } else {
        const created = await createProject({
          name: name.trim(),
          description: description.trim(),
          members: cleanMembers,
        });
        if (created?.id) onSelectProject?.(created.id);
        notify?.(t("Project created."));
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

  // Members leave with a second click on "Leave" (confirm); the Admin must hand over first.
  const handleLeave = async (proj) => {
    if (leavingId !== proj.id) { setLeavingId(proj.id); return; }
    setError("");
    try {
      await leaveProject(proj.id);
      if (selectedProjectId === proj.id) onSelectProject?.("");
      setLeavingId("");
      notify?.(t("You left “{name}”.", { name: proj.name }));
      await onProjectsChanged?.();
      comms?.reloadConversations();
    } catch (err) {
      setError(projectsError(err));
    }
  };

  const answerInvite = async (invite, accept) => {
    setAnswering(invite.id);
    setError("");
    try {
      await comms.answerInvite(invite.id, accept);
      if (accept) notify?.(t("You joined “{name}”.", { name: invite.name }));
    } catch (err) {
      setError(projectsError(err));
    } finally {
      setAnswering("");
    }
  };
  const membersProject = projects.find((p) => p.id === membersOf);
  const documentsProject = projects.find((p) => p.id === documentsOf);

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
                ? tn(projects.length, "{count} project", "{count} projects")
                : i18nT("No projects yet")}
            </strong>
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

      {comms?.invites?.length > 0 && (
        <div className="invite-strip">
          {comms.invites.map((invite) => (
            <div key={invite.id} className="invite-card">
              <FolderKanban size={16} />
              <span>{t("{who} invited you to project “{title}”", { who: invite.adminName, title: invite.name })}</span>
              <span className="notif-actions">
                <button type="button" className="notif-accept" disabled={answering === invite.id}
                  onClick={() => answerInvite(invite, true)}>{t("Accept")}</button>
                <button type="button" className="notif-decline" disabled={answering === invite.id}
                  onClick={() => answerInvite(invite, false)}>{t("Decline")}</button>
              </span>
            </div>
          ))}
        </div>
      )}

      {projects.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {projects.map((proj) => {
            const projTasks = tasks.filter((t) => t.projectId === proj.id && t.status !== "cancelled");
            const openCount = projTasks.filter((t) => t.status === "open").length;
            const projEvents = events.filter((e) => e.projectId === proj.id && e.status === "scheduled");
            const projMeets = meetings.filter((m) => m.projectId === proj.id);
            const isSelected = selectedProjectId === proj.id;
            const isOwner = Boolean(proj.isAdmin) || isOwnerOf(proj);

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
                          disabledHint={i18nT("Only the project admin can delete this project")}
                          onToggle={() => setSelectedIds((current) => toggleId(current, proj.id))} />
                      )}
                      <span className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-50 px-2.5 py-1 text-xs font-bold text-indigo-700">
                        <FolderKanban size={13} />
                        {t("PROJECT")}
                      </span>
                      {isSelected && (
                        <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                          {t("Filtered")}
                        </span>
                      )}
                      {isOwner && <span className="admin-badge">{t("Admin")}</span>}
                    </div>
                    <h3 className="mt-2 text-lg font-bold text-slate-900">{proj.name}</h3>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => comms?.openChat(projectConversationId(proj.id))}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      title={t("Group chat")}
                    >
                      <MessageCircle size={13} /> {t("Chat")}
                    </button>
                    {isOwner ? (
                      <button
                        type="button"
                        onClick={() => openEdit(proj)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Edit3 size={13} /> {t("Edit")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleLeave(proj)}
                        onBlur={() => setLeavingId("")}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                          leavingId === proj.id
                            ? "border-rose-300 bg-rose-50 text-rose-700"
                            : "border-slate-200 text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        <LogOut size={13} /> {leavingId === proj.id ? t("Confirm leave") : t("Leave")}
                      </button>
                    )}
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

                {proj.description && (
                  <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-slate-600">{proj.description}</p>
                )}

                <button
                  type="button"
                  onClick={() => setMembersOf(proj.id)}
                  className="mt-4 flex w-full items-center gap-3 rounded-xl border border-slate-100 bg-slate-50/80 px-3 py-2 text-left text-xs text-slate-600 hover:bg-slate-100"
                  title={t("View members")}
                >
                  <span className="member-stack">
                    {(proj.members || []).slice(0, 5).map((m) => (
                      <span key={m.id || m.email} title={m.name} className="member-stack-item">
                        <UserAvatar email={m.email} name={m.name} avatarVersion={m.avatarVersion}
                          profileColor={m.profileColor} size={28} className="chat-avatar" />
                      </span>
                    ))}
                  </span>
                  <span className="inline-flex items-center gap-1 font-semibold">
                    <Users size={13} /> {tn((proj.members || []).length, "{count} member", "{count} members")}
                  </span>
                  {isOwner && (proj.pendingMembers || []).length > 0 && (
                    <span className="pending-badge">
                      {t("{count} pending", { count: proj.pendingMembers.length })}
                    </span>
                  )}
                </button>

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
                      <Video size={13} className="text-violet-600" />
                      <strong>{projMeets.length}</strong> {t("meetings")}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setDocumentsOf(proj.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <FileText size={13} /> {t("Documents")}
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectProject?.(isSelected ? "" : proj.id)}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                        isSelected
                          ? "border-slate-300 bg-slate-100 text-slate-700"
                          : "border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                      }`}
                    >
                      {isSelected ? i18nT("Show all") : i18nT("Filter")}
                    </button>
                    <button
                      type="button"
                      onClick={() => onStartProjectMeeting?.(proj.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                    >
                      <Video size={13} /> {t("Meeting")}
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
          <h2>{t("Create your first project")}</h2>
          <p>{t("Add your team and a short description so the AI understands your meetings.")}</p>
          <button type="button" className="new-meeting-button" onClick={openCreate}>
            <Plus size={15} /> {t("New project")}
          </button>
        </section>
      )}

      {membersProject && (
        <ProjectMembersDialog
          project={membersProject}
          myEmail={myEmail}
          onClose={() => setMembersOf("")}
          onMessage={(conversationId) => comms?.openChat(conversationId)}
          onChanged={async () => { await onProjectsChanged?.(); notify?.(t("Admin role handed over.")); }}
        />
      )}

      {documentsProject && (
        <ProjectDocumentsDialog key={documentsProject.id} project={documentsProject} onClose={() => setDocumentsOf("")} />
      )}

      {(modalOpen || closingModal) && createPortal(
        <div
          ref={backdropRef}
          className={`workspace-modal-backdrop project-modal-backdrop ${closingModal ? "is-closing" : ""}`}
          onMouseDown={(e) => e.target === e.currentTarget && closeProjectModal()}
        >
          <form
            onSubmit={handleSave}
            role="dialog"
            aria-modal="true"
            aria-labelledby="project-modal-title"
            className="relative max-h-[90vh] w-[min(760px,calc(100%-28px))] overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <h2 id="project-modal-title" className="text-xl font-bold text-slate-900">
                {editingId ? i18nT("Edit project") : i18nT("New project")}
              </h2>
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
                {t("Project name *")}
                <input
                  required
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t("e.g. Spring marketing campaign")}
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
              </label>

              <label className="block text-xs font-semibold text-slate-700">
                {t("Description")}
                <textarea
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t("e.g. Goals, main parts of the work, key terms and who handles what.")}
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs leading-relaxed text-slate-900"
                />
              </label>

              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700">
                    {t("Members ({count})", { count: members.length })}
                    <span className="ml-2 font-normal text-slate-400">{t("New people get an invitation to accept.")}</span>
                  </span>
                  <button
                    type="button"
                    onClick={addMemberRow}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                  >
                    <Plus size={13} /> {t("Add")}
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
                        placeholder={t("Name *")}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 sm:col-span-3"
                      />
                      <input
                        type="email"
                        value={row.email}
                        readOnly={row.isAdmin}
                        onChange={(e) => updateMemberField(idx, "email", e.target.value)}
                        placeholder={t("Email")}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 read-only:bg-slate-100 read-only:text-slate-500 sm:col-span-4"
                      />
                      <input
                        value={row.aliases}
                        onChange={(e) => updateMemberField(idx, "aliases", e.target.value)}
                        placeholder={t("Nicknames")}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 sm:col-span-2"
                      />
                      <div className="flex items-center gap-1 sm:col-span-3">
                        <input
                          value={row.responsibility}
                          onChange={(e) => updateMemberField(idx, "responsibility", e.target.value)}
                          placeholder={t("Responsibility")}
                          title={t("What this person works on (helps the AI assign tasks)")}
                          className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900"
                        />
                        {row.isAdmin && <span className="admin-badge">{t("Admin")}</span>}
                        {row.pending && <span className="pending-badge">{t("Pending")}</span>}
                        {!row.isAdmin && members.length > 1 && (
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
        </div>,
        document.body
      )}
    </div>
  );
}
