// Tiny i18n: the English UI text is the key. Other languages map that text to a translation; anything
// missing falls back to English, so untranslated strings never break the UI.
import vi from "./vi.js";

const DICTIONARIES = { vi };

/** Replace {name} placeholders with values from vars. */
export function interpolate(text, vars) {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (match, name) => (vars[name] === undefined ? match : String(vars[name])));
}

/** Build t(text, vars) for a language code ("en" | "vi"). */
export function makeT(lang) {
  const dict = DICTIONARIES[lang]?.strings || {};
  return (text, vars) => interpolate(dict[text] ?? text, vars);
}

/**
 * Translate a message that came from the server (always English). Exact sentences first, then
 * patterns for messages that carry names or numbers.
 */
export function translateServer(lang, message) {
  if (!message || !DICTIONARIES[lang]) return message || "";
  const { strings = {}, serverPatterns = [] } = DICTIONARIES[lang];
  if (strings[message]) return strings[message];
  for (const [pattern, replacement] of serverPatterns) {
    if (pattern.test(message)) return message.replace(pattern, replacement);
  }
  return message;
}

export const SUPPORTED_LANGUAGES = ["en", ...Object.keys(DICTIONARIES)];

// Module-level language for plain helpers outside components (kept in sync by I18nProvider on render).
let currentLanguage = "en";
export function setCurrentLanguage(lang) { currentLanguage = DICTIONARIES[lang] ? lang : "en"; }
export const getCurrentLanguage = () => currentLanguage;
/** t() for non-component code; components should prefer useT() so they re-render on change. */
export const t = (text, vars) => makeT(currentLanguage)(text, vars);
export const tServerNow = (message) => translateServer(currentLanguage, message);

/** Plural-aware t: tn(3, "{count} member", "{count} members") → "3 members" (Vietnamese has one form). */
export const tn = (count, one, other, vars = {}) => t(count === 1 ? one : other, { count, ...vars });
