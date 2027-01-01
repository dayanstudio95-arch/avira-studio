// A photographer's landing page (Avira, 2026-11-02; 0102): his starred weddings only (his name on the gallery, or the
// event's "צלם 1"), never a gallery's id, each wedding's teaser photos (all of them once the studio opened it, still
// without a set kept from the guests or a hidden photo), preview sizes only, the page's own pictures only, views
// counted, and nothing at all once the page is off. Synthetic photos only.
import { describe, expect, it } from 'vitest';
import worker from '../worker/index';
// @ts-expect-error the studio's screen is plain JavaScript
import { inOrder as hubOrder } from '../../src/lib/weddingOrder.js';
import { inOrder, pageTitle, weddingPhotos, weddingTitle } from '../worker/photographerPage';
import { photoKey } from '../worker/photos';
import { storeFor } from '../worker/store';
import type { MemoryStore } from '../worker/store-memory';
import type { Env, Gallery } from '../worker/types';
import { fakeEnv } from './fake-kv';

const env = {
  ...fakeEnv(),
  CLOUD_MOCK: '1',
  ASSETS: { fetch: async () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { 'Content-Type': 'image/jpeg' } }) },
} as unknown as Env;

let n = 0;
async function setup() {
  n++;
  const tid = `00000000-0000-4000-8000-${(0xe1000 + n).toString(16).padStart(12, '0')}`;
  const store = (await storeFor(env)) as MemoryStore;
  store.seedTenant({ id: tid, slug: `pp-${n}`, photos: true, phone: '050-1234567' });
  let i = 0;
  const gallery = async (over: Partial<Gallery> = {}) => {
    i++;
    const id = `e1${n.toString(16).padStart(2, '0')}${i.toString(16).padStart(12, '0')}`;
    await store.putGallery({ id, tenantId: tid, kind: 'photos', coupleName: `זוג${i} כהן & בת${i} לוי`, date: `2026-0${i}-10`, venue: `אולם ${i}`, films: [], createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(), days: 30, hasCover: false, views: 0, downloads: 0, ...over } as Gallery);
    const refs = Array.from({ length: 6 }, (_, k) => `m:/demo/photos/${String(k + 1).padStart(2, '0')}.jpg`);
    const items = refs.map((ref, k) => ({ key: photoKey(ref), name: `IMG_${k}.jpg`, ref, ar: 1.5, set: k < 2 ? 'teaser' : k < 4 ? 'ready' : 'party', ...(k === 1 ? { hidden: true } : {}) }));
    await store.savePhotos(tid, id, { folderUrl: 'https://www.dropbox.com/scl/fo/x/y?rlkey=k&dl=0', provider: 'mock', sets: [{ id: 'teaser', name: 'טיזר' }, { id: 'ready', name: 'התארגנות' }, { id: 'party', name: 'מסיבה' }], items });
    return { id, keys: items.map((x) => x.key) };
  };
  const token = `pageToken${n}abcdefghijklmnop`;
  const page = { id: `00000000-0000-4000-9000-${n.toString(16).padStart(12, '0')}`, tenantId: tid, staffName: 'יריב', token, published: true, hiddenGalleries: [] as string[], fullGalleries: [] as string[], bio: 'מצלם רגעים אמיתיים', photoPath: '' };
  store.photographerPages.set(page.id, page);
  const call = (path: string) => worker.fetch(new Request(`https://films.test${path}`), env);
  return { tid, store, gallery, page, token, call };
}

describe("the photographer's page", () => {
  it('his starred weddings (also through the event), first names and venue, no gallery id, views counted', async () => {
    const { store, gallery, page, token, call } = await setup();
    const mine = await gallery({ studioFavorite: true, photographer: ' יריב ' });
    const viaEvent = await gallery({ studioFavorite: true, eventId: '11111111-1111-4111-8111-111111111111', hideVenue: true });
    store.eventTeams.set('11111111-1111-4111-8111-111111111111', { tenantId: page.tenantId, photographer: 'יריב' });
    const notStarred = await gallery({ photographer: 'יריב' });
    const someoneElse = await gallery({ studioFavorite: true, photographer: 'אבי' });
    const hidden = await gallery({ studioFavorite: true, photographer: 'יריב' });
    page.hiddenGalleries.push(hidden.id);
    const res = await call(`/api/photographer/${token}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { name: string; whatsapp: string; weddings: { ref: string; names: string; venue: string; month: string }[] };
    expect(body.name).toBe('יריב');
    expect(body.whatsapp).toBe('972501234567');
    expect(body.weddings.map((w) => w.names)).toEqual(['זוג2 & בת2', 'זוג1 & בת1']);
    expect(body.weddings.map((w) => w.venue)).toEqual(['', 'אולם 1']);
    expect(body.weddings[1].month).toBe('ינואר 2026');
    const text = JSON.stringify(body);
    for (const g of [mine, viaEvent, notStarred, someoneElse, hidden]) expect(text).not.toContain(g.id);
    expect(store.pageViews.get(page.id)).toBe(1);
  });

  it('a couple who asked not to publish is never on it, starred or opened whole, nor their photos (0134)', async () => {
    const { store, gallery, page, token, call } = await setup();
    const ev = (n: number) => `${n}1111111-1111-4111-8111-111111111111`;
    store.eventTeams.set(ev(1), { tenantId: page.tenantId, photographer: 'יריב' });
    store.eventTeams.set(ev(2), { tenantId: page.tenantId, photographer: 'יריב' });
    await gallery({ studioFavorite: true, photographer: 'יריב', eventId: ev(1) });
    const second = await gallery({ studioFavorite: true, eventId: ev(2) });
    page.fullGalleries.push(second.id);
    const list = async () => ((await (await call(`/api/photographer/${token}`)).json()) as { weddings: { ref: string; names: string }[] }).weddings;
    const before = await list();
    expect(before.map((w) => w.names)).toEqual(['זוג2 & בת2', 'זוג1 & בת1']);
    const ref = before[0].ref;
    expect((await call(`/api/photographer/${token}/w/${ref}`)).status).toBe(200);
    store.eventTeams.get(ev(2))!.limited = true;
    expect((await list()).map((w) => w.names)).toEqual(['זוג1 & בת1']);
    expect((await call(`/api/photographer/${token}/w/${ref}`)).status).toBe(404);
    store.eventTeams.get(ev(1))!.limited = true;
    expect(await list()).toEqual([]);
  });

  it('a wedding shows its teaser; opened whole: every photo the guests may see; only those photos, in preview sizes', async () => {
    const { gallery, page, token, call } = await setup();
    const g = await gallery({ studioFavorite: true, photographer: 'יריב', guestHiddenSets: ['ready'] });
    const ref = ((await (await call(`/api/photographer/${token}`)).json()) as { weddings: { ref: string }[] }).weddings[0].ref;
    const teaser = (await (await call(`/api/photographer/${token}/w/${ref}`)).json()) as { items: { key: string }[]; base: string };
    // The teaser set without its hidden photo.
    expect(teaser.items.map((i) => i.key)).toEqual([g.keys[0]]);
    expect((await call(`${teaser.base}/${g.keys[0]}?s=l`)).status).toBe(200);
    expect((await call(`${teaser.base}/${g.keys[4]}?s=m`)).status).toBe(404);
    // Opened whole: no hidden photo, no set kept from the guests.
    page.fullGalleries.push(g.id);
    const whole = (await (await call(`/api/photographer/${token}/w/${ref}`)).json()) as { items: { key: string }[] };
    expect(whole.items.map((i) => i.key)).toEqual([g.keys[0], g.keys[4], g.keys[5]]);
    expect((await call(`${teaser.base}/${g.keys[4]}?s=m`)).status).toBe(200);
    expect((await call(`${teaser.base}/${g.keys[2]}?s=m`)).status).toBe(404);
    // A made-up wedding.
    expect((await call(`/api/photographer/${token}/w/notARealRef12345`)).status).toBe(404);
  });

  it("the page's own pictures only; switched off or unknown: nothing", async () => {
    const { store, page, token, call } = await setup();
    page.photoPath = `${page.tenantId}/${page.id}/photo.jpg`;
    store.objects.set(`photographer-pages/${page.photoPath}`, { body: new Uint8Array([1, 2, 3]).buffer, type: 'image/jpeg' });
    store.testimonials.set(page.id, [{ id: 't1', body: 'מדהים', coupleName: 'דניאלה ודן', sort: 0 }, { id: 't2', imagePath: 'other-tenant/x/shot.jpg', sort: 1 }]);
    const res = await call(`/api/photographer/${token}/img/photo`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/jpeg');
    expect((await call(`/api/photographer/${token}/img/t2`)).status).toBe(404);
    const body = (await (await call(`/api/photographer/${token}`)).json()) as { photoUrl: string; testimonials: { body: string; imageUrl: string }[] };
    expect(body.photoUrl).toBe(`/api/photographer/${token}/img/photo`);
    expect(body.testimonials[0]).toMatchObject({ body: 'מדהים', imageUrl: '' });
    page.published = false;
    expect((await call(`/api/photographer/${token}`)).status).toBe(404);
    expect((await call(`/api/photographer/${token}/img/photo`)).status).toBe(404);
    expect((await call('/api/photographer/short')).status).toBe(404);
  });
});

describe("the studio's order and stars (0125)", () => {
  it('its order first, then the weddings it did not place, newest first; an id that is gone changes nothing', async () => {
    const { gallery, page, token, call } = await setup();
    const g = [];
    for (let i = 0; i < 4; i++) g.push(await gallery({ studioFavorite: true, photographer: 'יריב' }));
    const names = async () => ((await (await call(`/api/photographer/${token}`)).json()) as { weddings: { names: string }[] }).weddings.map((w) => w.names[3]);
    expect(await names()).toEqual(['4', '3', '2', '1']);
    Object.assign(page, { weddingOrder: [g[1].id, 'gone000000000000', g[0].id] });
    expect(await names()).toEqual(['2', '1', '4', '3']);
    page.hiddenGalleries.push(g[1].id);
    expect(await names()).toEqual(['1', '4', '3']);
  });

  it("the studio's screen puts them in the same order", () => {
    const list = [{ id: 'a', date: '2026-01-01' }, { id: 'b', date: '' }, { id: 'c', date: '2026-03-01' }, { id: 'd', date: '2026-02-01' }];
    for (const order of [undefined, [], ['b'], ['d', 'x', 'a'], ['b', 'a', 'd', 'c']]) expect(hubOrder(list, order).map((g: { id: string }) => g.id)).toEqual(inOrder(list, order).map((g) => g.id));
    expect(inOrder(list, ['b']).map((g) => g.id)).toEqual(['b', 'c', 'd', 'a']);
  });

  it('stars reach the page; none is 0', async () => {
    const { store, page, token, call } = await setup();
    store.testimonials.set(page.id, [{ id: 't1', body: 'מדהים', stars: 5, sort: 0 }, { id: 't2', body: 'תודה', sort: 1 }]);
    const body = (await (await call(`/api/photographer/${token}`)).json()) as { testimonials: { stars: number }[] };
    expect(body.testimonials.map((t) => t.stars)).toEqual([5, 0]);
  });
});

describe('a sample wedding (0123)', () => {
  const admin = (tid: string) => ({ Authorization: `Bearer test:u1:${tid}:owner`, 'Content-Type': 'application/json' });
  const send = (method: string, path: string, tid: string, body?: unknown) =>
    worker.fetch(new Request(`https://films.test${path}`, { method, headers: admin(tid), ...(body ? { body: JSON.stringify(body) } : {}) }), env);

  it('on its photographer\'s page whole and without a star, once it has photos; nowhere among the couples\' galleries', async () => {
    const { store, gallery, page, tid, token, call } = await setup();
    const couple = await gallery({ photographer: 'יריב' });
    const made = await send('POST', '/api/admin/galleries', tid, { kind: 'photos', sample: true, photographer: 'יריב', coupleName: 'נועה לוי ואיתי כהן', venue: 'שפיים', date: '2025-06-12', eventId: '11111111-1111-4111-8111-111111111111' });
    expect(made.status).toBe(200);
    const g = (await made.json()) as { id: string; sample?: boolean; eventId?: string };
    expect(g.sample).toBe(true);
    expect(g.eventId).toBeUndefined();
    const weddings = async () => ((await (await call(`/api/photographer/${token}`)).json()) as { weddings: { ref: string; names: string; full: boolean }[] }).weddings;
    expect(await weddings()).toEqual([]);
    const items = Array.from({ length: 45 }, (_, k) => ({ key: photoKey(`m:/x/${k}.jpg`), name: `${k}.jpg`, ref: `m:/x/${k}.jpg` }));
    await store.savePhotos(tid, g.id, { folderUrl: '', provider: 'mock', sets: [], items });
    await store.patchGallery(tid, g.id, { photoCount: 45, coverKey: items[0].key });
    const [w] = await weddings();
    expect(w).toMatchObject({ names: 'נועה & איתי', full: true });
    // Every photo of it, not the first 40.
    expect(((await (await call(`/api/photographer/${token}/w/${w.ref}`)).json()) as { items: unknown[] }).items).toHaveLength(45);
    // The lists of the couples' galleries never have it; "דפי צלמים" asks for all.
    const ids = async (path: string) => ((await (await send('GET', path, tid)).json()) as { items?: { id: string }[] } & { id: string }[]);
    expect((await ids('/api/admin/galleries?limit=100&offset=0')).items!.map((x) => x.id)).toEqual([couple.id]);
    expect((await ids('/api/admin/galleries')).map((x) => x.id)).toEqual([couple.id]);
    expect((await ids('/api/admin/galleries/options')).map((x) => x.id)).toEqual([couple.id]);
    expect((await ids('/api/admin/galleries?limit=100&offset=0&which=all')).items!.map((x) => x.id).sort()).toEqual([couple.id, g.id].sort());
    // Off the page like any wedding; removed: gone, and back when restored.
    page.hiddenGalleries.push(g.id);
    expect(await weddings()).toEqual([]);
    page.hiddenGalleries.length = 0;
    expect((await send('DELETE', `/api/admin/galleries/${g.id}`, tid)).status).toBe(200);
    expect(await weddings()).toEqual([]);
    expect((await send('POST', `/api/admin/galleries/${g.id}/restore`, tid)).status).toBe(200);
    expect(await weddings()).toHaveLength(1);
    // An edit can neither star it nor tie it to an event, nor turn a couple's gallery into a sample.
    const put = (await (await send('PUT', `/api/admin/galleries/${g.id}`, tid, { coupleName: 'נועה ואיתי', studioFavorite: true, eventId: '11111111-1111-4111-8111-111111111111' })).json()) as Gallery;
    expect(put).toMatchObject({ coupleName: 'נועה ואיתי', sample: true });
    expect(put.studioFavorite).toBeUndefined();
    expect(put.eventId).toBeUndefined();
    expect(((await (await send('PUT', `/api/admin/galleries/${couple.id}`, tid, { sample: true })).json()) as Gallery).sample).toBeUndefined();
  });

  it('needs a photographer', async () => {
    const { tid } = await setup();
    expect((await send('POST', '/api/admin/galleries', tid, { kind: 'photos', sample: true, coupleName: 'נועה ואיתי' })).status).toBe(400);
  });
});

describe('the name the couple sees', () => {
  it("the studio's team, not the photographer alone", () => {
    expect(pageTitle({ staffName: 'יריב' }, 'אווירה / AVIRA')).toBe('אווירה צלמים - צוות יריב');
    expect(pageTitle({ staffName: 'אני (דניאל)', displayName: 'דניאל' }, 'אווירה / AVIRA')).toBe('אווירה צלמים - צוות דניאל');
    expect(pageTitle({ staffName: 'דן' }, 'Brothers')).toBe('Brothers - צוות דן');
  });
});

describe("a wedding's title", () => {
  it("first names; a sample's own title stays whole", () => {
    expect(weddingTitle({ coupleName: 'נועה לוי ואיתי כהן', sample: true })).toBe('נועה & איתי');
    expect(weddingTitle({ coupleName: 'הגלריות של יריב', sample: true })).toBe('הגלריות של יריב');
    expect(weddingTitle({ coupleName: 'נועה לוי ואיתי כהן' })).toBe('נועה & איתי');
    // A couple's own gallery never shows a family name.
    expect(weddingTitle({ coupleName: 'נועה לוי' })).toBe('נועה');
  });
});

describe('what a wedding shows', () => {
  it('no teaser set: the first photos', () => {
    const items = Array.from({ length: 50 }, (_, k) => ({ key: `k${k}`, name: '', ref: '' }));
    expect(weddingPhotos({ folderUrl: '', provider: 'mock', sets: [], items } as never, {}, false)).toHaveLength(40);
  });
});
