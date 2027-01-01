import { describe, expect, it } from 'vitest';
import { checkAlbum, template, usedPhotos, type Album } from '../shared/album';
import { autoPhotos, autoRange, buildAlbum, divideBefore, joinBefore, nextLayout, openingChoices, sendToNewPage, sendToPage, shiftOne, suggestOpening, takeOut, type Moved } from '../shared/album-auto';
import { makeGuide, pagePhotos } from '../shared/album-guide';
import { hasMargins, sameShape } from '../shared/page-layouts';

// The shapes (T = tall) and the moments of a real event of 83 photos: pauses before these photos.
const SHAPES = 'WTWWTTWTTWWWTTTWTTTTTTTWTWTWWWWWWWWWWWWTTTWWTTTWTTTTTTTTWWTTTWWWWTWWWWTWTWWWTWTTWTW';
const PAUSES = [7, 25, 28, 29, 41, 42, 44, 50, 56, 62, 76, 79];
const key = (i: number) => (i + 1).toString(16).padStart(8, '0');
const photos = [...SHAPES].map((s, i) => ({ key: key(i), ar: s === 'T' ? 0.667 : 1.501, set: 's5' }));
const times: Record<string, number> = {};
let clock = Date.UTC(2026, 11, 28, 19);
photos.forEach((p, i) => (times[p.key] = clock += PAUSES.includes(i) ? 300_000 : 20_000));
// Listed the other way round: the album follows the time, not the list.
const guide = makeGuide({ photos: [...photos].reverse(), sets: [{ id: 's5', name: 'גלריה' }], times, coupleName: 'מעיין ואליאור בריתה', date: '28.12.26' });
const keys = photos.map((p) => p.key);
const none: Album = { size: '80x30', spreads: [{ id: 's0', template: 't01', fills: [], texts: [] }], status: 'draft', updatedAt: '' };
const build = (pages: number, from = none) => buildAlbum(from, openingChoices(from.spreads[0], [key(0), key(1)], guide)[0].spread, keys, pages, guide);
const sizes = (a: Album) => a.spreads.map((s) => pagePhotos(s).length);
const ok = (m: Moved | 'full' | null): Moved => {
  if (!m || m === 'full') throw new Error(String(m));
  return m;
};
const sound = (a: Album) => {
  const all = a.spreads.flatMap(pagePhotos);
  expect(new Set(all).size).toBe(all.length);
  expect(checkAlbum(a, new Set(keys)).cut).toEqual([]);
  a.spreads.forEach((s) => expect(s.fills).toHaveLength(template(s.template).slots.length));
};

describe('the automatic album', () => {
  it('has exactly the pages asked for, with every photo once, in the order they were taken', () => {
    for (const pages of [12, 17, 22, 30]) {
      const a = build(pages);
      expect(a.spreads).toHaveLength(pages);
      expect(usedPhotos(a).size).toBe(83);
      sound(a);
      const first = a.spreads.slice(1).map((s) => Math.min(...pagePhotos(s).map((k) => keys.indexOf(k))));
      expect(first).toEqual([...first].sort((x, y) => x - y));
    }
  });

  it('fills its pages, and two pages in a row never look the same', () => {
    for (const pages of [12, 15, 17, 20, 22]) {
      const a = build(pages);
      const t = a.spreads.map((s) => template(s.template));
      expect(t.slice(1).filter(hasMargins)).toHaveLength(0);
      // The same twice only where no other layout fits those photos (four tall ones).
      t.forEach((x, i) => i > 1 && sameShape(x, t[i - 1]) && expect(nextLayout(a, i, guide)).toBeNull());
    }
  });

  it('starts a page at a pause between moments where it can', () => {
    const a = build(17);
    const starts = a.spreads.slice(1).map((s) => Math.min(...pagePhotos(s).map((k) => keys.indexOf(k))));
    expect(PAUSES.filter((p) => starts.includes(p)).length).toBeGreaterThanOrEqual(8);
  });

  it('suggests about five photos on a page, never more than the included pages by itself', () => {
    expect(autoRange(82, 60)).toEqual({ min: 12, max: 60, suggested: 17 });
    expect(autoRange(82, 60, 14)?.suggested).toBe(14);
    expect(autoRange(82, 10)).toEqual({ min: 10, max: 10, suggested: 10 });
    expect(autoRange(82, 9)).toBeNull();
    expect(autoRange(3, 60)).toEqual({ min: 2, max: 4, suggested: 2 });
  });

  it('keeps chapters apart, and takes a photo that is also in the teaser once', () => {
    const sets = [{ id: 'a', name: 'טיזר' }, { id: 'b', name: 'מסיבה' }, { id: 'c', name: 'התארגנות' }];
    const mk = (set: string, from: number, n: number, t: number) => Array.from({ length: n }, (_, i) => ({ key: key(from + i), ar: i % 2 ? 0.667 : 1.5, set, t: t + i * 1000 }));
    const list = [...mk('a', 200, 1, 5_000_000), ...mk('b', 300, 12, 9_000_000), ...mk('c', 400, 11, 5_000_000)];
    const g = makeGuide({ photos: list, sets, times: Object.fromEntries(list.map((p) => [p.key, p.t])), coupleName: 'א', date: '' });
    const all = list.map((p) => p.key);
    expect(autoPhotos(all, [], g)).toHaveLength(23);
    const a = buildAlbum(none, openingChoices(none.spreads[0], [], g)[0].spread, all, 6, g);
    const setsOn = a.spreads.slice(1).map((s) => [...new Set(pagePhotos(s).map((k) => (k === key(200) ? 'c' : list.find((p) => p.key === k)!.set)))].join());
    expect(setsOn).toEqual([...setsOn].sort().reverse());
    expect(setsOn.every((x) => x.length === 1)).toBe(true);
  });
});

describe('the opening', () => {
  it('offers the page as it is now first, and keeps what was written when the design changes', () => {
    const s = { ...openingChoices(none.spreads[0], [key(0), key(1)], guide)[0].spread };
    s.texts = s.texts.map((t, i) => (i ? t : { ...t, text: 'אדל אביגיל' }));
    const list = openingChoices(s, [key(1), key(0)], guide);
    expect(list[0]).toEqual({ spread: s, now: true });
    expect(list.length).toBeGreaterThan(1);
    // With a slot left empty it is not offered as it is.
    expect(openingChoices({ ...s, fills: [...s.fills, { photo: '', zoom: 1, cx: 0.5, cy: 0.5 }] }, [key(0), key(1)], guide).some((c) => c.now)).toBe(false);
    for (const c of list) {
      const p = template(c.spread.template).panels[0];
      expect(c.spread.texts[0].text).toBe('אדל אביגיל');
      for (const t of c.spread.texts) expect(t.x > p.x && t.x < p.x + p.w).toBe(true);
      expect(pagePhotos(c.spread).sort()).toEqual([key(0), key(1)]);
      expect(c.spread.chapter).toBeUndefined();
    }
  });

  it('starts with the photos that are there, else a wide one beside a tall one', () => {
    expect(suggestOpening(none, keys, guide)).toEqual([key(0), key(1)]);
    const a = buildAlbum(none, openingChoices(none.spreads[0], [key(4)], guide)[0].spread, keys, 17, guide);
    expect(suggestOpening(a, keys, guide)).toEqual([key(4)]);
  });
});

describe('the dividers', () => {
  const a = build(17);

  it('moves one photo or several to another page: both are laid out for what they hold, the others stay as they were', () => {
    const two = pagePhotos(a.spreads[5]).slice(0, 2);
    const m = ok(sendToPage(a, two, 2, guide));
    const [was, now] = [sizes(a), sizes(m.album)];
    expect(now[2]).toBe(was[2] + 2);
    expect(now[5]).toBe(was[5] - 2);
    expect(m.page).toBe(2);
    m.album.spreads.forEach((s, i) => i !== 2 && i !== 5 && expect(s).toEqual(a.spreads[i]));
    expect(m.album.spreads[2].fills.every((f) => f.photo)).toBe(true);
    sound(m.album);
  });

  it('holds two to ten photos on a page, three on the opening', () => {
    let m: Moved = { album: a, page: 2 };
    for (const k of keys.slice(40)) {
      const next = sendToPage(m.album, [k], m.page, guide);
      if (next === 'full') break;
      if (next) m = next;
    }
    expect(sizes(m.album)[m.page]).toBe(10);
    sound(m.album);
    expect(sendToPage(a, keys.slice(10, 12), 0, guide)).toBe('full');
    expect(sizes(ok(sendToPage(a, [key(10)], 0, guide)).album)[0]).toBe(3);
  });

  it('a page that gave all its photos goes, unless its pages were already ordered', () => {
    const all = pagePhotos(a.spreads[3]);
    const small = ok(sendToNewPage(a, pagePhotos(a.spreads[4]).slice(0, 2), guide)).album;
    const m = ok(sendToPage(small, pagePhotos(small.spreads[5]), 3, guide));
    expect(all.length + 2).toBeLessThanOrEqual(10);
    expect(m.album.spreads).toHaveLength(small.spreads.length - 1);
    const kept = ok(sendToPage(small, pagePhotos(small.spreads[5]), 3, guide, true));
    expect(kept.album.spreads).toHaveLength(small.spreads.length);
    expect(sizes(kept.album)[5]).toBe(0);
    sound(kept.album);
  });

  it('a divider before a photo splits the page there, and taking it away joins the pages again', () => {
    const on = pagePhotos(a.spreads[6]).sort();
    const m = ok(divideBefore(a, on[2], guide));
    expect(m.page).toBe(7);
    expect(sizes(m.album).slice(6, 8)).toEqual([2, on.length - 2]);
    expect(divideBefore(a, on[0], guide)).toBeNull();
    const back = ok(joinBefore(m.album, 7, guide));
    expect(back.album.spreads).toHaveLength(17);
    expect(pagePhotos(back.album.spreads[6]).sort()).toEqual(on);
    expect(joinBefore(a, 1, guide)).toBeNull();
  });

  it('a photo that was not in the album gets a page by its time', () => {
    const out = takeOut(a, [key(40)], guide);
    expect(usedPhotos(out).has(key(40))).toBe(false);
    const m = ok(sendToNewPage(out, [key(40)], guide));
    const before = Math.min(...pagePhotos(m.album.spreads[m.page - 1]).map((k) => keys.indexOf(k)));
    expect(before).toBeLessThan(40);
    sound(m.album);
  });

  it('one more, one less and another layout: the page keeps its place', () => {
    const more = shiftOne(a, 4, true, guide);
    if (more === 'full') throw new Error('full');
    expect(sizes(more.album)[4]).toBe(sizes(a)[4] + 1);
    const less = shiftOne(more.album, 4, false, guide);
    if (less === 'full') throw new Error('full');
    expect(pagePhotos(less.album.spreads[4]).sort()).toEqual(pagePhotos(a.spreads[4]).sort());
    expect(shiftOne(a, 16, true, guide)).not.toBe('full');
    expect(shiftOne(a, 0, true, guide)).toBe('full');
    for (const page of [0, 5]) {
      const next = nextLayout(a, page, guide)!;
      expect(next.spreads[page].template).not.toBe(a.spreads[page].template);
      expect(pagePhotos(next.spreads[page]).sort()).toEqual(pagePhotos(a.spreads[page]).sort());
      sound(next);
    }
  });
});
