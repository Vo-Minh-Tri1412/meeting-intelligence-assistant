import { users } from "../config/mongoCollections.js";
import { validEmail, validPassword } from "../utils/validatiton.js";
import hash from "../utils/encryption.js";

export function cleanDisplayName(raw) {
  if (raw === undefined || raw === null) return "";
  return String(raw).replace(/\s+/g, " ").trim().slice(0, 80);
}

export const getUser = async (email) => {
  email = validEmail(email);
  const usersCollection = await users();
  let user = await usersCollection.findOne({ emailId: email });
  if (user == null) {
    const notFoundError = new Error("User not found");
    notFoundError.code = "USER_NOT_FOUND";
    throw notFoundError;
  }
  user._id = user._id.toString();
  user.displayName = cleanDisplayName(user.displayName);
  return user;
};

export const addUser = async (email, password, displayName = "") => {
  email = validEmail(email);
  password = validPassword(password);
  password = await hash.generateHash(password);

  const usersCollection = await users();
  let user = await usersCollection.insertOne({
    emailId: email,
    displayName: cleanDisplayName(displayName),
    password: password,
    meetId: "",
  });

  if (!user.acknowledged || !user.insertedId) throw "Could not add user";
  return user.insertedId.toString();
};

export const updateUserProfile = async (email, { displayName } = {}) => {
  email = validEmail(email);
  const cleanName = cleanDisplayName(displayName);
  const usersCollection = await users();
  await usersCollection.updateOne(
    { emailId: email },
    { $set: { displayName: cleanName, updatedAt: new Date().toISOString() } },
  );
  return getUser(email);
};

export const getDisplayNamesByEmails = async (emails = [], usersCollectionFn = users) => {
  const unique = Array.from(
    new Set(
      (emails || [])
        .map((item) => (item ? String(item).trim().toLowerCase() : ""))
        .filter(Boolean),
    ),
  );
  if (!unique.length) return {};
  try {
    const col = await usersCollectionFn();
    const rows = await col
      .find({ emailId: { $in: unique } })
      .toArray();
    const map = {};
    for (const row of rows) {
      if (row?.emailId && cleanDisplayName(row.displayName)) {
        map[row.emailId.toLowerCase()] = cleanDisplayName(row.displayName);
      }
    }
    return map;
  } catch {
    return {};
  }
};
