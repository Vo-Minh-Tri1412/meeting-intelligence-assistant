// Locale for dates/numbers that follows the UI language.
import { getCurrentLanguage } from "./translate.js";

const LOCALES = { en: "en-US", vi: "vi-VN" };

/** "en-US" or "vi-VN" for toLocaleString / Intl APIs. */
export const uiLocale = () => LOCALES[getCurrentLanguage()] || "en-US";
