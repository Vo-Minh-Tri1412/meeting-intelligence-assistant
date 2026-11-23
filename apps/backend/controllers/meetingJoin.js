import { getMeetingParticipants, MAX_MEETING_PARTICIPANTS, normalizeMeetingEmail } from "../data/meets.js";
import { fixtureModeEnabled } from "../config/fixtureMode.js";

/** Dependency-injected join use case, with authorization before session mutation (up to 6 participants). */
export function createMeetingJoin({
  getMeeting,
  claimParticipant,
  comparePassword,
  validUUID,
  validPassword,
  maxParticipants = MAX_MEETING_PARTICIPANTS,
  claimProjectParticipant = null,
}) {
  return async (req, res) => {
    const email = req.session?.user?.emailId;
    if (!email) return res.status(403).json({ msg: "Please log in" });
    let meetingId;
    try {
      meetingId = validUUID(req.body.meetId);
    } catch {
      return res.status(400).json({ msg: "Provide a valid meeting ID" });
    }
    try {
      const meeting = await getMeeting(meetingId);
      let roster = getMeetingParticipants(meeting);
      const normalizedEmail = normalizeMeetingEmail(email);
      let existingMember = roster.includes(normalizedEmail);

      if (!existingMember) {
        const connectedCount = req.io?.sockets?.adapter?.rooms?.get(`meeting:${meetingId}`)?.size || 0;
        if (meeting.captureMode !== 'MULTITRACK') {
          if (roster.length >= maxParticipants || connectedCount >= maxParticipants) {
            return res.status(403).json({ msg: "Meeting is full" });
          }
        }

        if (meeting.projectId && claimProjectParticipant) {
          const claimed = await claimProjectParticipant(meeting, email).catch(() => false);
          if (claimed) {
            roster = Array.from(new Set([...roster, normalizedEmail]));
            existingMember = true;
          }
        }
      }

      if (!existingMember) {
        let password;
        try {
          password = validPassword(req.body.password);
        } catch {
          return res.status(400).json({ msg: "Provide a valid six-character password", code: "PASSWORD_REQUIRED" });
        }
        if (meeting.captureMode !== 'MULTITRACK' && roster.length >= maxParticipants) {
          return res.status(403).json({ msg: "Meeting is full" });
        }
        const passwordMatches = fixtureModeEnabled()
          ? password === meeting.password
          : await comparePassword(password, meeting.password);
        if (!passwordMatches) {
          return res.status(403).json({ msg: "Incorrect meeting ID or password" });
        }
        await claimParticipant(meetingId, email);
      }
      req.session.user.meetId = meetingId;
      return res.status(200).json({ msg: "succeed" });
    } catch (error) {
      if (error?.code === "MEETING_FULL") return res.status(409).json({ msg: "Meeting is full" });
      if (error === "MeetId Doesn't exist" || error?.message === "MeetId Doesn't exist") {
        return res.status(404).json({ msg: "Meeting not found" });
      }
      return res.status(400).json({ msg: "Incorrect meeting ID or password" });
    }
  };
}
