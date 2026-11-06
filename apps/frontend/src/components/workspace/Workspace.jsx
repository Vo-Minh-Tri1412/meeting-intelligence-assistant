import { useEffect, useMemo, useState } from "react";
import {
  FiActivity, FiCalendar, FiChevronRight, FiClock, FiFileText, FiGrid,
  FiList, FiPlus, FiRefreshCw, FiSearch, FiUploadCloud, FiUsers, FiX,
} from "react-icons/fi";
import { useNavigate } from "react-router-dom";
import { createMeetApiCall, joinMeetApiCall, workspaceApiCall } from "../../service/apiCalls";
import { useAuth } from "../conextAPI/authContext";
import "./Workspace.css";
import UploadModal from "../modals/UploadModal";

const formatDate = (value) => {
  if (!value) return "Unknown date";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown date" : date.toLocaleString();
};

const initials = (email = "") => email.slice(0, 2).toUpperCase();

function Workspace() {
  const { loggedIn, logoutHandle } = useAuth();
  const navigate = useNavigate();
  const [activeView, setActiveView] = useState("Meetings");
  const [workspace, setWorkspace] = useState(null);
  const [query, setQuery] = useState("");
  const [showNewMeeting, setShowNewMeeting] = useState(false);
  const [showJoinMeeting, setShowJoinMeeting] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [meetingName, setMeetingName] = useState("");
  const [password, setPassword] = useState("");
  const [meetingId, setMeetingId] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [isList, setIsList] = useState(false);

  const loadWorkspace = async () => {
    setLoading(true);
    setError("");
    try {
      const response = await workspaceApiCall();
      setWorkspace(response.data);
    } catch (requestError) {
      if (requestError.response?.status === 403) {
        logoutHandle();
        navigate("/login", { replace: true });
      } else {
        setError(requestError.response?.data?.msg || "Unable to load workspace data.");
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!loggedIn) {
      navigate("/login");
      return;
    }
    loadWorkspace();
  }, [loggedIn]);

  const meetings = workspace?.meetings || [];
  const history = workspace?.callHistory || [];
  const filteredMeetings = useMemo(() => meetings.filter((meeting) =>
    `${meeting.name || ""} ${meeting.meetId || ""} ${meeting.owner?.emailId || ""}`
      .toLowerCase().includes(query.toLowerCase())
  ), [meetings, query]);

  const createMeeting = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await createMeetApiCall({ name: meetingName.trim(), password });
      setMeetingName("");
      setPassword("");
      setShowNewMeeting(false);
      setToast("Meeting created successfully.");
      await loadWorkspace();
      window.setTimeout(() => setToast(""), 2600);
    } catch (requestError) {
      setError(requestError.response?.data?.msg || "Unable to create meeting.");
    } finally {
      setSaving(false);
    }
  };

  const joinMeeting = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await joinMeetApiCall({ meetId: meetingId.trim(), password });
      setMeetingId("");
      setPassword("");
      setShowJoinMeeting(false);
      await loadWorkspace();
      navigate(`/meet/${meetingId.trim()}`);
    } catch (requestError) {
      setError(requestError.response?.data?.msg || "Unable to join meeting.");
    } finally {
      setSaving(false);
    }
  };

  const meetingMembers = workspace?.currentMeeting
    ? [workspace.currentMeeting.owner?.emailId, workspace.currentMeeting.user?.emailId].filter(Boolean)
    : [];

  return (
    <div className="workspace-shell">
      <aside className="workspace-sidebar">
        <div className="workspace-brand"><div className="brand-mark"><FiActivity /></div><div><strong>Connect</strong><span>Meeting workspace</span></div></div>
        <div className="workspace-project"><span className="eyebrow">SIGNED IN AS</span><div className="project-picker">{workspace?.user?.emailId || "Loading account"}</div></div>
        <nav className="workspace-nav" aria-label="Workspace views">
          <button onClick={() => setShowUpload(true)}><FiUploadCloud /><span>Upload video / audio</span></button>
          <button onClick={() => navigate('/history?tab=uploads')}><FiList /><span>Uploaded media</span></button>
          {[["Meetings", FiFileText], ["Call history", FiClock], ["Members", FiUsers]].map(([label, Icon]) => (
            <button className={activeView === label ? "active" : ""} key={label} onClick={() => setActiveView(label)}><Icon /><span>{label}</span></button>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div className="team-label"><FiUsers /> Current meeting members</div>
          {meetingMembers.length ? meetingMembers.map((email) => <div className="mini-person" key={email}><span className="avatar avatar-violet">{initials(email)}</span><span>{email}</span><i /></div>) : <p className="sidebar-empty">No active meeting</p>}
          <button className="invite-button" onClick={() => setShowNewMeeting(true)}><FiPlus /> New meeting</button>
          <button className="invite-button" onClick={() => setShowJoinMeeting(true)}><FiChevronRight /> Join meeting</button>
        </div>
      </aside>

      <UploadModal open={showUpload} onClose={() => setShowUpload(false)} />
      <main className="workspace-main">
        <header className="workspace-header"><div><p className="breadcrumb">Account <FiChevronRight /> Workspace</p><h1>{activeView}</h1><p className="header-subtitle">Live data from your meetings and call history.</p></div>
          <div className="header-actions"><button className="icon-button" aria-label="Refresh workspace" onClick={loadWorkspace}><FiRefreshCw /></button><button className="new-meeting-button" onClick={() => setShowJoinMeeting(true)}><FiChevronRight /> Join meeting</button><button className="new-meeting-button" onClick={() => setShowNewMeeting(true)}><FiPlus /> New meeting</button><span className="avatar avatar-indigo">{initials(workspace?.user?.emailId)}</span></div>
        </header>

        {error && <div className="workspace-error" role="alert">{error}</div>}
        {loading ? <section className="empty-state-panel"><div className="empty-icon"><FiRefreshCw /></div><h2>Loading workspace</h2><p>Fetching your meetings and call history from the server.</p></section> :
          activeView === "Meetings" ? <><section className="status-strip"><div className="status-intro"><span className={`live-pulse ${workspace?.currentMeeting ? "" : "offline"}`} /><div><strong>{workspace?.currentMeeting?.name || "No active meeting"}</strong><span>{workspace?.currentMeeting ? "Meeting available" : "Create or join a meeting to begin"}</span></div></div><div className="status-metric"><span>MEETINGS</span><strong>{meetings.length}</strong></div><div className="status-metric"><span>CALL RECORDS</span><strong>{history.length}</strong></div><button className="open-meeting" onClick={loadWorkspace}><FiRefreshCw /> Refresh</button></section>
            <div className="content-toolbar"><div><h2>Your meetings</h2><span className="section-count">{filteredMeetings.length} records</span></div><div className="toolbar-controls"><label className="search-field"><FiSearch /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search meetings" /></label><button className={`view-toggle ${!isList ? "selected" : ""}`} onClick={() => setIsList(false)}><FiGrid /></button><button className={`view-toggle ${isList ? "selected" : ""}`} onClick={() => setIsList(true)}><FiList /></button></div></div>
            <div className={`proposal-grid ${isList ? "list-view" : ""}`}>{filteredMeetings.map((meeting) => <article className="proposal-card" key={meeting.meetId}><div className="proposal-topline"><span className="type-pill purple">{meeting.name || "Meeting"}</span><span className="proposal-id">{meeting.meetId}</span></div><h3>{meeting.owner?.emailId === workspace?.user?.emailId ? "Owned meeting" : "Joined meeting"}</h3><p className="proposal-detail">Created by {meeting.owner?.emailId || "unknown user"}.</p><div className="evidence"><FiCalendar /><div><q>Meeting record stored by the server.</q><small>{formatDate(meeting.createdAt || meeting._id?.toString())}</small></div></div><div className="proposal-meta"><span><span className="avatar avatar-violet">{initials(meeting.owner?.emailId)}</span>{meeting.owner?.emailId || "Unknown owner"}</span><span><FiUsers />{meeting.user?.emailId ? "2 participants" : "1 participant"}</span></div><div className="card-actions"><button className="approve-button" onClick={() => navigate(`/meet/${meeting.meetId}`)}>Join video meeting</button><button className="approve-button" onClick={() => navigator.clipboard?.writeText(meeting.meetId)}>Copy meeting ID</button></div></article>)}</div>
            {!filteredMeetings.length && <section className="empty-state-panel"><div className="empty-icon"><FiFileText /></div><h2>No meetings found</h2><p>Create or join a meeting to start video.</p><button className="new-meeting-button" onClick={() => setShowNewMeeting(true)}><FiPlus /> Create meeting</button></section>}
          </> : activeView === "Call history" ? <section className="transcript-preview"><div className="transcript-heading"><div><span className="eyebrow">SERVER CALL HISTORY</span><h2>Recent calls</h2></div><button onClick={loadWorkspace}><FiRefreshCw /> Refresh</button></div>{history.length ? history.map((call, index) => <div className="transcript-line" key={`${call.Timestamp}-${index}`}><span>{formatDate(call.Timestamp)}</span><strong>{call.calleeEmailId}</strong><p>{call.Accpeted ? "Call accepted" : "Call rejected"}</p><span className="confidence">{call.Accpeted ? "Accepted" : "Rejected"}</span></div>) : <p className="sidebar-empty">No call history has been recorded.</p>}</section> : <section className="empty-state-panel"><div className="empty-icon"><FiUsers /></div><h2>Members from the active meeting</h2>{meetingMembers.length ? meetingMembers.map((email) => <p key={email}>{email}</p>) : <p>No active meeting members.</p>}</section>}
      </main>

      {showNewMeeting && <div className="workspace-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setShowNewMeeting(false)}><form className="meeting-modal" onSubmit={createMeeting}><button type="button" className="modal-close" onClick={() => setShowNewMeeting(false)}><FiX /></button><div className="modal-icon"><FiUploadCloud /></div><h2>Create a meeting</h2><p>This creates a real meeting record through the existing backend.</p><label>Meeting name<input required autoFocus value={meetingName} onChange={(event) => setMeetingName(event.target.value)} placeholder="Optional meeting name" /></label>      <label>Meeting password<input required minLength="6" maxLength="6" type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Exactly 6 characters" /></label><div className="modal-actions"><button type="button" className="cancel-button" onClick={() => setShowNewMeeting(false)}>Cancel</button><button className="approve-button" disabled={saving} type="submit">{saving ? "Creating..." : "Create meeting"} <FiChevronRight /></button></div></form></div>}
      {showJoinMeeting && <div className="workspace-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setShowJoinMeeting(false)}><form className="meeting-modal" onSubmit={joinMeeting}><button type="button" className="modal-close" onClick={() => setShowJoinMeeting(false)}><FiX /></button><div className="modal-icon"><FiChevronRight /></div><h2>Join a meeting</h2><p>Enter the meeting ID and password shared by the host.</p><label>Meeting ID<input required autoFocus value={meetingId} onChange={(event) => setMeetingId(event.target.value)} placeholder="Meeting ID" /></label><label>Meeting password<input required minLength="6" maxLength="6" type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Exactly 6 characters" /></label><div className="modal-actions"><button type="button" className="cancel-button" onClick={() => setShowJoinMeeting(false)}>Cancel</button><button className="approve-button" disabled={saving} type="submit">{saving ? "Joining..." : "Join meeting"} <FiChevronRight /></button></div></form></div>}
      {toast && <div className="workspace-toast">{toast}</div>}
    </div>
  );
}

export default Workspace;
