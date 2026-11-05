import { useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import TopBar from "../components/shell/TopBar";
import Call from "../components/call/Call";
import { PanelToggleButton } from "../layouts/SplitLayout";
import { findMeeting, findProject } from "../mock/historyMock";
import { formatDateTime } from "../lib/format";

/** Trang cuộc họp online (/meeting/:meetingId): TopBar + Call (cuộc gọi | AI Panel). */
export default function MeetingPage() {
  const { meetingId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [panelOpen, setPanelOpen] = useState(false);

  // TODO: nối API thật — lấy thông tin cuộc họp theo mã
  const meeting = findMeeting(meetingId);
  const title = meeting?.title ?? location.state?.title ?? `Cuộc họp ${meetingId}`;
  const project = findProject(meeting?.projectId ?? location.state?.projectId);

  const meta = (
    <>
      <span className="tabular-nums">Mã: {meetingId}</span>
      {project && <span className="truncate">· {project.name}</span>}
      {meeting && <span>· {formatDateTime(meeting.startedAt)}</span>}
    </>
  );

  return (
    <div className="flex h-full flex-col">
      <TopBar
        variant="room"
        title={title}
        meta={meta}
        onBack={() => navigate("/history")}
        actions={<PanelToggleButton open={panelOpen} onClick={() => setPanelOpen(true)} />}
      />
      <div className="min-h-0 flex-1">
        <Call onEnd={() => navigate("/history")} panelOpen={panelOpen} onPanelOpenChange={setPanelOpen} />
      </div>
    </div>
  );
}
