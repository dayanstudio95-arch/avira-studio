// The event's folder name in the studio's Google Drive, on the server (Avira, 2026-12-24, the photographers' upload page):
// the same name the gallery page gives it (src/lib/driveUploadPlan.js galleryFolderName, over the gallery's own
// "ויקה & איליה"), so both put one event's photos in one folder. withAmpersand is a copy of gallery-worker/shared/names.ts
// (an Edge Function can't import from there); scripts/test-whatsapp-bot.mjs checks that the two agree.

/**
 * Family names that start with ו: "דניאל וייס" is one person, not "דניאל & ייס".
 * Written without niqqud; a word here is never read as "and".
 */
const VAV_SURNAMES = new Set([
  'וייס', 'ווייס', 'ויס', 'וולך', 'וקנין', 'ואקנין', 'ווזנה', 'וולף', 'וולפסון', 'ויינברג', 'וינברג', 'ויינר', 'וינר',
  'ויסמן', 'וקסלר', 'ויצמן', 'ויינשטיין', 'וינשטיין', 'ורטהיים', 'וגנר', 'וענונו', 'ויזל', 'ויסברג', 'ויינטראוב', 'וינטרוב',
  'וולוך', 'ווקנין', 'ויזר', 'וולפמן', 'וסרמן', 'ווסרמן',
]);

/** A word that may be "ו" + a name: not the first word, not a known family name, more than the ו itself. */
const joins = (word: string, i: number) => i > 0 && word.length > 1 && word.startsWith('ו') && !VAV_SURNAMES.has(word.replace(/[^א-ת]/g, ''));

/** The name with "&" in place of the joining ו; the name itself when there is nothing to change. */
export function withAmpersand(input: string): string {
  const name = input.replace(/\s+/g, ' ').trim();
  if (!name || name.includes('&')) return name;
  // Separate "ו": "דניאל ו סבינה"
  const loose = /^(.+?) ו (.+)$/.exec(name);
  if (loose) return `${loose[1]} & ${loose[2]}`;
  // Joined "ו": split before the last word that can carry it ("X ויקי ואלון" → before "ואלון",
  // "רונית ודניאל וייס" → before "ודניאל"). One ו goes, so "X וורד" → "X & ורד".
  const words = name.split(' ');
  let at = -1;
  words.forEach((w, i) => {
    if (joins(w, i)) at = i;
  });
  if (at < 0) return name;
  return `${words.slice(0, at).join(' ')} & ${[words[at].slice(1), ...words.slice(at + 1)].join(' ')}`;
}

/** "ויקה & איליה 1/11/26" from the event's names and date. */
export function eventFolderName(coupleNames: unknown, date: unknown): string {
  const d = String(date || '').slice(0, 10);
  const shown = /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}/${d.slice(2, 4)}` : '';
  const name = withAmpersand(String(coupleNames || '')).replace(/\s+/g, ' ').trim() || 'גלריה';
  return shown ? `${name} ${shown}` : name;
}
