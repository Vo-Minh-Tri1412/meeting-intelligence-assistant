import { users } from "../config/mongoCollections.js";
import { closeConnection } from "../config/mongoConnection.js";
import hash from "../utils/encryption.js";
import { validEmail, validPassword } from "../utils/validatiton.js";

const [, , rawEmail, rawPassword] = process.argv;

try {
  if (!rawEmail || !rawPassword) {
    throw new Error(
      "Usage: npm run reset-password -- <email> <new-password>"
    );
  }

  const email = validEmail(rawEmail);
  const password = validPassword(rawPassword);
  const usersCollection = await users();
  const result = await usersCollection.updateOne(
    { emailId: email },
    { $set: { password: await hash.generateHash(password) } }
  );

  if (result.matchedCount === 0) {
    throw new Error(`No account found for ${email}`);
  }

  console.log(`Password reset successfully for ${email}.`);
} catch (error) {
  console.error(
    "Could not reset password:",
    error instanceof Error ? error.message : error
  );
  process.exitCode = 1;
} finally {
  await closeConnection();
}
