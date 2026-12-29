// Page layouts made for the photos that are on the page (Avira, 2026-12-27: the couple builds the album themselves).
// The owner's 42 layouts fit some mixes of portrait and landscape photos and cut up to half of a photo in others (and
// there is none for one or nine photos). Here a page is cut by "slicing": every way to put the photos side by side or
// one above the other has a shape of its own, and the one closest to the page's shape crops the least. The owner's
// layouts compete with the made ones and win when they fit as well. Pure; the same photos always give the same page.
// §12קפה (2026-12-29): inside the album a page has no white margins, as in the 953 printed pages that were measured; and
// some mixes of photos fill a page while others do not (mixFits).
import { GAP_X, GAP_Y, TEMPLATES, albumSize, crossesFold, fillSpread, slotAspect, type AlbumSize, type AlbumTemplate, type Rect } from './album';

export interface PagePhoto {
  key: string;
  ar: number;
}

/** A layout with the photo of each slot (slots[i] holds keys[i]). */
export interface PageLayout {
  template: AlbumTemplate;
  keys: string[];
  /** Lower is better. */
  cost: number;
}

/** The most photos the maker lays on one spread. */
export const MAX_ON_PAGE = 10;
const HALF_MAX = 5;
const MIN_W = 0.07;
const MIN_H = 0.2;
const HALF_W = 0.5 - GAP_X / 2;
const RIGHT: Rect = { x: 0.5 + GAP_X / 2, y: 0, w: HALF_W, h: 1 };
const LEFT: Rect = { x: 0, y: 0, w: HALF_W, h: 1 };
const WHOLE: Rect = { x: 0, y: 0, w: 1, h: 1 };
/** The opening's white panel for the names: the right quarter, or the whole right page. */
const QUARTER_PANEL: Rect = { x: 0.7475, y: 0, w: 0.2525, h: 1 };
const HALF_PANEL: Rect = { x: 0.5044, y: 0, w: 0.4956, h: 1 };
const BESIDE_PANEL: Rect = { x: 0.5 + GAP_X / 2, y: 0, w: 0.7475 - GAP_X - 0.5 - GAP_X / 2, h: 1 };

type Tree = { ar: number; leaf?: PagePhoto; dir?: 'side' | 'stack'; a?: Tree; b?: Tree };
type Placed = { rect: Rect; photo: PagePhoto };

const safeAr = (p: PagePhoto) => (p.ar > 0.2 && p.ar < 5 ? p.ar : 1.5);
const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** Every way to slice these photos, in this order (the first one is the rightmost / the top one). */
function trees(photos: PagePhoto[]): Tree[] {
  if (photos.length === 1) return [{ ar: safeAr(photos[0]), leaf: photos[0] }];
  const out: Tree[] = [];
  for (let k = 1; k < photos.length; k++)
    for (const a of trees(photos.slice(0, k)))
      for (const b of trees(photos.slice(k))) {
        out.push({ dir: 'side', a, b, ar: a.ar + b.ar });
        out.push({ dir: 'stack', a, b, ar: 1 / (1 / a.ar + 1 / b.ar) });
      }
  return out;
}

function place(t: Tree, r: Rect, out: Placed[] = []): Placed[] {
  if (t.leaf) {
    out.push({ rect: r, photo: t.leaf });
    return out;
  }
  const { a, b } = t as Required<Pick<Tree, 'a' | 'b'>>;
  if (t.dir === 'side') {
    const w = (r.w - GAP_X) * (a.ar / (a.ar + b.ar));
    place(a, { x: r.x + r.w - w, y: r.y, w, h: r.h }, out); // the first photo on the right
    place(b, { x: r.x, y: r.y, w: r.w - GAP_X - w, h: r.h }, out);
  } else {
    const h = (r.h - GAP_Y) * (1 / a.ar / (1 / a.ar + 1 / b.ar));
    place(a, { x: r.x, y: r.y, w: r.w, h }, out);
    place(b, { x: r.x, y: r.y + h + GAP_Y, w: r.w, h: r.h - GAP_Y - h }, out);
  }
  return out;
}

/** The group in its own shape, centred in a white area. */
function inset(ar: number, r: Rect, size: AlbumSize): Rect {
  const cm = (ar * size.heightCm) / size.widthCm; // width of a group as high as the spread
  const scale = Math.min((r.h * 0.86) / 1, (r.w * 0.88) / cm);
  const w = cm * scale;
  const h = scale;
  return { x: r.x + (r.w - w) / 2, y: r.y + (r.h - h) / 2, w, h };
}

/** How good a page is: little cropping, no face on the fold, nothing tiny, not too much white. */
function costOf(placed: Placed[], panels: Rect[], size: AlbumSize): number {
  const losses = placed.map((p) => {
    const a = slotAspect(p.rect, size);
    return 1 - Math.min(a / safeAr(p.photo), safeAr(p.photo) / a);
  });
  const areas = placed.map((p) => p.rect.w * p.rect.h);
  const total = areas.reduce((x, y) => x + y, 0);
  const mean = total / areas.length;
  if (placed.some((p) => p.rect.w < MIN_W || p.rect.h < MIN_H)) return Infinity;
  let fold = 0;
  for (const p of placed)
    if (crossesFold(p.rect)) {
      const at = (0.5 - p.rect.x) / p.rect.w;
      fold += at > 0.28 && at < 0.72 ? 0.35 : 0.14;
    }
  const worst = Math.max(...losses);
  const white = Math.max(0, 1 - total - panels.reduce((n, r) => n + r.w * r.h, 0));
  return 1.5 * (losses.reduce((x, y) => x + y, 0) / losses.length) + 3 * Math.max(0, worst - 0.2) + fold + 0.7 * Math.max(0, 0.45 - Math.min(...areas) / mean) + 0.55 * white;
}

/** 53 bits of a text, as letters and digits: the same layout always gets the same id. */
function hash(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

function made(placed: Placed[], panels: Rect[], size: AlbumSize): PageLayout {
  const slots = placed.map((p) => ({ x: round4(p.rect.x), y: round4(p.rect.y), w: round4(p.rect.w), h: round4(p.rect.h) }));
  return { template: { id: `c_g${hash(JSON.stringify([slots, panels]))}`, slots, panels, uses: 0 }, keys: placed.map((p) => p.photo.key), cost: costOf(placed, panels, size) };
}

/** The few best ways to put a group in one area (its own shape stretched to fill it, or centred in white). */
function groupIn(photos: PagePhoto[], r: Rect, size: AlbumSize, keep: number): Placed[][] {
  const target = slotAspect(r, size);
  const byShape = [...photos].sort((a, b) => safeAr(a) - safeAr(b));
  const orders = photos.length > 2 ? [photos, byShape, [...byShape].reverse()] : photos.length === 2 ? [photos, [photos[1], photos[0]]] : [photos];
  const seen = new Set<string>();
  const all: { placed: Placed[]; cost: number }[] = [];
  for (const order of orders) {
    const sig = order.map((p) => p.key).join();
    if (seen.has(sig)) continue;
    seen.add(sig);
    for (const t of trees(order)) {
      const off = Math.abs(Math.log(t.ar / target));
      const rects = off < 0.3 ? [r] : off < 1.2 ? [inset(t.ar, r, size)] : [];
      for (const rect of rects) {
        const placed = place(t, rect);
        // White inside this area only: the panels are the rest of the spread.
        const cost = costOf(placed, [{ x: 0, y: 0, w: 1 - r.w * r.h, h: 1 }], size);
        if (cost < Infinity) all.push({ placed, cost });
      }
    }
  }
  return all
    .sort((a, b) => a.cost - b.cost)
    .slice(0, keep)
    .map((x) => x.placed);
}

/** Two layouts that look alike: every slot has a twin within about 2 cm. */
export function sameShape(a: AlbumTemplate, b: AlbumTemplate): boolean {
  const near = (p: Rect, q: Rect) => Math.abs(p.x - q.x) < 0.025 && Math.abs(p.y - q.y) < 0.05 && Math.abs(p.w - q.w) < 0.025 && Math.abs(p.h - q.h) < 0.05;
  return a.slots.length === b.slots.length && a.slots.every((p) => b.slots.some((q) => near(p, q)));
}

// The columns his pages are made of, each as high as the page: one tall photo, two or three small ones, a wide one.
const COLUMNS = ['P', 'PP', 'PL', 'LL', 'LLL', 'L'] as const;
type Column = (typeof COLUMNS)[number];
const TALL = 2 / 3;
const WIDE = 1.5;
const COLUMN_AR = Object.fromEntries(COLUMNS.map((c) => [c, 1 / [...c].reduce((h, x) => h + 1 / (x === 'P' ? TALL : WIDE), 0)])) as Record<Column, number>;
export const isTall = (ar: number): boolean => ar < 1;

const columnSets = new Map<string, Column[][]>();
/** The rows of columns that hold this many tall and wide photos and come near the page's width, the fold between photos first. */
function columnsFor(tall: number, wide: number, target: number): Column[][] {
  const id = `${tall}|${wide}|${target.toFixed(3)}`;
  const known = columnSets.get(id);
  if (known) return known;
  const out: Column[][] = [];
  const orders = (left: Column[], done: Column[], all: Column[][]) => {
    if (!left.length) all.push(done);
    for (const c of new Set(left)) orders(left.filter((_, i) => i !== left.indexOf(c)), [...done, c], all);
    return all;
  };
  /** How deep the fold is inside a column (0 = it falls between two). */
  const onFold = (cols: Column[]) => {
    const total = cols.reduce((n, c) => n + COLUMN_AR[c], 0);
    let x = 0;
    for (const c of cols) {
      const w = COLUMN_AR[c] / total;
      if (x < 0.49 && x + w > 0.51) return Math.min((0.5 - x) / w, (x + w - 0.5) / w);
      x += w;
    }
    return 0;
  };
  const pick = (from: number, t: number, w: number, cols: Column[]) => {
    if (!t && !w) {
      const ar = cols.reduce((n, c) => n + COLUMN_AR[c], 0);
      if (cols.length > 1 && Math.abs(Math.log(ar / target)) < 0.33)
        out.push(...orders(cols, [], []).map((o) => ({ o, off: onFold(o) })).sort((a, b) => a.off - b.off).slice(0, 4).map((x) => x.o));
      return;
    }
    if (cols.length === 6) return;
    for (let i = from; i < COLUMNS.length; i++) {
      const c = COLUMNS[i];
      const p = [...c].filter((x) => x === 'P').length;
      if (p <= t && c.length - p <= w) pick(i, t - p, w - (c.length - p), [...cols, c]);
    }
  };
  pick(0, tall, wide, []);
  columnSets.set(id, out);
  return out;
}

/** The photos in such columns, the first ones on the right. */
function inColumns(photos: PagePhoto[], size: AlbumSize): Placed[][] {
  const tall = photos.filter((p) => isTall(safeAr(p)));
  const wide = photos.filter((p) => !isTall(safeAr(p)));
  return columnsFor(tall.length, wide.length, slotAspect(WHOLE, size)).map((cols) => {
    let [t, w] = [0, 0];
    const parts = cols.map((c) =>
      [...c].map((x): Tree => {
        const leaf = x === 'P' ? tall[t++] : wide[w++];
        return { ar: safeAr(leaf), leaf };
      }).reduceRight((b, a) => ({ dir: 'stack', a, b, ar: 1 / (1 / a.ar + 1 / b.ar) })),
    );
    return place(parts.reduceRight((b, a) => ({ dir: 'side', a, b, ar: a.ar + b.ar })), WHOLE);
  });
}

/** White above this share of the page is a margin, not the gaps between the photos. */
const MOST_WHITE = 0.05;
/** A layout that cuts more than this off one of its photos is not offered while there is another. */
const MOST_CUT = 0.45;
const whiteOf = (t: AlbumTemplate) => 1 - [...t.slots, ...t.panels].reduce((n, r) => n + r.w * r.h, 0);
export const hasMargins = (t: AlbumTemplate): boolean => whiteOf(t) > MOST_WHITE;
/** What each photo loses in its slot. */
const cuts = (l: PageLayout, ars: Map<string, number>, size: AlbumSize): number[] =>
  l.template.slots.map((r, i) => {
    const [a, b] = [slotAspect(r, size), ars.get(l.keys[i]) ?? 1.5];
    return 1 - Math.min(a / b, b / a);
  });

const cache = new Map<string, PageLayout[]>();

/**
 * The layouts for these photos (in the order they were taken), the best first. `opening`: with the white panel for the
 * names. More photos than MAX_ON_PAGE (a page filled in the full editor) get two plain rows; no photos, nothing.
 */
export function pageLayouts(photos: PagePhoto[], opts: { opening?: boolean; sizeKey?: string } = {}): PageLayout[] {
  const n = photos.length;
  if (n === 0) return [];
  const id = `${opts.opening ? 'o' : ''}|${opts.sizeKey ?? ''}|${photos.map((p) => `${p.key}:${p.ar}`).join()}`;
  const known = cache.get(id);
  if (known) return known;
  const size = albumSize(opts.sizeKey);
  if (n > MAX_ON_PAGE) {
    const top = Math.ceil(n / 2);
    const row = (list: PagePhoto[], y: number) => {
      const w = (1 - GAP_X * (list.length - 1)) / list.length;
      return list.map((photo, i) => ({ photo, rect: { x: 1 - (i + 1) * w - i * GAP_X, y, w, h: (1 - GAP_Y) / 2 } }));
    };
    return [made([...row(photos.slice(0, top), 0), ...row(photos.slice(top), (1 + GAP_Y) / 2)], [], size)];
  }
  const ars = new Map(photos.map((p) => [p.key, safeAr(p)]));
  const out: PageLayout[] = [];
  const pairs = (rightArea: Rect | null, leftArea: Rect, panels: Rect[]) => {
    const keep = n <= 4 ? 6 : 3;
    // The first photos go to the right page, and also the other way of sharing them by shape.
    const byShape = [...photos].sort((a, b) => safeAr(a) - safeAr(b));
    for (const order of n > 1 ? [photos, byShape, [...byShape].reverse()] : [photos])
      for (let k = 0; k <= n; k++) {
        if (k > HALF_MAX || n - k > HALF_MAX || (!rightArea && k > 0)) continue;
        // A page with nothing on it only when there is a single photo; beside the names, never.
        if (rightArea && (k === 0 || (k === n && (n > 1 || panels.length)))) continue;
        const rights = k ? groupIn(order.slice(0, k), rightArea!, size, keep) : [[]];
        const lefts = n - k ? groupIn(order.slice(k), leftArea, size, keep) : [[]];
        for (const a of rights) for (const b of lefts) out.push(made([...a, ...b], panels, size));
      }
  };
  if (opts.opening) {
    pairs(BESIDE_PANEL, LEFT, [QUARTER_PANEL]);
    pairs(null, LEFT, [HALF_PANEL]);
  } else {
    pairs(RIGHT, LEFT, []);
    if (n >= 2 && n <= 4) for (const placed of groupIn(photos, WHOLE, size, 6)) out.push(made(placed, [], size));
    if (n === 1) out.push(made([{ rect: WHOLE, photo: photos[0] }], [], size));
    if (n >= 3) for (const placed of inColumns(photos, size)) out.push(made(placed, [], size));
    for (const t of TEMPLATES) {
      if (t.panels.length || t.slots.length !== n) continue;
      const keys = fillSpread(t, photos, size).map((f) => f.photo);
      const by = new Map(photos.map((p) => [p.key, p]));
      const cost = costOf(t.slots.map((rect, i) => ({ rect, photo: by.get(keys[i])! })), [], size);
      // The owner's own layouts come first where they fit and no photo has its middle on the fold.
      const own = { template: t, keys, cost };
      const fold = t.slots.some((r) => crossesFold(r) && Math.abs((0.5 - r.x) / r.w - 0.5) < 0.22);
      out.push({ ...own, cost: cost - (Math.max(...cuts(own, ars, size)) < 0.2 && !fold ? 0.2 : 0.05) });
    }
  }
  // Full pages only. One or two tall photos alone cannot fill a page without losing half of themselves: they keep the white.
  const full = opts.opening ? [] : out.filter((l) => !hasMargins(l.template));
  const little = (l: PageLayout) => Math.max(...cuts(l, ars, size)) <= MOST_CUT;
  const whole = full.filter(little);
  const offered = opts.opening ? out : whole.length ? whole : n > 2 && full.length ? full : out.filter(little);
  // One of each shape (the same slots with other photos in them is not another layout).
  const list: PageLayout[] = [];
  for (const l of offered.filter((x) => x.cost < Infinity).sort((a, b) => a.cost - b.cost)) if (list.length < 40 && !list.some((k) => sameShape(k.template, l.template))) list.push(l);
  if (cache.size > 400) cache.clear();
  cache.set(id, list);
  return list;
}

// ---------- which photos fill a page ----------

const mixes = new Map<string, { fits: boolean; cost: number }>();
/**
 * A page of this many tall and wide photos: does it fill without cutting much, and how good is its best layout. Two tall
 * with two wide do fit, only in small pieces: his albums have almost no such page (2 of 953), so it counts as one that lacks.
 */
export function mixOf(tall: number, wide: number, sizeKey?: string): { fits: boolean; cost: number } {
  const id = `${tall}|${wide}|${sizeKey ?? ''}`;
  const known = mixes.get(id);
  if (known) return known;
  const photos = [...Array(tall).fill(TALL), ...Array(wide).fill(WIDE)].map((ar: number, i) => ({ key: `m${i}`, ar }));
  const best = pageLayouts(photos, { sizeKey })[0];
  let mix = { fits: false, cost: 9 };
  if (best) {
    const lost = cuts(best, new Map(photos.map((p) => [p.key, p.ar])), albumSize(sizeKey));
    const fits = !hasMargins(best.template) && Math.max(...lost) < 0.3 && lost.reduce((a, b) => a + b, 0) / lost.length < 0.13;
    mix = { fits: fits && !(tall === 2 && wide === 2), cost: best.cost };
  }
  mixes.set(id, mix);
  return mix;
}
