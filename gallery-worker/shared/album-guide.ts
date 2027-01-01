// The couple builds the album themselves, chapter by chapter (Avira, 2026-12-27, the owner's request; docs/FEATURES.md
// §12קעה, §12קעט, §12קפד). They choose as many photos of a chapter as they like, and the photos make its pages: about five on a
// page, by the time they were taken, each page laid out for the photos on it (page-layouts.ts). A chapter with no photos
// has no pages. The album is the same document the full editor, the order and the print export use: the chapter marks
// sit on its pages (AlbumSpread.chapter / cap / fixed). Pure; tested in test/album-guide.test.ts.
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
import { hasMargins, isTall, mixOf, pageLayouts, sameShape, type PageLayout } from './page-layouts';
import { chapterOfSet, GUIDE_CHAPTERS, NOT_ALBUM, OPENING, TEASER } from './wedding';

// ---------- the chapters ----------

/** The studio's setting (films_studio_settings.album_guide). */
export interface GuideSettings {
  /** Offered in every photo gallery (else only where the gallery's own switch is on). */
  all?: boolean;
}

export { GUIDE_CHAPTERS, OPENING };
/** Photos on one page when there is room for all of them. */
export const PER_PAGE = 5;
/** Photos on one page: what the page maker still lays out nicely. */
export const MAX_PER_PAGE = 8;
/** The opening: one page, the names and up to three photos. */
export const MAX_OPENING = 3;
/** The pages this many photos get. */
export const pagesFor = (n: number): number => Math.ceil(n / PER_PAGE);

export const cleanGuide = (input: unknown): GuideSettings => ({ all: (input as GuideSettings | null)?.all === true });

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
  the: string;
  /** Its photos to choose from, in the order they were taken. */
  photos: GuidePhoto[];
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

/** Whether a gallery's sets tell the wedding's story well enough to build the album by chapters. */
export function canGuide(photos: { set: string }[], sets: { id: string; name: string }[]): boolean {
  const used = new Set(photos.map((p) => p.set));
  return new Set(sets.filter((s) => used.has(s.id)).map((s) => chapterOfSet(s.name)?.id).filter(Boolean)).size >= 3;
}

/**
 * The gallery's chapters: the sets it really has, in the wedding's order. A set that is no known chapter gets a chapter
 * of its own, before the last one. `photos` as the gallery lists them; `times` when each was taken.
 */
export function makeGuide(opts: {
  photos: { key: string; ar: number; set: string }[];
  sets: { id: string; name: string }[];
  times?: Record<string, number>;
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

  const strip = (p: (typeof own)[number]): GuidePhoto => ({ key: p.key, ar: p.ar, set: p.set, ...(p.t ? { t: p.t } : {}) });
  const rows = GUIDE_CHAPTERS.flatMap((c) => {
    const g = groups.get(c.id);
    return c.id === OPENING ? [{ id: OPENING, name: c.name, the: c.the, list: [] as typeof own }] : g ? [{ ...g, the: c.the }] : [];
  });
  for (const g of groups.values()) if (!rows.some((r) => r.id === g.id)) rows.splice(Math.max(1, rows.length - 1), 0, { ...g, the: g.name });
  const chapters: GuideChapter[] = rows.map((r) => ({ id: r.id, name: r.name, the: r.the, photos: inTime(r.list).map(strip) }));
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

/**
 * The couple's hearts for a first draft in the full editor (AlbumPage.tsx): the opening's photos first, from the
 * outdoor photos (a landscape one beside a portrait one when there are both, else two portraits), then the wedding in
 * its order, chapter after chapter, each by the time it was taken. `cover`: the shapes the opening was picked for.
 */
export function heartsInOrder(guide: Guide, hearts: string[], times: Record<string, number>): { keys: string[]; cover: 'mixed' | 'portraits' } {
  const at = new Map(guide.chapters.map((c, i) => [c.id, i]));
  const place = new Map(hearts.map((k) => [k, at.get(chapterOfPhoto(guide, k)) ?? guide.chapters.length]));
  const rank = byRank(guide);
  const keys = [...hearts].sort((a, b) => place.get(a)! - place.get(b)! || (times[a] && times[b] ? times[a] - times[b] : 0) || rank(a, b));
  const outdoor = keys.filter((k) => chapterOfPhoto(guide, k) === 'outdoor');
  const isStar = (k: string) => guide.stars.has(k) || guide.stars.has(guide.twin.get(k) ?? '');
  const starsFirst = [...outdoor.filter(isStar), ...outdoor.filter((k) => !isStar(k))];
  const portraits = starsFirst.filter((k) => arOf(guide, k) < 1);
  const wide = starsFirst.find((k) => arOf(guide, k) >= 1);
  const opening = wide && portraits.length ? [wide, portraits[0]] : portraits.slice(0, 2);
  if (opening.length < 2) return { keys, cover: 'mixed' };
  return { keys: [...opening, ...keys.filter((k) => !opening.includes(k))], cover: wide ? 'mixed' : 'portraits' };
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

/** A page with exactly these photos, laid out for them; not like the page before when another fits about as well (`near`). */
export function layPage(s: AlbumSpread, keys: string[], guide: Guide, before?: AlbumSpread, near = 0.08): AlbumSpread {
  const opening = s.chapter === OPENING;
  if (keys.length === 0) {
    const t = template(opening ? EMPTY_OPENING : EMPTY_PAGE);
    const { fixed: _fixed, ...rest } = s;
    const next = { ...rest, template: t.id, fills: t.slots.map(emptyFill) };
    return opening ? { ...next, texts: openingTexts(s.texts, t, guide) } : next;
  }
  const list = layoutsOf(guide, keys, opening);
  const prev = before ? template(before.template) : null;
  const other = prev && list[0] && sameShape(list[0].template, prev) ? list.find((l) => !sameShape(l.template, prev) && l.cost < list[0].cost + near) : undefined;
  return applyLayout(s, other ?? list[0], guide);
}

const sameKeys = (a: string[], b: string[]) => a.length === b.length && a.every((k) => b.includes(k));

export const pagesOf = (album: Album, chapter: string): number[] => album.spreads.flatMap((s, i) => (s.chapter === chapter ? [i] : []));
export const chosenIn = (album: Album, chapter: string): string[] => album.spreads.flatMap((s) => (s.chapter === chapter ? pagePhotos(s) : []));
/** The page a photo is on, or -1. */
export const pageOf = (album: Album, key: string): number => album.spreads.findIndex((s) => s.fills.some((f) => f.photo === key));
export const chosenCount = (album: Album): number => album.spreads.reduce((n, s) => n + pagePhotos(s).length, 0);
/** The layouts the pages use travel with the album (the print export and the full editor draw it from them). */
export function withLayouts(album: Album): Album {
  const own = new Map((album.custom ?? []).map((t) => [t.id, t]));
  const used = new Set(album.spreads.map((s) => s.template));
  for (const id of used) if (id.startsWith('c_') && !own.has(id)) own.set(id, template(id));
  const custom = [...own.values()].filter((t) => used.has(t.id) || t.name);
  const { custom: _old, ...rest } = album;
  return custom.length ? { ...rest, custom } : rest;
}

const countTall = (guide: Guide, keys: string[]) => keys.filter((k) => isTall(arOf(guide, k))).length;

/**
 * Photos in the order they were taken, cut into `pages` pages so that each page's mix of tall and wide photos fills it
 * (§12קפה), and the pages are about as full as each other. No page is empty or has more than `most`. `cuts[i]`: how bad
 * it is to have photos i-1 and i on the same page (another chapter, a pause between them).
 */
export function shareOut(keys: string[], pages: number, guide: Guide, opts: { most?: number; cuts?: number[] } = {}): string[][] {
  const most = opts.most ?? MAX_PER_PAGE;
  const n = keys.length;
  if (pages < 1) return [];
  const tall = [0];
  for (const k of keys) tall.push(tall[tall.length - 1] + (isTall(arOf(guide, k)) ? 1 : 0));
  const mean = n / pages;
  const cut = [0];
  for (let i = 0; i < n; i++) cut.push(cut[i] + (opts.cuts?.[i] ?? 0));
  const costOf = (from: number, to: number) => {
    const t = tall[to] - tall[from];
    const mix = mixOf(t, to - from - t, guide.size);
    return (mix.fits ? 0 : 1) + 0.15 * Math.min(2, mix.cost) + 0.06 * (to - from - mean) ** 2 + cut[to] - cut[from + 1];
  };
  // best[p][i]: the first i photos on p pages.
  const best: { cost: number; from: number }[][] = [[{ cost: 0, from: 0 }]];
  for (let p = 1; p <= pages; p++) {
    best[p] = [];
    for (let i = p; i <= Math.min(n - (pages - p), p * most); i++)
      for (let from = Math.max(p - 1, i - most); from < i; from++) {
        const before = best[p - 1][from];
        if (!before) continue;
        const cost = before.cost + costOf(from, i);
        if (!best[p][i] || cost < best[p][i].cost) best[p][i] = { cost, from };
      }
  }
  const out: string[][] = [];
  for (let p = pages, i = n; p > 0; i = best[p][i].from, p--) out.unshift(keys.slice(best[p][i].from, i));
  return out;
}

const newPage = (chapter: string, guide: Guide): AlbumSpread => layPage({ id: newId('s'), template: EMPTY_PAGE, fills: [], texts: [], chapter, cap: 1 }, [], guide);

/** The middle photo's place in the wedding's time. */
const middle = (guide: Guide, keys: string[]) => {
  const at = keys.map((k) => guide.rank.get(k) ?? 1e9).sort((a, b) => a - b);
  return at[at.length >> 1] ?? 1e9;
};

/** Where a chapter's pages go in the album. */
function placeOf(album: Album, chapter: string, guide: Guide): number {
  const own = pagesOf(album, chapter);
  if (own.length) return own[0];
  const order = guide.chapters.map((c) => c.id);
  const before = order.slice(0, order.indexOf(chapter));
  return album.spreads.reduce((at, s, i) => (before.includes(s.chapter ?? '') ? i + 1 : at), 0);
}

/**
 * A chapter with exactly these photos, on `count` pages. The pages arranged by hand keep their photos and their place;
 * the others are filled again in the order the photos were taken.
 */
function layChapter(album: Album, chapter: string, photos: string[], guide: Guide, count: number): Album {
  const own = pagesOf(album, chapter).map((i) => album.spreads[i]);
  const wanted = new Set(photos);
  let held = own.filter((s) => s.fixed).map((s) => ({ s, keys: pagePhotos(s).filter((k) => wanted.has(k)) })).filter((p) => p.keys.length);
  const inHeld = () => new Set(held.flatMap((p) => p.keys));
  let loose = photos.filter((k) => !inHeld().has(k)).sort(byRank(guide));
  let free = Math.min(Math.max(0, count - held.length), loose.length);
  // What the other pages have no room for joins the pages arranged by hand, by its time; no room there: all are filled again.
  const over = Math.max(0, loose.length - free * MAX_PER_PAGE);
  if (over > held.reduce((n, p) => n + Math.max(0, MAX_PER_PAGE - p.keys.length), 0)) {
    held = [];
    loose = [...photos].sort(byRank(guide));
    free = Math.min(count, loose.length);
  } else
    for (const key of loose.splice(loose.length - over, over)) {
      const at = guide.rank.get(key) ?? 1e9;
      const near = held.filter((p) => p.keys.length < MAX_PER_PAGE).reduce((a, b) => (Math.abs(middle(guide, b.keys) - at) < Math.abs(middle(guide, a.keys) - at) ? b : a));
      near.keys = [...near.keys, key];
    }
  const spare = own.filter((s) => !held.some((p) => p.s === s));
  const pages = [...held];
  shareOut(loose, free, guide).forEach((keys, i) => {
    const { fixed: _fixed, ...s } = spare[i] ?? newPage(chapter, guide);
    const next = pages.findIndex((p) => held.includes(p) && middle(guide, p.keys) > middle(guide, keys));
    pages.splice(next < 0 ? pages.length : next, 0, { s, keys });
  });
  const start = placeOf(album, chapter, guide);
  const rest = album.spreads.filter((s) => s.chapter !== chapter);
  const head = album.spreads.slice(0, start).filter((s) => s.chapter !== chapter);
  const laid: AlbumSpread[] = [];
  for (const { s, keys } of pages) {
    const whole = sameKeys(keys, pagePhotos(s)) && (s.fixed || (s.fills.every((f) => f.photo) && (chapter === OPENING || !hasMargins(template(s.template)))));
    const page = whole ? s : layPage(s, keys, guide, laid.at(-1) ?? head.at(-1));
    laid.push(page.cap === keys.length ? page : { ...page, cap: keys.length });
  }
  return withLayouts({ ...album, spreads: [...head, ...laid, ...rest.slice(head.length)] });
}

/** Pages the album may have before one costs more: the included ones, or the largest album when nothing is charged. */
export function freePages(album: Pick<Album, 'size'>, ordering: { includedSpreads: number | null } | null | undefined): number {
  const size = albumSize(album.size);
  return ordering ? Math.min(size.maxSpreads, ordering.includedSpreads ?? size.baseSpreads) : size.maxSpreads;
}

/** Pages of the other chapters; the opening has its page even before it has photos. */
const pagesBeside = (album: Album, chapter: string) => album.spreads.filter((s) => s.chapter !== chapter).length + (pagesOf(album, OPENING).length ? 0 : 1);

/**
 * The couple's photos of a chapter, laid on as many pages as they need. The album never grows past `most` pages by itself
 * (pages the couple already added stay): the photos get closer together instead, and 'full' = not even so.
 */
export function setChosen(album: Album, chapter: string, photos: string[], guide: Guide, most: number): Album | 'full' {
  const had = chosenIn(album, chapter).length;
  if (chapter === OPENING) {
    if (photos.length > MAX_OPENING) return 'full';
    const at = pagesOf(album, OPENING)[0];
    const s = album.spreads[at] ?? newPage(OPENING, guide);
    const page = { ...layPage(s, photos, guide), cap: Math.max(1, photos.length) };
    return withLayouts({ ...album, spreads: at === undefined ? [page, ...album.spreads] : album.spreads.map((x, i) => (i === at ? page : x)) });
  }
  const own = pagesOf(album, chapter).length;
  // A page the couple added by hand ("+ דף חדש") stays when they go on choosing.
  const added = Math.max(0, own - pagesFor(had));
  const count = Math.min(Math.max(pagesFor(photos.length), Math.min(own, pagesFor(photos.length) + added)), Math.max(most - pagesBeside(album, chapter), own));
  if (photos.length > had && photos.length > count * MAX_PER_PAGE) return 'full';
  return layChapter(album, chapter, photos, guide, Math.max(count, Math.ceil(photos.length / MAX_PER_PAGE)));
}

/** A photo the couple chose; one that is in another chapter (the opening's choice) moves here. */
export function addPhoto(album: Album, chapter: string, key: string, guide: Guide, most: number): Album | 'full' {
  const from = pageOf(album, key);
  if (from >= 0 && album.spreads[from].chapter === chapter) return album;
  const without = from >= 0 ? removePhoto(album, key, guide, most) : album;
  return setChosen(without, chapter, [...chosenIn(without, chapter), key], guide, most);
}

/** Takes a photo off the album; its chapter closes up. */
export function removePhoto(album: Album, key: string, guide: Guide, most: number): Album {
  const chapter = album.spreads[pageOf(album, key)]?.chapter;
  if (chapter === undefined) return album;
  const next = setChosen(album, chapter, chosenIn(album, chapter).filter((k) => k !== key), guide, most);
  return next === 'full' ? album : next;
}

const loosen = (album: Album, chapter: string): Album => ({
  ...album,
  spreads: album.spreads.map((s) => {
    if (s.chapter !== chapter || !s.fixed) return s;
    const { fixed: _fixed, ...rest } = s;
    return rest;
  }),
});

/** How many more pages would give a chapter's photos their usual space. */
export const pagesShort = (album: Album, chapter: string): number => (chapter === OPENING ? 0 : Math.max(0, pagesFor(chosenIn(album, chapter).length) - pagesOf(album, chapter).length));

/** One more page for a chapter whose photos are close together; null at the largest album. */
export function addPage(album: Album, chapter: string, guide: Guide): Album | null {
  if (!pagesShort(album, chapter) || album.spreads.length >= albumSize(album.size).maxSpreads) return null;
  return layChapter(loosen(album, chapter), chapter, chosenIn(album, chapter), guide, pagesOf(album, chapter).length + 1);
}

/** One page less, the photos closer together; null when they would not fit. */
export function removePage(album: Album, chapter: string, guide: Guide): Album | null {
  const left = pagesOf(album, chapter).length - 1;
  const photos = chosenIn(album, chapter);
  if (chapter === OPENING || left < 1 || photos.length > left * MAX_PER_PAGE) return null;
  return layChapter(loosen(album, chapter), chapter, photos, guide, left);
}

/** Up to `want` pages freed for a chapter: the photos of the airiest other chapters get closer together. Null = none can. */
export function makeRoom(album: Album, chapter: string, guide: Guide, want = 4): Album | null {
  let out = album;
  for (let i = 0; i < want; i++) {
    const airy = (id: string) => chosenIn(out, id).length / pagesOf(out, id).length;
    const from = guide.chapters.filter((c) => c.id !== chapter && removePage(out, c.id, guide)).sort((a, b) => airy(a.id) - airy(b.id))[0];
    if (!from) break;
    out = removePage(out, from.id, guide)!;
  }
  return out === album ? null : out;
}

/** A new album: the opening's page, and the photos hearted before on pages of their chapters, on `most` pages at the most. */
export function startAlbum(guide: Guide, hearts: string[] = [], most = Infinity): Album {
  let album: Album = { size: guide.size, spreads: [newPage(OPENING, guide)], guided: true, status: 'draft', updatedAt: new Date().toISOString() };
  const marked = new Map<string, string[]>();
  for (const key of hearts) {
    if (!guide.ars.has(key) || (hearts.includes(guide.twin.get(key) ?? '-') && !guide.stars.has(key))) continue;
    const c = chapterOfPhoto(guide, key);
    if (c) marked.set(c, [...(marked.get(c) ?? []), key]);
  }
  // More hearts than the pages hold at their usual space: every chapter gives up pages by its size, none loses them all.
  const pages = new Map([...marked].map(([c, keys]) => [c, pagesFor(keys.length)]));
  const total = () => [...pages.values()].reduce((a, b) => a + b, 1);
  const limit = Math.max(pages.size + 1, Math.min(most, albumSize(guide.size).maxSpreads));
  while (total() > limit) {
    const airy = ([c, n]: [string, number]) => n / marked.get(c)!.length;
    const [c, n] = [...pages].filter((p) => p[1] > 1).reduce((a, b) => (airy(b) > airy(a) ? b : a));
    pages.set(c, n - 1);
  }
  for (const [c, keys] of marked) {
    const list = keys.sort(byRank(guide));
    const room = pages.get(c)! * MAX_PER_PAGE;
    // The rest stay marked in the gallery.
    album = layChapter(album, c, list.length <= room ? list : pickSpread(list, room), guide, pages.get(c)!);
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
  return gone.reduce((a, k) => takeOff(a, k, guide), withChapters(album, guide));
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

/** Takes a photo off its page and changes no other page (the studio's edit: the pages stay as many as were ordered). */
export function takeOff(album: Album, key: string, guide: Guide): Album {
  const i = pageOf(album, key);
  if (i < 0) return album;
  const s = album.spreads[i];
  return withPage(album, i, layPage(s, pagePhotos(s).filter((k) => k !== key), guide, album.spreads[i - 1]));
}

/** "להוציא מהדף": only this page is laid out again, and it stays as arranged by hand. */
export function takeFromPage(album: Album, key: string, guide: Guide): Album {
  const i = pageOf(album, key);
  if (i < 0) return album;
  const out = takeOff(album, key, guide);
  return pagePhotos(out.spreads[i]).length ? setPage(out, i, out.spreads[i]) : out;
}

/** A photo from the tray, onto the page the couple is looking at. 'full' = no more photos fit on it. */
export function putOnPage(album: Album, key: string, page: number, guide: Guide): Album | 'full' {
  const s = album.spreads[page];
  if (!s || placedAs(album, guide, key)) return album;
  const there = pagePhotos(s);
  if (there.length >= (s.chapter === OPENING ? MAX_OPENING : MAX_PER_PAGE)) return 'full';
  const keys = s.chapter === OPENING ? [...there, key] : [...there, key].sort(byRank(guide));
  return setPage(album, page, layPage(s, keys, guide, album.spreads[page - 1]));
}

/** The tray: a chapter's photos that are not in the album, in the order they were taken. */
export function sparePhotos(album: Album, chapter: string, guide: Guide): GuidePhoto[] {
  const inside = new Set(album.spreads.flatMap(pagePhotos));
  return (guide.chapters.find((c) => c.id === chapter)?.photos ?? []).filter((p) => !inside.has(p.key) && !inside.has(guide.twin.get(p.key) ?? ''));
}

/** Puts a photo on the page of its chapter that is empty, or nearest in time; 'full' = none has room. */
export function putOn(album: Album, chapter: string, key: string, guide: Guide): Album | 'full' {
  const count = (i: number) => pagePhotos(album.spreads[i]).length;
  const open = pagesOf(album, chapter).filter((i) => count(i) < (chapter === OPENING ? MAX_OPENING : MAX_PER_PAGE));
  if (!open.length) return 'full';
  const off = (i: number) => (count(i) ? Math.abs(middle(guide, pagePhotos(album.spreads[i])) - (guide.rank.get(key) ?? 1e9)) : -1);
  const i = open.reduce((a, b) => (off(b) < off(a) ? b : a));
  return withPage(album, i, layPage(album.spreads[i], [...pagePhotos(album.spreads[i]), key], guide, album.spreads[i - 1]));
}

/** The album without the pages that have no photo; `opening` = the opening's page too (when the album is sent). */
export function dropEmpty(album: Album, opening = false): Album {
  const spreads = album.spreads.filter((s) => pagePhotos(s).length > 0 || (!opening && s.chapter === OPENING));
  return spreads.length === album.spreads.length ? album : withLayouts({ ...album, spreads });
}

export const emptyPages = (album: Album): number[] => album.spreads.flatMap((s, i) => (pagePhotos(s).length === 0 ? [i] : []));

// ---------- what is done with a page ----------

const withPage = (album: Album, i: number, s: AlbumSpread): Album => withLayouts({ ...album, spreads: album.spreads.map((x, j) => (j === i ? { ...s, cap: Math.max(1, pagePhotos(s).length) } : x)) });
/** A page arranged by hand: it stays so when more photos are chosen. */
const setPage = (album: Album, i: number, s: AlbumSpread): Album => withPage(album, i, { ...s, fixed: true });

/** What would fill a page whose photos do not (§12קפה). */
export interface PageNeed {
  /** Photos to add; null = nothing in the chapter would do. */
  add: { tall: number; wide: number; photos: GuidePhoto[] } | null;
  /** Or one photo changed for one of the other shape: `to` = the shape that comes in. */
  swap: { to: 'tall' | 'wide'; photos: GuidePhoto[] } | null;
}

/** Null = the page is fine as it is, or its chapter has nothing left that would help. The photos: nearest in time first. */
export function pageNeed(album: Album, page: number, guide: Guide): PageNeed | null {
  const s = album.spreads[page];
  const keys = s ? pagePhotos(s) : [];
  if (!s?.chapter || s.chapter === OPENING || !keys.length || keys.length > MAX_PER_PAGE) return null;
  const tall = countTall(guide, keys);
  const wide = keys.length - tall;
  if (mixOf(tall, wide, guide.size).fits) return null;
  const at = middle(guide, keys);
  const off = (p: GuidePhoto) => Math.abs((guide.rank.get(p.key) ?? 1e9) - at);
  const spare = sparePhotos(album, s.chapter, guide).sort((a, b) => off(a) - off(b));
  const [talls, wides] = [spare.filter((p) => isTall(p.ar)), spare.filter((p) => !isTall(p.ar))];
  const plans: { tall: number; wide: number; cost: number }[] = [];
  for (let n = 1; n <= 2; n++)
    for (let t = 0; t <= n; t++) {
      const mix = mixOf(tall + t, wide + n - t, guide.size);
      if (keys.length + n <= MAX_PER_PAGE && mix.fits && t <= talls.length && n - t <= wides.length) plans.push({ tall: t, wide: n - t, cost: 10 * n + mix.cost });
    }
  const plan = plans.sort((a, b) => a.cost - b.cost)[0];
  const near = (list: GuidePhoto[]) => list.slice(0, 8);
  const add = plan ? { tall: plan.tall, wide: plan.wide, photos: [...(plan.tall ? near(talls) : []), ...(plan.wide ? near(wides) : [])].sort((a, b) => off(a) - off(b)) } : null;
  const swaps = [
    { to: 'wide' as const, photos: near(wides), mix: tall ? mixOf(tall - 1, wide + 1, guide.size) : null },
    { to: 'tall' as const, photos: near(talls), mix: wide ? mixOf(tall + 1, wide - 1, guide.size) : null },
  ].filter((x) => x.mix?.fits && x.photos.length);
  const best = swaps.sort((a, b) => a.mix!.cost - b.mix!.cost)[0];
  const swap = best ? { to: best.to, photos: best.photos } : null;
  return add || swap ? { add, swap } : null;
}

/** A photo in place of one of the other shape: the picked one, or the one taken nearest to it. */
export function swapShape(album: Album, page: number, key: string, guide: Guide, picked = ''): Album {
  const others = pagePhotos(album.spreads[page]).filter((k) => isTall(arOf(guide, k)) !== isTall(arOf(guide, key)));
  if (!others.length) return album;
  const off = (k: string) => Math.abs((guide.rank.get(k) ?? 1e9) - (guide.rank.get(key) ?? 1e9));
  return swapPhoto(album, page, others.includes(picked) ? picked : others.reduce((a, b) => (off(b) < off(a) ? b : a)), key, guide);
}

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

/** The page without these photos, as arranged by hand; left empty, it is a plain empty page again. */
function leavePage(album: Album, page: number, keys: string[], guide: Guide): Album {
  const s = album.spreads[page];
  const left = layPage(s, pagePhotos(s).filter((k) => !keys.includes(k)), guide, album.spreads[page - 1]);
  return pagePhotos(left).length ? setPage(album, page, left) : withPage(album, page, left);
}

/** How many more photos fit on a page. */
export const roomOn = (s: AlbumSpread): number => (s.chapter === OPENING ? MAX_OPENING : MAX_PER_PAGE) - pagePhotos(s).length;

/** Photos of one page, to another page of the album (§12קפו). 'full' = they do not all fit on it. */
export function movePhotos(album: Album, keys: string[], page: number, guide: Guide): Album | 'full' {
  const from = pageOf(album, keys[0]);
  const u = album.spreads[page];
  if (from < 0 || !u || from === page) return album;
  if (roomOn(u) < keys.length) return 'full';
  return setPage(leavePage(album, from, keys, guide), page, layPage(u, [...pagePhotos(u), ...keys], guide, album.spreads[page - 1]));
}

/** A photo dragged to another page, not onto a photo there. 'full' = no more photos fit on that page. */
export const moveToPage = (album: Album, key: string, page: number, guide: Guide): Album | 'full' => movePhotos(album, [key], page, guide);

/**
 * "+ דף חדש": photos of one page, onto a page of their own right after it (§12קפו); from the opening, the first page of
 * the chapter they were taken in. Null = the album is as large as it gets, or no photo would be left on the page.
 */
export function moveToNewPage(album: Album, keys: string[], guide: Guide): { album: Album; id: string } | null {
  const from = pageOf(album, keys[0]);
  const s = album.spreads[from];
  if (!s || pagePhotos(s).every((k) => keys.includes(k)) || keys.length > MAX_PER_PAGE || album.spreads.length >= albumSize(album.size).maxSpreads) return null;
  const opening = s.chapter === OPENING;
  const chapter = (opening ? chapterOfPhoto(guide, keys[0]) || guide.chapters[1]?.id : s.chapter) ?? '';
  const at = opening ? Math.max(1, placeOf(album, chapter, guide)) : from + 1;
  const left = leavePage(album, from, keys, guide);
  const fresh = layPage(newPage(chapter, guide), [...keys].sort(byRank(guide)), guide, left.spreads[at - 1]);
  const spreads = [...left.spreads.slice(0, at), { ...fresh, cap: keys.length, fixed: true }, ...left.spreads.slice(at)];
  return { album: withLayouts({ ...left, spreads }), id: fresh.id };
}

/** "להזיז במסגרת": which part of the photo its frame shows. */
export function cropPhoto(album: Album, page: number, key: string, crop: Pick<SlotFill, 'zoom' | 'cx' | 'cy'>): Album {
  const s = album.spreads[page];
  return setPage(album, page, { ...s, fills: s.fills.map((f) => (f.photo === key ? { ...f, ...crop } : f)) });
}

/** Where a photo sits in its frame before anybody moves it. */
export const plainCrop = (key: string) => fillOf(key);

/** `n` of these photos, spread evenly over them. */
const pickSpread = (list: string[], n: number): string[] => Array.from({ length: n }, (_, i) => list[Math.floor(((i + 0.5) * list.length) / n)]);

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
