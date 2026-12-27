// The couple builds the album themselves, chapter by chapter (Avira, 2026-12-27, the owner's request; docs/FEATURES.md
// §12קעה). Every chapter of the wedding has its pages and its number of photos; a photo the couple marks goes at once
// to its page, by the time it was taken, and the page lays itself out for the photos on it (page-layouts.ts). The album
// is the same document the full editor, the order and the print export use: the chapter marks sit on its pages
// (AlbumSpread.chapter / cap / fixed). Pure; tested in test/album-guide.test.ts.
import {
  albumSize,
  crossesFold,
  newId,
  registerTemplates,
  slotAspect,
  template,
  type Album,
  type AlbumSpread,
  type AlbumTemplate,
  type AlbumText,
  type SlotFill,
} from './album';
import { MAX_ON_PAGE, pageLayouts, sameShape, type PageLayout } from './page-layouts';

// ---------- the studio's numbers ----------

/** One chapter's recommended photos and pages (the studio's setting). */
export interface GuidePlanRow {
  id: string;
  photos: number;
  pages: number;
}

/** The studio's setting (films_studio_settings.album_guide). */
export interface GuideSettings {
  /** Offered in every photo gallery (else only where the gallery's own switch is on). */
  all?: boolean;
  plan?: GuidePlanRow[];
}

export const OPENING = 'open';

/** The chapters in the wedding's order, with the numbers agreed with the owner: 150 photos on 30 pages. */
export const GUIDE_CHAPTERS: (GuidePlanRow & { name: string; match: RegExp | null })[] = [
  { id: OPENING, name: 'פתיחה', photos: 3, pages: 1, match: null },
  { id: 'prep', name: 'התארגנות', photos: 21, pages: 3, match: /התארגנ|הכנות/ },
  { id: 'outdoor', name: 'צילומי חוץ', photos: 28, pages: 8, match: /חוץ/ },
  { id: 'venue', name: 'אולם', photos: 7, pages: 1, match: /אולם/ },
  { id: 'families', name: 'משפחות', photos: 28, pages: 7, match: /משפח/ },
  { id: 'chuppah', name: 'טקס חופה', photos: 21, pages: 4, match: /חופה/ },
  { id: 'party', name: 'מסיבה', photos: 42, pages: 6, match: /מסיבה|ריקוד/ },
];
export const DEFAULT_PLAN: GuidePlanRow[] = GUIDE_CHAPTERS.map(({ id, photos, pages }) => ({ id, photos, pages }));
/** Photos on one page: what the page maker still lays out nicely. */
export const MAX_PER_PAGE = 8;

/** The studio's numbers as sent by its settings screen; anything missing or wrong falls back to the agreed ones. */
export function cleanPlan(input: unknown): GuidePlanRow[] {
  const rows = Array.isArray(input) ? (input as Partial<GuidePlanRow>[]) : [];
  return DEFAULT_PLAN.map((d) => {
    const r = rows.find((x) => x?.id === d.id);
    if (!r) return { ...d };
    // The opening is always one page: the names and up to three photos.
    const pages = d.id === OPENING ? 1 : whole(r.pages, 0, 30, d.pages);
    const photos = Math.min(whole(r.photos, 0, 240, d.photos), pages * (d.id === OPENING ? 3 : MAX_PER_PAGE));
    return { id: d.id, pages, photos: Math.max(photos, pages) };
  });
}

function whole(v: unknown, lo: number, hi: number, dflt: number): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && v !== null && v !== '' ? Math.max(lo, Math.min(hi, n)) : dflt;
}

export function cleanGuide(input: unknown): GuideSettings {
  const g = (input ?? {}) as GuideSettings;
  return { all: g.all === true, plan: cleanPlan(g.plan) };
}

// ---------- a gallery's chapters ----------

export interface GuidePhoto {
  key: string;
  ar: number;
  set: string;
  /** When it was taken (ms), when known. */
  t?: number;
}

export interface GuideChapter {
  id: string;
  name: string;
  /** Its photos to choose from, in the order they were taken. */
  photos: GuidePhoto[];
  /** Pages and photos a new album starts with. */
  pages: number;
  quota: number;
}

export interface Guide {
  chapters: GuideChapter[];
  ars: Map<string, number>;
  /** Place in the wedding's time. */
  rank: Map<string, number>;
  /** The studio's own selection (the teaser), as the same photos in the chapters: suggested first. */
  stars: Set<string>;
  /** A teaser photo ↔ the same photo in its chapter: chosen once, in either place. */
  twin: Map<string, string>;
  coupleName: string;
  date: string;
  size: string;
}

const TEASER = /טיזר/;
const NOT_ALBUM = /בחירת אלבום/;

const chapterOfSet = (name: string) => GUIDE_CHAPTERS.find((c) => c.match?.test(name));

/** Whether a gallery's sets tell the wedding's story well enough to build the album by chapters. */
export function canGuide(photos: { set: string }[], sets: { id: string; name: string }[]): boolean {
  const used = new Set(photos.map((p) => p.set));
  return new Set(sets.filter((s) => used.has(s.id)).map((s) => chapterOfSet(s.name)?.id).filter(Boolean)).size >= 3;
}

/**
 * The gallery's chapters: the studio's plan over the sets it really has, stretched or shrunk to the pages the studio
 * includes (a wedding without "אולם" gives its page to another chapter). A set that is no known chapter gets a chapter of
 * its own. `photos` as the gallery lists them; `times` when each was taken.
 */
export function makeGuide(opts: {
  photos: { key: string; ar: number; set: string }[];
  sets: { id: string; name: string }[];
  times?: Record<string, number>;
  plan?: GuidePlanRow[];
  included?: number | null;
  coupleName: string;
  date: string;
  size?: string;
}): Guide {
  const size = albumSize(opts.size);
  const times = opts.times ?? {};
  const listed = opts.photos.map((p, i) => ({ ...p, t: times[p.key], i }));
  const setName = new Map(opts.sets.map((s) => [s.id, s.name]));
  // By the clock when every photo of a set has a time, else as the gallery shows them.
  const inTime = <T extends { t?: number; i: number }>(list: T[]) => (list.every((p) => p.t) ? [...list].sort((a, b) => a.t! - b.t! || a.i - b.i) : [...list].sort((a, b) => a.i - b.i));
  const teaser = listed.filter((p) => TEASER.test(setName.get(p.set) ?? ''));
  const own = listed.filter((p) => !TEASER.test(setName.get(p.set) ?? '') && !NOT_ALBUM.test(setName.get(p.set) ?? ''));

  const groups = new Map<string, { id: string; name: string; list: typeof own }>();
  for (const p of own) {
    const name = setName.get(p.set) ?? '';
    const known = chapterOfSet(name);
    const id = known?.id ?? (p.set ? `set-${p.set}`.replace(/[^\w:-]/g, '_').slice(0, 60) : 'more');
    const g = groups.get(id) ?? { id, name: name || known?.name || 'עוד תמונות', list: [] };
    g.list.push(p);
    groups.set(id, g);
  }

  // The same photo in the teaser and in its chapter: the same moment and shape, and only one such photo.
  const byTime = new Map<number, typeof own>();
  for (const p of own) if (p.t) byTime.set(p.t, [...(byTime.get(p.t) ?? []), p]);
  const twin = new Map<string, string>();
  const stars = new Set<string>();
  for (const p of teaser) {
    const same = (p.t ? (byTime.get(p.t) ?? []) : []).filter((q) => Math.abs(q.ar - p.ar) < 0.02);
    if (same.length !== 1) continue;
    twin.set(p.key, same[0].key);
    twin.set(same[0].key, p.key);
    stars.add(same[0].key);
  }

  const plan = cleanPlan(opts.plan);
  const rows: { id: string; name: string; list: typeof own; pages: number; quota: number; planned: number }[] = [];
  for (const c of GUIDE_CHAPTERS) {
    const p = plan.find((r) => r.id === c.id)!;
    if (c.id === OPENING) {
      rows.push({ id: OPENING, name: c.name, list: [], pages: 1, quota: p.photos, planned: 1 });
      continue;
    }
    const g = groups.get(c.id);
    if (g) rows.push({ ...g, pages: p.pages, quota: p.photos, planned: p.pages });
  }
  for (const g of groups.values()) if (!rows.some((r) => r.id === g.id)) rows.splice(Math.max(1, rows.length - 1), 0, { ...g, pages: 1, quota: Math.min(5, g.list.length), planned: 1 });

  const wanted = Math.max(rows.length, Math.min(size.maxSpreads, opts.included ?? size.baseSpreads));
  const inner = rows.filter((r) => r.id !== OPENING);
  const dense = (r: (typeof rows)[number]) => (r.pages ? r.quota / r.pages : 4);
  let sum = rows.reduce((n, r) => n + r.pages, 0);
  while (sum < wanted && inner.length) {
    const r = inner.reduce((a, b) => (b.planned / (b.pages + 1) > a.planned / (a.pages + 1) ? b : a));
    r.quota = Math.round(r.quota + dense(r));
    r.pages++;
    sum++;
  }
  while (sum > wanted) {
    const r = inner.filter((x) => x.pages > 1).reduce((a, b) => (b.pages / Math.max(1, b.planned) > a.pages / Math.max(1, a.planned) || (b.pages / Math.max(1, b.planned) === a.pages / Math.max(1, a.planned) && b.pages > a.pages) ? b : a));
    r.quota = Math.max(r.pages - 1, Math.round(r.quota - dense(r)));
    r.pages--;
    sum--;
  }

  const strip = (p: (typeof own)[number]): GuidePhoto => ({ key: p.key, ar: p.ar, set: p.set, ...(p.t ? { t: p.t } : {}) });
  const chapters: GuideChapter[] = rows.map((r) => ({ id: r.id, name: r.name, photos: inTime(r.list).map(strip), pages: r.pages, quota: r.quota }));
  // The opening chooses from the studio's own selection, then the outdoor photos.
  const outdoor = chapters.find((c) => c.id === 'outdoor') ?? chapters[1];
  const opening = chapters.find((c) => c.id === OPENING);
  if (opening) opening.photos = [...inTime(teaser).map(strip), ...(outdoor?.photos ?? []).filter((p) => !twin.has(p.key))];

  const rank = new Map<string, number>();
  let n = 0;
  for (const c of chapters) if (c.id !== OPENING) for (const p of c.photos) rank.set(p.key, n++);
  for (const p of teaser) rank.set(p.key, rank.get(twin.get(p.key) ?? '') ?? n++);
  return { chapters, ars: new Map(listed.map((p) => [p.key, p.ar])), rank, stars, twin, coupleName: opts.coupleName, date: opts.date, size: size.key };
}

/** The chapter a photo belongs to (a teaser photo: its moment's chapter), or ''. */
export function chapterOfPhoto(guide: Guide, key: string): string {
  const inner = guide.chapters.filter((c) => c.id !== OPENING);
  const same = guide.twin.get(key);
  const direct = inner.find((c) => c.photos.some((p) => p.key === key || p.key === same));
  if (direct) return direct.id;
  const t = guide.chapters.find((c) => c.id === OPENING)?.photos.find((p) => p.key === key)?.t;
  if (!t) return '';
  let best = '';
  let gap = Infinity;
  for (const c of inner)
    for (const p of c.photos)
      if (p.t && Math.abs(p.t - t) < gap) {
        gap = Math.abs(p.t - t);
        best = c.id;
      }
  return best;
}

/** Where a heart in the gallery puts a photo: its chapter, or the opening for a teaser photo whose moment isn't known. */
export function homeOfPhoto(guide: Guide, key: string): string {
  return chapterOfPhoto(guide, key) || (guide.chapters.find((c) => c.id === OPENING)?.photos.some((p) => p.key === key) ? OPENING : '');
}

// ---------- pages ----------

const emptyFill = (): SlotFill => ({ photo: '', zoom: 1, cx: 0.5, cy: 0.5 });
/** Heads are in the upper part of a photo: when the top and bottom are cut, more is cut from the bottom. */
const fillOf = (key: string): SlotFill => ({ photo: key, zoom: 1, cx: 0.5, cy: 0.42 });
const EMPTY_PAGE = 't03';
const EMPTY_OPENING = 't25';

export const pagePhotos = (s: AlbumSpread): string[] => s.fills.filter((f) => f.photo).map((f) => f.photo);
const arOf = (guide: Guide, key: string) => guide.ars.get(key) ?? 1.5;
const byRank = (guide: Guide) => (a: string, b: string) => (guide.rank.get(a) ?? 1e9) - (guide.rank.get(b) ?? 1e9);

const NAMES = 'guide-names';
const DATE = 'guide-date';

/** The names and the date in the middle of the opening's white panel; what the couple changed in them stays. */
function openingTexts(texts: AlbumText[], t: AlbumTemplate, guide: Guide): AlbumText[] {
  const p = t.panels[0];
  if (!p) return texts;
  const x = p.x + p.w / 2;
  if (texts.length) return texts.map((tx) => (tx.id === NAMES || tx.id === DATE ? { ...tx, x } : tx));
  // Fits the narrow panel (a quarter of the spread) however long the names are.
  const names = guide.coupleName.slice(0, 100);
  const size = Math.min(0.045, (0.25 * 80 * 0.85) / (Math.max(1, names.length) * 0.7 * 30));
  const base = { x, font: 'Assistant', italic: false, align: 'center' as const };
  return [
    { ...base, id: NAMES, text: names, y: 0.47, size, color: '#2b2b2b', weight: 300, spacing: 0.15 },
    ...(guide.date ? [{ ...base, id: DATE, text: guide.date, y: 0.535, size: 0.022, color: '#555555', weight: 400 as const, spacing: 0.2 }] : []),
  ] as AlbumText[];
}

const layoutsOf = (guide: Guide, keys: string[], opening: boolean) => pageLayouts(keys.map((key) => ({ key, ar: arOf(guide, key) })), { opening, sizeKey: guide.size });

/** A photo the couple moved inside its frame keeps that in a frame of about the same shape; elsewhere it starts over. */
function keepCrop(s: AlbumSpread, key: string, to: number, guide: Guide): SlotFill {
  const i = s.fills.findIndex((f) => f.photo === key);
  const r = i >= 0 ? template(s.template).slots[i] : undefined;
  if (!r) return fillOf(key);
  const from = slotAspect(r, albumSize(guide.size));
  return Math.min(from / to, to / from) > 0.87 ? s.fills[i] : fillOf(key);
}

function applyLayout(s: AlbumSpread, l: PageLayout, guide: Guide): AlbumSpread {
  registerTemplates([l.template]);
  const size = albumSize(guide.size);
  const next = { ...s, template: l.template.id, fills: l.keys.map((key, i) => keepCrop(s, key, slotAspect(l.template.slots[i], size), guide)) };
  return s.chapter === OPENING ? { ...next, texts: openingTexts(s.texts, l.template, guide) } : next;
}

/** A page with exactly these photos, laid out for them; not like the page before when another fits about as well. */
function layPage(s: AlbumSpread, keys: string[], guide: Guide, before?: AlbumSpread): AlbumSpread {
  const opening = s.chapter === OPENING;
  if (keys.length === 0) {
    const t = template(opening ? EMPTY_OPENING : EMPTY_PAGE);
    const { fixed: _fixed, ...rest } = s;
    const next = { ...rest, template: t.id, fills: t.slots.map(emptyFill) };
    return opening ? { ...next, texts: openingTexts(s.texts, t, guide) } : next;
  }
  const list = layoutsOf(guide, keys, opening);
  const prev = before ? template(before.template) : null;
  const other = prev && list[0] && sameShape(list[0].template, prev) ? list.find((l) => !sameShape(l.template, prev) && l.cost < list[0].cost + 0.08) : undefined;
  return applyLayout(s, other ?? list[0], guide);
}

const sameKeys = (a: string[], b: string[]) => a.length === b.length && a.every((k) => b.includes(k));

export const pagesOf = (album: Album, chapter: string): number[] => album.spreads.flatMap((s, i) => (s.chapter === chapter ? [i] : []));
export const quotaOf = (album: Album, chapter: string): number => album.spreads.reduce((n, s) => n + (s.chapter === chapter ? (s.cap ?? 0) : 0), 0);
export const chosenIn = (album: Album, chapter: string): string[] => album.spreads.flatMap((s) => (s.chapter === chapter ? pagePhotos(s) : []));
/** The page a photo is on, or -1. */
export const pageOf = (album: Album, key: string): number => album.spreads.findIndex((s) => s.fills.some((f) => f.photo === key));
export const chosenCount = (album: Album): number => album.spreads.reduce((n, s) => n + pagePhotos(s).length, 0);
/** The opening is ready with two photos (one wide, one tall, beside the names); a third is up to the couple. */
const OPENING_READY = 2;
/** How many photos make a chapter ready: all it holds, except the opening. */
export const enoughFor = (album: Album, chapter: string): number => (chapter === OPENING ? Math.min(OPENING_READY, quotaOf(album, chapter)) : quotaOf(album, chapter));
export const quotaTotal = (album: Album): number =>
  album.spreads.reduce((n, s) => n + (s.chapter === OPENING ? Math.max(pagePhotos(s).length, Math.min(OPENING_READY, s.cap ?? 0)) : (s.cap ?? 0)), 0);

/** The layouts the pages use travel with the album (the print export and the full editor draw it from them). */
function withLayouts(album: Album): Album {
  const own = new Map((album.custom ?? []).map((t) => [t.id, t]));
  const used = new Set(album.spreads.map((s) => s.template));
  for (const id of used) if (id.startsWith('c_') && !own.has(id)) own.set(id, template(id));
  const custom = [...own.values()].filter((t) => used.has(t.id) || t.name);
  const { custom: _old, ...rest } = album;
  return custom.length ? { ...rest, custom } : rest;
}

/** `n` photos over `pages` pages, as evenly as whole photos allow (the fuller pages apart from each other). */
export function share(n: number, pages: number): number[] {
  return Array.from({ length: pages }, (_, i) => Math.round(((i + 1) * n) / pages) - Math.round((i * n) / pages));
}

/** Writes a chapter's photos on its pages: the pages arranged by hand keep theirs, the rest fill the others in time order. */
function flow(album: Album, chapter: string, photos: string[], guide: Guide, perPage?: number[]): Album {
  const pages = pagesOf(album, chapter);
  const spreads = [...album.spreads];
  const wanted = new Set(photos);
  const held = new Map<number, string[]>();
  for (const i of pages) if (spreads[i].fixed) held.set(i, pagePhotos(spreads[i]).filter((k) => wanted.has(k)));
  const inHeld = new Set([...held.values()].flat());
  const loose = photos.filter((k) => !inHeld.has(k)).sort(byRank(guide));
  const free = pages.filter((i) => !held.has(i));
  const room = free.map((i, n) => perPage?.[n] ?? spreads[i].cap ?? 4);
  let at = 0;
  const target = new Map<number, string[]>();
  free.forEach((i, n) => {
    target.set(i, loose.slice(at, at + room[n]));
    at += room[n];
  });
  // More than the free pages hold: a page arranged by hand that lost a photo takes one, then any page with space.
  for (const key of loose.slice(at)) {
    const by = (i: number) => (target.get(i) ?? held.get(i))!;
    const i = pages.find((p) => by(p).length < (spreads[p].cap ?? 4)) ?? pages.reduce((a, b) => (by(b).length < by(a).length ? b : a));
    if (by(i).length < MAX_ON_PAGE) by(i).push(key);
  }
  for (const i of pages) {
    const keys = [...(target.get(i) ?? held.get(i))!];
    const holes = !spreads[i].fixed && keys.length > 0 && spreads[i].fills.some((f) => !f.photo);
    if (!sameKeys(keys, pagePhotos(spreads[i])) || holes) spreads[i] = layPage(spreads[i], keys.sort(byRank(guide)), guide, spreads[i - 1]);
  }
  return withLayouts({ ...album, spreads });
}

const newPage = (chapter: string, cap: number, guide: Guide): AlbumSpread => layPage({ id: newId('s'), template: EMPTY_PAGE, fills: [], texts: [], chapter, cap }, [], guide);

/** A new album: every chapter's pages, with the couple's hearts already on them as far as each chapter has room. */
export function startAlbum(guide: Guide, hearts: string[] = []): Album {
  const spreads = guide.chapters.flatMap((c) => share(c.quota, c.pages).map((cap) => newPage(c.id, Math.max(1, cap), guide)));
  let album: Album = { size: guide.size, spreads, guided: true, status: 'draft', updatedAt: new Date().toISOString() };
  const marked = new Map<string, string[]>();
  for (const key of hearts) {
    if (!guide.ars.has(key) || hearts.includes(guide.twin.get(key) ?? '-') && !guide.stars.has(key)) continue;
    const c = chapterOfPhoto(guide, key);
    if (c) marked.set(c, [...(marked.get(c) ?? []), key]);
  }
  for (const [c, keys] of marked) {
    const quota = quotaOf(album, c);
    // More hearts than the chapter holds: spread over the whole chapter; the rest stay marked, to add or swap in.
    const list = keys.sort(byRank(guide));
    const some = list.length <= quota ? list : pickSpread(list.map((key) => ({ key, ar: arOf(guide, key), set: '' })), [], quota, guide);
    album = flow(album, c, some, guide);
  }
  return album;
}

/**
 * An album that was changed in the full editor: a page made there joins the chapter of its photos (an empty one, the
 * chapter before it), and a page changed there is one arranged by hand (AlbumEditor marks it).
 */
export function adoptAlbum(album: Album, guide: Guide): Album {
  // Photos the studio hid or replaced since: their pages close up, instead of an empty frame.
  const gone = album.spreads.flatMap(pagePhotos).filter((k) => !guide.ars.has(k));
  return gone.reduce((a, k) => removePhoto(a, k, guide), withChapters(album, guide));
}

function withChapters(album: Album, guide: Guide): Album {
  if (album.spreads.every((s) => s.chapter && s.cap)) return album;
  let chapter = guide.chapters[0].id;
  const spreads = album.spreads.map((s, i) => {
    if (s.chapter && s.cap) {
      chapter = s.chapter;
      return s;
    }
    // Only the first page is the opening: a page after it starts the next chapter.
    if (chapter === OPENING && i > 0) chapter = guide.chapters[1]?.id ?? OPENING;
    if (i > 0) chapter = pagePhotos(s).map((k) => chapterOfPhoto(guide, k)).find(Boolean) ?? chapter;
    return { ...s, chapter, cap: Math.max(1, pagePhotos(s).length || 4), fixed: pagePhotos(s).length > 0 };
  });
  return { ...album, spreads };
}

/** A photo as it is in the album: itself, or its copy from the teaser ('' = not in it). */
export function placedAs(album: Album, guide: Guide, key: string): string {
  if (pageOf(album, key) >= 0) return key;
  const twin = guide.twin.get(key) ?? '';
  return twin && pageOf(album, twin) >= 0 ? twin : '';
}

export type AddResult = { album: Album; page: number } | 'full';

/** The couple marked a photo: onto its page in the chapter. 'full' = the chapter has its number of photos. */
export function addPhoto(album: Album, chapter: string, key: string, guide: Guide): AddResult {
  const have = chosenIn(album, chapter);
  if (have.includes(key)) return { album, page: pageOf(album, key) };
  if (have.length >= quotaOf(album, chapter)) return 'full';
  const room = (i: number) => (album.spreads[i].cap ?? 0) - pagePhotos(album.spreads[i]).length;
  const pages = pagesOf(album, chapter);
  // A page arranged by hand that is still being filled (nothing after it yet), or that has the only space left: the
  // photo goes there, after the ones it has, and nothing else moves.
  const page = pages.find((i) => room(i) > 0);
  if (page !== undefined && album.spreads[page].fixed && (!pages.some((i) => !album.spreads[i].fixed && room(i) > 0) || pages.every((i) => i <= page || !pagePhotos(album.spreads[i]).length))) {
    const spreads = [...album.spreads];
    spreads[page] = layPage(spreads[page], [...pagePhotos(spreads[page]), key], guide, spreads[page - 1]);
    return { album: withLayouts({ ...album, spreads }), page };
  }
  const next = flow(album, chapter, [...have, key], guide);
  return { album: next, page: pageOf(next, key) };
}

/** Takes a photo off. A page arranged by hand closes the gap itself; else the chapter's later photos move up. */
export function removePhoto(album: Album, key: string, guide: Guide): Album {
  const i = pageOf(album, key);
  if (i < 0) return album;
  const s = album.spreads[i];
  if (s.fixed) {
    const spreads = [...album.spreads];
    spreads[i] = layPage(s, pagePhotos(s).filter((k) => k !== key), guide, spreads[i - 1]);
    return withLayouts({ ...album, spreads });
  }
  return flow(album, s.chapter ?? '', chosenIn(album, s.chapter ?? '').filter((k) => k !== key), guide);
}

/** Photos one more page of a chapter holds. */
export function pageRoom(album: Album, chapter: string, guide: Guide): number {
  const pages = pagesOf(album, chapter).length;
  const c = guide.chapters.find((x) => x.id === chapter);
  const per = pages ? quotaOf(album, chapter) / pages : c && c.pages ? c.quota / c.pages : 4;
  return Math.max(1, Math.min(MAX_PER_PAGE, Math.ceil(per)));
}

/** One more page at the end of a chapter (the opening is always one page), or null at the album's largest size. */
export function addPage(album: Album, chapter: string, guide: Guide): Album | null {
  if (chapter === OPENING || album.spreads.length >= albumSize(album.size).maxSpreads) return null;
  const order = guide.chapters.map((c) => c.id);
  const upTo = order.slice(0, order.indexOf(chapter) + 1);
  let at = 0;
  album.spreads.forEach((s, i) => {
    if (upTo.includes(s.chapter ?? '')) at = i + 1;
  });
  const own = pagesOf(album, chapter);
  if (own.length) at = own[own.length - 1] + 1;
  const spreads = [...album.spreads.slice(0, at), newPage(chapter, pageRoom(album, chapter, guide), guide), ...album.spreads.slice(at)];
  return withLayouts({ ...album, spreads });
}

/** Which page of a chapter goes when one is taken off: an empty one, else the last one not arranged by hand. */
function pageToDrop(album: Album, chapter: string): number {
  const pages = pagesOf(album, chapter).reverse();
  return pages.find((i) => pagePhotos(album.spreads[i]).length === 0) ?? pages.find((i) => !album.spreads[i].fixed) ?? pages[0] ?? -1;
}

/** How many photos must leave a chapter before one of its pages can go (0 = it can go now). */
export function photosOverWithoutPage(album: Album, chapter: string): number {
  const i = pageToDrop(album, chapter);
  return i < 0 ? 0 : Math.max(0, chosenIn(album, chapter).length - (quotaOf(album, chapter) - (album.spreads[i].cap ?? 0)));
}

/** One page less in a chapter; its photos move to the chapter's other pages. Null when they have no room, or none is left. */
export function removePage(album: Album, chapter: string, guide: Guide): Album | null {
  const i = pageToDrop(album, chapter);
  if (chapter === OPENING || i < 0 || photosOverWithoutPage(album, chapter) > 0) return null;
  const have = chosenIn(album, chapter);
  return flow({ ...album, spreads: album.spreads.filter((_, j) => j !== i) }, chapter, have, guide);
}

/** The chapter's photos over all of its pages (fewer photos than planned: airier pages instead of empty ones). */
export function spreadOut(album: Album, chapter: string, guide: Guide): Album {
  const free = pagesOf(album, chapter).filter((i) => !album.spreads[i].fixed);
  const loose = free.reduce((n, i) => n + pagePhotos(album.spreads[i]).length, 0);
  return flow(album, chapter, chosenIn(album, chapter), guide, share(loose, free.length));
}

/** Takes the pages with no photo off a chapter. */
export function dropEmpty(album: Album, chapter: string): Album {
  return { ...album, spreads: album.spreads.filter((s) => s.chapter !== chapter || chapter === OPENING || pagePhotos(s).length > 0) };
}

export const emptyPages = (album: Album): number[] => album.spreads.flatMap((s, i) => (pagePhotos(s).length === 0 ? [i] : []));

// ---------- the four things to do with a finished page ----------

const setPage = (album: Album, i: number, s: AlbumSpread): Album => withLayouts({ ...album, spreads: album.spreads.map((x, j) => (j === i ? { ...s, fixed: true } : x)) });

/** The layouts that fit a page's photos well, the best first. */
function goodLayouts(s: AlbumSpread, guide: Guide): PageLayout[] {
  const keys = pagePhotos(s).sort(byRank(guide));
  if (!keys.length) return [];
  const all = layoutsOf(guide, keys, s.chapter === OPENING);
  return all.filter((l) => l.cost < all[0].cost + 0.35).slice(0, 8);
}

/** The page in each of them, to choose from by sight; `on` = as it is now. */
export function layoutChoices(album: Album, page: number, guide: Guide): { spread: AlbumSpread; on: boolean }[] {
  const s = album.spreads[page];
  return goodLayouts(s, guide).map((l) => ({ spread: applyLayout(s, l, guide), on: sameShape(l.template, template(s.template)) }));
}

/** The page as one of its choices. */
export const chooseLayout = (album: Album, page: number, spread: AlbumSpread): Album => setPage(album, page, spread);

/** "סידור אחר": the next layout that fits these photos well, round and round. */
export function nextLayout(album: Album, page: number, guide: Guide): Album {
  const s = album.spreads[page];
  const list = goodLayouts(s, guide);
  if (list.length < 2) return album;
  const now = list.findIndex((l) => sameShape(l.template, template(s.template)));
  return setPage(album, page, applyLayout(s, list[(now + 1) % list.length], guide));
}

const areaIn = (s: AlbumSpread, key: string) => {
  const i = s.fills.findIndex((f) => f.photo === key);
  const r = template(s.template).slots[i];
  return r ? r.w * r.h : 0;
};

/** "להגדיל": the layout that gives this photo clearly more space, the best looking of those; null = it is the largest already. */
export function enlargePhoto(album: Album, page: number, key: string, guide: Guide): Album | null {
  const s = album.spreads[page];
  const now = areaIn(s, key);
  const keys = pagePhotos(s).sort(byRank(guide));
  const size = albumSize(guide.size);
  // The same layouts, with this photo in any slot of a similar shape.
  const options: { l: PageLayout; area: number }[] = [];
  for (const l of layoutsOf(guide, keys, s.chapter === OPENING))
    l.template.slots.forEach((r, i) => {
      const from = l.keys.indexOf(key);
      const fits = (k: string, slot: number) => {
        const a = slotAspect(l.template.slots[slot], size);
        return Math.min(a / arOf(guide, k), arOf(guide, k) / a) > 0.72;
      };
      if (r.w * r.h <= now * 1.15 || (i !== from && (!fits(key, i) || !fits(l.keys[i], from)))) return;
      const swapped = [...l.keys];
      [swapped[i], swapped[from]] = [swapped[from], swapped[i]];
      options.push({ l: { ...l, keys: swapped }, area: r.w * r.h });
    });
  const best = options.sort((a, b) => a.l.cost - 0.5 * a.area - (b.l.cost - 0.5 * b.area))[0];
  return best ? setPage(album, page, applyLayout(s, best.l, guide)) : null;
}

/** "להחליף": another photo in its place; the page is laid out again only when the new one has another shape. */
export function swapPhoto(album: Album, page: number, key: string, other: string, guide: Guide): Album {
  const s = album.spreads[page];
  if (pageOf(album, other) >= 0) return album;
  const alike = arOf(guide, key) < 1 === arOf(guide, other) < 1;
  if (alike) return setPage(album, page, { ...s, fills: s.fills.map((f) => (f.photo === key ? fillOf(other) : f)) });
  return setPage(album, page, layPage(s, pagePhotos(s).map((k) => (k === key ? other : k)).sort(byRank(guide)), guide, album.spreads[page - 1]));
}

/** How much of a photo its frame still shows (1 = all of it). */
const shows = (guide: Guide, key: string, r: { x: number; y: number; w: number; h: number }) => {
  const a = slotAspect(r, albumSize(guide.size));
  return Math.min(a / arOf(guide, key), arOf(guide, key) / a);
};
const FITS = 0.6;

/** One photo dragged onto another: the two change places, on one page or between two. */
export function tradePlaces(album: Album, key: string, other: string, guide: Guide): Album {
  const a = pageOf(album, key);
  const b = pageOf(album, other);
  if (a < 0 || b < 0 || key === other) return album;
  const [s, u] = [album.spreads[a], album.spreads[b]];
  const [ts, tu] = [template(s.template), template(u.template)];
  const i = s.fills.findIndex((f) => f.photo === key);
  const k = u.fills.findIndex((f) => f.photo === other);
  const [from, to] = [ts.slots[i], tu.slots[k]];
  const fits = shows(guide, key, to) > FITS && shows(guide, other, from) > FITS;
  const size = albumSize(guide.size);
  const alike = Math.min(slotAspect(from, size) / slotAspect(to, size), slotAspect(to, size) / slotAspect(from, size)) > 0.87;
  const fill = (f: SlotFill) => (alike ? f : fillOf(f.photo));
  if (a !== b) {
    const put = (page: AlbumSpread, n: number, f: SlotFill, i: number) =>
      fits ? { ...page, fills: page.fills.map((x, j) => (j === n ? fill(f) : x)) } : layPage(page, page.fills.flatMap((x, j) => (j === n ? [f.photo] : x.photo ? [x.photo] : [])), guide, album.spreads[i - 1]);
    return setPage(setPage(album, a, put(s, i, u.fills[k], a)), b, put(u, k, s.fills[i], b));
  }
  const straight = { ...s, fills: s.fills.map((f, j) => (j === i ? fill(s.fills[k]) : j === k ? fill(s.fills[i]) : f)) };
  if (fits) return setPage(album, a, straight);
  // A tall photo onto a wide one: the layout of the same photos where each comes nearest to the other's place.
  const mid = (r: typeof from) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
  const far = (r: typeof from, q: typeof from) => Math.hypot(2 * (mid(r).x - mid(q).x), mid(r).y - mid(q).y);
  const now = far(from, to);
  const keys = pagePhotos(s);
  const best = [keys, straight.fills.flatMap((f) => f.photo || [])]
    .flatMap((list) => layoutsOf(guide, list, s.chapter === OPENING))
    .map((l) => ({ l, off: far(l.template.slots[l.keys.indexOf(key)], to) + far(l.template.slots[l.keys.indexOf(other)], from) }))
    .filter((x) => x.off < now * 0.9)
    .sort((x, y) => x.l.cost + 1.5 * x.off - (y.l.cost + 1.5 * y.off))[0];
  return setPage(album, a, best && best.l.cost < 1.6 ? applyLayout(s, best.l, guide) : straight);
}

/** A photo dragged to another page, not onto a photo there. 'full' = no more photos fit on that page. */
export function moveToPage(album: Album, key: string, page: number, guide: Guide): Album | 'full' {
  const a = pageOf(album, key);
  const [s, u] = [album.spreads[a], album.spreads[page]];
  if (!s || !u || a === page) return album;
  const there = pagePhotos(u);
  if (there.length >= (u.chapter === OPENING ? 3 : MAX_PER_PAGE)) return 'full';
  // The place goes with the photo, so the recommended total stays.
  const grown = there.length + 1 > (u.cap ?? 0);
  const left = { ...layPage(s, pagePhotos(s).filter((k) => k !== key), guide, album.spreads[a - 1]), ...(grown && (s.cap ?? 1) > 1 ? { cap: s.cap! - 1 } : {}) };
  const next = { ...layPage(u, [...there, key], guide, album.spreads[page - 1]), ...(grown ? { cap: there.length + 1 } : {}) };
  // A page left empty is a plain empty page again (the next photos fill it).
  const out = pagePhotos(left).length ? setPage(album, a, left) : { ...album, spreads: album.spreads.map((x, j) => (j === a ? left : x)) };
  return setPage(out, page, next);
}

/** "להזיז במסגרת": which part of the photo its frame shows. */
export function cropPhoto(album: Album, page: number, key: string, crop: Pick<SlotFill, 'zoom' | 'cx' | 'cy'>): Album {
  const s = album.spreads[page];
  return setPage(album, page, { ...s, fills: s.fills.map((f) => (f.photo === key ? { ...f, ...crop } : f)) });
}

/** Where a photo sits in its frame before anybody moves it. */
export const plainCrop = (key: string) => fillOf(key);

// ---------- suggestions ----------

/** `need` photos spread over the chapter's time, not next to one another; `prefer` first among neighbours. */
function pickSpread(pool: GuidePhoto[], have: string[], need: number, guide: Guide, prefer: (key: string) => number = () => 0): string[] {
  const chosen = new Set(have);
  const all = pool.map((p, i) => ({ ...p, i }));
  const taken = all.filter((p) => chosen.has(p.key) || chosen.has(guide.twin.get(p.key) ?? '')).map((p) => p.i);
  const out: string[] = [];
  const near = new Set<number>(taken);
  const free = () => all.filter((p) => !near.has(p.i));
  for (let k = 0; k < need; k++) {
    const left = free();
    if (!left.length) break;
    // The widest gap in the chapter so far; inside it, near its middle, the preferred photo.
    const marks = [-1, ...[...near].sort((a, b) => a - b), all.length];
    let lo = -1;
    let hi = all.length;
    let widest = 0;
    for (let m = 1; m < marks.length; m++)
      if (marks[m] - marks[m - 1] > widest) {
        widest = marks[m] - marks[m - 1];
        lo = marks[m - 1];
        hi = marks[m];
      }
    const mid = (lo + hi) / 2;
    const span = Math.max(1, hi - lo);
    const best = left.filter((p) => p.i > lo && p.i < hi).reduce((a, b) => (Math.abs(b.i - mid) / span - prefer(b.key) < Math.abs(a.i - mid) / span - prefer(a.key) ? b : a));
    near.add(best.i);
    out.push(best.key);
  }
  return out;
}

/** "השלימו לי את הפרק": the couple's own hearts first, then the studio's selection, spread over the chapter. */
export function completeChapter(album: Album, chapter: string, guide: Guide, hearts: ReadonlySet<string> = new Set()): { album: Album; added: string[] } {
  const c = guide.chapters.find((x) => x.id === chapter);
  const have = chosenIn(album, chapter);
  const need = enoughFor(album, chapter) - have.length;
  if (!c || need <= 0) return { album, added: [] };
  const inAlbum = new Set(album.spreads.flatMap(pagePhotos));
  const isUsed = (k: string) => inAlbum.has(k) || inAlbum.has(guide.twin.get(k) ?? '');
  const pool = c.photos.filter((p) => !isUsed(p.key) || have.includes(p.key));
  if (chapter === OPENING) {
    // One wide and one tall leave the names their space.
    const added: string[] = [];
    while (added.length < need) {
      const now = [...have, ...added];
      const tall = now.some((k) => arOf(guide, k) >= 1) && !now.some((k) => arOf(guide, k) < 1);
      const left = pool.filter((p) => !now.includes(p.key));
      const shaped = left.filter((p) => (now.length === 0 || !tall ? p.ar >= 1 : p.ar < 1));
      const from = shaped.length ? shaped : left;
      const liked = from.filter((p) => hearts.has(p.key));
      const [key] = pickSpread(liked.length ? liked : from, [], 1, guide, (k) => (guide.stars.has(k) || guide.twin.has(k) ? 0.35 : 0));
      if (!key) break;
      added.push(key);
    }
    return { album: flow(album, chapter, [...have, ...added], guide), added };
  }
  const marked = pool.filter((p) => hearts.has(p.key) && !have.includes(p.key));
  const first = marked.length <= need ? marked.map((p) => p.key) : pickSpread(marked, [], need, guide);
  const rest = pickSpread(pool, [...have, ...first], need - first.length, guide, (k) => (guide.stars.has(k) ? 0.35 : 0));
  const added = [...first, ...rest];
  return { album: flow(album, chapter, [...have, ...added], guide), added };
}

/** Photos to swap a photo with: the same moment first, then the rest of the chapter by how near they are. */
export function swapOptions(album: Album, chapter: string, key: string, guide: Guide): GuidePhoto[] {
  const c = guide.chapters.find((x) => x.id === chapter);
  if (!c) return [];
  const inAlbum = new Set(album.spreads.flatMap(pagePhotos));
  const at = Math.max(0, c.photos.findIndex((p) => p.key === key || p.key === guide.twin.get(key)));
  return c.photos
    .map((p, i) => ({ p, d: Math.abs(i - at) }))
    .filter(({ p }) => !inAlbum.has(p.key) && !inAlbum.has(guide.twin.get(p.key) ?? ''))
    .sort((a, b) => a.d - b.d)
    .map(({ p }) => p);
}

// ---------- the price of pages ----------

export interface PagePrice {
  pages: number;
  included: number;
  /** Pages above the included ones, and what they cost (null = the studio set no price). */
  extra: number;
  cost: number | null;
  /** What one more page costs now: 0 = still included; null = no more pages can be added here. */
  next: number | null;
  /** Included pages not used yet. */
  spare: number;
}

export function priceOf(album: Album, ordering: { extraSpreadPrice: number | null; includedSpreads: number | null } | null | undefined): PagePrice {
  const size = albumSize(album.size);
  const included = ordering?.includedSpreads ?? size.baseSpreads;
  const price = ordering?.extraSpreadPrice ?? null;
  const pages = album.spreads.length;
  const extra = Math.max(0, pages - included);
  const next = pages >= size.maxSpreads ? null : pages < included || !ordering ? 0 : price; // no album orders at all: nothing is charged
  return { pages, included, extra, cost: price === null ? null : extra * price, next, spare: Math.max(0, included - pages) };
}

/** Pages with a photo across the fold near its middle, where a face could be lost (shown in the last look). */
export function foldPages(album: Album): number[] {
  return album.spreads.flatMap((s, i) =>
    template(s.template).slots.some((r, j) => s.fills[j]?.photo && crossesFold(r) && (0.5 - r.x) / r.w > 0.28 && (0.5 - r.x) / r.w < 0.72) ? [i] : [],
  );
}
