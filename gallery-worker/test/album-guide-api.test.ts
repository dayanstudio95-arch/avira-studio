// The album the couple builds chapter by chapter (Avira, §12קעה), through the Worker: who gets it, what it is told, and
// that what the couple built comes back as it was, is sent, and is priced as shown.
import { describe, expect, it } from 'vitest';
import { addPage, makeGuide, OPENING, priceOf, setChosen, startAlbum, type Guide } from '../shared/album-guide';
import type { Album } from '../shared/album';
import worker from '../worker/index';
import { storeFor } from '../worker/store';
import type { MemoryStore } from '../worker/store-memory';
import type { Env } from '../worker/types';
import { fakeEnv } from './fake-kv';

const SETS = ['התארגנות', 'צילומי חוץ', 'משפחות', 'טקס חופה', 'מסיבה'].map((name, i) => ({ id: `s${i}`, name }));

/** `n` photos of every chapter, two beside the names. */
function built(g: Guide, n: number, chapters = g.chapters.map((c) => c.id)): Album {
  return g.chapters.filter((c) => chapters.includes(c.id)).reduceRight((a, c) => {
    const used = a.spreads.flatMap((s) => s.fills.map((f) => f.photo));
    const next = setChosen(a, c.id, c.photos.map((p) => p.key).filter((k) => !used.includes(k)).slice(0, c.id === OPENING ? 2 : n), g, 30);
    if (next === 'full') throw new Error('full');
    return next;
  }, startAlbum(g));
}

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
    expect(guide.on).toBe(true);
    // Each photo's time, and nothing about a hidden one.
    expect(guide.times['00000001']).toBe(1e12 + 1000);
    expect(guide.times['00000005']).toBeUndefined();
    await call('PUT', `/api/admin/galleries/${id}`, { albumGuide: false }, owner);
    expect((await call('GET', `/api/watch/${id}`)).data.albumGuide).toBeUndefined();
    const saved = (await call('PUT', '/api/admin/settings', { albumGuide: { all: true, plan: [] } }, owner)).data.albumGuide;
    expect(saved).toEqual({ all: true });
    expect((await call('GET', `/api/watch/${id}`)).data.albumGuide).toBe(true);
    // Another setting saved later leaves it as it is.
    expect((await call('PUT', '/api/admin/settings', { contactLine: 'x' }, owner)).data.albumGuide).toEqual(saved);
  });

  it('what the couple built is saved as it is, sent, and priced as they were shown', async () => {
    const { id, owner, call } = await studio(2);
    await call('PUT', `/api/admin/galleries/${id}`, { albumGuide: true }, owner);
    const { photos, coupleName } = (await call('GET', `/api/watch/${id}`)).data;
    const { guide, ordering } = (await call('GET', `/api/watch/${id}/album`)).data;
    const g = makeGuide({ photos: photos.items, sets: photos.sets, times: guide.times, coupleName, date: '1.9.26' });
    // 5 chapters of 30 on the 29 pages beside the opening: one of them is close together, and gets one more.
    let a = built(g, 30);
    expect(a.spreads).toHaveLength(30);
    a = addPage(a, g.chapters.find((c) => addPage(a, c.id, g))!.id, g)!;
    const put = await call('PUT', `/api/watch/${id}/album`, { album: a, rev: 0 });
    expect(put.status).toBe(200);
    const back = (await call('GET', `/api/watch/${id}/album`)).data.album as Album;
    expect(back.guided).toBe(true);
    expect(back.spreads).toEqual(a.spreads);
    const sent = await call('POST', `/api/watch/${id}/album/submit`, { rev: back.rev });
    expect(sent.status).toBe(200);
    const shown = priceOf(a, ordering);
    expect(shown.extra).toBe(1);
    expect(sent.data.summary).toMatchObject({ empty: 0, extraSpreads: 1, extraCost: shown.cost });
    expect(sent.data.album.spreads.map((s: { chapter: string }) => s.chapter)).toEqual(a.spreads.map((s) => s.chapter));
    // Switched off later: this album still opens the way it was built.
    await call('PUT', `/api/admin/galleries/${id}`, { albumGuide: false }, owner);
    expect((await call('GET', `/api/watch/${id}/album`)).data.guide.on).toBe(false);
  });

  it('the studio starts it over: an empty album, no hearts from it, and an open page of the couple is told', async () => {
    const { id, owner, call, store, tid } = await studio(3);
    const reset = () => call('POST', `/api/admin/galleries/${id}/album/reset`, {}, owner);
    expect((await reset()).status).toBe(404);
    await call('PUT', `/api/admin/galleries/${id}`, { albumGuide: true }, owner);
    const { photos, coupleName } = (await call('GET', `/api/watch/${id}`)).data;
    const { guide } = (await call('GET', `/api/watch/${id}/album`)).data;
    const g = makeGuide({ photos: photos.items, sets: photos.sets, times: guide.times, coupleName, date: '1.9.26' });
    const a = built(g, 30, ['party']);
    const { rev } = (await call('PUT', `/api/watch/${id}/album`, { album: a, rev: 0 })).data.album ?? { rev: 1 };
    const inside = a.spreads.flatMap((s) => s.fills.map((f) => f.photo)).filter(Boolean);
    const loose = photos.items.find((p: { key: string }) => !inside.includes(p.key)).key;
    await store.setHearts(tid, id, [...inside, loose], true, '');
    // Also under a name, and with an earlier choice of photos locked: the album is what counts now.
    await store.setHearts(tid, id, inside.slice(0, 5), true, 'מאי');
    await store.patchGallery(tid, id, { choiceDoneAt: new Date().toISOString(), choiceDoneCount: 5 });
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

  it('hearts follow the album: an old lock does not hold them, and taking off takes everyone\'s', async () => {
    const { id, owner, call, store, tid } = await studio(4);
    await store.setHearts(tid, id, ['00000001', '00000002'], true, 'מאי');
    // Without the album, `all` takes off only the asker's own.
    expect((await call('POST', `/api/watch/${id}/fav`, { keys: ['00000001'], on: false, all: true })).data.favorites).toHaveLength(2);
    await store.patchGallery(tid, id, { choiceDoneAt: new Date().toISOString(), choiceDoneCount: 2 });
    const off = () => call('POST', `/api/watch/${id}/fav`, { keys: ['00000001'], on: false, all: true });
    expect((await off()).status).toBe(409);
    expect((await call('GET', `/api/watch/${id}`)).data.choiceDoneAt).not.toBe('');
    await call('PUT', `/api/admin/galleries/${id}`, { albumGuide: true }, owner);
    expect((await call('GET', `/api/watch/${id}`)).data.choiceDoneAt).toBe('');
    expect((await off()).data.favorites).toEqual(['00000002']);
    // `all` never gives hearts in someone's name.
    expect((await call('POST', `/api/watch/${id}/fav`, { keys: ['00000003'], on: true, all: true })).data.favBy['00000003']).toEqual(['']);
  });

  it('the studio changes a sent album: it stays sent, the print copy follows, the pages stay as ordered', async () => {
    const { id, guest, owner, call, store } = await studio(5);
    await call('PUT', `/api/admin/galleries/${id}`, { albumGuide: true }, owner);
    const { photos, coupleName } = (await call('GET', `/api/watch/${id}`)).data;
    const { guide } = (await call('GET', `/api/watch/${id}/album`)).data;
    const g = makeGuide({ photos: photos.items, sets: photos.sets, times: guide.times, coupleName, date: '1.9.26' });
    const a = built(g, 25);
    const saved = (await call('PUT', `/api/watch/${id}/album`, { album: a, rev: 0 })).data.album as Album;
    const pt = (await call('GET', `/api/admin/galleries/${id}`, undefined, owner)).data.previewToken as string;
    const as = { Cookie: `gstudio_${id}=${pt}` };
    const path = `/api/watch/${id}/album/studio`;
    // Still with the couple: not the studio's to change.
    expect((await call('GET', path, undefined, as)).status).toBe(409);
    expect((await call('PUT', path, { album: saved, rev: saved.rev }, as)).status).toBe(409);
    await call('POST', `/api/watch/${id}/album/submit`, { rev: saved.rev });
    // The couple and the guests never.
    expect((await call('GET', path)).status).toBe(403);
    expect((await call('GET', `/api/watch/${guest}/album/studio`)).status).toBe(403);
    const open = (await call('GET', path, undefined, as)).data;
    expect(open.photos.items.length).toBe(photos.items.length);
    const was = open.album as Album;
    const spare = photos.items.find((p: { key: string }) => !a.spreads.some((s) => s.fills.some((f) => f.photo === p.key))).key as string;
    const next: Album = { ...was, status: 'draft', spreads: was.spreads.map((s, i) => (i === 4 ? { ...s, fills: s.fills.map((f, j) => (j ? f : { ...f, photo: spare })) } : s)) };
    expect((await call('PUT', path, { album: next, rev: was.rev })).status).toBe(403);
    const put = await call('PUT', path, { album: next, rev: was.rev }, as);
    expect(put.status).toBe(200);
    expect(put.data.album).toMatchObject({ status: 'submitted', submittedAt: was.submittedAt });
    expect((await store.getPrintAlbum(id))!.album!.spreads[4].fills[0].photo).toBe(spare);
    expect((await store.getPrintAlbum(id))!.open).toBe(false);
    // An older copy, or another number of pages: refused, nothing changes.
    expect((await call('PUT', path, { album: was, rev: was.rev }, as)).status).toBe(409);
    expect((await call('PUT', path, { album: { ...next, spreads: next.spreads.slice(1) }, rev: put.data.album.rev }, as)).data.code).toBe('pages_fixed');
    expect((await store.getAlbum(id))!.spreads).toHaveLength(a.spreads.length);
    // The couple's page still can't change it, and it can still be reopened for them.
    expect((await call('PUT', `/api/watch/${id}/album`, { album: next, rev: put.data.album.rev })).status).toBe(409);
    expect((await call('POST', `/api/admin/galleries/${id}/album/unlock`, {}, owner)).status).toBe(200);
    expect((await call('PUT', path, { album: next, rev: put.data.album.rev }, as)).status).toBe(409);
  });
});
