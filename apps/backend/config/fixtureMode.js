export const FIXTURE_ACCOUNTS = [
  { emailId: "aaa@test.local", displayName: "AAA", password: "aaa" },
  { emailId: "bbb@test.local", displayName: "BBB", password: "bbb" },
  { emailId: "ccc@test.local", displayName: "CCC", password: "ccc" },
];

export const FIXTURE_MEETING_ID = "11111111-1111-4111-8111-111111111111";
export const FIXTURE_MEETING_PASSWORD = "123456";

export function fixtureModeEnabled() {
  const value = String(process.env.DEV_NO_MONGO || "").trim().toLowerCase();
  return value === "true" || value === "1";
}
