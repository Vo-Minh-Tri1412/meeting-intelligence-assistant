import { getMeetingParticipants, MAX_MEETING_PARTICIPANTS, normalizeMeetingEmail } from "../data/meets.js";

/** Dependency-injected join use case, with authorization before session mutation (up to 6 participants). */
export function createMeetingJoin({
  getMeeting,
  claimParticipant,
  comparePassword,
  validUUID,
  validPassword,
  maxParticipants = MAX_MEETING_PARTICIPANTS,
}) {
  return async (req, res) => {
    const email = req.session?.user?.emailId;
    if (!email) return res.status(403).json({ msg: "Please log in" });
    let meetingId, password;
    try {
      meetingId = validUUID(req.body.meetId);
      password = validPassword(req.body.password);
    } catch {
      return res.status(400).json({ msg: "Provide a valid meeting ID and six-character password" });
    }
    try {
      const meeting = await getMeeting(meetingId);
      const roster = getMeetingParticipants(meeting);
      const existingMember = roster.includes(normalizeMeetingEmail(email));
      if (!existingMember) {
        if (meeting.captureMode !== 'MULTITRACK' && roster.length >= maxParticipants) {
          return res.status(403).json({ msg: "Meeting is full" });
        }
        if (!await comparePassword(password, meeting.password)) {
          return res.status(403).json({ msg: "Incorrect meeting ID or password" });
        }
        await claimParticipant(meetingId, email);
      }
      req.session.user.meetId = meetingId;
      return res.status(200).json({ msg: "succeed" });
    } catch (error) {
      if (error?.code === "MEETING_FULL") return res.status(409).json({ msg: "Meeting is full" });
      return res.status(400).json({ msg: "Incorrect meeting ID or password" });
    }
  };
}
