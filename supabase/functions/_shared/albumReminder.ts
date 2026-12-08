// The album reminder (Avira, 2026-12-08, the owner approved): which couples "didn't do an album", and the text they get.
// Pure — runAlbumReminder (automation-engine) uses it; src/lib/albumReminder.js mirrors the template for the window
// the owner sends from (AlbumReminderPreviewModal); scripts/test-whatsapp-bot.mjs checks both.

export const ALBUM_REMINDER_TEMPLATE =
  'היי {coupleNames} 😊\n' +
  'רצינו להזכיר שעוד לא בחרתם תמונות לאלבום שלכם 📸\n' +
  'כל ההסבר, איך בוחרים ומה קורה אחר כך, נמצא כאן:\n' +
  '{albumGuideLink}\n' +
  'יש שאלה? אנחנו כאן 💛\n' +
  '{studioName}';

// The saved text, unless it is the old one without the guide link ("האלבום שלכם מוכן", from before 2026-12-08) —
// then the new one. The window saves what the owner sent, so an edited text with the link comes back next time.
export function pickAlbumReminderTemplate(stored: string | null | undefined): string {
  const s = (stored ?? '').trim();
  return s && s.includes('{albumGuideLink}') ? s : ALBUM_REMINDER_TEMPLATE;
}

// "לא עשו אלבום": the event passed (before today, Israel time — israelToday() in staffSchedule.ts), its album isn't
// marked "נשלח", it has no album order at all (any status — a couple in the middle of ordering gets no reminder), and
// there's a phone to send to.
export function isAlbumReminderCandidate(
  event: { id: string; date?: string | null; album_status?: string | null; phone_number?: string | null },
  orderedEventIds: Set<string>,
  todayYmd: string,
): boolean {
  const day = (event.date ?? '').slice(0, 10);
  if (!day || day >= todayYmd) return false;
  if (event.album_status === 'sent') return false;
  if (orderedEventIds.has(event.id)) return false;
  if (!(event.phone_number ?? '').replace(/[^0-9]/g, '')) return false;
  return true;
}
