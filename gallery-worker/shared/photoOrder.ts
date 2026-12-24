// The studio puts a set's photos in its own order by dragging them (Avira, 2026-12-24, the owner's request).
// Used by the Worker (what is saved) and by the studio's screen (the same move, shown at once).
//
// The gallery's list is one list in the automatic order (capture time, or folder and file name), worked out again on
// every edit and folder load. A photo placed by hand carries its place in its own set (`pos`), and the set's photos
// take the places the set has in the list in that order — so a set arranged by hand changes no other set, and the
// automatic order of the rest goes on as before.

interface Item {
  key: string;
  set?: string;
  pos?: number;
  studio?: true;
}

/** One drag: these photos of the set (null = the photos in no set) go before that photo (null = to the end). */
export interface PhotoMove {
  set: string | null;
  keys: string[];
  before: string | null;
}

const groupOf = (i: Item) => i.set ?? '';
const placed = (i: Item) => typeof i.pos === 'number';

/** Whether the studio arranged this set by hand. */
export const isByHand = (items: readonly Item[], set: string | null): boolean => items.some((i) => placed(i) && groupOf(i) === (set ?? ''));

/**
 * The list (in its automatic order) with every set that was arranged by hand in the studio's order. A photo that
 * joined such a set later comes after the arranged ones: it never lands in the middle of the studio's order.
 */
export function byHand<T extends Item>(items: T[]): T[] {
  if (!items.some(placed)) return items;
  const groups = new Map<string, number[]>();
  items.forEach((it, n) => {
    const at = groups.get(groupOf(it));
    if (at) at.push(n);
    else groups.set(groupOf(it), [n]);
  });
  const out = [...items];
  for (const at of groups.values()) {
    const list = at.map((n) => items[n]);
    if (!list.some(placed)) continue;
    // (Array.sort keeps the automatic order between photos with the same place, or with none.)
    const next = [...list].sort((a, b) => (a.pos ?? Infinity) - (b.pos ?? Infinity) || 0);
    at.forEach((n, i) => (out[n] = next[i]));
  }
  return out;
}

/**
 * The list after a drag: the set's photos numbered in their new order. The photos moved keep the order they had
 * between them. The same list when there is nothing to move: a photo that is not in the set any more, a target that
 * is not there, or the album-choice photos from the studio's settings (they are put back on every load).
 */
export function movePhotos<T extends Item>(items: T[], move: PhotoMove): T[] {
  const set = move.set ?? '';
  const group = items.filter((i) => groupOf(i) === set);
  const keys = new Set(move.keys);
  const moved = group.filter((i) => keys.has(i.key));
  if (!moved.length || group.some((i) => i.studio)) return items;
  const rest = group.filter((i) => !keys.has(i.key));
  const at = move.before === null ? rest.length : rest.findIndex((i) => i.key === move.before);
  if (at < 0) return items;
  const next = [...rest.slice(0, at), ...moved, ...rest.slice(at)];
  if (next.every((i, n) => i === group[n])) return items;
  const pos = new Map<Item, number>(next.map((i, n) => [i, n]));
  return byHand(items.map((i) => (pos.has(i) ? { ...i, pos: pos.get(i) } : i)));
}

/** The set back in the automatic order: its photos lose their places (the caller sorts the list again). */
export function forgetOrder<T extends Item>(items: T[], set: string | null): T[] {
  return items.map((i) => {
    if (!placed(i) || groupOf(i) !== (set ?? '')) return i;
    const { pos: _pos, ...it } = i;
    return it as T;
  });
}

/** Where in a grid of photos the pointer is: before which photo a drop puts them (0…count), and where the line is drawn. */
export function dropPlace(
  p: { x: number; y: number },
  g: { left: number; top: number; width: number; cell: number; gap: number; columns: number; count: number; rtl: boolean },
): { index: number; row: number; column: number } {
  const step = g.cell + g.gap;
  const x = g.rtl ? g.left + g.width - p.x : p.x - g.left;
  const rows = Math.max(1, Math.ceil(g.count / g.columns));
  const row = Math.max(0, Math.min(rows - 1, Math.floor((p.y - g.top + g.gap / 2) / step)));
  const inRow = Math.min(g.columns, g.count - row * g.columns);
  const column = Math.max(0, Math.min(inRow, Math.round((x + g.gap / 2) / step)));
  return { index: row * g.columns + column, row, column };
}
