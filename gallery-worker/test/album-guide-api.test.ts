// The album the couple builds chapter by chapter (Avira, §12קעה), through the Worker: who gets it, what it is told, and
// that what the couple built comes back as it was, is sent, and is priced as shown.
import { describe, expect, it } from 'vitest';
import { addPage, completeChapter, DEFAULT_PLAN, makeGuide, priceOf, startAlbum } from '../shared/album-guide';
import type { Album } from '../shared/album';
import worker from '../worker/index';
import { storeFor } from '../worker/store';
import type { MemoryStore } from '../worker/store-memory';
import type { Env } from '../worker/types';
import { fakeEnv } from './fake-kv';

const SETS = ['התארגנות', 'צילומי חוץ', 'משפחות', 'טקס חופה', 'מסיבה'].map((name, i) => ({ id: `s${i}`, name }));

async function studio(n: number) {
  const env = { ...fakeEnv(), CLOUD_MOCK: '1', HUB_URL: 'https://hub.example' } as unknown as Env;
  const store = (await storeFor(env)) as MemoryStore;
  const tid = `00000000-0000-4000-8000-0000000e100${n}`;
  store.seedTenant({ id: tid, slug: `ga${n}`, photos: true, films: true } as never);
  const id = `e10000000000000${n}`;
  const guest = `e1000000000000a${n}`;
  await store.putGallery({ id, tenantId: tid, kind: 'photos', guestId: guest, coupleName: 'מאי & אופק', date: '2026-09-01', films: [], createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 9e8).toISOString(), days: 30, hasCover: false } as never);
  const items = Array.from({ length: 260 }, (_, i) => ({ key: i.toString(16).padStart(8, '0'), name: `${i}.jpg`, ref: `m:/x/${i}.jpg`, set: `s${Math.floor(i / 52)}`, ar: i % 3 ? 1.5 : 0.667, t: 1e12 + i * 1000, ...(i === 5 ? { hidden: true } : {}) }));
  await store.savePhotos(tid, id, { folderUrl: 'x', provider: 'mock', sets: SETS, items });
  const owner = { Authorization: `Bearer test:u-ga:${tid}:owner`, Origin: 'https://hub.example' };
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await worker.fetch(new Request(`https://films.test${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), env, { waitUntil() {}, passThroughOnException() {} } as never);
    return { status: r.status, data: (await r.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  return { id, guest, owner, call, store, tid };
}

describe('the album the couple builds, through the Worker', () => {
  it('off until the studio turns it on, for one gallery or for all; the couple only', async () => {
    const { id, guest, owner, call } = await studio(1);
    expect((await call('GET', `/api/watch/${id}`)).data.albumGuide).toBeUndefined();
    expect((await call('GET', `/api/watch/${id}/album`)).data.guide.on).toBe(false);
    expect((await call('PUT', `/api/admin/galleries/${id}`, { albumGuide: true }, owner)).data.albumGuide).toBe(true);
    expect((await call('GET', `/api/watch/${id}`)).data.albumGuide).toBe(true);
    expect((await call('GET', `/api/watch/${guest}`)).data.albumGuide).toBeUndefined();
    const { guide } = (await call('GET', `/api/watch/${id}/album`)).data;
    expect(guide).toMatchObject({ on: true, plan: DEFAULT_PLAN });
    // Each photo's time, and nothing about a hidden one.
    expect(guide.times['00000001']).toBe(1e12 + 1000);
    expect(guide.times['00000005']).toBeUndefined();
    await call('PUT', `/api/admin/galleries/${id}`, { albumGuide: false }, owner);
    expect((await call('GET', `/api/watch/${id}`)).data.albumGuide).toBeUndefined();
    const saved = (await call('PUT', '/api/admin/settings', { albumGuide: { all: true, plan: [{ id: 'party', photos: 400, pages: 5 }] } }, owner)).data.albumGuide;
    expect(saved.all).toBe(true);
    expect(saved.plan.find((r: { id: string }) => r.id === 'party')).toEqual({ id: 'party', photos: 40, pages: 5 });
    expect((await call('GET', `/api/watch/${id}`)).data.albumGuide).toBe(true);
    // Another setting saved later leaves the numbers as they are.
    expect((await call('PUT', '/api/admin/settings', { contactLine: 'x' }, owner)).data.albumGuide).toEqual(saved);
  });

  it('what the couple built is saved as it is, sent, and priced as they were shown', async () => {
    const { id, owner, call } = await studio(2);
    await call('PUT', `/api/admin/galleries/${id}`, { albumGuide: true }, owner);
    const { photos, coupleName } = (await call('GET', `/api/watch/${id}`)).data;
    const { guide, ordering } = (await call('GET', `/api/watch/${id}/album`)).data;
    const g = makeGuide({ photos: photos.items, sets: photos.sets, times: guide.times, plan: guide.plan, included: ordering?.includedSpreads, coupleName, date: '1.9.26' });
    let a: Album = startAlbum(g);
    a = addPage(addPage(a, 'outdoor', g)!, 'party', g)!;
    for (const c of g.chapters) a = completeChapter(a, c.id, g).album;
    const put = await call('PUT', `/api/watch/${id}/album`, { album: a, rev: 0 });
    expect(put.status).toBe(200);
    const back = (await call('GET', `/api/watch/${id}/album`)).data.album as Album;
    expect(back.guided).toBe(true);
    expect(back.spreads).toEqual(a.spreads);
    const sent = await call('POST', `/api/watch/${id}/album/submit`, { rev: back.rev });
    expect(sent.status).toBe(200);
    const shown = priceOf(a, ordering);
    expect(shown.extra).toBe(2);
    expect(sent.data.summary).toMatchObject({ empty: 0, extraSpreads: 2, extraCost: shown.cost });
    expect(sent.data.album.spreads.map((s: { chapter: string }) => s.chapter)).toEqual(a.spreads.map((s) => s.chapter));
    // Switched off later: this album still opens the way it was built.
    await call('PUT', `/api/admin/galleries/${id}`, { albumGuide: false }, owner);
    expect((await call('GET', `/api/watch/${id}/album`)).data.guide.on).toBe(false);
  });

  it('the studio starts it over: empty pages, no hearts from it, and an open page of the couple is told', async () => {
    const { id, owner, call, store, tid } = await studio(3);
    const reset = () => call('POST', `/api/admin/galleries/${id}/album/reset`, {}, owner);
    expect((await reset()).status).toBe(404);
    await call('PUT', `/api/admin/galleries/${id}`, { albumGuide: true }, owner);
    const { photos, coupleName } = (await call('GET', `/api/watch/${id}`)).data;
    const { guide } = (await call('GET', `/api/watch/${id}/album`)).data;
    const g = makeGuide({ photos: photos.items, sets: photos.sets, times: guide.times, plan: guide.plan, coupleName, date: '1.9.26' });
    const a = completeChapter(startAlbum(g), 'party', g).album;
    const { rev } = (await call('PUT', `/api/watch/${id}/album`, { album: a, rev: 0 })).data.album ?? { rev: 1 };
    const inside = a.spreads.flatMap((s) => s.fills.map((f) => f.photo)).filter(Boolean);
    const loose = photos.items.find((p: { key: string }) => !inside.includes(p.key)).key;
    await store.setHearts(tid, id, [...inside, loose], true, '');
    // Nobody but the studio.
    expect((await call('POST', `/api/admin/galleries/${id}/album/reset`, {})).status).toBeGreaterThanOrEqual(401);
    const r = await reset();
    expect(r.status).toBe(200);
    expect(r.data.summary.photos).toBe(0);
    const now = (await call('GET', `/api/watch/${id}/album`)).data.album as Album;
    expect(now.guided).toBe(true);
    const plain = (x: Album) => x.spreads.map(({ id: _id, ...rest }) => rest);
    expect(plain(now)).toEqual(plain(startAlbum(g)));
    expect(Object.keys(await store.listHearts(id))).toEqual([loose]);
    expect((await call('PUT', `/api/watch/${id}/album`, { album: a, rev })).status).toBe(409);
    // A sent one is not touched.
    const again = await call('PUT', `/api/watch/${id}/album`, { album: a, rev: now.rev });
    expect(again.status).toBe(200);
    expect((await call('POST', `/api/watch/${id}/album/submit`, {})).status).toBe(200);
    expect((await reset()).status).toBe(409);
    expect((await store.getAlbum(id))!.status).toBe('submitted');
  });
});
