// The album reminder window by year and month (Avira, 2026-12-08, the owner approved): which couples are shown,
// which are ticked, the line under each name, and the text. Pure — AlbumReminderPreviewModal uses it;
// scripts/test-whatsapp-bot.mjs checks it. Who is a candidate at all is decided on the server
// (supabase/functions/_shared/albumReminder.ts): a past event, album not "נשלח", no album order, a phone.

// Mirrors ALBUM_REMINDER_TEMPLATE and pickAlbumReminderTemplate in supabase/functions/_shared/albumReminder.ts.
export const ALBUM_REMINDER_TEMPLATE =
  "היי {coupleNames} 😊\n" +
  "רצינו להזכיר שעוד לא בחרתם תמונות לאלבום שלכם 📸\n" +
  "כל ההסבר, איך בוחרים ומה קורה אחר כך, נמצא כאן:\n" +
  "{albumGuideLink}\n" +
  "יש שאלה? אנחנו כאן 💛\n" +
  "{studioName}";

export function pickAlbumReminderTemplate(stored) {
  const s = (stored ?? "").trim();
  return s && s.includes("{albumGuideLink}") ? s : ALBUM_REMINDER_TEMPLATE;
}

export const HEBREW_MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];

// A month since the event — before that the couple is shown, not ticked ("עוד לא עבר חודש").
export const REMINDER_MIN_DAYS = 30;

// One Edge Function call sends this many (about 2s each, and a call must answer within ~150s).
export const SEND_CHUNK = 25;

const yearOf = (p) => Number(String(p.eventDate || "").slice(0, 4)) || null;
const monthOf = (p) => Number(String(p.eventDate || "").slice(5, 7)) || null;

// The years that have couples, newest first.
export function reminderYears(previews) {
  return [...new Set(previews.map(yearOf).filter(Boolean))].sort((a, b) => b - a);
}

// month = null → the whole year.
export function inPeriod(p, year, month) {
  return yearOf(p) === year && (month == null || monthOf(p) === month);
}

// The chips: the whole year first, then each month that has couples, in calendar order.
export function monthChips(previews, year) {
  const inYear = previews.filter((p) => yearOf(p) === year);
  const chips = [{ month: null, label: "כל השנה", count: inYear.length }];
  for (let m = 1; m <= 12; m++) {
    const count = inYear.filter((p) => monthOf(p) === m).length;
    if (count) chips.push({ month: m, label: HEBREW_MONTHS[m - 1], count });
  }
  return chips;
}

// Ticked when the window opens: not reminded yet, and a month has passed.
export function isDefaultSelected(p) {
  return !p.album_reminder_sent && (Number(p.daysSinceEvent) || 0) >= REMINDER_MIN_DAYS;
}

// "16.6.2026" from "2026-06-16".
export function shortDate(ymd) {
  const [y, m, d] = String(ymd || "").slice(0, 10).split("-").map(Number);
  return y && m && d ? `${d}.${m}.${y}` : "";
}

// The line under the couple's name.
export function reminderStatus(p) {
  if (p.album_reminder_sent) {
    const at = p.album_reminder_sent_at ? new Date(p.album_reminder_sent_at) : null;
    const when = at && !isNaN(at.getTime())
      ? new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric" }).format(at)
      : "";
    return { kind: "sent", text: when ? `תזכורת נשלחה ב-${when}` : "תזכורת נשלחה" };
  }
  if ((Number(p.daysSinceEvent) || 0) < REMINDER_MIN_DAYS) return { kind: "recent", text: "עוד לא עבר חודש" };
  return { kind: "none", text: "לא נשלחה תזכורת" };
}

// Same as renderTemplate() in automation-engine: every {key} → its value.
export function renderReminder(template, vars = {}) {
  let out = String(template ?? "");
  for (const [key, value] of Object.entries(vars)) out = out.split(`{${key}}`).join(String(value ?? ""));
  return out;
}

export function chunks(ids, size = SEND_CHUNK) {
  const out = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

// Add up the engine's answers ({ sent, failed, skipped }) from every chunk.
export function addResults(total, r = {}) {
  return {
    sent: (total.sent || 0) + (Number(r.sent) || 0),
    failed: (total.failed || 0) + (Number(r.failed) || 0),
    skipped: (total.skipped || 0) + (Number(r.skipped) || 0),
  };
}
