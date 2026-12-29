// §12קפז: the couple picks an enlargement's photo from their gallery through the album portal's link, and the original
// is copied into the order. Synthetic photos only (a JPEG header made here).
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../worker/index';
import { choiceOpen, pickable, pickedName } from '../worker/enlargements';
import { photoKey } from '../worker/photos';
import { storeFor, type AlbumPortalOrder } from '../worker/store';
import type { MemoryStore } from '../worker/store-memory';
import { SupabaseStore } from '../worker/store-supabase';
import type { Env, Gallery } from '../worker/types';
import { fakeEnv } from './fake-kv';

const jpeg = (w: number, h: number) =>
  new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 72, 0, 72, 0, 0, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
/** Photo 03 is a small one, photo 04 is no picture. */
const env = {
  ...fakeEnv(),
  CLOUD_MOCK: '1',
  HUB_URL: 'https://hub.example',
  ASSETS: { fetch: async (r: Request) => (r.url.includes('04.jpg') ? new Response('GIF89a', { headers: { 'Content-Type': 'image/gif' } }) : new Response(r.url.includes('03.jpg') ? jpeg(1350, 1080) : jpeg(6000, 4000), { headers: { 'Content-Type': 'image/jpeg' } })) },
} as unknown as Env;
const sha = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))), (b) => b.toString(16).padStart(2, '0')).join('');
const ADDON = '11111111-1111-4111-8111-111111111111';

let n = 0;
async function order(over: Partial<AlbumPortalOrder> = {}, gallery: Partial<Gallery> = {}) {
  n++;
  const tid = `00000000-0000-4000-8000-${(0xe1000 + n).toString(16).padStart(12, '0')}`;
  const store = (await storeFor(env)) as MemoryStore;
  store.seedTenant({ id: tid, slug: `enlarge-${n}`, photos: true });
  const id = `e1${n.toString(16).padStart(14, '0')}`;
  await store.putGallery({ id, tenantId: tid, kind: 'photos', coupleName: 'זוג', date: '2026-09-01', films: [], createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), days: 30, hasCover: false, views: 0, downloads: 0, password: 'e1-secret', ...gallery } as Gallery);
  const items = Array.from({ length: 6 }, (_, i) => {
    const ref = `m:/demo/photos/0${i + 1}.jpg`;
    return { key: photoKey(ref), name: i ? `IMG_${i + 1}.jpg` : 'דניאלה ודן 1.JPG', ref, ar: i === 1 ? 0.667 : 1.5, set: i === 5 ? 'price' : 'out', ...(i === 4 ? { hidden: true } : {}) };
  });
  await store.savePhotos(tid, id, { folderUrl: 'x', provider: 'mock', sets: [{ id: 'teaser', name: 'טיזר' }, { id: 'out', name: 'צילומי חוץ' }, { id: 'price', name: 'בחירת אלבום' }], items });
  const token = `enlarge-portal-token-${n}-0123456789`;
  store.portalOrders.set(await sha(token), { tenantId: tid, orderId: `order-${n}`, workflowStatus: 'approved', paymentStatus: 'unpaid', proof: false, invoices: 0, galleries: [id], ...over });
  store.photoAddons.add(`${tid}/${ADDON}`);
  const call = (path: string, data: Record<string, unknown> = {}) =>
    worker.fetch(new Request(`https://films.test/api/album-portal/gallery${path}`, { method: 'POST', headers: { Origin: 'https://hub.example', 'Content-Type': 'application/json', 'cf-connecting-ip': `198.51.100.${n}` }, body: JSON.stringify({ token, galleryId: id, addonId: ADDON, ...data }) }), env);
  return { tid, store, id, items, token, call };
}

describe("an enlargement's photo, from the couple's gallery", () => {
  it('the list: what the couple sees, by its sets, without the price list; small previews only', async () => {
    const { call, id, items } = await order();
    const res = await call('');
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://hub.example');
    const { galleries } = (await res.json()) as { galleries: Record<string, any>[] };
    expect(galleries).toHaveLength(1);
    expect(galleries[0].sets).toEqual([{ id: 'out', name: 'צילומי חוץ' }]);
    expect(galleries[0].photos).toEqual(items.slice(0, 4).map((i) => ({ key: i.key, set: 'out', ar: i.ar })));
    expect(JSON.stringify(galleries)).not.toMatch(/m:\/|e1-secret/);
    const at = (s: string) => worker.fetch(new Request(`https://films.test/api/photos/${id}/v0/${items[0].key}?s=${s}&pt=${encodeURIComponent(galleries[0].thumbsToken)}`), env);
    expect((await at('m')).status).toBe(200);
    expect((await at('full')).status).not.toBe(200);
  });

  it('a pick: the original goes into the order, with its size and set in the name', async () => {
    const { call, store, tid, items } = await order();
    const res = await call('/pick', { key: items[1].key });
    expect(res.status).toBe(200);
    const got = (await res.json()) as { path: string; width: number; height: number; set: string };
    // Turned by the photo's shape.
    expect(got).toMatchObject({ width: 4000, height: 6000, set: 'צילומי חוץ' });
    expect(got.path.startsWith(`${tid}/order-${n}/addons/${ADDON}/`)).toBe(true);
    expect(got.path).toMatch(/\/\d+-4000x6000-@[A-Za-z0-9_-]+@-IMG_2\.jpg$/);
    expect(store.albumFiles.get(got.path)).toEqual({ bytes: jpeg(6000, 4000), type: 'image/jpeg' });
    // A Hebrew file name: plain characters only.
    const heb = (await (await call('/pick', { key: items[0].key })).json()) as { path: string };
    expect(heb.path.split('/').pop()).toMatch(/^[A-Za-z0-9@._-]+\.JPG$/);
  });

  it('a small photo and a file that is no photo are refused, and nothing is kept', async () => {
    const { call, store, items } = await order();
    const before = store.albumFiles.size;
    const small = await call('/pick', { key: items[2].key });
    expect(small.status).toBe(422);
    expect(((await small.json()) as { error: string }).error).toContain('1350×1080');
    expect((await call('/pick', { key: items[3].key })).status).toBe(422);
    expect(store.albumFiles.size).toBe(before);
  });

  it("never a hidden photo, the price list, another order's gallery or another add-on", async () => {
    const { call, items } = await order();
    const other = await order();
    expect((await call('/pick', { key: items[4].key })).status).toBe(404);
    expect((await call('/preview', { key: items[4].key })).status).toBe(404);
    expect((await call('/pick', { key: items[5].key })).status).toBe(404);
    expect((await call('/pick', { key: items[0].key, galleryId: other.id })).status).toBe(404);
    expect((await call('/pick', { key: items[0].key, addonId: '22222222-2222-4222-8222-222222222222' })).status).toBe(404);
    expect((await call('/preview', { key: items[0].key })).status).toBe(200);
    expect((await call('', { token: 'a-wrong-link-0000000000' })).status).toBe(404);
    expect((await call('', { token: 5 })).status).toBe(404);
  });

  it('a closed gallery still opens; one in the trash does not; nothing once the payment began', async () => {
    const closed = await order({}, { expiresAt: '2026-01-01T00:00:00Z' });
    const list = (await (await closed.call('')).json()) as { galleries: { id: string; thumbsToken: string }[] };
    expect(list.galleries).toHaveLength(1);
    expect((await worker.fetch(new Request(`https://films.test/api/photos/${closed.id}/v0/${closed.items[0].key}?s=m&pt=${encodeURIComponent(list.galleries[0].thumbsToken)}`), env)).status).toBe(200);
    expect((await closed.call('/pick', { key: closed.items[0].key })).status).toBe(200);
    const trashed = await order({}, { deletedAt: new Date().toISOString() });
    expect(((await (await trashed.call('')).json()) as { galleries: unknown[] }).galleries).toEqual([]);
    expect((await trashed.call('/pick', { key: trashed.items[0].key })).status).toBe(404);
    const paid = await order({ workflowStatus: 'awaiting_payment', proof: true });
    expect((await paid.call('')).status).toBe(403);
    expect((await paid.call('/pick', { key: paid.items[0].key })).status).toBe(403);
  });

  it('picks are counted per order', async () => {
    const { call, items } = await order();
    let last = 0;
    for (let i = 0; i < 41; i++) last = (await call('/pick', { key: items[0].key })).status;
    expect(last).toBe(429);
  });

  it('when the couple may choose, the names, and an empty gallery', () => {
    const o = { workflowStatus: 'awaiting_payment', paymentStatus: 'unpaid', proof: false, invoices: 0 };
    expect(choiceOpen(o)).toBe(true);
    expect(choiceOpen({ ...o, workflowStatus: 'approved', paymentStatus: 'paid' })).toBe(true);
    expect([choiceOpen({ ...o, proof: true }), choiceOpen({ ...o, invoices: 1 }), choiceOpen({ ...o, paymentStatus: 'paid' }), choiceOpen({ ...o, workflowStatus: 'in_print' }), choiceOpen({ ...o, workflowStatus: 'in_review' })]).toEqual([false, false, false, false, false]);
    expect(pickedName(5, [6000, 4000], '', '../a b.jpeg')).toBe('5-6000x4000-@@-.._a_b.jpeg');
    expect(pickable(null)).toEqual({ gen: 0, sets: [], photos: [] });
  });
});

describe('the order and the file, on Supabase', () => {
  afterEach(() => vi.unstubAllGlobals());
  const T = '00000000-0000-4000-8000-0000000e1ab1';
  it('the order by its link, with the design gallery first and the event galleries after it', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (u: string) => {
      asked.push(u);
      return Response.json(u.includes('/album_orders') ? [{ id: 'o1', tenant_id: T, event_id: 'ev', films_gallery_id: 'g1', workflow_status: 'approved', payment_status: 'unpaid', transfer_proof_file_key: null, invoices_list: null }] : [{ id: 'g2' }, { id: 'g1' }]);
    });
    const s = new SupabaseStore('https://db.test', 'k');
    expect(await s.albumPortalOrder('a'.repeat(64))).toEqual({ tenantId: T, orderId: 'o1', workflowStatus: 'approved', paymentStatus: 'unpaid', proof: false, invoices: 0, galleries: ['g1', 'g2'] });
    expect(asked[0]).toContain('portal_token_revoked_at=is.null');
    expect(asked[1]).toContain(`tenant_id=eq.${T}`);
    asked.length = 0;
    expect(await s.albumPortalOrder("x' or 1")).toBeNull();
    expect(await s.albumAddonTakesPhoto(T, 'x,y')).toBe(false);
    expect(asked).toEqual([]);
  });

  it('the upload: private bucket, whole file only', async () => {
    let sent: { url: string; init: RequestInit } | null = null;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => ((sent = { url, init }), new Response('{}')));
    const s = new SupabaseStore('https://db.test', 'k');
    const body = () => new Response(new Uint8Array([1, 2, 3])).body!;
    await s.putAlbumFile('t/o/addons/a/1-6000x4000-@@-x.jpg', body(), 'image/jpeg', 3);
    expect(sent!.url).toBe('https://db.test/storage/v1/object/album-files/t/o/addons/a/1-6000x4000-%40%40-x.jpg');
    expect((sent!.init.headers as Record<string, string>)['Content-Type']).toBe('image/jpeg');
    await expect(s.putAlbumFile('t/x.jpg', body(), 'image/jpeg', 9)).rejects.toThrow('cut');
    vi.stubGlobal('fetch', async () => new Response('no', { status: 400 }));
    await expect(s.putAlbumFile('t/x.jpg', body(), 'image/jpeg', 3)).rejects.toThrow('400');
  });
});
