// The full editor's automatic album and its dividers (Avira, 2027-01-01, the owner's request; docs/FEATURES.md §12קצו).
// Two answers (how many pages, which opening) make a whole album from the chosen photos; then the photos are listed page by
// page, a divider between every two, and moving a photo over a divider moves it to that page, which is laid out again.
// Works on any album, with or without chapters; `guide` is the gallery's order and shapes (makeGuide). Pure; tested in
// test/album-auto.test.ts.
import { albumSize, newId, template, type Album, type AlbumSpread } from './album';
import { MAX_OPENING, MAX_PER_PAGE, OPENING, PER_PAGE, chapterOfPhoto, layPage, layoutChoices, pageOf, pagePhotos, shareOut, withLayouts, type Guide } from './album-guide';
import { MAX_ON_PAGE, sameShape } from './page-layouts';

/** A pause this long between two photos is probably another moment of the event. */
const PAUSE = 3 * 60_000;
const rankOf = (guide: Guide, key: string) => guide.rank.get(key) ?? 1e9;
/** In the order they were taken (chapter after chapter when the gallery has them). */
export const inOrder = (keys: string[], guide: Guide): string[] => [...keys].sort((a, b) => rankOf(guide, a) - rankOf(guide, b));
export const roomFor = (page: number): number => (page === 0 ? MAX_OPENING : MAX_ON_PAGE);

/** A page with exactly these photos. The first page is the opening: a white panel with the names, whatever is marked on it. */
function lay(s: AlbumSpread, keys: string[], guide: Guide, page: number, before?: AlbumSpread, near?: number): AlbumSpread {
  const { chapter, ...plain } = s;
  if (page > 0) {
    const out = layPage(chapter && chapter !== OPENING ? s : plain, keys, guide, before, near);
    return out.cap ? { ...out, cap: Math.max(1, keys.length) } : out;
  }
  return asBefore(s, layPage({ ...plain, chapter: OPENING }, keys, guide));
}

/** An opening laid out again: its own marks, and what was written on the white panel goes with the panel. */
function asBefore(s: AlbumSpread, laid: AlbumSpread): AlbumSpread {
  const { chapter: _chapter, ...out } = laid;
  const [from, to] = [template(s.template).panels[0], template(laid.template).panels[0]];
  const texts = !to || !s.texts.length ? laid.texts : s.texts.map((t) => {
    const x = from && t.x >= from.x && t.x <= from.x + from.w ? to.x + ((t.x - from.x) / from.w) * to.w : to.x + to.w / 2;
    // A long name written across a whole page is made to fit a narrow panel.
    return { ...t, x, size: Math.max(0.01, from && to.w < from.w * 0.9 ? Math.min(t.size, (to.w * 80 * 0.85) / (Math.max(1, t.text.length) * 0.7 * 30)) : t.size) };
  });
  return { ...out, texts, ...(s.chapter ? { chapter: s.chapter, cap: Math.max(1, pagePhotos(laid).length) } : {}) };
}

// ---------- the automatic album ----------

/** The photos an album is made of: each moment once (a photo and its copy in the teaser), in order, without the opening's. */
export function autoPhotos(keys: string[], opening: string[], guide: Guide): string[] {
  const out = new Set<string>();
  const taken = new Set(opening);
  for (const k of inOrder([...new Set(keys)], guide)) {
    const twin = guide.twin.get(k) ?? '';
    if (!taken.has(k) && !taken.has(twin) && !out.has(twin)) out.add(k);
  }
  return [...out];
}

export interface AutoRange {
  min: number;
  max: number;
  suggested: number;
}
/** How many pages (with the opening) `photos` photos after it can take; null = too many for the largest album allowed. */
export function autoRange(photos: number, most: number, included = most): AutoRange | null {
  const least = (per: number) => Math.ceil(photos / per) + 1;
  const min = least(MAX_PER_PAGE) <= most ? least(MAX_PER_PAGE) : least(MAX_ON_PAGE);
  const max = Math.min(most, photos + 1);
  if (min > max) return null;
  // Never past the included pages by itself: those cost money.
  const suggested = Math.min(Math.round(photos / PER_PAGE) + 1, Math.max(included, min));
  return { min, max, suggested: Math.max(min, Math.min(max, suggested)) };
}

/** What starts on the opening: what is there now, else a wide photo beside a tall one (or two tall), outdoor ones first. */
export function suggestOpening(album: Album, keys: string[], guide: Guide): string[] {
  const now = pagePhotos(album.spreads[0] ?? { id: '', template: '', fills: [], texts: [] }).filter((k) => guide.ars.has(k));
  if (now.length) return now.slice(0, MAX_OPENING);
  const list = autoPhotos(keys, [], guide);
  const outdoor = list.filter((k) => chapterOfPhoto(guide, k) === 'outdoor');
  const from = outdoor.length ? outdoor : list;
  const tall = from.filter((k) => guide.ars.get(k)! < 1);
  const wide = from.find((k) => guide.ars.get(k)! >= 1);
  return wide && tall.length ? [wide, tall[0]] : tall.length > 1 ? tall.slice(0, 2) : from.slice(0, 1);
}

/** The opening with these photos, in a few designs; the page as it is now comes first while its photos stay and no slot is empty. */
export function openingChoices(s: AlbumSpread, keys: string[], guide: Guide, n = 4): { spread: AlbumSpread; now: boolean }[] {
  const have = pagePhotos(s);
  const same = have.length > 0 && have.length === s.fills.length && have.length === keys.length && have.every((k) => keys.includes(k));
  const first = lay(s, keys, guide, 0);
  if (!keys.length) return [{ spread: first, now: false }];
  const made = layoutChoices({ spreads: [{ ...first, chapter: OPENING }] } as Album, 0, guide)
    .filter((c) => !same || !sameShape(template(c.spread.template), template(s.template)))
    .map((c) => ({ spread: asBefore(s, c.spread), now: false }));
  return [...(same ? [{ spread: s, now: true }] : []), ...made].slice(0, n);
}

/** The whole album: this opening, and the photos on exactly `pages` pages in all. */
export function buildAlbum(album: Album, opening: AlbumSpread, keys: string[], pages: number, guide: Guide): Album {
  const list = autoPhotos(keys, pagePhotos(opening), guide);
  const count = Math.min(pages - 1, list.length);
  const at = new Map(guide.chapters.flatMap((c) => (c.id === OPENING ? [] : c.photos.map((p) => [p.key, { chapter: c.id, t: p.t }] as const))));
  const cuts = list.map((k, i) => {
    const [a, b] = [at.get(list[i - 1] ?? ''), at.get(k)];
    if (!i || !a || !b) return 0;
    return a.chapter !== b.chapter ? 3 : a.t && b.t && b.t - a.t > PAUSE ? 0.5 : 0;
  });
  const most = Math.max(MAX_PER_PAGE, Math.ceil(list.length / Math.max(1, count)));
  const spreads = [opening];
  for (const on of shareOut(list, count, guide, { most, cuts })) spreads.push(lay(blank(), on, guide, spreads.length, spreads.at(-1), 0.35));
  return withLayouts({ ...album, spreads });
}

// ---------- the dividers ----------

const blank = (chapter?: string): AlbumSpread => ({ id: newId('s'), template: 't03', fills: [], texts: [], ...(chapter && chapter !== OPENING ? { chapter, cap: 1 } : {}) });

/**
 * Takes photos off their pages and lays those pages out again. A page left with none goes, except the opening and, with
 * `keepPages` (an album already sent: its pages are ordered), every page.
 */
function without(album: Album, keys: string[], guide: Guide, keepPages: boolean): Album {
  const gone = new Set(keys);
  const spreads: AlbumSpread[] = [];
  album.spreads.forEach((s, i) => {
    const had = pagePhotos(s);
    const left = had.filter((k) => !gone.has(k));
    if (left.length === had.length) spreads.push(s);
    else if (left.length || i === 0 || keepPages) spreads.push(lay(s, inOrder(left, guide), guide, i, spreads.at(-1)));
  });
  return { ...album, spreads };
}

/** An album after a change, and the page to show. */
export interface Moved {
  album: Album;
  page: number;
}

/** Photos (of any pages, or not in the album yet) onto one page. 'full' = they do not all fit; null = they are there. */
export function sendToPage(album: Album, keys: string[], page: number, guide: Guide, keepPages = false): Moved | 'full' | null {
  const s = album.spreads[page];
  const there = s ? pagePhotos(s) : [];
  const add = keys.filter((k) => !there.includes(k));
  if (!s || !add.length) return null;
  if (there.length + add.length > roomFor(page)) return 'full';
  const rest = without(album, add, guide, keepPages);
  const at = rest.spreads.findIndex((x) => x.id === s.id);
  const all = page === 0 ? [...there, ...add] : inOrder([...there, ...add], guide);
  const spreads = rest.spreads.map((x, i) => (i === at ? lay(x, all, guide, i, rest.spreads[i - 1]) : x));
  return { album: withLayouts({ ...rest, spreads }), page: at };
}

/** Photos onto a new page of their own: after the page of the first of them, or by their time when none is in the album. */
export function sendToNewPage(album: Album, keys: string[], guide: Guide): Moved | 'full' | null {
  const list = inOrder(keys, guide);
  if (!list.length) return null;
  if (list.length > MAX_ON_PAGE) return 'full';
  const from = album.spreads[pageOf(album, list.find((k) => pageOf(album, k) >= 0) ?? '')];
  // Its page's place, also when the page itself goes because all its photos moved.
  const marked = album.spreads.map((s) => s.id);
  const rest = without(album, list, guide, false);
  const keep = new Set(rest.spreads.map((s) => s.id));
  const first = (s: AlbumSpread) => Math.min(...pagePhotos(s).map((k) => rankOf(guide, k)));
  const at = from
    ? marked.slice(0, marked.indexOf(from.id) + 1).filter((id) => keep.has(id)).length
    : rest.spreads.reduce((n, s, i) => (i && pagePhotos(s).length && first(s) < rankOf(guide, list[0]) ? i + 1 : n), 1);
  const page = lay(blank(from?.chapter), list, guide, at, rest.spreads[at - 1]);
  return { album: withLayouts({ ...rest, spreads: [...rest.spreads.slice(0, at), page, ...rest.spreads.slice(at)] }), page: at };
}

/** A divider before a photo: it and the photos after it on its page start a new page. Null = it is the first there. */
export function divideBefore(album: Album, key: string, guide: Guide): Moved | 'full' | null {
  const page = pageOf(album, key);
  if (page < 1) return null;
  const on = inOrder(pagePhotos(album.spreads[page]), guide);
  const at = on.indexOf(key);
  return at < 1 ? null : sendToNewPage(album, on.slice(at), guide);
}

/** The divider above a page taken away: its photos join the page before. */
export function joinBefore(album: Album, page: number, guide: Guide): Moved | 'full' | null {
  return page < 2 ? null : sendToPage(album, pagePhotos(album.spreads[page]), page - 1, guide);
}

/** Photos out of the album; they stay in the gallery. */
export const takeOut = (album: Album, keys: string[], guide: Guide, keepPages = false): Album => withLayouts(without(album, keys, guide, keepPages));

/** "עוד תמונה" / "פחות תמונות": one photo over the divider, from or to the page beside it. 'full' = no page beside it can. */
export function shiftOne(album: Album, page: number, more: boolean, guide: Guide): (Moved & { other: number }) | 'full' {
  const on = (i: number) => inOrder(pagePhotos(album.spreads[i]), guide);
  const beside = [page + 1, page - 1].filter((i) => i > 0 && i < album.spreads.length);
  if (page < 1) return 'full';
  for (const i of beside) {
    const [from, to] = more ? [i, page] : [page, i];
    const [giving, taking] = [on(from), on(to)];
    if (giving.length < 2 || !taking.length || taking.length >= MAX_ON_PAGE) continue;
    const moved = sendToPage(album, [from > to ? giving[0] : giving.at(-1)!], to, guide);
    if (moved && moved !== 'full') return { album: moved.album, page, other: i };
  }
  return 'full';
}

/** "פריסה אחרת": the same photos in the next of the layouts that fit them; null = there is no other. */
export function nextLayout(album: Album, page: number, guide: Guide): Album | null {
  const s = album.spreads[page];
  if (!s || !pagePhotos(s).length || pagePhotos(s).length > MAX_ON_PAGE) return null;
  const plain = { ...s, chapter: page === 0 ? OPENING : s.chapter === OPENING ? undefined : s.chapter };
  const list = layoutChoices({ ...album, spreads: [plain] }, 0, guide);
  const now = list.findIndex((c) => c.on);
  const next = list[(now + 1) % list.length];
  if (!next || next.on) return null;
  const { chapter: _chapter, ...rest } = next.spread;
  const laid = page === 0 ? asBefore(s, next.spread) : { ...rest, ...(s.chapter ? { chapter: s.chapter } : {}) };
  return withLayouts({ ...album, spreads: album.spreads.map((x, i) => (i === page ? laid : x)) });
}

/** The largest album this couple may design by themselves. */
export const mostPages = (album: Album, included: number, capped: boolean): number => (capped ? Math.min(included, albumSize(album.size).maxSpreads) : albumSize(album.size).maxSpreads);
