// The photographers' upload page (Avira, 2026-12-24) — the pure parts: whose event it is, which files and folders may go
// to the studio's Drive, and the alert to the studio. Tested in scripts/test-whatsapp-bot.mjs; photographer-portal uses it.

/** The photographer's place on the event → the work-status field his photos mark. */
export const DONE_FIELD: Record<string, 'photographer1_done' | 'photographer2_done'> = {
  photographer1: 'photographer1_done',
  photographer2: 'photographer2_done',
};

/** 'photographer1' / 'photographer2' when `name` is one of the event's photographers (as the team was saved), else null. */
export function shooterRole(team: unknown, name: string): 'photographer1' | 'photographer2' | null {
  const me = String(name || '').trim();
  if (!me || !Array.isArray(team)) return null;
  for (const role of ['photographer1', 'photographer2'] as const) {
    if (team.some((m) => m?.role === role && String(m?.staffMemberName || '').trim() === me)) return role;
  }
  return null;
}

// What the gallery reads (gallery-worker/worker/photos.ts, src/lib/driveUploadPlan.js IMAGE_EXT). The type is ours, by the
// file's ending — never what the browser says.
const TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', tif: 'image/tiff', tiff: 'image/tiff',
};
export const imageType = (name: string): string | null => TYPES[(String(name).match(/\.([a-z]+)$/i)?.[1] || '').toLowerCase()] || null;

/** One photo is at most this big. */
export const MAX_PHOTO_BYTES = 300 * 1024 * 1024;
/** Folders inside the photographer's own (the gallery reads 3 levels from the event's folder: his + these). */
export const MAX_DIRS = 2;
export const MAX_FOLDERS = 100;
export const MAX_BATCH = 12;

// No slashes (a path) and no control characters.
const plain = (s: string) => ![...s].some((c) => c === '/' || c === '\\' || c.charCodeAt(0) < 32);

/** A folder path inside the photographer's folder (["חופה"]), cleaned; null when it is not one. */
export function cleanDir(raw: unknown): string[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_DIRS) return null;
  const out = raw.map((p) => (typeof p === 'string' ? p.trim() : ''));
  return out.every((p) => p && p.length <= 150 && plain(p) && !p.startsWith('.')) ? out : null;
}

export interface PhotoAsk { name: string; dir: string[]; size: number; type: string }
/** A photo the page asks to upload, checked; null when it is not one. */
export function cleanPhoto(raw: unknown): PhotoAsk | null {
  const f = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const name = typeof f.name === 'string' ? f.name.trim() : '';
  const dir = cleanDir(f.dir);
  const size = Number(f.size);
  const type = imageType(name);
  if (!name || name.length > 200 || name.startsWith('.') || !plain(name) || !type || !dir) return null;
  if (!Number.isInteger(size) || size <= 0 || size > MAX_PHOTO_BYTES) return null;
  return { name, dir, size, type };
}

export interface UploadRow {
  photo_count?: number | null;
  finished_at?: string | null;
  last_upload_at?: string | null;
}

/** Photos went up after the last time he finished: "הוספת תמונות" that stopped half way. */
export const isAdding = (up: UploadRow | null | undefined) =>
  Boolean(up?.finished_at && up.last_upload_at && new Date(up.last_upload_at).getTime() > new Date(up.finished_at).getTime());

/** What the photographer sees of an event — no couple's phone, no prices, no other team member. */
export function portalEvent(ev: any, role: string, up: UploadRow | null | undefined) {
  return {
    id: ev.id,
    date: String(ev.date || '').slice(0, 10),
    coupleNames: ev.couple_names || '',
    venue: ev.venue || '',
    // 'waiting' = his photos are awaited; 'started' = an upload that did not end; 'uploaded' = from this page;
    // 'received' = the studio marked his photos as here (they came another way).
    state: up?.finished_at && !isAdding(up) ? 'uploaded' : up ? 'started' : ev[DONE_FIELD[role]] === true ? 'received' : 'waiting',
    count: Number(up?.photo_count) || 0,
    finishedAt: up?.finished_at || null,
  };
}

export const photosText = (n: number) => (n === 1 ? 'תמונה אחת' : `${Number(n).toLocaleString('he-IL')} תמונות`);
/** "6.1" */
export const dayText = (date: unknown) => {
  const m = String(date || '').match(/^\d{4}-(\d{2})-(\d{2})/);
  return m ? `${Number(m[2])}.${Number(m[1])}` : '';
};

/**
 * The studio's alert when a photographer finished: a first upload, or photos added later (`added`). `waitingFor` = the
 * event's other photographer when his photos are not here yet. `gallery` = the event's gallery: none yet; made from this
 * very folder (loading it again brings the new photos); empty; or made from another link, which does not hold them.
 */
export type GalleryState = 'none' | 'same' | 'empty' | 'other';
/** Which of them, by the gallery's own link and photo count. */
export const galleryState = (g: { folder_url?: string | null; photo_count?: number | null } | null | undefined, eventFolderId: string): GalleryState =>
  !g ? 'none' : String(g.folder_url || '').includes(eventFolderId) ? 'same' : g.folder_url || g.photo_count ? 'other' : 'empty';
const NEXT: Record<GalleryState, string> = {
  none: 'אפשר ליצור גלריה בעמוד הגלריות',
  same: 'יש כבר גלריה: פותחים אותה ולוחצים "טעינה מחדש"',
  empty: 'יש כבר גלריה בלי תמונות: מעבירים אותה לפח, ואז מופיע "יצירת גלריה מהתמונות"',
  other: 'הגלריה של האירוע נטענה מקישור אחר, והתמונות האלה לא בתוכה. הן בגוגל דרייב, בתיקייה של האירוע',
};

export function finishAlert(o: { name: string; couple: string; date: unknown; count: number; added: number; first: boolean; waitingFor: string; gallery: GalleryState }) {
  const title = o.first
    ? `📸 ${o.name} סיים להעלות ${photosText(o.count)} של ${o.couple || 'הזוג'}`
    : `📸 ${o.name} הוסיף ${photosText(o.added)} של ${o.couple || 'הזוג'}`;
  const body = [
    dayText(o.date),
    // The owner's own name in the team is "אני (דניאל)".
    o.waitingFor ? `${o.waitingFor.replace(/^אני \((.+)\)$/, '$1')} עוד לא העלה` : '',
    NEXT[o.gallery],
  ].filter(Boolean).join(' · ');
  return { title, body };
}
