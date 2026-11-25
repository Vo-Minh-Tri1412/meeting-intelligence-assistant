import { t } from "../i18n/translate.js";

/** "Deleted “title”" for one named item, otherwise "Deleted 2 meetings" / "Deleted 3 projects" (translated). */
export function trashLabel(titles, noun) {
  if (titles.length === 1 && titles[0]) return t("Deleted “{title}”", { title: titles[0] });
  return t("Deleted {count} {noun}", { count: titles.length, noun: t(noun) });
}
