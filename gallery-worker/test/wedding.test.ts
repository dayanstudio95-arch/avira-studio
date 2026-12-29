import { describe, expect, it } from 'vitest';
import { autoAlbum, usedPhotos } from '../shared/album';
import { heartsInOrder, makeGuide } from '../shared/album-guide';
import { cameraOf, clockShifts, rightTimes } from '../shared/wedding';

const sets = [
  { id: 's0', name: 'טיזר' },
  { id: 's1', name: 'התארגנות' },
  { id: 's2', name: 'צילומי חוץ' },
  { id: 's3', name: 'משפחות' },
  { id: 's4', name: 'טקס חופה' },
  { id: 's5', name: 'מסיבה' },
];
const at = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00Z`);
/** `n` photos of one camera in one set, a minute apart. */
const shoot = (cam: string, set: string, start: number, n: number, from = 1, ar = 0.667) => Array.from({ length: n }, (_, i) => ({ key: `${cam}-${set}-${i}`, name: `${cam}-${from + i}.jpg`, set, t: start + i * 60_000, ar }));

/** A wedding as it was; `off` hours are added to a camera's clock. */
const wedding = (day: string, off: Record<string, number> = {}) => {
  const list = [
    ...shoot('AVIRA', 's1', at(day, '13:30'), 60),
    ...shoot('AVIRA', 's2', at(day, '15:30'), 40, 100),
    ...shoot('AVIRA-E', 's3', at(day, '18:50'), 70),
    ...shoot('AVIRA-H', 's4', at(day, '20:50'), 25),
    ...shoot('AVIRA-E', 's4', at(day, '20:52'), 25, 100),
    ...shoot('AVIRA-H', 's5', at(day, '21:30'), 90, 100),
    ...shoot('AVIRA-E', 's5', at(day, '21:35'), 120, 200),
  ];
  return list.map((p) => ({ ...p, t: p.t + (off[cameraOf(p.name)] ?? 0) * 3600_000 }));
};

describe('a camera whose clock was off (§12קפא)', () => {
  it('finds the camera left on summer time in winter, and moves only it', () => {
    expect(clockShifts(wedding('2026-12-16', { 'AVIRA-E': 1 }), sets)).toEqual({ 'AVIRA-E': -60 });
    expect(clockShifts(wedding('2026-12-16', { 'AVIRA-H': 1 }), sets)).toEqual({ 'AVIRA-H': -60 });
  });
  it('in summer the camera left on winter time is the one behind', () => {
    expect(clockShifts(wedding('2026-07-16', { 'AVIRA-E': -1 }), sets)).toEqual({ 'AVIRA-E': 60 });
  });
  it('says nothing when the clocks agree, with one camera, or without sets that tell the story', () => {
    expect(clockShifts(wedding('2026-12-16'), sets)).toEqual({});
    expect(clockShifts(shoot('AVIRA', 's1', at('2026-12-16', '13:00'), 90), sets)).toEqual({});
    expect(clockShifts(wedding('2026-12-16', { 'AVIRA-E': 1 }), [])).toEqual({});
  });
  it('gives every photo its time by the right clock', () => {
    const list = wedding('2026-12-16', { 'AVIRA-E': 1 });
    const times = rightTimes(list, sets);
    expect(times['AVIRA-E-s4-0']).toBe(at('2026-12-16', '20:52'));
    expect(times['AVIRA-H-s4-0']).toBe(at('2026-12-16', '20:50'));
  });
});

describe("the couple's first draft in the full editor", () => {
  const list = [...wedding('2026-12-16', { 'AVIRA-E': 1 }), ...shoot('WIDE', 's2', at('2026-12-16', '15:45'), 1, 1, 1.5)];
  // As the gallery lists them: by file name, so one photographer after the other.
  const byName = [...list].sort((a, b) => a.name.localeCompare(b.name));
  const times = rightTimes(list, sets);
  const guide = makeGuide({ photos: byName, sets, times, coupleName: 'א & ב', date: '16.12.26' });
  const chapterOf = new Map(list.map((p) => [p.key, p.set]));

  it('opens with a landscape and a portrait outdoor photo, then goes by the day', () => {
    const hearts = byName.filter((_, i) => i % 3 === 0 || byName[i].ar > 1).map((p) => p.key);
    const { keys, cover } = heartsInOrder(guide, hearts, times);
    expect([...keys].sort()).toEqual([...hearts].sort());
    expect(cover).toBe('mixed');
    expect(keys[0]).toBe('WIDE-s2-0');
    expect(chapterOf.get(keys[1])).toBe('s2');
    const story = keys.slice(2).map((k) => chapterOf.get(k)!);
    expect(story).toEqual([...story].sort());
    const chuppah = keys.filter((k) => chapterOf.get(k) === 's4').map((k) => times[k]);
    expect(chuppah).toEqual([...chuppah].sort((a, b) => a - b));
    const ars = new Map(list.map((p) => [p.key, p.ar]));
    const album = autoAlbum(keys.map((k) => ({ key: k, ar: ars.get(k)! })), 'א & ב', '16.12.26', undefined, cover);
    expect(album.spreads[0].fills.map((f) => f.photo).sort()).toEqual([keys[0], keys[1]].sort());
    expect(usedPhotos(album).size).toBe(hearts.length);
  });
  it('two portraits when no landscape one was chosen: names on half of the spread', () => {
    const hearts = byName.filter((p) => p.ar < 1).map((p) => p.key);
    const { keys, cover } = heartsInOrder(guide, hearts, times);
    expect(cover).toBe('portraits');
    expect(keys.slice(0, 2).map((k) => chapterOf.get(k))).toEqual(['s2', 's2']);
  });
});
