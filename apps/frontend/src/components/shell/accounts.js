// Pure helpers for the account menu (tested with node --test).

/** Display name, or the part of the email before "@". */
export function accountLabel(account) {
  const name = String(account?.displayName || "").trim();
  if (name) return name;
  const email = String(account?.emailId || "");
  return email.includes("@") ? email.split("@")[0] : email || "Account";
}

/** Two-letter avatar text from the display name (or email). */
export function accountInitials(account) {
  const words = accountLabel(account).split(/[\s._-]+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[words.length - 1][0] : (words[0] || "?").slice(0, 2);
  return letters.toUpperCase();
}

/** Saved accounts other than the one currently signed in, in saved order. */
export const otherAccounts = (accounts = []) => accounts.filter((account) => !account.current);
