import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vi from "../src/i18n/vi.js";
import { interpolate, makeT, setCurrentLanguage, t, translateServer } from "../src/i18n/translate.js";
import { accountInitials, accountLabel, otherAccounts } from "../src/components/shell/accounts.js";
import { DEFAULT_PREFS, mergePrefs, normalizePrefs, prefsForNewAccount } from "../src/preferences/prefsModel.js";

const SRC = new URL("../src/", import.meta.url);
function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "i18n" ? [] : sourceFiles(full);
    return /\.(jsx?|mjs)$/.test(entry.name) ? [full] : [];
  });
}

test("every t(\"…\") key used in the web app has a Vietnamese translation", () => {
  const missing = new Set();
  for (const file of sourceFiles(fileURLToPath(SRC))) {
    const src = fs.readFileSync(file, "utf8");
    for (const match of src.matchAll(/\b(?:t|i18nT)\("((?:[^"\\]|\\.)*)"/g)) {
      const key = JSON.parse(`"${match[1]}"`);
      if (!(key in vi.strings)) missing.add(`${path.basename(file)}: ${key}`);
    }
  }
  assert.deepEqual([...missing], []);
  // Labels translated through variables (sidebar views, plural forms) are listed here explicitly.
  for (const key of ["Projects", "Tasks & deadlines", "Schedule", "Transcript lab", "Uploaded media", "Meetings",
    "{count} members", "{count} scheduled events", "media", "meetings", "tasks", "projects"]) {
    assert.ok(key in vi.strings, key);
  }
});

test("English is the default; Vietnamese translates and interpolates; missing keys fall back", () => {
  assert.equal(DEFAULT_PREFS.language, "en");
  assert.equal(normalizePrefs({ language: "fr" }).language, "en");
  assert.equal(normalizePrefs({ language: "vi" }).language, "vi");
  assert.equal(makeT("en")("Delete selected ({count})", { count: 2 }), "Delete selected (2)");
  assert.equal(makeT("vi")("Delete selected ({count})", { count: 2 }), "Xóa đã chọn (2)");
  assert.equal(makeT("vi")("A string nobody translated"), "A string nobody translated");
  assert.equal(interpolate("{a} and {missing}", { a: 1 }), "1 and {missing}");
});

test("server messages translate exactly or by pattern, and stay English in English", () => {
  assert.equal(translateServer("vi", "Task not found."), "Không tìm thấy task.");
  assert.equal(translateServer("vi", "Meeting “Weekly” is in progress; end it before deleting."),
    "Cuộc họp “Weekly” đang diễn ra; hãy kết thúc trước khi xóa.");
  assert.equal(translateServer("en", "Task not found."), "Task not found.");
  assert.equal(translateServer("vi", "Some brand new server error"), "Some brand new server error");
  assert.equal(translateServer("vi", undefined), "");
});

test("module-level t follows the current language", () => {
  setCurrentLanguage("vi");
  assert.equal(t("Sign out"), "Đăng xuất");
  setCurrentLanguage("xx");
  assert.equal(t("Sign out"), "Sign out");
  setCurrentLanguage("en");
});

test("account menu helpers", () => {
  assert.equal(accountLabel({ emailId: "yoshino@x.test", displayName: "Yoshino" }), "Yoshino");
  assert.equal(accountLabel({ emailId: "tophucthanhzz@gmail.com" }), "tophucthanhzz");
  assert.equal(accountInitials({ displayName: "Minh Tri" }), "MT");
  assert.equal(accountInitials({ emailId: "yoshino@x.test" }), "YO");
  assert.deepEqual(otherAccounts([{ emailId: "a", current: true }, { emailId: "b", current: false }]).map((a) => a.emailId), ["b"]);
});

test("a brand-new account starts in English even if this browser last used Vietnamese", () => {
  const browser = mergePrefs(DEFAULT_PREFS, { language: "vi", web: { mode: "dark", accent: "teal" } });
  const fresh = prefsForNewAccount(browser);
  assert.equal(fresh.language, "en");
  assert.equal(fresh.web.mode, "dark", "the browser's look is kept");
  assert.equal(fresh.web.accent, "teal");
});
