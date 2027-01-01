// A photographer's landing page (Avira, 2026-11-02, the owner's request; 0102): /photographer/<token>, sent to a couple
// who asks to see a photographer's work. His photo and words, the weddings he shot that the studio starred (each its
// teaser set, or the whole gallery when the studio opened it), and what couples said. Nothing on it leads to a couple's
// own gallery: a wedding is known here by its ref (a signature of the page and the gallery), never by the gallery's id,
// and only its chosen photos are served — no download, no hearts, no hidden photo, no set kept from the guests.
import { albumSetId } from './albumSet';
import { hmac } from './auth';
import { firstNames, withAmpersand } from '../shared/names';
import { kindOf } from './galleries';
import type { Store } from './store';
import type { Gallery, PhotoData, PhotoItem } from './types';

export interface PhotographerPage {
  id: string;
  tenantId: string;
  staffName: string;
  displayName?: string;
  bio?: string;
  photoPath?: string;
  token: string;
  published: boolean;
  hiddenGalleries: string[];
  fullGalleries: string[];
  /** The studio's order of the weddings (gallery ids, 0125); one that is not here comes after them. */
  weddingOrder?: string[];
}

export interface PhotographerTestimonial {
  id: string;
  body?: string;
  coupleName?: string;
  imagePath?: string;
  /** 1 to 5; absent: the studio gave none (0125). */
  stars?: number;
  sort: number;
}

export const PHOTOGRAPHER_BUCKET = 'photographer-pages';
const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
/** A wedding without a teaser set shows this many of its photos. */
export const NO_TEASER_PHOTOS = 40;

export const isPageToken = (t: string) => TOKEN.test(t);

const sameName = (a: string, b: string) => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

/** A wedding's ref on one page: the gallery's id never leaves the Worker. */
export async function weddingRef(secret: string, pageId: string, galleryId: string): Promise<string> {
  return (await hmac(secret, `photographer|${pageId}|${galleryId}`)).replace(/[^A-Za-z0-9]/g, '').slice(0, 20);
}

/**
 * The page's name as the couple sees it, on the page and on its WhatsApp card (2026-12-26, the owner's words: "אווירה
 * צלמים - צוות יריב", not "יריב, צלם חתונות" — they book the studio's team, not one man). Avira's couples know it as
 * "אווירה צלמים"; its name in the system is "אווירה / AVIRA". Another studio: its own name.
 */
export function pageTitle(page: Pick<PhotographerPage, 'displayName' | 'staffName'>, studioName: string): string {
  const brand = studioName.includes('אווירה') ? 'אווירה צלמים' : studioName.trim();
  const team = `צוות ${(page.displayName || page.staffName).trim()}`;
  return brand ? `${brand} - ${team}` : team;
}

/** Whether a wedding opens whole: the studio opened it, or it is a sample (0123: its photos were chosen for this page). */
export const showsAll = (page: Pick<PhotographerPage, 'fullGalleries'>, g: Pick<Gallery, 'id' | 'sample'>) => g.sample === true || page.fullGalleries.includes(g.id);

/**
 * The studio's order first (0125), then the weddings it did not place, newest first — a new wedding never moves the ones
 * already arranged. The studio's screen lists them the same way (src/lib/weddingOrder.js).
 */
export function inOrder<T extends { id: string; date?: string }>(weddings: T[], order: string[] = []): T[] {
  const at = new Map(order.map((id, i) => [id, i]));
  const place = (g: T) => at.get(g.id) ?? order.length;
  return [...weddings].sort((a, b) => place(a) - place(b) || (b.date || '').localeCompare(a.date || ''));
}

/**
 * The page's weddings in the studio's order (inOrder): this photographer's (the gallery's, or the event's "צלם 1") starred photo galleries
 * and his sample weddings (0123; not while they are still empty), without those taken off the page and without a wedding
 * whose couple asked not to publish, or to be asked first (0134, 2027-01-01) — whatever the studio starred.
 */
export async function pageWeddings(store: Store, page: PhotographerPage): Promise<Gallery[]> {
  const hidden = new Set(page.hiddenGalleries);
  const starred = (await store.listGalleries(page.tenantId, 'all')).filter(
    (g) => kindOf(g) === 'photos' && !g.deletedAt && (g.sample ? (g.photoCount ?? 0) > 0 : g.studioFavorite === true) && !hidden.has(g.id),
  );
  const maybe = starred.filter((g) => (g.photographer ? sameName(g.photographer, page.staffName) : g.eventId));
  const ids = maybe.filter((g) => g.eventId).map((g) => g.eventId!);
  const events = ids.length ? await store.pageEvents(page.tenantId, ids) : {};
  return inOrder(
    maybe.filter((g) => {
      const event = g.eventId ? events[g.eventId] : undefined;
      return !event?.limited && sameName(g.photographer || event?.photographer || '', page.staffName);
    }),
    page.weddingOrder,
  );
}

const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];

/** "2026-10-19" → "אוקטובר 2026" ('' when the couple hid the date, or there is none). */
export function weddingMonth(g: Pick<Gallery, 'date' | 'hideDate'>): string {
  const m = /^(\d{4})-(\d{2})/.exec(g.date || '');
  return m && !g.hideDate ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
}

/** What a wedding shows here: its teaser set, or (opened by the studio) every photo the guests may see — never the price list. */
export function weddingPhotos(data: PhotoData | null, g: Pick<Gallery, 'guestHiddenSets'>, full: boolean): PhotoItem[] {
  if (!data) return [];
  // The price list ("בחירת אלבום", the studio's or the gallery's own copy) is never part of a portfolio.
  const off = new Set([...(g.guestHiddenSets ?? []), albumSetId(data)].filter(Boolean));
  const shown = data.items.filter((i) => !i.hidden && !i.studio && !(i.set && off.has(i.set)));
  if (full) return shown;
  const teaser = new Set(data.sets.filter((s) => s.name.replace(/\s+/g, ' ').trim() === 'טיזר').map((s) => s.id));
  const inTeaser = shown.filter((i) => i.set && teaser.has(i.set));
  return inTeaser.length ? inTeaser : shown.slice(0, NO_TEASER_PHOTOS);
}

/**
 * A wedding's title: the couple's first names. A sample the studio gave a title instead of a couple's names ("הגלריות של
 * יריב") keeps it whole — cut to its first word it said only "הגלריות" (2026-12-27).
 */
export const weddingTitle = (g: Pick<Gallery, 'coupleName' | 'sample'>) => (g.sample && !withAmpersand(g.coupleName).includes('&') ? g.coupleName.trim() : firstNames(g.coupleName));

/** A wedding as the page lists it: first names, the venue (unless the couple hid it), the month, the cover. */
export function weddingCard(g: Gallery, ref: string, full: boolean) {
  return { ref, names: weddingTitle(g), venue: g.hideVenue ? '' : (g.venue ?? ''), month: weddingMonth(g), cover: g.coverKey ?? '', full };
}
