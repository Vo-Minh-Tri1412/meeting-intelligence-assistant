import { createMeetingJoin } from "./meetingJoin.js";
import { v4 as uuidV4 } from "uuid";
import { storeMeetId, getStoredMeetId, updateStoredMeetInfo, getMeetingsForUser, getMeetingParticipants } from "../data/meets.js";
import { getUser } from "../data/users.js";
import { listAccessibleProjects, buildMemberDirectory, canAccessProject } from "../data/projects.js";
import { validString, validUUID } from "../utils/validatiton.js";
import hash from "../utils/encryption.js";
import { projects } from "../config/mongoCollections.js";
import { getPreferences } from "../data/preferences.js";
import { safeNotify } from "../notifications/service.js";

export const MAX_MEETING_PURPOSE = 1000;
export const cleanMeetingPurpose = (value) =>
    typeof value === "string" ? value.trim().slice(0, MAX_MEETING_PURPOSE) : "";

export const createMeet = async(req, res)=>{

    //  check if the user is logged in;
    if(!req.session.user ||  !req.session.user.emailId){
        return res.status(403).json({msg: "Please log in"});
    };

    
    //validating input
    let {password, name, projectId, inviteProjectMembers = true} = req.body;
    try {
        password = validString(password, "password", 6);
    } catch (error) {
        return res.status(400).json({msg:error});
    }

    const emailId = req.session.user.emailId;
    let resolvedProjectId = null;
    let initialParticipants = [];
    if (projectId && typeof projectId === "string" && projectId.trim()) {
        const accessible = await listAccessibleProjects(emailId).catch(() => []);
        const matched = accessible.find((proj) => proj.id === projectId.trim());
        if (matched) {
            resolvedProjectId = matched.id;
            if (inviteProjectMembers !== false) {
                initialParticipants = (matched.members || [])
                    .map((m) => m.email)
                    .filter(Boolean);
            }
        }
    }

    //creating meetId
    const meetId = uuidV4();

    //adding it to the database; 
    try {
        const prefs = await getPreferences(emailId);
        await storeMeetId(
            meetId,
            emailId,
            password,
            typeof name === "string" ? name.trim() : "",
            {
                projectId: resolvedProjectId,
                initialParticipants,
                micCapacity: req.body.micCapacity,
                purpose: cleanMeetingPurpose(req.body.purpose),
                agenda: req.body.agenda,
                durationMinutes: req.body.durationMinutes,
                outputLanguage: prefs.language,
            },
        );
    } catch (error) {
       return res.status(400).json({msg: error?.message||String(error)});
    }

    safeNotify(req.app?.locals?.notifier, initialParticipants, {
        type: "meeting_invite",
        title: (typeof name === "string" && name.trim()) || "Meeting",
        actorEmail: emailId,
        actorName: req.session.user.displayName || "",
        projectId: resolvedProjectId,
        link: `/meet/${meetId}`,
    });

    req.session.user.meetId = meetId;
   return res.status(200).json({meetId: meetId, projectId: resolvedProjectId}); //send the meet id;
} 

/** Mark meetings whose host already pressed End (`isEnded(meetId)` is true) for the meeting list. */
export function withEndedFlag(meetings, isEnded = () => false) {
    return meetings.map((meeting) => ({ ...meeting, ended: Boolean(isEnded(meeting.meetId)) }));
}

export const getWorkspace = async (req, res) => {
    if (!req.session.user || !req.session.user.emailId) {
        return res.status(403).json({msg: "Please log in"});
    }

    try {
        const emailId = req.session.user.emailId;
        const user = await getUser(emailId);
        const projects = await listAccessibleProjects(emailId).catch(() => []);
        const projectIds = projects.map((p) => p.id);
        const meetings = withEndedFlag(await getMeetingsForUser(emailId, projectIds), req.app?.locals?.meetingEnded);
        const currentMeetingId = user.meetId || req.session.user.meetId || "";
        const meetingEmails = meetings.flatMap((m) => getMeetingParticipants(m));
        const memberDirectory = await buildMemberDirectory([emailId, ...meetingEmails], projects).catch(() => ({}));

        return res.status(200).json({
            user: {
                emailId,
                displayName: user.displayName || "",
            },
            projects,
            memberDirectory,
            currentMeeting: meetings.find((meeting) => meeting.meetId === currentMeetingId) || null,
            meetings,
        });
    } catch (error) {
        console.error(error);
        return res.status(500).json({msg: "Could not load workspace"});
    }
};

async function claimProjectParticipant(meeting, email) {
    if (!meeting?.projectId) return false;
    const col = await projects();
    const project = await col.findOne({ id: meeting.projectId });
    if (!project || !canAccessProject(project, email)) return false;
    await updateStoredMeetInfo(meeting.meetId, email);
    return true;
}

export const joinMeet = createMeetingJoin({
    getMeeting: getStoredMeetId,
    claimParticipant: updateStoredMeetInfo,
    comparePassword: hash.compareHash,
    validUUID,
    validPassword: (value) => validString(value, "password", 6),
    claimProjectParticipant,
});
