import { meets } from "../config/mongoCollections.js";
import { validEmail, validString, validUUID } from "../utils/validatiton.js";
import hash from "../utils/encryption.js";

export const MAX_MEETING_PARTICIPANTS = 6;

export function captureSettings(requestedCapacity) {
  const enabled = !["false", "0"].includes(String(process.env.MULTITRACK_PRIMARY_ENABLED ?? "true").toLowerCase());
  if (!enabled) return {captureMode: "LEGACY"};
  const captureEnabled = !["false", "0"].includes(String(process.env.MULTITRACK_CAPTURE_ENABLED ?? "true").toLowerCase());
  if (!captureEnabled) throw Error("Multi-track capture unavailable");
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
  { projectId = null, initialParticipants = [], micCapacity } = {},
) => {
  emailId = validEmail(emailId);
  meetId = validUUID(meetId);
  password = validString(password, "password", 6);
  password = await hash.generateHash(password);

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
    if (capture.captureMode === 'LEGACY' && 1 + extraEmails.length >= MAX_MEETING_PARTICIPANTS) break;
  }

  const participants = [emailId, ...extraEmails];

  const meetsCollection = await meets();
  const result = await meetsCollection.insertOne({
    meetId,
    name,
    projectId: projectId ? String(projectId).trim() : null,
    ...capture,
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
