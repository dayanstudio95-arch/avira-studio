// Page layouts made for the photos that are on the page (Avira, 2026-12-27: the couple builds the album themselves).
// The owner's 42 layouts fit some mixes of portrait and landscape photos and cut up to half of a photo in others (and
// there is none for one or nine photos). Here a page is cut by "slicing": every way to put the photos side by side or
// one above the other has a shape of its own, and the one closest to the page's shape crops the least. The owner's
// layouts compete with the made ones and win when they fit as well. Pure; the same photos always give the same page.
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
    for (const t of TEMPLATES) {
      if (t.panels.length || t.slots.length !== n) continue;
      const keys = fillSpread(t, photos, size).map((f) => f.photo);
      const by = new Map(photos.map((p) => [p.key, p]));
      const cost = costOf(t.slots.map((rect, i) => ({ rect, photo: by.get(keys[i])! })), [], size);
      // The owner's own layouts win a close call.
      out.push({ template: t, keys, cost: cost - 0.05 });
    }
  }
  // One of each shape (the same slots with other photos in them is not another layout).
  const list: PageLayout[] = [];
  for (const l of out.filter((x) => x.cost < Infinity).sort((a, b) => a.cost - b.cost)) if (list.length < 40 && !list.some((k) => sameShape(k.template, l.template))) list.push(l);
  if (cache.size > 400) cache.clear();
  cache.set(id, list);
  return list;
}
