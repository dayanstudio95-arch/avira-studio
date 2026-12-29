// The wedding's story in a gallery (Avira, 2026-12-29; docs/FEATURES.md §12קפא): which chapter a set is, and a camera
// whose clock was an hour or more off. Shared by the couple's album (album-guide.ts, AlbumPage.tsx) and by the studio's
// sketch made from the couple's choice (src/lib/albumFromChoice.js in the hub). Pure; tested in test/wedding.test.ts.

export const OPENING = 'open';

/** The chapters in the wedding's order; `the` = the name inside a sentence ("סיימנו עם ההתארגנות"). */
export const GUIDE_CHAPTERS: { id: string; name: string; the: string; match: RegExp | null }[] = [
  { id: OPENING, name: 'פתיחה', the: 'דף הפתיחה', match: null },
  { id: 'prep', name: 'התארגנות', the: 'ההתארגנות', match: /התארגנ|הכנות/ },
  { id: 'outdoor', name: 'צילומי חוץ', the: 'צילומי החוץ', match: /חוץ/ },
  { id: 'venue', name: 'אולם', the: 'האולם', match: /אולם/ },
  { id: 'families', name: 'משפחות', the: 'המשפחות', match: /משפח/ },
  { id: 'chuppah', name: 'טקס חופה', the: 'החופה', match: /חופה/ },
  { id: 'party', name: 'מסיבה', the: 'המסיבה', match: /מסיבה|ריקוד/ },
];
/** The studio's own selection: copies of photos that are in their chapters too. */
export const TEASER = /טיזר/;
/** The album products to choose from, not photos of the wedding. */
export const NOT_ALBUM = /בחירת אלבום/;

export const chapterOfSet = (name: string) => GUIDE_CHAPTERS.find((c) => c.match?.test(name));

/** "AVIRA-H-12.jpg" → "AVIRA-H": the file names tell the cameras apart. The same rule as albumDesign.js in the hub. */
export const cameraOf = (name: string): string =>
  String(name || '')
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[-_ ]*\d+$/, '') || '—';

export interface TimedPhoto {
  name: string;
  /** The set's id. */
  set?: string;
  /** When it was taken by the camera's own clock (ms, the wall clock written as UTC). */
  t?: number;
}

const HOUR = 3600_000;
/** Two photos this close in time were taken in the same part of the wedding. */
const NEAR = 10 * 60_000;
/** A camera (or two cameras together) with fewer photos than this tells nothing. */
const ENOUGH = 20;
const MAX_HOURS = 3;

/** Israel's clock on that day: summer time or winter time. */
function summerTime(t: number): boolean {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hourCycle: 'h23' }).format(new Date(Math.floor(t / 86_400_000) * 86_400_000)));
  return hour === 3;
}

type Shot = { t: number; c: string };

/** How well B's photos, moved by `by`, tell the same story as A's: +1 for a photo whose nearest in A is of the same
 * chapter, -1 for another one, nothing for a photo with none near it. Averaged chapter by chapter (-1…1), so a long
 * party does not drown a short חופה. */
function agreement(a: Shot[], b: Shot[], by: number): { score: number; seen: number } {
  const chapters = new Map<string, { all: number; sum: number }>();
  let seen = 0;
  let j = 0;
  for (const p of b) {
    const c = chapters.get(p.c) ?? { all: 0, sum: 0 };
    chapters.set(p.c, c);
    c.all++;
    const t = p.t + by;
    while (j + 1 < a.length && Math.abs(a[j + 1].t - t) <= Math.abs(a[j].t - t)) j++;
    if (Math.abs(a[j].t - t) > NEAR) continue;
    seen++;
    c.sum += a[j].c === p.c ? 1 : -1;
  }
  const big = [...chapters.values()].filter((c) => c.all >= ENOUGH / 2);
  return { score: big.reduce((n, c) => n + c.sum / c.all, 0) / Math.max(1, big.length), seen };
}

/**
 * Cameras whose clock was off by whole hours (usually summer time left on), by the sets the studio sorted: moved to where
 * its חופה and מסיבה meet the other cameras' ones. → { camera: minutes to add }, only for the cameras that need it; {}
 * when nothing says so clearly. Which of two cameras was wrong is told by the season: in winter the one ahead.
 */
export function clockShifts(photos: TimedPhoto[], sets: { id: string; name: string }[]): Record<string, number> {
  const chapter = new Map(sets.filter((s) => !TEASER.test(s.name)).map((s) => [s.id, chapterOfSet(s.name)?.id]));
  const byCamera = new Map<string, Shot[]>();
  for (const p of photos) {
    const c = p.set ? chapter.get(p.set) : undefined;
    if (!c || !p.t) continue;
    const cam = cameraOf(p.name);
    byCamera.set(cam, [...(byCamera.get(cam) ?? []), { t: p.t, c }]);
  }
  const cams = [...byCamera.entries()].filter(([, l]) => l.length >= ENOUGH).sort((a, b) => b[1].length - a[1].length);
  if (cams.length < 2) return {};
  for (const [, l] of cams) l.sort((a, b) => a.t - b.t);

  // Each camera against the ones already placed; a camera that meets none of them stays as it is.
  let pool = cams[0][1];
  const hours = new Map<string, number>([[cams[0][0], 0]]);
  for (const [cam, list] of cams.slice(1)) {
    const as = agreement(pool, list, 0);
    let best = { h: 0, ...as };
    for (let h = -MAX_HOURS; h <= MAX_HOURS; h++) {
      const r = agreement(pool, list, h * HOUR);
      if (r.score > best.score || (r.score === best.score && Math.abs(h) < Math.abs(best.h))) best = { h, ...r };
    }
    // Moved only when it clearly tells the story better than the clock as it is.
    const clear = best.h !== 0 && best.seen >= Math.max(ENOUGH, list.length / 4) && best.score >= 0.1 && as.score < 0.1 && best.score - as.score >= 0.5;
    if (clear) hours.set(cam, best.h);
    else if (as.seen >= ENOUGH) hours.set(cam, 0);
    else continue;
    const by = (hours.get(cam) ?? 0) * HOUR;
    pool = [...pool, ...list.map((p) => ({ ...p, t: p.t + by }))].sort((a, b) => a.t - b.t);
  }
  const found = [...hours.values()];
  const values = [...new Set(found)];
  if (values.length < 2) return {};
  const count = (v: number) => found.filter((x) => x === v).length;
  const most = Math.max(...values.map(count));
  const top = values.filter((v) => count(v) === most);
  const base = top.length === 1 ? top[0] : summerTime(cams[0][1][0].t) ? Math.min(...top) : Math.max(...top);
  return Object.fromEntries([...hours].filter(([, h]) => h !== base).map(([cam, h]) => [cam, (h - base) * 60]));
}

/** When each photo was taken by the right clock: { key: ms }, for the photos that have a time. */
export function rightTimes(photos: (TimedPhoto & { key: string })[], sets: { id: string; name: string }[]): Record<string, number> {
  const shifts = clockShifts(photos, sets);
  return Object.fromEntries(photos.filter((p) => p.t).map((p) => [p.key, p.t! + (shifts[cameraOf(p.name)] ?? 0) * 60_000]));
}
