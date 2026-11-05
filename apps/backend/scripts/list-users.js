import { users } from "../config/mongoCollections.js";
import { closeConnection } from "../config/mongoConnection.js";

try {
  const userCollection = await users();
  const accounts = await userCollection
    .find({}, { projection: { emailId: 1 } })
    .sort({ emailId: 1 })
    .toArray();

  if (accounts.length === 0) {
    console.log("No user accounts found.");
  } else {
    console.table(
      accounts.map(({ _id, emailId }) => ({
        id: _id.toString(),
        email: emailId,
      }))
    );
  }
} catch (error) {
  console.error("Could not list user accounts:", error);
  process.exitCode = 1;
} finally {
  await closeConnection();
}
