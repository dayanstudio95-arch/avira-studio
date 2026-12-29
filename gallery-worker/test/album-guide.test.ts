import { describe, expect, it } from 'vitest';
import { albumPrice, checkAlbum, crossesFold, MAX_ALBUM_BYTES, slotAspect, albumSize, template, usedPhotos, type Album } from '../shared/album';
import {
  addPage, addPhoto, adoptAlbum, canGuide, chapterOfPhoto, chooseLayout, chosenCount, chosenIn, cleanGuide, cropPhoto, dropEmpty, emptyPages, enlargePhoto, freePages, homeOfPhoto, layoutChoices,
  makeGuide, makeRoom, MAX_PER_PAGE, moveToPage, OPENING, pageOf, pagePhotos, pagesFor, pagesOf, pagesShort, placedAs, priceOf, putOn, putOnPage, removePage, removePhoto, setChosen, shareOut, startAlbum, swapPhoto, swapShape, takeOff, tradePlaces,
  movePhotos, moveToNewPage, pageNeed, roomOn, sparePhotos, takeFromPage,
  type Guide,
} from '../shared/album-guide';
import { hasMargins, isTall, mixOf, pageLayouts } from '../shared/page-layouts';

// A small random that repeats itself, so a failure can be run again.
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

const SETS = ['טיזר', 'התארגנות', 'צילומי חוץ', 'אולם', 'משפחות', 'טקס חופה', 'מסיבה', 'בחירת אלבום'].map((name, i) => ({ id: `s${i}`, name }));
const COUNTS = [12, 60, 80, 20, 70, 60, 120, 3];

/** A wedding: photos set after set in time, the teaser copies of photos in the other sets, the price list with no time. */
function wedding(skip: string[] = []) {
  const photos: { key: string; ar: number; set: string }[] = [];
  const times: Record<string, number> = {};
  const r = rng(7);
  let n = 0;
  const add = (set: string, ar: number, t?: number) => {
    const key = (n++).toString(16).padStart(8, '0');
    photos.push({ key, ar, set });
    if (t) times[key] = t;
    return key;
  };
  let t = 1_000_000;
  const inner: { set: string; ar: number; t: number }[] = [];
  SETS.forEach((s, i) => {
    if (s.name === 'טיזר' || s.name === 'בחירת אלבום' || skip.includes(s.name)) return;
    for (let k = 0; k < COUNTS[i]; k++) inner.push({ set: s.id, ar: r() < 0.5 ? 0.667 : 1.5, t: (t += 1000) });
  });
  for (let k = 0; k < COUNTS[0]; k++) {
    const p = inner[Math.floor((k * inner.length) / COUNTS[0])];
    add('s0', p.ar, p.t);
  }
  for (const p of inner) add(p.set, p.ar, p.t);
  add('s7', 0.7);
  return { photos, times };
}

const guideOf = (skip: string[] = []): Guide => makeGuide({ ...wedding(skip), sets: SETS.filter((s) => !skip.includes(s.name)), coupleName: 'נועה & איתי', date: '24.9.26' });

const keysOf = (g: Guide, id: string) => g.chapters.find((c) => c.id === id)!.photos.map((p) => p.key);
const MOST = 30;
const ok = (a: Album | 'full' | null): Album => {
  if (!a || a === 'full') throw new Error('full');
  return a;
};
/** The next of a page's layouts, as a couple that tries them one by one. */
const nextLayout = (a: Album, page: number, g: Guide): Album => {
  const list = layoutChoices(a, page, g);
  return list.length < 2 ? a : chooseLayout(a, page, list[(list.findIndex((c) => c.on) + 1) % list.length].spread);
};
/** `n` photos of a chapter, spread over it. */
const some = (g: Guide, id: string, n: number) => {
  const keys = keysOf(g, id);
  return Array.from({ length: n }, (_, i) => keys[Math.floor((i * keys.length) / n)]);
};
const choose = (a: Album, g: Guide, id: string, n: number, most = MOST) => ok(setChosen(a, id, some(g, id, n), g, most));
/** A whole album: a wide and a tall photo beside the names, and photos of every chapter. */
const whole = (g: Guide) => {
  const open = keysOf(g, OPENING);
  let a = ok(setChosen(startAlbum(g), OPENING, [open.find((k) => g.ars.get(k)! > 1)!, open.find((k) => g.ars.get(k)! < 1)!], g, MOST));
  for (const c of g.chapters) if (c.id !== OPENING) a = ok(setChosen(a, c.id, some(g, c.id, 20).filter((k) => !placedAs(a, g, k)), g, MOST));
  return a;
};
const counts = (a: Album, id: string) => pagesOf(a, id).map((i) => pagePhotos(a.spreads[i]).length);

/** What is true of every album the couple can reach. */
function sound(album: Album, g: Guide) {
  const all = album.spreads.flatMap(pagePhotos);
  expect(new Set(all).size).toBe(all.length);
  for (const s of album.spreads) {
    const n = pagePhotos(s).length;
    // No page with a hole: a page is empty, or every slot has a photo.
    if (n > 0) expect(s.fills.every((f) => f.photo)).toBe(true);
    expect(s.fills.length).toBe(template(s.template).slots.length);
  }
  for (const c of g.chapters) {
    // Pages of a chapter are together, and none is overfull or empty (but the opening's).
    const own = pagesOf(album, c.id);
    if (own.length) expect(own.at(-1)! - own[0]).toBe(own.length - 1);
    for (const n of counts(album, c.id)) expect(n).toBeLessThanOrEqual(c.id === OPENING ? 3 : MAX_PER_PAGE);
    if (c.id !== OPENING) expect(Math.min(1, ...counts(album, c.id))).toBe(1);
    // The pages the couple didn't arrange tell the chapter in the order it happened.
    const loose = pagesOf(album, c.id).filter((i) => !album.spreads[i].fixed).map((i) => pagePhotos(album.spreads[i]).map((k) => g.rank.get(k)!));
    for (let i = 1; i < loose.length; i++) if (loose[i].length && loose[i - 1].length) expect(Math.max(...loose[i - 1])).toBeLessThan(Math.min(...loose[i]));
  }
  // The server keeps it as it is.
  const r = checkAlbum(JSON.parse(JSON.stringify(album)), new Set(g.ars.keys()));
  expect(r.cut).toEqual([]);
  expect(r.dropped).toBe(0);
  expect(r.album.spreads).toEqual(JSON.parse(JSON.stringify(album.spreads)));
  expect(r.album.guided).toBe(true);
  for (const s of r.album.spreads) expect(s.template.startsWith('c_') ? r.album.custom!.some((t) => t.id === s.template) : true).toBe(true);
}

describe('page layouts made for the photos', () => {
  const size = albumSize();
  const loss = (l: ReturnType<typeof pageLayouts>[number], ars: Map<string, number>) =>
    Math.max(...l.template.slots.map((r, i) => 1 - Math.min(slotAspect(r, size) / ars.get(l.keys[i])!, ars.get(l.keys[i])! / slotAspect(r, size))));

  it('every mix of 1 to 10 portrait and landscape photos: all in, inside the page, little cut, none on another', () => {
    for (let n = 1; n <= 10; n++)
      for (let port = 0; port <= n; port++) {
        const photos = Array.from({ length: n }, (_, i) => ({ key: `k${i}`, ar: i < port ? 0.667 : 1.5 })).sort((a, b) => ((a.key + n).charCodeAt(1) * 7) % 5 - ((b.key + n).charCodeAt(1) * 7) % 5);
        const ars = new Map(photos.map((p) => [p.key, p.ar]));
        const [best] = pageLayouts(photos);
        expect([...best.keys].sort()).toEqual([...ars.keys()].sort());
        // A single wide photo goes over the whole page; one or two tall ones alone keep the white around them.
        expect(loss(best, ars), `${n} photos, ${port} portrait`).toBeLessThan(n === 1 ? 0.45 : 0.3);
        const alone = port === n && n < 3;
        for (const l of pageLayouts(photos)) expect(hasMargins(l.template), `${n} photos, ${port} portrait`).toBe(alone);
        const s = best.template.slots;
        for (const [i, a] of s.entries()) {
          expect(a.x >= -0.001 && a.y >= -0.001 && a.x + a.w <= 1.001 && a.y + a.h <= 1.001).toBe(true);
          for (const b of s.slice(i + 1)) expect(a.x + a.w <= b.x + 0.001 || b.x + b.w <= a.x + 0.001 || a.y + a.h <= b.y + 0.001 || b.y + b.h <= a.y + 0.001).toBe(true);
          // Three tall photos fill a page only with the middle one on the fold (the page asks for another photo).
          if (crossesFold(a) && n > 1 && !(n === 3 && port === 3)) expect(Math.abs((0.5 - a.x) / a.w - 0.5)).toBeGreaterThan(0.2);
        }
      }
  });

  it('the opening keeps a white panel for the names, and the same photos always give the same page', () => {
    for (const ars of [[1.5], [0.667], [1.5, 0.667], [0.667, 0.667, 0.667], [1.5, 1.5, 1.5]]) {
      const photos = ars.map((ar, i) => ({ key: `o${i}`, ar }));
      const [l] = pageLayouts(photos, { opening: true });
      expect(l.template.panels).toHaveLength(1);
      const p = l.template.panels[0];
      for (const r of l.template.slots) expect(r.x + r.w).toBeLessThanOrEqual(p.x + 0.001);
      expect(pageLayouts(photos.map((x) => ({ ...x })), { opening: true })[0].template.id).toBe(l.template.id);
    }
    expect(pageLayouts([])).toEqual([]);
    expect(pageLayouts(Array.from({ length: 13 }, (_, i) => ({ key: `m${i}`, ar: 1.5 })))[0].template.slots).toHaveLength(13);
  });
});

describe('the chapters', () => {
  it('a gallery with all the sets: in the wedding order, the price list left out; a missing set is left out', () => {
    const g = guideOf();
    expect(g.chapters.map((c) => c.id)).toEqual([OPENING, 'prep', 'outdoor', 'venue', 'families', 'chuppah', 'party']);
    expect(g.chapters.slice(1).map((c) => c.photos.length)).toEqual(COUNTS.slice(1, 7));
    expect(guideOf(['אולם', 'משפחות']).chapters.map((c) => c.id)).toEqual([OPENING, 'prep', 'outdoor', 'chuppah', 'party']);
    expect(cleanGuide({ all: true, plan: [] })).toEqual({ all: true });
    expect(cleanGuide(null)).toEqual({ all: false });
  });

  it('a set the studio named itself is a chapter of its own, before the party', () => {
    const w = wedding();
    const g = makeGuide({ ...w, sets: SETS.map((s) => (s.name === 'אולם' ? { ...s, name: 'קבלת פנים' } : s)), coupleName: 'x', date: '' });
    expect(g.chapters.map((c) => c.name)).toEqual(['פתיחה', 'התארגנות', 'צילומי חוץ', 'משפחות', 'טקס חופה', 'קבלת פנים', 'מסיבה']);
  });
});

describe('building the album', () => {
  it('a new album: only the opening with the names, nothing to pay', () => {
    const g = guideOf();
    const a = startAlbum(g);
    sound(a, g);
    expect(a.spreads).toHaveLength(1);
    expect(emptyPages(a)).toEqual([0]);
    expect(a.spreads[0].texts.map((t) => t.text)).toEqual(['נועה & איתי', '24.9.26']);
    expect(priceOf(a, { extraSpreadPrice: 45, includedSpreads: 30 })).toMatchObject({ extra: 0, cost: 0, next: 0, spare: 29 });
    expect(dropEmpty(a)).toBe(a);
    expect(dropEmpty(a, true).spreads).toEqual([]);
  });

  it('the opening: up to three photos, its font stays through every layout, a photo of a chapter moves there', () => {
    const g = guideOf();
    const open = keysOf(g, OPENING);
    const two = [open.find((k) => g.ars.get(k)! > 1)!, open.find((k) => g.ars.get(k)! < 1)!];
    const a = ok(setChosen(startAlbum(g), OPENING, two, g, MOST));
    const lettered = { ...a, spreads: a.spreads.map((s) => ({ ...s, texts: s.texts.map((t) => ({ ...t, font: 'David Libre', size: t.size * 1.2 })) })) };
    const choices = layoutChoices(lettered, 0, g);
    expect(choices.length).toBeGreaterThan(1);
    expect(choices.filter((c) => c.on).length).toBe(1);
    for (const c of choices) {
      const next = chooseLayout(lettered, 0, c.spread);
      sound(next, g);
      expect(pagePhotos(next.spreads[0]).sort()).toEqual([...two].sort());
      expect(next.spreads[0].texts.map((t) => [t.text, t.font])).toEqual([['נועה & איתי', 'David Libre'], ['24.9.26', 'David Libre']]);
    }
    const own = keysOf(g, 'outdoor').filter((k) => !g.twin.has(k));
    let b = ok(addPhoto(a, 'outdoor', own[0], g, MOST));
    b = ok(addPhoto(b, OPENING, own[0], g, MOST));
    expect(pagesOf(b, 'outdoor')).toEqual([]);
    expect(chosenIn(b, OPENING)).toHaveLength(3);
    expect(addPhoto(b, OPENING, own[1], g, MOST)).toBe('full');
    // Empty again: its page and its names wait.
    const none = [...chosenIn(b, OPENING)].reduce((x, k) => removePhoto(x, k, g, MOST), b);
    expect(none.spreads).toHaveLength(1);
    expect(none.spreads[0].texts).toHaveLength(2);
  });

  it('any number of photos is right: the pages follow it, by the time the photos were taken', () => {
    const g = guideOf();
    expect([0, 1, 3, 5, 6, 20, 21].map(pagesFor)).toEqual([0, 1, 1, 1, 2, 4, 5]);
    let a = startAlbum(g);
    const prep = keysOf(g, 'prep');
    for (const k of [...prep.slice(10, 13)].reverse()) a = ok(addPhoto(a, 'prep', k, g, MOST));
    expect(counts(a, 'prep')).toEqual([3]);
    a = choose(a, g, 'party', 20);
    expect(counts(a, 'party')).toHaveLength(4);
    // A chapter chosen later takes its place in the wedding.
    a = choose(a, g, 'outdoor', 7);
    expect(a.spreads.map((s) => s.chapter)).toEqual([OPENING, 'prep', 'outdoor', 'outdoor', 'party', 'party', 'party', 'party']);
    sound(a, g);
    a = removePhoto(removePhoto(a, some(g, 'outdoor', 7)[3], g, MOST), some(g, 'outdoor', 7)[4], g, MOST);
    expect(counts(a, 'outdoor')).toEqual([5]);
    for (const k of chosenIn(a, 'prep')) a = removePhoto(a, k, g, MOST);
    expect(pagesOf(a, 'prep')).toEqual([]);
    sound(a, g);
  });

  it('never past the included pages by itself: closer photos first, then a page with its price', () => {
    const g = guideOf();
    const ordering = { extraSpreadPrice: 45, includedSpreads: 10 };
    const most = freePages(startAlbum(g), ordering);
    expect(most).toBe(10);
    let a = choose(startAlbum(g), g, 'prep', 20, most);
    a = choose(a, g, 'party', 30, most);
    // The opening's page is kept for it: 1 + 4 + 5.
    expect(a.spreads).toHaveLength(10);
    expect(counts(a, 'party')).toHaveLength(5);
    expect(pagesShort(a, 'party')).toBe(1);
    expect(priceOf(a, ordering)).toMatchObject({ extra: 0, cost: 0, next: 45 });
    sound(a, g);
    const more = ok(addPage(a, 'party', g));
    expect(counts(more, 'party')).toHaveLength(6);
    expect(priceOf(more, ordering)).toMatchObject({ pages: 11, extra: 1, cost: 45, next: 45 });
    expect(albumPrice(more, 45, 10)).toEqual({ extraSpreads: 1, extraCost: 45 });
    expect(addPage(more, 'party', g)).toBeNull();
    // The page they added stays while the chapter goes on, and can be taken off again.
    expect(counts(removePhoto(more, chosenIn(more, 'party')[0], g, most), 'party')).toHaveLength(6);
    expect(counts(ok(removePage(more, 'party', g)), 'party')).toEqual(counts(a, 'party'));
    // Every page of the chapter is full: no photo goes in without a page.
    a = choose(a, g, 'party', 40, most);
    const free = keysOf(g, 'party').find((k) => !placedAs(a, g, k))!;
    expect(addPhoto(a, 'party', free, g, most)).toBe('full');
    const grown = ok(addPhoto(a, 'party', free, g, a.spreads.length + 1));
    expect(grown.spreads).toHaveLength(11);
    sound(grown, g);
  });

  it('the first chapters took every page: the last one gets some when the others close up, and nothing is lost', () => {
    const g = guideOf();
    let a = startAlbum(g);
    for (const [id, n] of [['prep', 40], ['outdoor', 60], ['families', 45]] as const) a = choose(a, g, id, n);
    expect(a.spreads).toHaveLength(30);
    const [first] = keysOf(g, 'party');
    expect(addPhoto(a, 'party', first, g, MOST)).toBe('full');
    const roomy = ok(makeRoom(a, 'party', g));
    expect(roomy.spreads).toHaveLength(26);
    expect(chosenCount(roomy)).toBe(chosenCount(a));
    sound(roomy, g);
    expect(ok(addPhoto(roomy, 'party', first, g, MOST)).spreads).toHaveLength(27);
    expect(makeRoom(startAlbum(g), 'party', g)).toBeNull();
  });

  it('no price set: no pages above the included ones; no album orders at all: no charge; never past the largest album', () => {
    const g = guideOf();
    expect(freePages({ size: g.size }, null)).toBe(60);
    expect(freePages({ size: g.size }, { includedSpreads: null })).toBe(30);
    let a = startAlbum(g);
    for (const [id, n] of [['prep', 60], ['outdoor', 80], ['families', 70], ['party', 120]] as const) a = choose(a, g, id, n, 60);
    expect(a.spreads).toHaveLength(60);
    expect(addPage(a, 'party', g)).toBeNull();
    expect(priceOf(a, null)).toMatchObject({ next: null, cost: null });
    expect(priceOf(choose(startAlbum(g), g, 'party', 5), { extraSpreadPrice: null, includedSpreads: 2 }).next).toBeNull();
    sound(a, g);
  });

  it('hearts marked before are in their chapters; very many share the pages, and no chapter is left out', () => {
    const g = guideOf();
    const few = startAlbum(g, [...keysOf(g, 'outdoor').slice(0, 12), ...keysOf(g, 'prep').slice(0, 4), 'ffffffff'], MOST);
    expect([counts(few, 'prep'), counts(few, 'outdoor')]).toEqual([[4], [5, 3, 4]]);
    sound(few, g);
    const all = g.chapters.flatMap((c) => (c.id === OPENING ? [] : c.photos.map((p) => p.key)));
    const many = startAlbum(g, all, MOST);
    expect(many.spreads.length).toBe(30);
    for (const c of g.chapters) expect(pagesOf(many, c.id).length).toBeGreaterThan(0);
    expect(chosenCount(many)).toBeGreaterThan(200);
    sound(many, g);
  });

  it('a heart on a teaser photo goes to the chapter of its moment, once', () => {
    const g = guideOf();
    const star = [...g.stars][5];
    const teaser = g.twin.get(star)!;
    expect(chapterOfPhoto(g, teaser)).toBe(chapterOfPhoto(g, star));
    const a = startAlbum(g, [teaser, star]);
    expect(chosenCount(a)).toBe(1);
    const b = ok(addPhoto(startAlbum(g), homeOfPhoto(g, teaser), teaser, g, MOST));
    expect(placedAs(b, g, star)).toBe(teaser);
    expect(placedAs(startAlbum(g), g, star)).toBe('');
  });

  it('a draft from before (empty pages waiting): they go, the rest stays until its chapter is changed', () => {
    const g = guideOf();
    const a = choose(startAlbum(g), g, 'prep', 10);
    const blank = { ...a.spreads[0], id: 'old', chapter: 'party', cap: 7 };
    const old = { ...a, spreads: [...a.spreads, blank, { ...blank, id: 'old2' }] };
    expect(dropEmpty(old).spreads).toEqual(a.spreads);
  });
});

describe('full pages, as the printed albums (§12קפה)', () => {
  const g = guideOf();
  const shapes = (keys: string[]) => {
    const tall = keys.filter((k) => isTall(g.ars.get(k)!)).length;
    return [tall, keys.length - tall] as const;
  };
  const ofShape = (id: string, tall: boolean, n: number) => keysOf(g, id).filter((k) => isTall(g.ars.get(k)!) === tall && !g.twin.has(k)).slice(0, n);
  /** One page of the chapter, with exactly these photos. */
  const pageOfThese = (tall: number, wide: number) => ok(setChosen(startAlbum(g), 'outdoor', [...ofShape('outdoor', true, tall), ...ofShape('outdoor', false, wide)], g, 2));

  it('the mixes his albums are made of fill a page, and the ones they almost never have do not', () => {
    for (const [t, w] of [[4, 0], [2, 1], [5, 0], [1, 3], [3, 2], [2, 3], [0, 6], [2, 4], [6, 0], [5, 1], [0, 2], [7, 0], [0, 5], [1, 6], [0, 8]]) expect(mixOf(t, w).fits, `${t} tall ${w} wide`).toBe(true);
    for (const [t, w] of [[1, 0], [0, 1], [2, 0], [1, 1], [3, 0], [1, 2], [0, 3], [2, 2]]) expect(mixOf(t, w).fits, `${t} tall ${w} wide`).toBe(false);
  });

  it('the photos are shared out so that the pages fill, in their order, none lost, none too full', () => {
    let good = 0;
    let all = 0;
    for (const c of g.chapters.slice(1))
      for (const n of [1, 2, 7, 13, 20, 41]) {
        const keys = keysOf(g, c.id).slice(0, n);
        for (const pages of [pagesFor(keys.length), Math.ceil(keys.length / MAX_PER_PAGE), Math.min(keys.length, pagesFor(keys.length) + 1)]) {
          const out = shareOut(keys, pages, g);
          expect(out).toHaveLength(pages);
          expect(out.flat()).toEqual(keys);
          for (const p of out) expect(p.length >= 1 && p.length <= MAX_PER_PAGE).toBe(true);
          if (keys.length > 10 && pages === pagesFor(keys.length)) for (const p of out) (all++, mixOf(...shapes(p)).fits && good++);
        }
      }
    expect(good / all).toBeGreaterThan(0.97);
    expect(shareOut([], 0, g)).toEqual([]);
  });

  it('no page of a new album has white margins', () => {
    const a = whole(g);
    for (const s of a.spreads.slice(1)) if (pagePhotos(s).length > 2) expect(hasMargins(template(s.template))).toBe(false);
  });

  it('three tall photos: one more tall photo, or one of them changed for a wide one; then nothing is missing', () => {
    const a = pageOfThese(3, 0);
    const need = pageNeed(a, 1, g)!;
    expect(need.add).toMatchObject({ tall: 1, wide: 0 });
    expect(need.add!.photos.every((p) => isTall(p.ar) && pageOf(a, p.key) < 0)).toBe(true);
    expect(need.swap!.to).toBe('wide');
    expect(pageNeed(ok(putOnPage(a, need.add!.photos[0].key, 1, g)), 1, g)).toBeNull();
    const [first] = pagePhotos(a.spreads[1]);
    const b = swapShape(a, 1, need.swap!.photos[0].key, g, first);
    expect(shapes(pagePhotos(b.spreads[1]))).toEqual([2, 1]);
    expect(pageOf(b, first)).toBe(-1);
    expect(pageNeed(b, 1, g)).toBeNull();
    sound(b, g);
  });

  it('every page that lacks something gets there by what it is offered', () => {
    for (let n = 1; n <= MAX_PER_PAGE; n++)
      for (let tall = 0; tall <= n; tall++) {
        let a = pageOfThese(tall, n - tall);
        expect(pageNeed(a, 1, g) === null).toBe(mixOf(tall, n - tall).fits);
        for (let step = 0; step < 2; step++) {
          const need = pageNeed(a, 1, g);
          if (need?.add) a = ok(putOnPage(a, need.add.photos[0].key, 1, g));
          else if (need) a = swapShape(a, 1, need.swap!.photos[0].key, g);
        }
        expect(pageNeed(a, 1, g), `${tall} tall of ${n}`).toBeNull();
      }
    const a = pageOfThese(3, 0);
    expect(pageNeed(a, 0, g)).toBeNull();
    expect(pageNeed(a, 9, g)).toBeNull();
    // A chapter with nothing left has nothing to offer.
    const bare = { ...g, chapters: g.chapters.map((c) => ({ ...c, photos: c.photos.filter((p) => pageOf(a, p.key) >= 0) })) };
    expect(pageNeed(a, 1, bare)).toBeNull();
  });
});

describe('what the couple does with a page', () => {
  const g = guideOf();
  const start = choose(startAlbum(g), g, 'party', 35, 6);
  const page = pagesOf(start, 'party')[1];

  it('another layout: the same photos, and it comes around again', () => {
    let a = start;
    const seen = new Set<string>();
    for (let i = 0; i < 9; i++) {
      a = nextLayout(a, page, g);
      seen.add(a.spreads[page].template);
      expect(pagePhotos(a.spreads[page]).sort()).toEqual(pagePhotos(start.spreads[page]).sort());
    }
    expect(seen.size).toBeGreaterThan(1);
    expect(a.spreads[page].fixed).toBe(true);
    sound(a, g);
  });

  it('enlarge gives the photo clearly more space', () => {
    const area = (a: Album, k: string) => {
      const s = a.spreads[page];
      const r = template(s.template).slots[s.fills.findIndex((f) => f.photo === k)];
      return r.w * r.h;
    };
    const small = pagePhotos(start.spreads[page]).sort((x, y) => area(start, x) - area(start, y))[0];
    const a = enlargePhoto(start, page, small, g)!;
    expect(area(a, small)).toBeGreaterThan(area(start, small) * 1.15);
    sound(a, g);
  });

  it('swap changes that page only, and it stays as arranged when the chapter goes on', () => {
    const [first] = pagePhotos(start.spreads[page]);
    const other = sparePhotos(start, 'party', g);
    expect(other.some((p) => pageOf(start, p.key) >= 0)).toBe(false);
    const a = swapPhoto(start, page, first, other[0].key, g);
    expect(pageOf(a, first)).toBe(-1);
    expect(pageOf(a, other[0].key)).toBe(page);
    a.spreads.forEach((s, i) => i !== page && expect(s).toEqual(start.spreads[i]));
    let b = a;
    for (const p of other.slice(1, 9)) b = ok(addPhoto(b, 'party', p.key, g, MOST));
    expect(b.spreads.find((s) => s.id === a.spreads[page].id)).toEqual(a.spreads[page]);
    expect(chosenIn(b, 'party')).toHaveLength(43);
    sound(b, g);
    // Taken off, one after the other, down to nothing.
    for (const k of chosenIn(b, 'party')) sound((b = removePhoto(b, k, g, MOST)), g);
    expect(b.spreads).toHaveLength(1);
  });

  it('every page arranged by hand: a few more photos join them, many more get a page', () => {
    let a = choose(startAlbum(g), g, 'chuppah', 9);
    for (const i of pagesOf(a, 'chuppah')) a = nextLayout(a, i, g);
    const rest = keysOf(g, 'chuppah').filter((k) => !placedAs(a, g, k));
    const one = ok(addPhoto(a, 'chuppah', rest[0], g, MOST));
    expect(counts(one, 'chuppah').reduce((x, y) => x + y)).toBe(10);
    expect(pagesOf(one, 'chuppah')).toHaveLength(2);
    const two = ok(addPhoto(one, 'chuppah', rest[1], g, MOST));
    expect(pagesOf(two, 'chuppah')).toHaveLength(3);
    sound(two, g);
  });

  it('the tray: a tap adds to this page, taking off changes this page only, and both stay when the chapter goes on', () => {
    const spare = sparePhotos(start, 'party', g);
    expect(spare).toHaveLength(keysOf(g, 'party').length - 35);
    expect(spare.some((p) => placedAs(start, g, p.key))).toBe(false);
    const small = ok(moveToPage(start, pagePhotos(start.spreads[page])[0], page + 1, g));
    const a = ok(putOnPage(small, spare[0].key, page, g));
    expect(pageOf(a, spare[0].key)).toBe(page);
    expect(sparePhotos(a, 'party', g)).toHaveLength(spare.length - 1);
    a.spreads.forEach((s, i) => i !== page && expect(s).toBe(small.spreads[i]));
    expect(putOnPage(a, spare[0].key, page, g)).toBe(a);
    let full = a;
    for (const p of spare.slice(1, 1 + MAX_PER_PAGE - pagePhotos(a.spreads[page]).length)) full = ok(putOnPage(full, p.key, page, g));
    expect(putOnPage(full, spare[20].key, page, g)).toBe('full');
    sound(full, g);
    const b = takeFromPage(a, spare[0].key, g);
    expect(b.spreads).toHaveLength(a.spreads.length);
    expect(b.spreads[page].fixed).toBe(true);
    b.spreads.forEach((s, i) => i !== page && expect(s).toBe(a.spreads[i]));
    sound(b, g);
    // The last one: the page is empty, for the couple it goes.
    let c = b;
    for (const k of pagePhotos(b.spreads[page])) c = takeFromPage(c, k, g);
    expect(emptyPages(c)).toEqual([0, page]);
    expect(dropEmpty(c).spreads).toHaveLength(b.spreads.length - 1);
  });

  it('the studio: a photo off or on changes its page only, and the number of pages stays', () => {
    const [k] = pagePhotos(start.spreads[page]);
    const a = takeOff(start, k, g);
    expect(pagePhotos(a.spreads[page])).toHaveLength(6);
    a.spreads.forEach((s, i) => i !== page && expect(s).toBe(start.spreads[i]));
    const b = ok(putOn(a, 'party', k, g));
    expect(b.spreads).toHaveLength(start.spreads.length);
    expect(pageOf(b, k)).toBeGreaterThan(0);
    let c = start;
    for (const x of pagePhotos(start.spreads[page])) c = takeOff(c, x, g);
    expect(emptyPages(c)).toEqual([0, page]);
    expect(pageOf(ok(putOn(c, 'party', k, g)), k)).toBe(page);
    expect(putOn(start, 'prep', keysOf(g, 'prep')[0], g)).toBe('full');
  });

  it('a photo the studio hid since leaves its page closed up, not an empty frame', () => {
    const [gone] = pagePhotos(start.spreads[page]);
    const less = { ...g, ars: new Map([...g.ars].filter(([k]) => k !== gone)) };
    const a = adoptAlbum(start, less);
    expect(pageOf(a, gone)).toBe(-1);
    expect(chosenCount(a)).toBe(chosenCount(start) - 1);
    sound(a, g);
  });

  it('back from the full editor: a page added there joins its chapter, what was arranged there stays', () => {
    const t = start.spreads[page];
    const plain = { id: 'new', template: 't03', fills: t.fills.slice(0, 4).map(() => ({ photo: '', zoom: 1, cx: 0.5, cy: 0.5 })), texts: [] };
    const a = adoptAlbum({ ...start, spreads: [...start.spreads.slice(0, page + 1), plain, ...start.spreads.slice(page + 1)] }, g);
    expect(a.spreads[page + 1]).toMatchObject({ chapter: 'party', cap: 4, fixed: false });
    expect(adoptAlbum(start, g)).toBe(start);
    expect(adoptAlbum({ ...start, spreads: [start.spreads[0], plain, ...start.spreads.slice(1)] }, g).spreads[1].chapter).toBe('prep');
  });
});

it('a long random session keeps the album sound', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const g = guideOf(seed % 2 ? [] : ['אולם']);
    const r = rng(seed);
    const pick = <T,>(l: T[]) => l[Math.floor(r() * l.length)];
    const most = seed % 3 ? 12 : 30;
    let a = startAlbum(g, keysOf(g, 'families').slice(0, seed * 9), most);
    for (let step = 0; step < 160; step++) {
      const c = pick(g.chapters).id;
      const used = [...usedPhotos(a)];
      const op = r();
      const was = a.spreads.length;
      if (op < 0.55) {
        const free = keysOf(g, c).filter((k) => !used.includes(k) && !used.includes(g.twin.get(k) ?? ''));
        const next = free.length ? addPhoto(a, c, pick(free), g, most) : 'full';
        if (next !== 'full') a = next;
        // A page above the included ones is only ever added on purpose.
        expect(a.spreads.length).toBeLessThanOrEqual(Math.max(most, was));
      } else if (op < 0.68 && used.length) a = removePhoto(a, pick(used), g, most);
      else if (op < 0.72) a = addPage(a, c, g) ?? a;
      else if (op < 0.76) a = removePage(a, c, g) ?? a;
      else if (used.length) {
        const k = pick(used);
        const p = pageOf(a, k);
        if (op < 0.79) {
          const o = sparePhotos(a, a.spreads[p].chapter!, g);
          const next = o.length ? putOnPage(a, pick(o).key, p, g) : 'full';
          if (next !== 'full') a = next;
        } else if (op < 0.81) a = dropEmpty(takeFromPage(a, k, g));
        else if (op < 0.84) a = nextLayout(a, p, g);
        else if (op < 0.88) a = enlargePhoto(a, p, k, g) ?? a;
        else if (op < 0.94) {
          const o = sparePhotos(a, a.spreads[p].chapter!, g);
          if (o.length) a = swapPhoto(a, p, k, o[0].key, g);
        } else {
          const same = chosenIn(a, a.spreads[p].chapter!);
          a = op < 0.97 ? tradePlaces(a, k, pick(same), g) : a;
          if (op > 0.98) {
            const some = pagePhotos(a.spreads[pageOf(a, k)]).filter((x) => x === k || r() < 0.4);
            const at = a.spreads.length;
            const next = moveToNewPage(a, some, g);
            if (next) expect((a = next.album).spreads).toHaveLength(at + 1);
          }
          const to = moveToPage(a, k, pick(pagesOf(a, a.spreads[pageOf(a, k)].chapter!)), g);
          if (to !== 'full') a = dropEmpty(to);
        }
      }
      if (step % 10 === 9) sound(a, g);
    }
  }
});

describe('dragging a photo onto another, and moving it in its frame', () => {
  const g = guideOf();
  const full = whole(g);
  const mid = (a: Album, key: string) => {
    const s = a.spreads[pageOf(a, key)];
    const r = template(s.template).slots[s.fills.findIndex((f) => f.photo === key)];
    return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  };
  const cut = (a: Album, i: number) =>
    Math.max(...a.spreads[i].fills.map((f, k) => {
      const at = slotAspect(template(a.spreads[i].template).slots[k], albumSize(g.size));
      return 1 - Math.min(at / g.ars.get(f.photo)!, g.ars.get(f.photo)! / at);
    }));

  it('on one page: every pair changes places, the same photos stay, no other page is touched', () => {
    let nearer = 0;
    let all = 0;
    for (const id of ['outdoor', 'families', 'party'])
      for (const page of pagesOf(full, id).slice(0, 2)) {
        const keys = pagePhotos(full.spreads[page]);
        for (const x of keys)
          for (const y of keys) {
            if (x === y) continue;
            const a = tradePlaces(full, x, y, g);
            expect(pagePhotos(a.spreads[page]).sort()).toEqual([...keys].sort());
            a.spreads.forEach((s, i) => i !== page && expect(s).toBe(full.spreads[i]));
            expect(a.spreads[page].fixed).toBe(true);
            expect(cut(a, page)).toBeLessThan(0.62);
            const [from, to, now] = [mid(full, x), mid(full, y), mid(a, x)];
            all++;
            if (Math.hypot(now.x - to.x, now.y - to.y) < Math.hypot(from.x - to.x, from.y - to.y)) nearer++;
          }
      }
    expect(nearer / all).toBeGreaterThan(0.95);
  });

  it('two photos of the same shape take exactly each other\'s place, and back again', () => {
    const twins = (i: number) => pagePhotos(full.spreads[i]).filter((k, _n, l) => g.ars.get(k) === g.ars.get(l[0]));
    const page = pagesOf(full, 'party').find((i) => twins(i).length > 1)!;
    const s = full.spreads[page];
    const [x, y] = twins(page);
    const a = tradePlaces(full, x, y, g);
    expect(a.spreads[page].template).toBe(s.template);
    expect(mid(a, x)).toEqual(mid(full, y));
    expect(mid(a, y)).toEqual(mid(full, x));
    expect(pagePhotos(tradePlaces(a, x, y, g).spreads[page])).toEqual(pagePhotos(s));
    sound(a, g);
  });

  it('between pages, of two chapters too: only those two pages change and the totals stay', () => {
    const [i, k] = [pagesOf(full, 'outdoor')[0], pagesOf(full, 'party')[1]];
    for (const x of pagePhotos(full.spreads[i]))
      for (const y of pagePhotos(full.spreads[k])) {
        const a = tradePlaces(full, x, y, g);
        expect([pageOf(a, x), pageOf(a, y)]).toEqual([k, i]);
        expect(chosenCount(a)).toBe(chosenCount(full));
        a.spreads.forEach((s, n) => n !== i && n !== k && expect(s).toBe(full.spreads[n]));
        for (const s of [a.spreads[i], a.spreads[k]]) expect(s.fills.every((f) => f.photo)).toBe(true);
      }
  });

  it('onto a page: the photo goes there, and a full page says so', () => {
    const [i, k] = pagesOf(full, 'families');
    const [x] = pagePhotos(full.spreads[i]);
    const a = moveToPage(full, x, k, g) as Album;
    expect(a).not.toBe('full');
    expect(pageOf(a, x)).toBe(k);
    expect(pagePhotos(a.spreads[i])).toHaveLength(pagePhotos(full.spreads[i]).length - 1);
    let b: Album | 'full' = a;
    for (const key of pagePhotos(full.spreads[pagesOf(full, 'party')[0]])) if (b !== 'full') b = moveToPage(b, key, k, g);
    expect(b).toBe('full');
    // The last photo of a page leaves a plain empty page, which goes.
    const six = choose(startAlbum(g), g, 'party', 6);
    let c: Album = six;
    for (const key of pagePhotos(six.spreads[1])) c = ok(moveToPage(c, key, 2, g));
    expect(emptyPages(c)).toEqual([0, 1]);
    expect(dropEmpty(c).spreads).toHaveLength(2);
  });

  it('several photos at once, to another page or to a page of their own right after it (§12קפו)', () => {
    const page = pagesOf(full, 'outdoor').find((i) => pagePhotos(full.spreads[i]).length > 3)!;
    const [x, y, ...rest] = pagePhotos(full.spreads[page]);
    const made = moveToNewPage(full, [x, y], g)!;
    const a = made.album;
    expect(a.spreads).toHaveLength(full.spreads.length + 1);
    expect(a.spreads[page + 1]).toMatchObject({ id: made.id, chapter: 'outdoor', fixed: true, cap: 2 });
    expect(pagePhotos(a.spreads[page + 1]).sort()).toEqual([x, y].sort());
    expect(pagePhotos(a.spreads[page]).sort()).toEqual([...rest].sort());
    expect(chosenCount(a)).toBe(chosenCount(full));
    a.spreads.forEach((s, i) => i !== page && i !== page + 1 && expect(s).toBe(full.spreads[i > page ? i - 1 : i]));
    sound(a, g);
    // Back again: the page they had is empty, and goes.
    const back = ok(movePhotos(a, [x, y], page, g));
    expect(emptyPages(back)).toEqual([page + 1]);
    expect(dropEmpty(back).spreads).toHaveLength(full.spreads.length);
    // Not the whole page, and not more than the other page has room for.
    expect(moveToNewPage(full, pagePhotos(full.spreads[page]), g)).toBeNull();
    const to = pagesOf(full, 'party')[0];
    const many = pagePhotos(full.spreads[page]);
    expect(movePhotos(full, many, to, g) === 'full').toBe(roomOn(full.spreads[to]) < many.length);
    expect(movePhotos(full, [x], page, g)).toBe(full);
    // From the opening: the first page of the chapter the photo is from.
    const [o] = pagePhotos(full.spreads[0]);
    const out = moveToNewPage(full, [o], g)!;
    const at = pageOf(out.album, o);
    expect(out.album.spreads[at].chapter).toBe(chapterOfPhoto(g, o));
    expect(pagesOf(out.album, chapterOfPhoto(g, o))[0]).toBe(at);
    sound(out.album, g);
  });

  it('a page added by hand stays when the couple goes on choosing in its chapter', () => {
    const ten = choose(startAlbum(g), g, 'party', 10);
    const at = pagesOf(ten, 'party')[0];
    const a = moveToNewPage(ten, pagePhotos(ten.spreads[at]).slice(0, 2), g)!.album;
    expect(pagesOf(a, 'party')).toHaveLength(3);
    const less = removePhoto(a, pagePhotos(a.spreads.at(-1)!)[0], g, MOST);
    expect(pagesOf(less, 'party')).toHaveLength(3);
    const more = ok(addPhoto(less, 'party', keysOf(g, 'party').find((k) => !placedAs(less, g, k))!, g, MOST));
    expect(pagesOf(more, 'party')).toHaveLength(3);
    sound(more, g);
  });

  it('a photo moved in its frame stays so while its frame keeps its shape', () => {
    const page = pagesOf(full, 'party')[0];
    const s = full.spreads[page];
    const same = pagePhotos(s).filter((k) => g.ars.get(k) === g.ars.get(pagePhotos(s)[0]));
    const a = cropPhoto(full, page, same[0], { zoom: 1.6, cx: 0.3, cy: 0.7 });
    expect(a.spreads[page].fills.find((f) => f.photo === same[0])).toMatchObject({ zoom: 1.6, cx: 0.3, cy: 0.7 });
    sound(a, g);
    expect(adoptAlbum(a, g).spreads[page]).toEqual(a.spreads[page]);
    // A photo chosen for another page of the chapter leaves it as it is.
    const other = pagePhotos(a.spreads[pagesOf(a, 'party')[1]])[0];
    expect(removePhoto(a, other, g, MOST).spreads[page]).toEqual(a.spreads[page]);
  });
});
