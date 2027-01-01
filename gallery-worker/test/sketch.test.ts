// The couple's answer to the album's sketch (§12קצח): the rules, the Worker, and 0135 on the real migrations.
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Album } from '../shared/album';
import { cleanNotes, sketchState, type SketchAnswer } from '../shared/sketch';
import worker from '../worker/index';
import { storeFor } from '../worker/store';
import type { MemoryStore } from '../worker/store-memory';
import { SupabaseStore } from '../worker/store-supabase';
import type { Env } from '../worker/types';
import { fakeEnv } from './fake-kv';
import { buildDb, supabaseFetchFor } from './pglite-supabase';

const album = (rev: number, ids = ['a', 'b', 'c']): Album =>
  ({ size: '80x30', status: 'submitted', submittedAt: '2027-01-01T10:00:00.000Z', updatedAt: '', rev, spreads: ids.map((id) => ({ id, template: 't01', fills: [], texts: [] })) }) as unknown as Album;
const at = (h: number) => `2027-01-01T${h}:00:00.000Z`;
const asked = (h: number, rev: number, spread = 'b'): SketchAnswer => ({ at: at(h), approved: false, rev, notes: [{ spread, page: 2, text: `הערה ${h}` }] });
const yes = (h: number, rev: number): SketchAnswer => ({ at: at(h), approved: true, rev, notes: [] });

describe('the rules', () => {
  it('approved only while the album is the one they saw', () => {
    expect(sketchState(album(3), [yes(12, 3)])).toEqual({ approvedAt: at(12), changed: false, notes: [] });
    expect(sketchState(album(4), [yes(12, 3)])).toEqual({ approvedAt: '', changed: true, notes: [] });
  });
  it('notes of both phones stay until an approval, with the page where it is now', () => {
    const s = sketchState(album(4, ['b', 'a', 'c']), [asked(11, 3), asked(12, 3, 'gone')]);
    expect(s.notes.map((n) => [n.page, n.text])).toEqual([[1, 'הערה 11'], [0, 'הערה 12']]);
    expect(s.changed).toBe(true);
    expect(sketchState(album(4), [asked(11, 3), yes(12, 4)]).notes).toEqual([]);
    expect(sketchState(album(4), [yes(11, 4), asked(12, 4)])).toMatchObject({ approvedAt: '', notes: [{ text: 'הערה 12' }] });
  });
  it('answers from before the album was sent again do not count', () => {
    expect(sketchState(album(3), [yes(12, 3)].map((a) => ({ ...a, at: '2027-01-01T09:00:00.000Z' })))).toEqual({ approvedAt: '', changed: false, notes: [] });
  });
  it('only pages of this album, trimmed, one note each', () => {
    expect(cleanNotes([{ spread: 'c', text: ` ${'x'.repeat(900)}` }, { spread: 'zz', text: 'no' }, { spread: 'a', text: '  ' }, null, 5], album(1))).toEqual([{ spread: 'c', page: 3, text: 'x'.repeat(500) }]);
    expect(cleanNotes('x', album(1))).toEqual([]);
  });
});

describe('through the Worker', () => {
  const T = '00000000-0000-4000-8000-00000000e501';
  const id = 'e500000000000001';
  const guest = 'e50000000000000a';
  let env: Env;
  let store: MemoryStore;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await worker.fetch(new Request(`https://films.test${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), env, { waitUntil() {}, passThroughOnException() {} } as never);
    return { status: r.status, data: (await r.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  const path = `/api/watch/${id}/album/sketch`;
  const owner = { Authorization: `Bearer test:u-sk:${T}:owner`, Origin: 'https://hub.example' };
  beforeAll(async () => {
    env = { ...fakeEnv(), CLOUD_MOCK: '1', HUB_URL: 'https://hub.example' } as unknown as Env;
    store = (await storeFor(env)) as MemoryStore;
    store.seedTenant({ id: T, slug: 'sk1', photos: true } as never);
    await store.putGallery({ id, tenantId: T, kind: 'photos', guestId: guest, coupleName: 'מאי ואופק', date: '2026-09-01', films: [], createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 9e8).toISOString(), days: 30, hasCover: false } as never);
    await store.putAlbum(T, id, { ...album(0), status: 'draft', submittedAt: undefined } as Album, { rev: 0 });
  });

  it('a draft is not shown and cannot be answered', async () => {
    expect((await call('GET', path)).data).toEqual({ album: null });
    expect((await call('POST', path, { approve: true, rev: 1 })).status).toBe(409);
  });
  it('notes reach the studio; approval of an older copy is refused; approving twice rings once', async () => {
    const sent = { ...album(0), submittedAt: new Date(Date.now() - 1000).toISOString() };
    await store.putAlbum(T, id, sent, { rev: 1 });
    expect((await call('POST', path, { notes: [] })).status).toBe(400);
    const r = await call('POST', path, { notes: [{ spread: 'b', text: 'להחליף תמונה' }], rev: 2 });
    expect(r.data.answers).toHaveLength(1);
    expect(store.notices.at(-1)).toMatchObject({ tenantId: T, type: 'album_sketch_notes', title: '✏️ מאי ואופק כתבו הערה על הסקיצה', body: 'דף 2: להחליף תמונה' });
    expect((await call('GET', `/api/admin/galleries/${id}/album`, undefined, owner)).data.sketch).toMatchObject({ approvedAt: '', changed: false, notes: [{ page: 2, text: 'להחליף תמונה' }] });
    await store.putAlbum(T, id, sent, { rev: 2 });
    const old = await call('POST', path, { approve: true, rev: 2 });
    expect(old.status).toBe(409);
    expect(old.data).toMatchObject({ code: 'sketch_changed', album: { rev: 3 } });
    const rings = store.notices.length;
    expect((await call('POST', path, { approve: true, rev: 3 })).status).toBe(200);
    expect((await call('POST', path, { approve: true, rev: 3 })).data.answers).toHaveLength(2);
    expect(store.notices.length).toBe(rings + 1);
    expect((await call('GET', `/api/admin/galleries/${id}/album`, undefined, owner)).data.sketch.approvedAt).not.toBe('');
  });
  it('not from the guests\' link, and not from the studio looking at the page', async () => {
    expect((await call('GET', `/api/watch/${guest}/album/sketch`)).status).toBe(403);
    expect((await call('POST', `/api/watch/${guest}/album/sketch`, { approve: true, rev: 3 })).status).toBe(403);
    const { previewToken } = (await call('GET', `/api/admin/galleries/${id}`, undefined, owner)).data;
    const res = await worker.fetch(new Request(`https://films.test/api/watch/${id}?pt=${encodeURIComponent(previewToken)}`), env, { waitUntil() {}, passThroughOnException() {} } as never);
    const Cookie = res.headers.get('Set-Cookie')!.split(';')[0];
    expect((await call('GET', path, undefined, { Cookie })).data.studio).toBe(true);
    expect((await call('POST', path, { notes: [{ spread: 'a', text: 'x' }] }, { Cookie })).status).toBe(403);
  });
});

describe('0135 on the real migrations', () => {
  const T = '00000000-0000-4000-8000-00000000e502';
  const id = 'e500000000000002';
  let db: PGlite;
  let store: SupabaseStore;
  beforeAll(async () => {
    db = await buildDb();
    await db.exec(`set session_replication_role = replica;
      insert into public.tenants (id, name, slug) values ('${T}', 'Avira', 'avira-sk');
      insert into public.films_galleries (id, tenant_id, kind, couple_name, films, expires_at, days) values ('${id}', '${T}', 'photos', 'זוג', '[]', now() + interval '9 days', 30);
      set session_replication_role = origin;`);
    vi.stubGlobal('fetch', supabaseFetchFor(db, 'https://db.test'));
    store = new SupabaseStore('https://db.test', 'key');
  }, 90_000);
  afterAll(() => {
    vi.unstubAllGlobals();
    return db?.close();
  });

  it('keeps every answer, oldest first, as it was given', async () => {
    await store.addSketchAnswer(T, id, asked(11, 3));
    await store.addSketchAnswer(T, id, yes(12, 4));
    expect(await store.sketchAnswers(id)).toEqual([asked(11, 3), yes(12, 4)]);
    await expect(store.addSketchAnswer(T, id, { ...yes(13, 4), approved: false })).rejects.toThrow();
  });
  it('a couple or a stranger has no way to the table, and it goes with the gallery', async () => {
    const r = await db.query(`select r, has_table_privilege(r, 'public.films_sketch_answers', 'insert') as w, has_table_privilege(r, 'public.films_sketch_answers', 'select') as s from unnest(array['anon', 'authenticated']) r order by r`);
    expect(r.rows).toEqual([{ r: 'anon', w: false, s: false }, { r: 'authenticated', w: false, s: true }]);
    await db.exec(`set session_replication_role = origin; delete from public.films_galleries where id = '${id}'`);
    expect(await store.sketchAnswers(id)).toEqual([]);
  });
});
