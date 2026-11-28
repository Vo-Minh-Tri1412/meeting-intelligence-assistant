const EXTENSION = /\.(pdf|docx|txt)\b/u;
const DOCUMENT = "(?:tai lieu|tep|tap tin|files?|documents?|pdf|docx)";
const LOOK_UP_VERB = [
  "theo", "dua (?:vao|tren)", "can cu vao", "trong", "tu", "doc", "xem",
  "tom tat", "tra cuu", "doi chieu voi", "according to", "based on", "from", "in", "read", "summarize",
].join("|");
const REFERENCE = new RegExp([
  `\\b(?:${LOOK_UP_VERB}) (?:giup (?:toi |minh )?)?(?:noi dung |cac |ban |the |this |that |uploaded )?${DOCUMENT}\\b`,
  `\\b${DOCUMENT} (?:nay|do|(?:da|vua) tai(?: len)?|du an|ghi|noi|de cap)\\b`,
  `\\buploaded ${DOCUMENT}\\b`,
].join("|"), "u");
const STOP_WORDS = new Set([
  "ai anh ban bao based biet cac can cho chua co cua cu da theo dua doc document documents docx",
  "do dong duoc file files ghi gi giup hay hinh in khong la len lieu may minh nao nay noi on pdf",
  "phan qua ra rang say tai tap tat tep the thi this that tin toi tom trong tu txt",
  "upload uploaded vao ve voi vua xem what which who with",
].join(" ").split(" "));

export function foldDocumentText(text) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");
}

const words = (text) => foldDocumentText(text).match(/[\p{L}\p{N}]+/gu) ?? [];
const phrase = (text) => words(text).join(" ");
const spokenExtension = (question) => foldDocumentText(question).replace(/\b(?:cham|dot) +(pdf|docx|txt)\b/gu, ".$1");

export function mentionsProjectDocument(question) {
  const normalized = phrase(question);
  return EXTENSION.test(spokenExtension(question)) || REFERENCE.test(normalized)
    || /\b(?:trong|theo|doc|xem|tom tat|danh gia|nhan xet|phan tich) (?:duoc |ban )?bao cao\b/u.test(normalized)
    || /\bbao cao (?:cua nhom|da (?:up|tai)|toi (?:de|tai|up))\b/u.test(normalized);
}

export function documentQuery(question, documents) {
  const folded = spokenExtension(question);
  const normalized = ` ${phrase(folded)} `;
  // With an extension, require the full filename. For spoken titles, prefer longer matches.
  const exact = documents.filter(({ name }) => normalized.includes(` ${phrase(name)} `));
  const candidates = documents.map((document) => ({
    ...document, stem: phrase(document.name.replace(/\.[^.]+$/u, "")),
  })).filter(({ stem }) => stem && normalized.includes(` ${stem} `));
  const named = exact.length || EXTENSION.test(folded) ? exact : candidates.filter(({ stem }) =>
    !candidates.some((other) => other.stem !== stem && ` ${other.stem} `.includes(` ${stem} `)));
  if (EXTENSION.test(folded) && !named.length) return null;

  const query = named.reduce((text, { name }) => {
    const stem = phrase(name.replace(/\.[^.]+$/u, ""));
    const full = phrase(name);
    return [full, stem].filter(Boolean).reduce((result, part) => result.replaceAll(` ${part} `, " "), text);
  }, normalized);
  const terms = [...new Set(words(query.replace(REFERENCE, " ")))].filter((word) => !STOP_WORDS.has(word)).slice(0, 20);
  const review = /\b(?:van de nao|han che|diem yeu|danh gia|nhan xet)\b/u.test(normalized)
    && /\bbao cao\b/u.test(normalized);
  return { review, documentIds: named.map(({ id }) => id), match: terms.map((word) => `"${word}"`).join(" OR ") };
}
