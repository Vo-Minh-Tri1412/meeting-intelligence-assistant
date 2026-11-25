import { createContext, useContext, useEffect, useMemo } from "react";
import { usePreferences } from "../preferences/PreferencesProvider";
import { makeT, setCurrentLanguage, translateServer } from "./translate.js";

export { t, tn, tServerNow } from "./translate.js";

/**
 * The UI is English-only for now: the language switch is hidden and saved choices are ignored.
 * Vietnamese (vi.js) stays in place but is not kept up to date; set true to bring it back.
 */
export const LANGUAGE_SWITCH_ENABLED = false;

const I18nContext = createContext({
  lang: "en", t: makeT("en"), tServer: (message) => message || "", setLanguage: () => {},
});

/** Language comes from the account preferences (cached in the browser for the sign-in page). */
export function I18nProvider({ children }) {
  const { prefs, update } = usePreferences();
  const lang = LANGUAGE_SWITCH_ENABLED ? prefs.language || "en" : "en";
  setCurrentLanguage(lang); // before children render, so plain helpers translate too
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  const value = useMemo(() => ({
    lang,
    t: makeT(lang),
    tServer: (message) => translateServer(lang, message),
    setLanguage: (language) => update({ language }),
  }), [lang, update]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** const t = useT(); t("Delete selected ({count})", { count }) */
export const useT = () => useContext(I18nContext).t;
export const useI18n = () => useContext(I18nContext);
