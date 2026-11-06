import { users } from "../config/mongoCollections.js";
import { validEmail, validPassword } from "../utils/validatiton.js";
import hash from "../utils/encryption.js";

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
  return user;
};

export const addUser = async (email, password) => {
  email = validEmail(email);
  password = validPassword(password);
  password = await hash.generateHash(password);

  const usersCollection = await users();
  let user = await usersCollection.insertOne({
    emailId: email,
    password: password,
    meetId: "",
  });

  if (!user.acknowledged || !user.insertedId) throw "Could not add user";
  return user.insertedId.toString();
};
