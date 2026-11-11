// Shared token store for saved accounts (MongoDB collection `account_tokens`).
import { accountTokens as accountTokensCollection } from "../config/mongoCollections.js";
import { createAccountTokens } from "./savedAccounts.js";

export const accountTokens = createAccountTokens({ collection: accountTokensCollection });
