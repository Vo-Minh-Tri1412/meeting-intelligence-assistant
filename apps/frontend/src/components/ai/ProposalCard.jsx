import { useState } from "react";
import {
  CheckCircle, XCircle, Pencil, Calendar,
  User, Clock, AlertTriangle, Users, PlayCircle,
} from "lucide-react";
import { formatClock } from "../../lib/format";

/**
 * ProposalCard — thẻ đề xuất AI (task hoặc event).
 *
 * @param {{
 *   proposal: Object,
 *   onApprove: function,
 *   onReject: function,
 *   onEdit: function,
 *   onViewCalendar: function,
 *   onPlayEvidence?: function,  // trang phát: tua tới đoạn bằng chứng và phát
 * }} props
 */
export default function ProposalCard({
  proposal,
  onApprove,
  onReject,
  onEdit,
  onViewCalendar,
  onPlayEvidence,
}) {
  const canPlayEvidence = Boolean(onPlayEvidence) && proposal.evidenceMs != null;
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(proposal.title);
  const [editDeadline, setEditDeadline] = useState(proposal.deadline ?? "");

  const isTask = proposal.type === "task";
  const isEvent = proposal.type === "event";

  const handleEditSave = () => {
    setEditing(false);
    onEdit?.({ ...proposal, title: editTitle, deadline: editDeadline });
  };

  return (
    <div className="card card-compact bg-base-100 border border-base-300 shadow-sm mb-3">
      <div className="card-body gap-2">
        {/* Hàng đầu: badge loại + badge trạng thái */}
        <div className="flex items-center gap-2 flex-wrap">
          {isTask && (
            <span className="badge badge-info badge-outline text-xs">
              🔵 TASK
            </span>
          )}
          {isEvent && (
            <span className="badge badge-accent badge-outline text-xs">
              🟣 EVENT
            </span>
          )}

          {proposal.conflict ? (
            <span className="badge badge-error badge-sm gap-1">
              <AlertTriangle size={10} aria-hidden /> Xung đột lịch
            </span>
          ) : (
            <span className="badge badge-success badge-sm">✅ Sẵn sàng</span>
          )}
        </div>

        {/* Tiêu đề */}
        {editing ? (
          <input
            className="input input-sm input-bordered rounded-xl w-full text-sm"
            value={editTitle}
            onChange={(e) => setEditTitle(e.target.value)}
            aria-label="Sửa tiêu đề"
          />
        ) : (
          <p className="font-semibold text-sm text-base-content">
            📋 {proposal.title}
          </p>
        )}

        {/* Chi tiết Task */}
        {isTask && (
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-base-content/70">
            {proposal.assignee && (
              <span className="flex items-center gap-1">
                <User size={12} aria-hidden /> {proposal.assignee}
              </span>
            )}
            {editing ? (
              <label className="flex items-center gap-1">
                <Calendar size={12} aria-hidden />
                <input
                  className="input input-xs input-bordered rounded-lg"
                  value={editDeadline}
                  onChange={(e) => setEditDeadline(e.target.value)}
                  aria-label="Sửa deadline"
                />
              </label>
            ) : (
              proposal.deadline && (
                <span className="flex items-center gap-1">
                  <Calendar size={12} aria-hidden /> {proposal.deadline}
                </span>
              )
            )}
          </div>
        )}

        {/* Chi tiết Event */}
        {isEvent && (
          <div className="flex flex-col gap-1 text-xs text-base-content/70">
            {proposal.timeRange && (
              <span className="flex items-center gap-1">
                <Clock size={12} aria-hidden />
                {proposal.timeRange}, {proposal.dateLabel}
              </span>
            )}
            {proposal.attendees?.length > 0 && (
              <span className="flex items-center gap-1">
                <Users size={12} aria-hidden />
                {proposal.attendees.join(", ")}
              </span>
            )}
          </div>
        )}

        {/* Cảnh báo xung đột */}
        {proposal.conflict && (
          <div className="bg-red-50 border-l-2 border-red-400 text-red-700 text-xs rounded px-2 py-1">
            <AlertTriangle size={12} className="inline mr-1" aria-hidden />
            Trùng: &ldquo;{proposal.conflict.title}&rdquo;
            {proposal.conflict.time && ` · ${proposal.conflict.time}`}
          </div>
        )}

        {/* Evidence — ở trang phát bấm vào để tua tới đó */}
        {proposal.evidence && !canPlayEvidence && (
          <div className="bg-yellow-50 border-l-2 border-yellow-400 text-sm italic rounded px-2 py-1 text-base-content/70">
            💬 &ldquo;{proposal.evidence}&rdquo;
          </div>
        )}
        {proposal.evidence && canPlayEvidence && (
          <button
            type="button"
            onClick={() => onPlayEvidence(proposal)}
            aria-label={`Phát bằng chứng lúc ${formatClock(proposal.evidenceMs / 1000)}`}
            className="w-full bg-yellow-50 border-l-2 border-yellow-400 text-left text-sm italic rounded px-2 py-1 text-base-content/70 hover:bg-yellow-100 focus-visible:ring-2 focus-visible:ring-primary-300 outline-none"
          >
            💬 &ldquo;{proposal.evidence}&rdquo;
            <span className="ml-1 not-italic text-xs text-primary tabular-nums">
              · {formatClock(proposal.evidenceMs / 1000)}
            </span>
          </button>
        )}

        {/* Nút hành động */}
        <div className="flex flex-wrap gap-2 pt-1">
          {editing ? (
            <>
              <button
                onClick={handleEditSave}
                className="btn btn-success btn-xs text-white"
              >
                Lưu
              </button>
              <button
                onClick={() => setEditing(false)}
                className="btn btn-ghost btn-xs"
              >
                Huỷ
              </button>
            </>
          ) : (
            <>
              {canPlayEvidence && (
                <button
                  onClick={() => onPlayEvidence(proposal)}
                  className="btn btn-ghost btn-xs text-primary"
                >
                  <PlayCircle size={12} aria-hidden /> Nghe lại đoạn này
                </button>
              )}
              {isEvent && proposal.conflict && (
                <button
                  onClick={onViewCalendar}
                  className="btn btn-outline btn-primary btn-xs"
                  aria-label="Xem lịch để kiểm tra"
                >
                  <Calendar size={12} aria-hidden /> Xem lịch
                </button>
              )}
              <button
                onClick={() => onApprove?.(proposal)}
                className="btn btn-success btn-xs text-white"
                aria-label="Duyệt đề xuất"
              >
                <CheckCircle size={12} aria-hidden />
                {isEvent && proposal.conflict ? "Vẫn duyệt" : "Duyệt"}
              </button>
              <button
                onClick={() => setEditing(true)}
                className="btn btn-ghost btn-xs text-primary"
                aria-label="Sửa đề xuất"
              >
                <Pencil size={12} aria-hidden /> Sửa
              </button>
              <button
                onClick={() => onReject?.(proposal)}
                className="btn btn-error btn-outline btn-xs"
                aria-label="Bỏ đề xuất"
              >
                <XCircle size={12} aria-hidden /> Bỏ
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
