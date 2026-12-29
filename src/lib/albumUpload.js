// A sketch uploaded by hand (album order page, 2026-12-29): one page over the storage's size limit stopped with an English
// error, and the couple was shown the version without that page.

// The storage's limit for one file: Supabase → Storage → Settings → Global file size limit. Keep the two the same.
export const MAX_SPREAD_MB = 100;
const MB = 1024 * 1024;

const inMb = (bytes) => `${(bytes / MB).toFixed(1).replace(/\.0$/, "")}MB`;

// Known before the upload, so nobody waits for a file that can't go in.
export function checkSpreadFile(file) {
  if (file.size > MAX_SPREAD_MB * MB) throw new Error(`הקובץ שוקל ${inMb(file.size)}, והמקסימום הוא ${MAX_SPREAD_MB}MB. ייצאו אותו באיכות קצת נמוכה יותר והעלו שוב`);
}

export const isTooBig = (e) => Number(e?.statusCode ?? e?.status) === 413 || /maximum allowed size|payload too large|entity too large/i.test(String(e?.message || ""));

// What went wrong with one file, in Hebrew.
export function uploadErrorText(e, file) {
  if (isTooBig(e)) return `הקובץ שוקל ${inMb(file.size)}, יותר ממה שהאחסון מקבל כרגע. ייצאו אותו באיכות קצת נמוכה יותר והעלו שוב`;
  if (/failed to fetch|networkerror|load failed/i.test(String(e?.message || ""))) return "החיבור לאינטרנט נקטע";
  return e?.message || "שגיאה לא ידועה";
}

// The page numbers a version lacks. `expected` (album_versions.expected_spreads) is null on older versions: there only a
// hole in the middle can be seen, not a missing last page.
export function missingPages(spreads, expected) {
  const have = new Set(spreads.map((s) => s.sequenceNumber));
  const last = Math.max(expected || 0, ...have);
  return Array.from({ length: last }, (_, i) => i + 1).filter((n) => !have.has(n));
}

// "עמוד 16" / "עמודים 3, 7 ו-16"
export function pagesText(numbers) {
  if (numbers.length === 1) return `עמוד ${numbers[0]}`;
  return `עמודים ${numbers.slice(0, -1).join(", ")} ו-${numbers.at(-1)}`;
}
