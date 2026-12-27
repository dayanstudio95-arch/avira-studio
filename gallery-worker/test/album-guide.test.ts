import { describe, expect, it } from 'vitest';
import { albumPrice, checkAlbum, crossesFold, MAX_ALBUM_BYTES, slotAspect, albumSize, template, usedPhotos, type Album } from '../shared/album';
import {
  addPage, addPhoto, adoptAlbum, canGuide, chapterOfPhoto, chooseLayout, chosenCount, chosenIn, cleanGuide, cleanPlan, completeChapter, cropPhoto, DEFAULT_PLAN, dropEmpty, emptyPages, enlargePhoto, enoughFor, layoutChoices,
  makeGuide, moveToPage, nextLayout, OPENING, pageOf, pagePhotos, pagesOf, photosOverWithoutPage, placedAs, priceOf, quotaOf, quotaTotal, removePage, removePhoto, share, spreadOut, startAlbum, swapOptions, swapPhoto, tradePlaces,
  type Guide,
} from '../shared/album-guide';
import { pageLayouts } from '../shared/page-layouts';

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

const guideOf = (skip: string[] = [], opts: { plan?: typeof DEFAULT_PLAN; included?: number | null } = {}): Guide =>
  makeGuide({ ...wedding(skip), sets: SETS.filter((s) => !skip.includes(s.name)), coupleName: 'נועה & איתי', date: '24.9.26', ...opts });

const keysOf = (g: Guide, id: string) => g.chapters.find((c) => c.id === id)!.photos.map((p) => p.key);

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
    expect(chosenIn(album, c.id).length).toBeLessThanOrEqual(quotaOf(album, c.id));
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
        expect(loss(best, ars), `${n} photos, ${port} portrait`).toBeLessThan(0.3);
        const s = best.template.slots;
        for (const [i, a] of s.entries()) {
          expect(a.x >= -0.001 && a.y >= -0.001 && a.x + a.w <= 1.001 && a.y + a.h <= 1.001).toBe(true);
          for (const b of s.slice(i + 1)) expect(a.x + a.w <= b.x + 0.001 || b.x + b.w <= a.x + 0.001 || a.y + a.h <= b.y + 0.001 || b.y + b.h <= a.y + 0.001).toBe(true);
          if (crossesFold(a)) expect(Math.abs((0.5 - a.x) / a.w - 0.5)).toBeGreaterThan(0.2);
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
  it('the agreed plan is 150 photos on 30 pages, and a wrong setting falls back to it', () => {
    expect(DEFAULT_PLAN.reduce((n, r) => n + r.photos, 0)).toBe(150);
    expect(DEFAULT_PLAN.reduce((n, r) => n + r.pages, 0)).toBe(30);
    expect(cleanPlan('x')).toEqual(DEFAULT_PLAN);
    const p = cleanPlan([{ id: 'prep', photos: 500, pages: 4 }, { id: 'open', photos: 9, pages: 5 }, { id: 'nope', photos: 1, pages: 1 }, { id: 'venue', photos: '', pages: null }]);
    expect(p.find((r) => r.id === 'prep')).toEqual({ id: 'prep', photos: 32, pages: 4 });
    expect(p.find((r) => r.id === 'open')).toEqual({ id: 'open', photos: 3, pages: 1 });
    expect(p.find((r) => r.id === 'venue')).toEqual({ id: 'venue', photos: 7, pages: 1 });
    expect(p).toHaveLength(7);
    expect(cleanGuide({ all: 'yes' })).toEqual({ all: false, plan: DEFAULT_PLAN });
  });

  it('a gallery with all the sets: the plan as it is, in the wedding order, the price list left out', () => {
    const g = guideOf();
    expect(g.chapters.map((c) => c.name)).toEqual(['פתיחה', 'התארגנות', 'צילומי חוץ', 'אולם', 'משפחות', 'טקס חופה', 'מסיבה']);
    expect(g.chapters.map((c) => c.pages)).toEqual([1, 3, 8, 1, 7, 4, 6]);
    expect(keysOf(g, 'party')).toHaveLength(120);
    expect(g.chapters.some((c) => c.photos.some((p) => p.set === 's7'))).toBe(false);
    // The opening offers the studio's own selection first, and never the same photo twice.
    expect(g.chapters[0].photos.slice(0, 12).every((p) => p.set === 's0')).toBe(true);
    expect(g.stars.size).toBe(12);
    expect(g.chapters[0].photos.some((p) => g.stars.has(p.key))).toBe(false);
  });

  it('a missing set gives its pages to the others, and other included pages stretch or shrink the plan', () => {
    const total = (g: Guide) => g.chapters.reduce((n, c) => n + c.pages, 0);
    const g = guideOf(['אולם']);
    expect(g.chapters.some((c) => c.id === 'venue')).toBe(false);
    expect(total(g)).toBe(30);
    for (const included of [20, 25, 40]) expect(total(guideOf([], { included }))).toBe(included);
    expect(guideOf([], { included: 20 }).chapters.every((c) => c.pages >= 1 && c.quota >= c.pages)).toBe(true);
    expect(canGuide(wedding().photos, SETS)).toBe(true);
    expect(canGuide(wedding().photos, SETS.map((s) => ({ ...s, name: `תיקייה ${s.id}` })))).toBe(false);
  });

  it('a set the studio named itself is a chapter of its own, before the party', () => {
    const w = wedding();
    const g = makeGuide({ ...w, sets: SETS.map((s) => (s.name === 'אולם' ? { ...s, name: 'קבלת פנים' } : s)), coupleName: 'x', date: '' });
    expect(g.chapters.map((c) => c.name)).toEqual(['פתיחה', 'התארגנות', 'צילומי חוץ', 'משפחות', 'טקס חופה', 'קבלת פנים', 'מסיבה']);
    expect(g.chapters.reduce((n, c) => n + c.pages, 0)).toBe(30);
  });
});

describe('building the album', () => {
  it('a new album: every page is there and empty, the names on the opening, nothing to pay', () => {
    const g = guideOf();
    const a = startAlbum(g);
    sound(a, g);
    expect(a.spreads).toHaveLength(30);
    // The opening is ready with two photos; a third is up to the couple.
    expect(quotaTotal(a)).toBe(149);
    expect(emptyPages(a)).toHaveLength(30);
    expect(a.spreads[0].texts.map((t) => t.text)).toEqual(['נועה & איתי', '24.9.26']);
    expect(priceOf(a, { extraSpreadPrice: 45, includedSpreads: 30 })).toMatchObject({ extra: 0, cost: 0, next: 45, spare: 0 });
  });

  it('the opening: one wide and one tall by itself, a third fits, and its font stays through every layout', () => {
    const g = guideOf();
    const r = completeChapter(startAlbum(g), OPENING, g);
    expect(r.added.map((k) => g.ars.get(k)! >= 1).sort()).toEqual([false, true]);
    expect(enoughFor(r.album, OPENING)).toBe(2);
    expect(completeChapter(r.album, OPENING, g).added).toEqual([]);
    const lettered = { ...r.album, spreads: r.album.spreads.map((s, i) => (i ? s : { ...s, texts: s.texts.map((t) => ({ ...t, font: 'David Libre', size: t.size * 1.2 })) })) };
    const choices = layoutChoices(lettered, 0, g);
    expect(choices.length).toBeGreaterThan(1);
    expect(choices.filter((c) => c.on).length).toBe(1);
    for (const c of choices) {
      const next = chooseLayout(lettered, 0, c.spread);
      sound(next, g);
      expect(pagePhotos(next.spreads[0]).sort()).toEqual([...r.added].sort());
      expect(next.spreads[0].texts.map((t) => [t.text, t.font])).toEqual([['נועה & איתי', 'David Libre'], ['24.9.26', 'David Libre']]);
      expect(checkAlbum(next, null).cut).toEqual([]);
    }
    const third = addPhoto(r.album, OPENING, keysOf(g, OPENING).find((k) => !r.added.includes(k))!, g);
    expect(third).not.toBe('full');
    if (third !== 'full') expect(quotaTotal(third.album)).toBe(150);
    // A photo from the teaser is found by its copy in the chapter.
    const [teaser, own] = [...g.twin].find(([k]) => !r.added.includes(k) && !r.added.includes(g.twin.get(k)!))!;
    const put = addPhoto(r.album, chapterOfPhoto(g, teaser), teaser, g);
    if (put === 'full') throw new Error('full');
    expect(placedAs(put.album, g, own)).toBe(teaser);
    expect(placedAs(r.album, g, own)).toBe('');
  });

  it('a photo goes to its page by its time, and an earlier one marked later moves the others on', () => {
    const g = guideOf();
    let a = startAlbum(g);
    const prep = keysOf(g, 'prep');
    for (const k of prep.slice(10, 18)) {
      const r = addPhoto(a, 'prep', k, g);
      if (r === 'full') throw new Error('full');
      a = r.album;
      expect(pagePhotos(a.spreads[r.page])).toContain(k);
    }
    // 21 photos on 3 pages: seven on the first, the eighth on the second.
    expect(pagesOf(a, 'prep').map((i) => pagePhotos(a.spreads[i]).length)).toEqual([7, 1, 0]);
    expect(pageOf(a, prep[17])).toBe(2);
    const r = addPhoto(a, 'prep', prep[0], g);
    if (r === 'full') throw new Error('full');
    expect(r.page).toBe(1);
    expect(pageOf(r.album, prep[16])).toBe(2);
    sound(r.album, g);
  });

  it('a full chapter takes no more; one more page makes room, with the price before it is added', () => {
    const g = guideOf();
    let a = completeChapter(startAlbum(g), 'outdoor', g).album;
    expect(chosenIn(a, 'outdoor')).toHaveLength(28);
    const free = keysOf(g, 'outdoor').find((k) => pageOf(a, k) < 0)!;
    expect(addPhoto(a, 'outdoor', free, g)).toBe('full');
    expect(priceOf(a, { extraSpreadPrice: 45, includedSpreads: 30 }).next).toBe(45);
    a = addPage(a, 'outdoor', g)!;
    expect(a.spreads[pagesOf(a, 'outdoor').at(-1)!].chapter).toBe('outdoor');
    expect(pagesOf(a, 'outdoor')).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(quotaOf(a, 'outdoor')).toBe(32);
    const ordering = { extraSpreadPrice: 45, includedSpreads: 30 };
    expect(priceOf(a, ordering)).toMatchObject({ pages: 31, extra: 1, cost: 45, next: 45 });
    // The same sum the order is made from.
    expect(albumPrice(a, 45, 30)).toEqual({ extraSpreads: 1, extraCost: 45 });
    const r = addPhoto(a, 'outdoor', free, g);
    expect(r).not.toBe('full');
    sound((r as { album: Album }).album, g);
  });

  it('a page moves from one chapter to another without paying, and only when its photos have room', () => {
    const g = guideOf();
    const ordering = { extraSpreadPrice: 45, includedSpreads: 30 };
    let a = completeChapter(startAlbum(g), 'party', g).album;
    expect(removePage(a, 'party', g)).toBeNull();
    expect(photosOverWithoutPage(a, 'party')).toBe(7);
    a = removePage(a, 'families', g)!;
    expect(priceOf(a, ordering)).toMatchObject({ pages: 29, next: 0, spare: 1 });
    a = addPage(a, 'party', g)!;
    expect(priceOf(a, ordering)).toMatchObject({ pages: 30, extra: 0, cost: 0 });
    sound(a, g);
    // The opening is always one page, and a chapter can go down to none and come back to its place.
    expect(addPage(a, OPENING, g)).toBeNull();
    expect(removePage(a, OPENING, g)).toBeNull();
    a = removePage(a, 'venue', g)!;
    expect(pagesOf(a, 'venue')).toEqual([]);
    a = addPage(a, 'venue', g)!;
    expect(pagesOf(a, 'venue')).toEqual([pagesOf(a, 'outdoor').at(-1)! + 1]);
  });

  it('no price set: no pages above the included ones; no album orders at all: no charge; never past the largest album', () => {
    const g = guideOf();
    let a = startAlbum(g);
    expect(priceOf(a, { extraSpreadPrice: null, includedSpreads: 30 }).next).toBeNull();
    expect(priceOf(a, null)).toMatchObject({ next: 0, cost: null });
    while (a.spreads.length < 60) a = addPage(a, 'party', g)!;
    expect(addPage(a, 'party', g)).toBeNull();
    expect(priceOf(a, { extraSpreadPrice: 45, includedSpreads: 30 })).toMatchObject({ extra: 30, cost: 1350, next: null });
  });

  it('hearts marked before: on their pages as far as there is room, the rest not lost and offered first', () => {
    const g = guideOf();
    const hearts = [...keysOf(g, 'outdoor').slice(0, 50), ...keysOf(g, 'prep').slice(0, 4), 'ffffffff'];
    const a = startAlbum(g, hearts);
    sound(a, g);
    expect(chosenIn(a, 'outdoor')).toHaveLength(28);
    expect(chosenIn(a, 'outdoor').every((k) => hearts.includes(k))).toBe(true);
    expect(chosenIn(a, 'prep')).toHaveLength(4);
    const more = completeChapter(addPage(a, 'outdoor', g)!, 'outdoor', g, new Set(hearts));
    expect(more.added).toHaveLength(4);
    expect(more.added.every((k) => hearts.includes(k))).toBe(true);
  });

  it('a heart on a teaser photo goes to the chapter of its moment, once', () => {
    const g = guideOf();
    const star = [...g.stars][5];
    const teaser = g.twin.get(star)!;
    expect(chapterOfPhoto(g, teaser)).toBe(chapterOfPhoto(g, star));
    const a = startAlbum(g, [teaser, star]);
    expect(chosenCount(a)).toBe(1);
    // And it is not suggested again as the other copy.
    const full = g.chapters.reduce((x, c) => completeChapter(x, c.id, g).album, a);
    const used = usedPhotos(full);
    for (const k of used) expect(used.has(g.twin.get(k) ?? '')).toBe(false);
  });

  it('completing every chapter gives a whole album: 150 photos, no empty page, spread over the chapter, the teaser first', () => {
    const g = guideOf();
    const a = g.chapters.reduce((x, c) => completeChapter(x, c.id, g).album, startAlbum(g));
    sound(a, g);
    expect(chosenCount(a)).toBe(149);
    expect(emptyPages(a)).toEqual([]);
    const party = keysOf(g, 'party');
    const at = chosenIn(a, 'party').map((k) => party.indexOf(k)).sort((x, y) => x - y);
    expect(Math.max(...at.slice(1).map((v, i) => v - at[i]))).toBeLessThan(12);
    expect(JSON.stringify(a).length).toBeLessThan(MAX_ALBUM_BYTES / 4);
  });

  it('fewer photos than planned: airier pages, or the empty ones taken off', () => {
    const g = guideOf();
    let a = startAlbum(g, keysOf(g, 'outdoor').slice(0, 10));
    expect(pagesOf(a, 'outdoor').filter((i) => !pagePhotos(a.spreads[i]).length)).toHaveLength(5);
    const airy = spreadOut(a, 'outdoor', g);
    sound(airy, g);
    expect(pagesOf(airy, 'outdoor').every((i) => pagePhotos(airy.spreads[i]).length >= 1)).toBe(true);
    a = dropEmpty(a, 'outdoor');
    expect(pagesOf(a, 'outdoor')).toHaveLength(3);
    expect(share(28, 8).reduce((x, y) => x + y)).toBe(28);
  });
});

describe('what the couple does with a page', () => {
  const g = guideOf();
  const start = completeChapter(startAlbum(g), 'party', g).album;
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

  it('swap and take off change that page only, and it stays as arranged when the chapter goes on', () => {
    const [first] = pagePhotos(start.spreads[page]);
    const other = swapOptions(start, 'party', first, g);
    expect(other.some((p) => pageOf(start, p.key) >= 0)).toBe(false);
    let a = swapPhoto(start, page, first, other[0].key, g);
    expect(pageOf(a, first)).toBe(-1);
    expect(pageOf(a, other[0].key)).toBe(page);
    a = removePhoto(a, other[0].key, g);
    expect(pagePhotos(a.spreads[page])).toHaveLength(6);
    a.spreads.forEach((s, i) => i !== page && expect(s).toEqual(start.spreads[i]));
    sound(a, g);
    // The chapter has room for one again, and it goes to the page that lost one.
    const r = addPhoto(a, 'party', first, g);
    expect(r).not.toBe('full');
    expect((r as { page: number }).page).toBe(page);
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
    let a = startAlbum(g, keysOf(g, 'families').slice(0, seed * 9));
    for (let step = 0; step < 120; step++) {
      const c = pick(g.chapters).id;
      const used = [...usedPhotos(a)];
      const op = r();
      if (op < 0.45) {
        const free = keysOf(g, c).filter((k) => !used.includes(k) && !used.includes(g.twin.get(k) ?? ''));
        const res = free.length ? addPhoto(a, c, pick(free), g) : 'full';
        if (res !== 'full') a = res.album;
      } else if (op < 0.55 && used.length) a = removePhoto(a, pick(used), g);
      else if (op < 0.6) a = completeChapter(a, c, g).album;
      else if (op < 0.67) a = addPage(a, c, g) ?? a;
      else if (op < 0.74) a = removePage(a, c, g) ?? a;
      else if (op < 0.78) a = spreadOut(a, c, g);
      else if (used.length) {
        const k = pick(used);
        const p = pageOf(a, k);
        if (op < 0.86) a = nextLayout(a, p, g);
        else if (op < 0.93) a = enlargePhoto(a, p, k, g) ?? a;
        else {
          const o = swapOptions(a, a.spreads[p].chapter!, k, g);
          if (o.length) a = swapPhoto(a, p, k, o[0].key, g);
        }
      }
      if (step % 10 === 9) sound(a, g);
    }
  }
});

describe('dragging a photo onto another, and moving it in its frame', () => {
  const g = guideOf();
  let full = startAlbum(g);
  for (const c of g.chapters) full = completeChapter(full, c.id, g).album;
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
    const page = pagesOf(full, 'party')[0];
    const s = full.spreads[page];
    const [x, y] = pagePhotos(s).filter((k) => g.ars.get(k) === g.ars.get(pagePhotos(s)[0]));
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

  it('onto a page: the photo goes there with its place, and a full page says so', () => {
    const [i, k] = pagesOf(full, 'families');
    const [x] = pagePhotos(full.spreads[i]);
    const a = moveToPage(full, x, k, g) as Album;
    expect(a).not.toBe('full');
    expect(pageOf(a, x)).toBe(k);
    expect(pagePhotos(a.spreads[i])).toHaveLength(pagePhotos(full.spreads[i]).length - 1);
    expect(quotaTotal(a)).toBe(quotaTotal(full));
    let b: Album | 'full' = a;
    for (const key of pagePhotos(full.spreads[pagesOf(full, 'party')[0]])) if (b !== 'full') b = moveToPage(b, key, k, g);
    expect(b).toBe('full');
    // The last photo of a page leaves a plain empty page, which fills again.
    let c = startAlbum(g);
    const [one] = keysOf(g, 'party');
    c = (addPhoto(c, 'party', one, g) as { album: Album }).album;
    const [p0, p1] = pagesOf(c, 'party');
    c = moveToPage(c, one, p1, g) as Album;
    expect(pagePhotos(c.spreads[p0])).toEqual([]);
    expect(pageOf(c, one)).toBe(p1);
  });

  it('a page dragged about while it is being filled keeps its order when more photos come', () => {
    let a = startAlbum(g);
    const keys = keysOf(g, 'party');
    for (const key of keys.slice(0, 4)) a = (addPhoto(a, 'party', key, g) as { album: Album }).album;
    const page = pageOf(a, keys[0]);
    a = tradePlaces(a, keys[0], keys[3], g);
    const r = addPhoto(a, 'party', keys[10], g) as { album: Album; page: number };
    expect(r.page).toBe(page);
    expect(pagePhotos(r.album.spreads[page])).toHaveLength(5);
    let all = r.album;
    for (const key of keys.slice(11)) {
      const n = addPhoto(all, 'party', key, g);
      if (n === 'full') break;
      all = n.album;
    }
    expect(chosenIn(all, 'party').length).toBe(quotaOf(all, 'party'));
    sound(all, g);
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
    expect(removePhoto(a, other, g).spreads[page]).toEqual(a.spreads[page]);
  });
});
