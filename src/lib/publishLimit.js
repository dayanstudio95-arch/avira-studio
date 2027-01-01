// Whether a couple's photos may be published (2027-01-01): `publish_limit` on the event and its lead (0134),
// { level: "no" | "ask", note }; null = allowed.
export const PUBLISH_CHOICES = [
  { value: "ok", label: "מותר" },
  { value: "ask", label: "לשאול לפני" },
  { value: "no", label: "לא לפרסם" },
];
export const NOTE_MAX = 200;

const WORDS = { no: "לא לפרסם", ask: "לשאול לפני פרסום" };

/** What is stored, in order: a known level and a short note, or null. */
export function cleanLimit(raw) {
  if (!raw || typeof raw !== "object" || !WORDS[raw.level]) return null;
  const note = String(raw.note || "").trim().slice(0, NOTE_MAX);
  return note ? { level: raw.level, note } : { level: raw.level };
}

export const choiceOf = (limit) => cleanLimit(limit)?.level || "ok";
export const limitWords = (limit) => WORDS[cleanLimit(limit)?.level] || "";

/** The note stays when only the level changes; "מותר" clears both. */
export const withChoice = (limit, choice) => (choice === "ok" ? null : cleanLimit({ level: choice, note: limit?.note }));

/** What to say when a gallery of such a couple is starred (a star puts it on the photographer's page). */
export function starWarning(limit) {
  const level = cleanLimit(limit)?.level;
  if (level === "no") return "הזוג ביקש לא לפרסם. הגלריה לא תופיע בדף הצלם";
  if (level === "ask") return "הגלריה לא תופיע בדף הצלם לפני שהזוג מאשר";
  return "";
}
