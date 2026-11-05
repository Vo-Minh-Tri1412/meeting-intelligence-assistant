import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Video } from "lucide-react";
import ModalFrame from "../common/ModalFrame";
import { projectsMock } from "../../mock/historyMock";

/**
 * NewMeetingModal — "Tạo cuộc họp mới": tên (bắt buộc), dự án, thành viên (tuỳ chọn).
 * TODO: nối API thật — tạo bản ghi meeting trên server
 *
 * @param {{ open: boolean, onClose: () => void }} props
 */
export default function NewMeetingModal({ open, onClose }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  const [projectId, setProjectId] = useState(projectsMock[0].id);
  const [members, setMembers] = useState("");
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (open) {
      setTitle("");
      setProjectId(projectsMock[0].id);
      setMembers("");
      setTouched(false);
    }
  }, [open]);

  const titleError = touched && !title.trim() ? "Vui lòng nhập tên cuộc họp." : "";

  const handleSubmit = (e) => {
    e.preventDefault();
    setTouched(true);
    if (!title.trim()) return;
    const id = `mtg-${Date.now().toString(36)}`;
    onClose();
    navigate(`/meeting/${id}`, {
      state: {
        title: title.trim(),
        projectId,
        members: members.split(",").map((m) => m.trim()).filter(Boolean),
      },
    });
  };

  return (
    <ModalFrame open={open} onClose={onClose} title="Tạo cuộc họp mới" titleId="new-meeting-title">
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        <label className="form-control w-full">
          <span className="label-text mb-1 font-medium">
            Tên cuộc họp <span className="text-error">*</span>
          </span>
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => setTouched(true)}
            placeholder="Ví dụ: Họp nhóm tuần 10"
            aria-invalid={Boolean(titleError)}
            aria-describedby={titleError ? "new-meeting-title-error" : undefined}
            className={`input input-bordered w-full rounded-xl ${titleError ? "input-error" : ""}`}
          />
          {titleError && (
            <span id="new-meeting-title-error" className="mt-1 text-xs text-error">
              {titleError}
            </span>
          )}
        </label>

        <label className="form-control w-full">
          <span className="label-text mb-1 font-medium">Dự án</span>
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="select select-bordered w-full rounded-xl">
            {projectsMock.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>

        <label className="form-control w-full">
          <span className="label-text mb-1 font-medium">
            Thành viên <span className="font-normal text-base-content/50">(tuỳ chọn)</span>
          </span>
          <input
            value={members}
            onChange={(e) => setMembers(e.target.value)}
            placeholder="Email, cách nhau bằng dấu phẩy"
            className="input input-bordered w-full rounded-xl"
          />
        </label>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="btn btn-ghost rounded-full">
            Huỷ
          </button>
          <button type="submit" className="btn btn-primary rounded-full hover:bg-primary-400">
            <Video size={18} strokeWidth={1.75} aria-hidden /> Bắt đầu họp
          </button>
        </div>
      </form>
    </ModalFrame>
  );
}
