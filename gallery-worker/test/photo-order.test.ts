// The studio's own order in a set, by dragging (Avira, 2026-12-24).
import { describe, expect, it } from 'vitest';
import { applyPhotoDiff, applyPhotoEdits, diffPhotoData, mergePhotoData, publicPhotos } from '../worker/photos';
import { dropPlace, isByHand, movePhotos } from '../shared/photoOrder';
import type { PhotoData, PhotoItem } from '../worker/types';

const T = 1_788_961_000_000;
const photo = (name: string, set: string | undefined, sec: number, more: Partial<PhotoItem> = {}): PhotoItem => ({ key: name, name: `${name}.jpg`, ref: `l:/${name}.jpg`, set, t: T + sec * 1000, ...more });
const gallery = (over: Partial<PhotoData> = {}): PhotoData => ({
  folderUrl: 'https://x',
  provider: 'dropbox-link',
  sets: [{ id: 's1', name: 'טיזר' }, { id: 's2', name: 'מסיבה' }],
  items: [photo('a', 's1', 1), photo('x', 's2', 2), photo('b', 's1', 3), photo('c', 's1', 4), photo('y', 's2', 5), photo('d', 's1', 6)],
  ...over,
});
const keys = (d: PhotoData, set?: string) => d.items.filter((i) => set === undefined || i.set === set).map((i) => i.key).join('');
const move = (d: PhotoData, set: string | null, moved: string, before: string | null) => applyPhotoEdits(d, { move: { set, keys: [...moved], before } });

describe('photos dragged to another place in their set', () => {
  it('one photo, a few together, to the start and to the end; the other sets stay where they were', () => {
    const d = move(gallery(), 's1', 'd', 'a');
    expect(keys(d, 's1')).toBe('dabc');
    expect(keys(d)).toBe('dxabyc'); // x and y keep their places in the whole list
    expect(keys(move(d, 's1', 'cd', 'b'), 's1')).toBe('adcb'); // moved together, in the order they had between them
    expect(keys(move(d, 's1', 'd', null), 's1')).toBe('abcd');
    expect(isByHand(d.items, 's1')).toBe(true);
    expect(isByHand(d.items, 's2')).toBe(false);
  });
  it('what the couple gets is in that order, without the place itself', () => {
    const p = publicPhotos('g', move(gallery(), 's1', 'd', 'a'));
    expect(p.items.filter((i) => i.set === 's1').map((i) => i.key).join('')).toBe('dabc');
    expect(p.items.some((i) => 'pos' in i)).toBe(false);
  });
  it('photos in no set are arranged the same way', () => {
    const d = gallery({ items: ['a', 'b', 'c'].map((n, i) => photo(n, undefined, i)) });
    expect(keys(move(d, null, 'c', 'a'))).toBe('cab');
  });
  it('stays through other edits, reading times, and switching the order of the gallery', () => {
    let d = move(gallery(), 's1', 'd', 'a');
    d = applyPhotoEdits(d, { items: { x: { t: T + 60_000 }, a: { label: 'red', t: T + 90_000 } } });
    expect(keys(d, 's1')).toBe('dabc');
    for (const timeOrder of [false, true]) {
      d = applyPhotoEdits(d, { timeOrder });
      expect(keys(d, 's1')).toBe('dabc');
    }
  });
  it('a photo that joins an arranged set comes last; one that leaves it loses its place', () => {
    let d = applyPhotoEdits(move(gallery(), 's1', 'd', 'a'), { items: { x: { set: 's1' } } });
    expect(keys(d, 's1')).toBe('dabcx');
    d = applyPhotoEdits(d, { items: { d: { set: 's2' } } });
    expect(d.items.find((i) => i.key === 'd')!.pos).toBeUndefined();
    d = applyPhotoEdits(d, { items: { d: { set: 's1' } } });
    expect(keys(d, 's1')).toBe('abcxd');
    // The set was removed: its photos have no place left.
    expect(applyPhotoEdits(d, { sets: [{ id: 's2', name: 'מסיבה' }] }).items.some((i) => i.pos !== undefined)).toBe(false);
  });
  it('a hidden photo keeps its place while it is hidden', () => {
    let d = applyPhotoEdits(move(gallery(), 's1', 'd', 'a'), { items: { a: { hidden: true } } });
    d = move(d, 's1', 'c', 'd');
    d = applyPhotoEdits(d, { items: { a: { hidden: false } } });
    expect(keys(d, 's1')).toBe('cdab');
  });
  it('loading the folder again keeps it, and a new photo comes after the arranged ones', () => {
    const old = move(gallery(), 's1', 'd', 'a');
    const fresh: PhotoData = { ...gallery(), items: [...gallery().items.map(({ key, name, ref }) => ({ key, name, ref })), { key: '', name: '0.jpg', ref: 'l:/0.jpg' }] };
    const d = mergePhotoData(fresh, old);
    expect(keys(d, 's1')).toBe('dabc');
    const joined = applyPhotoEdits(d, { items: { [d.items.find((i) => i.name === '0.jpg')!.key]: { set: 's1' } } });
    expect(joined.items.filter((i) => i.set === 's1').map((i) => i.name)).toEqual(['d.jpg', 'a.jpg', 'b.jpg', 'c.jpg', '0.jpg']);
  });
  it('back to the automatic order: this set only, photos of the same second by name', () => {
    const same = gallery({ items: [photo('a', 's1', 1), photo('b', 's1', 1), photo('c', 's1', 1), photo('x', 's2', 2), photo('y', 's2', 3)] });
    let d = move(move(same, 's1', 'c', 'a'), 's2', 'y', 'x');
    expect(keys(d)).toBe('cabyx');
    d = applyPhotoEdits(d, { autoOrder: { set: 's1' } });
    expect(keys(d)).toBe('abcyx');
    expect(isByHand(d.items, 's1')).toBe(false);
  });
  it('nothing moves when it makes no sense: not in the set, no such target, no place given, the price list from the settings', () => {
    const d = gallery();
    for (const m of [{ set: 's1', keys: ['x'], before: 'a' }, { set: 's1', keys: ['b'], before: 'x' }, { set: 's1', keys: ['b'], before: 'b' }, { set: 's1', keys: ['b'] }, { set: 's1', keys: 'b', before: 'a' }, { keys: ['b'], before: 'a' }, { set: 's1', keys: ['a'], before: 'b' }])
      expect(applyPhotoEdits(d, { move: m }).items, JSON.stringify(m)).toEqual(d.items);
    const priced = gallery({ items: [photo('a', 's1', 1, { studio: true }), photo('b', 's1', 2, { studio: true })] });
    expect(keys(move(priced, 's1', 'b', 'a'))).toBe('ab');
  });
  it('two photos sharing a key are not moved, and the studio is told', () => {
    const d = gallery({ items: [photo('a', 's1', 1), photo('b', 's1', 2), { ...photo('b', 's1', 3), ref: 'l:/b2.jpg' }] });
    const notes = { ambiguous: [] as string[] };
    expect(applyPhotoEdits(d, { move: { set: 's1', keys: ['b'], before: 'a' } }, notes).items.map((i) => i.key).join('')).toBe('abb');
    expect(notes.ambiguous).toEqual(['b']);
  });
  it('is saved as what changed: the photos of this set and the order', () => {
    const before = gallery();
    const after = move(before, 's1', 'd', 'a');
    const diff = diffPhotoData(before, after)!;
    expect(Object.keys(diff.items).sort().join('')).toBe('abcd');
    expect(diff.order?.join('')).toBe('dxabyc');
    expect(diff.fields).toEqual({});
    expect(applyPhotoDiff(before, diff)).toEqual(JSON.parse(JSON.stringify(after)));
  });
  it("the studio's screen shows the same order the Worker saves", () => {
    const d = move(gallery(), 's1', 'd', 'a');
    const m = { set: 's1', keys: ['c'], before: 'a' };
    expect(movePhotos(d.items, m)).toEqual(applyPhotoEdits(d, { move: m }).items);
  });
});

describe('where a drop puts the photo', () => {
  // 3 columns of 100px, 10px between, 8 photos → rows of 3, 3, 2.
  const g = { left: 50, top: 20, width: 320, cell: 100, gap: 10, columns: 3, count: 8, rtl: true };
  it('counts from the right in Hebrew, and from the left in English', () => {
    expect(dropPlace({ x: 365, y: 30 }, g).index).toBe(0);
    expect(dropPlace({ x: 300, y: 30 }, g).index).toBe(1); // past the middle of the first photo
    expect(dropPlace({ x: 55, y: 30 }, g)).toEqual({ index: 3, row: 0, column: 3 }); // the end of the first row
    expect(dropPlace({ x: 55, y: 30 }, { ...g, rtl: false }).index).toBe(0);
  });
  it('the empty end of the last row, and above or below the photos', () => {
    expect(dropPlace({ x: 55, y: 260 }, g)).toEqual({ index: 8, row: 2, column: 2 });
    expect(dropPlace({ x: 55, y: 9999 }, g).index).toBe(8);
    expect(dropPlace({ x: 365, y: -500 }, g).index).toBe(0);
  });
});
