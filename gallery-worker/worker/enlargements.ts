// The couple picks the photo of an enlargement (canvas / glass add-on of their album order) from their own gallery
// (Avira, 2026-12-29, the owner's request; docs/FEATURES.md §12קפז), instead of downloading it and uploading it again.
// The hub's album portal (/album/<token>, src/components/albums/GalleryPhotoPicker.jsx) calls the three routes in
// worker/index.ts with its portal link; the original is copied here, cloud → the hub's private `album-files` bucket,
// into the same folder the couple's own uploads go to. So the studio's side (preview, full-quality download, the
// print shop's 30-day link) and album-portal's submitPurchase need nothing new, and the file stays when the gallery
// closes or the photo leaves the cloud.
import { NOT_ALBUM } from '../shared/wedding';
import { designerPhotos, pixelSize } from './albumDesigner';
import { fetchOriginalStart, largestCopy, photoResponse } from './photos';
import type { AlbumPortalOrder, PhotoItemRead, Store } from './store';
import { HttpError, type Env, type Gallery, type PhotoData, type Settings } from './types';

/** Calls in `windowSeconds`, per order (and `perAddress` for all three together). */
export const PICK_LIMITS = { windowSeconds: 600, perAddress: 900, list: 60, preview: 600, pick: 40 } as const;

/** As MIN_ENLARGEMENT_LONG_SIDE in the hub's src/lib/albumEnlargement.js (test:whatsapp checks they agree). */
export const MIN_LONG_SIDE = 3000;

/**
 * May the couple still choose (as canCoupleChangeChoice, supabase/functions/_shared/albumChoice.ts)? Before the first
 * choice or after the studio reopened it; then until something was paid, a transfer proof uploaded or an invoice issued.
 */
export function choiceOpen(o: { workflowStatus: string; paymentStatus: string; proof: boolean; invoices: number }): boolean {
  if (o.workflowStatus === 'approved') return true;
  if (o.workflowStatus !== 'product_selected' && o.workflowStatus !== 'awaiting_payment') return false;
  return (!o.paymentStatus || o.paymentStatus === 'unpaid') && !o.proof && o.invoices === 0;
}

/** A gallery's photos to pick from: what the couple sees, without the price list, in the gallery's order. */
export function pickable(data: PhotoData | null) {
  const { gen, sets, items } = designerPhotos(data);
  const priceList = new Set(sets.filter((s) => NOT_ALBUM.test(s.name)).map((s) => s.id));
  const photos = items.filter((i) => !i.set || !priceList.has(i.set)).map((i) => ({ key: i.key, set: i.set ?? '', ...(i.ar ? { ar: i.ar } : {}) }));
  const used = new Set(photos.map((p) => p.set));
  return { gen, sets: sets.filter((s) => used.has(s.id)), photos };
}

/**
 * The stored file's name: `<ms>-<w>x<h>-@<set name, base64url>@-<file name>`. The size as the couple's uploads carry
 * it (sizeFromKey in the hub's albumEnlargement.js); the set, so the studio reads "מהגלריה: צילומי חוץ" (fromGallery
 * there). Storage takes plain characters only.
 */
export function pickedName(now: number, [w, h]: [number, number], setName: string, fileName: string): string {
  const bytes = new TextEncoder().encode(setName.slice(0, 40));
  const set = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const dot = fileName.lastIndexOf('.');
  const plain = (s: string) => s.replace(/[^a-zA-Z0-9._-]+/g, '_');
  const ext = dot > 0 ? plain(fileName.slice(dot + 1)).slice(0, 5) : 'jpg';
  const base = plain(dot > 0 ? fileName.slice(0, dot) : fileName).slice(0, 80) || 'photo';
  return `${now}-${w}x${h}-@${set}@-${base}.${ext}`;
}

/** Copies one photo's original into the order. The answer goes back to the album portal as one of the add-on's photos. */
export async function copyOriginal(ctx: { env: Env; store: Store; settings: Settings; origin: string }, order: AlbumPortalOrder, addonId: string, g: Gallery, read: PhotoItemRead & { item: NonNullable<PhotoItemRead['item']> }, setName: string) {
  const { env, store, settings, origin } = ctx;
  // The same photo may be in two folders, a full export and a small copy: always the largest.
  const item = await largestCopy(read.data, read.item);
  let size: [number, number] | null = null;
  // 64KB hold the size of nearly every photo; a long EXIF block (an embedded preview) comes before it in a few.
  for (const bytes of [65_536, 524_288]) {
    const head = await fetchOriginalStart(env, settings, read.data, item, origin, bytes);
    const type = (head.headers.get('Content-Type') ?? '').toLowerCase();
    if ((!head.ok && head.status !== 206) || /text\/|json/.test(type)) {
      await head.body?.cancel().catch(() => {});
      throw new HttpError(502, 'התמונה לא זמינה כרגע. נסו שוב בעוד כמה דקות.');
    }
    size = pixelSize(new Uint8Array(await head.arrayBuffer()).subarray(0, bytes), item.ar);
    if (size) break;
  }
  if (!size) throw new HttpError(422, 'לא הצלחנו לקרוא את התמונה הזו. בחרו תמונה אחרת, או העלו אותה כקובץ JPG.', 'unreadable');
  if (Math.max(...size) < MIN_LONG_SIDE) throw new HttpError(422, `התמונה הזו קטנה מדי להגדלה (\u2066${size[0]}×${size[1]}\u2069). בחרו תמונה אחרת.`, 'too_small');
  const full = await photoResponse(env, settings, read.data, item, 'full', new Request(`${origin}/`), false, g.id);
  if (!full.ok || !full.body) throw new HttpError(502, 'התמונה לא זמינה כרגע. נסו שוב בעוד כמה דקות.');
  const path = `${order.tenantId}/${order.orderId}/addons/${addonId}/${pickedName(Date.now(), size, setName, read.item.name)}`;
  const type = full.headers.get('Content-Type') ?? '';
  await store.putAlbumFile(path, full.body, type.startsWith('image/') ? type : 'image/jpeg', Number(full.headers.get('Content-Length')) || 0);
  return { path, width: size[0], height: size[1], set: setName };
}
