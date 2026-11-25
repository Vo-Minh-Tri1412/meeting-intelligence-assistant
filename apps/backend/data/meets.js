import { meets } from "../config/mongoCollections.js";
import { validEmail, validString, validUUID } from "../utils/validatiton.js";
import hash from "../utils/encryption.js";
import { fixtureModeEnabled } from "../config/fixtureMode.js";

export const MAX_MEETING_PARTICIPANTS = 6;

export function multiTrackCaptureEnabled() {
  const setting = String(process.env.MULTITRACK_CAPTURE_ENABLED ?? "true").trim().toLowerCase();
  if (!["true", "false", "1", "0"].includes(setting)) throw Error("Invalid MULTITRACK_CAPTURE_ENABLED");
  return setting === "true" || setting === "1";
}

export function captureSettings(requestedCapacity) {
  if (!multiTrackCaptureEnabled()) throw Error("Multi-track capture unavailable: check MULTITRACK_CAPTURE_ENABLED");
  const limit = Number(process.env.MULTITRACK_MIC_CAPACITY || 5);
  const capacity = requestedCapacity ?? limit;
  if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(capacity) || capacity < 1 || capacity > limit) {
    throw Error("Invalid microphone capacity");
  }
  return {captureMode: "MULTITRACK", micCapacity: capacity, primaryStreaming:true};
}

export function normalizeMeetingEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function getMeetingParticipants(meet) {
  if (!meet) return [];
  const raw = Array.isArray(meet.participants)
    ? meet.participants
    : [meet.owner?.emailId, meet.user?.emailId];
  return Array.from(new Set(raw.map(normalizeMeetingEmail).filter(Boolean)));
}

export const storeMeetId = async (
  meetId,
  emailId,
  password,
  name = "",
  { projectId = null, initialParticipants = [], micCapacity, purpose = "", outputLanguage = "en", agenda = [], durationMinutes } = {},
) => {
  emailId = validEmail(emailId);
  meetId = validUUID(meetId);
  password = validString(password, "password", 6);
  password = fixtureModeEnabled() ? password : await hash.generateHash(password);

  const capture = captureSettings(micCapacity);
  const extraEmails = [];
  for (const candidate of Array.isArray(initialParticipants) ? initialParticipants : []) {
    try {
      const clean = validEmail(String(candidate));
      if (clean !== emailId && !extraEmails.includes(clean)) {
        extraEmails.push(clean);
      }
    } catch {
      /* ignore invalid optional member email */
    }
  }

  const participants = [emailId, ...extraEmails];
  const agendaItems = Array.isArray(agenda)
    ? [...new Set(agenda.filter((item) => typeof item === "string").map((item) => item.trim().slice(0, 180)).filter(Boolean))].slice(0, 12)
    : [];
  if (durationMinutes != null && (!Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 480)) {
    throw Error("Meeting duration must be between 5 and 480 minutes.");
  }

  const meetsCollection = await meets();
  const result = await meetsCollection.insertOne({
    meetId,
    name,
    projectId: projectId ? String(projectId).trim() : null,
    purpose: typeof purpose === "string" ? purpose.trim().slice(0, 1000) : "",
    agenda: agendaItems.map((title, index) => ({ id: `agenda-${index + 1}`, title })),
    durationMinutes: durationMinutes ?? null,
    outputLanguage: outputLanguage === "vi" ? "vi" : "en",
    ...capture,
    ...(process.env.DAILY_API_KEY?.trim() ? { mediaTransport: "daily" } : {}),
    createdAt: new Date().toISOString(),
    password,
    owner: {
      emailId,
      permision: "allow",
    },
    user: {
      emailId: extraEmails[0] || "",
      permision: "",
    },
    participants,
  });
  if (!result.acknowledged || !result.insertedId) throw "Could not create meet";
  return meetId;
};

export const getMeetingsForUser = async (emailId, accessibleProjectIds = []) => {
  const meetsCollection = await meets();
  const orClauses = [
    { "owner.emailId": emailId },
    { "user.emailId": emailId },
    { participants: emailId },
  ];
  if (Array.isArray(accessibleProjectIds) && accessibleProjectIds.length) {
    orClauses.push({ projectId: { $in: accessibleProjectIds } });
  }
  return meetsCollection
    .find(
      // deletedAt: null also matches rows without the field (never deleted).
      { $or: orClauses, deletedAt: null },
      { projection: { password: 0 } },
    )
    .sort({ _id: -1 })
    .limit(30)
    .toArray();
};

export const getStoredMeetId = async (meetId) => {
  meetId = validUUID(meetId);
  const meetsCollection = await meets();
  const meet = await meetsCollection.findOne({ meetId });
  if (meet == null || meet.deletedAt) {
    throw "MeetId Doesn't exist";
  }
  return meet;
};

export const updateStoredMeetInfo = async (meetId, emailId) => {
  meetId = validUUID(meetId);
  emailId = validEmail(emailId);
  emailId = normalizeMeetingEmail(emailId);

  const meetsCollection = await meets();
  const existing = await meetsCollection.findOne({ meetId });
  if (!existing) {
    throw "MeetId Doesn't exist";
  }

  // Migrate legacy 2-person document missing `participants` array if needed
  if (!Array.isArray(existing.participants)) {
    const initial = getMeetingParticipants(existing);
    await meetsCollection.updateOne(
      { meetId, participants: { $exists: false } },
      { $set: { participants: initial } },
    );
  }

  const capField = `participants.${MAX_MEETING_PARTICIPANTS - 1}`;
  const updateOps = {
    $addToSet: { participants: emailId },
  };
  if (!existing.user?.emailId && existing.owner?.emailId !== emailId) {
    updateOps.$set = { "user.emailId": emailId };
  }

  const result = await meetsCollection.findOneAndUpdate(
    {
      meetId,
      $or: [
        { captureMode: 'MULTITRACK' },
        { participants: emailId },
        { [capField]: { $exists: false } },
      ],
    },
    updateOps,
    { returnDocument: "after" },
  );

  const updated = result && ("value" in result ? result.value : result);
  if (!updated) {
    const error = new Error("Meeting is full");
    error.code = "MEETING_FULL";
    throw error;
  }
  return result;
};
