// 0127 on the real migrations: the bell for a gallery that closes within a week while the couple's album is not sent.
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nightly } from '../worker/cleanup';
import { MemoryStore } from '../worker/store-memory';
import type { Env } from '../worker/types';
import { fakeEnv } from './fake-kv';
import { buildDb } from './pglite-supabase';

const T = '00000000-0000-4000-8000-00000000d001';
let db: PGlite;
const id = (n: number) => `d1000000000000${String(n).padStart(2, '0')}`;
const page = (photo: string) => JSON.stringify([{ template: 'x', fills: [{ photo }, { photo: '' }] }]);

async function gallery(n: number, days: number, album: { guided?: boolean; status?: string; photo?: string } | null, extra = '') {
  await db.exec(`insert into public.films_galleries (id, tenant_id, kind, couple_name, films, expires_at, days) values ('${id(n)}', '${T}', 'photos', 'זוג ${n}', '[]', now() + interval '${days} days', 30);`);
  if (album)
    await db.exec(`insert into public.films_albums (gallery_id, tenant_id, data, status, updated_at) values ('${id(n)}', '${T}', '{"guided": ${album.guided ?? true}, "spreads": ${page(album.photo ?? 'aa')}}', '${album.status ?? 'draft'}', now());`);
  if (extra) await db.exec(`update public.films_galleries set ${extra} where id = '${id(n)}'`);
}
const run = async () => (await db.query<{ n: number }>('select public.films_album_closing_bell(7) as n')).rows[0].n;
const bells = async () => (await db.query<{ type: string; title: string; body: string; tenant_id: string }>('select type, title, body, tenant_id from public.notifications order by title')).rows;

beforeAll(async () => {
  db = await buildDb();
  await db.exec(`set session_replication_role = replica;
    insert into public.tenants (id, name, slug) values ('${T}', 'Avira', 'avira-cb');`);
  await gallery(1, 3, {});
  await gallery(2, 9, {});
  await gallery(3, 3, { status: 'submitted' });
  await gallery(4, 3, { guided: false });
  await gallery(5, 3, { photo: '' });
  await gallery(6, -1, {});
  await gallery(7, 3, {}, 'deleted_at = now()');
  await gallery(8, 3, null);
  await db.exec('set session_replication_role = origin');
}, 90_000);
afterAll(() => db?.close());

describe('films_album_closing_bell', () => {
  it('one bell for the gallery that closes this week with a started album, and not again', async () => {
    expect(await run()).toBe(1);
    const [b, ...rest] = await bells();
    expect(rest).toEqual([]);
    expect(b).toMatchObject({ type: 'gallery_album_closing', tenant_id: T });
    expect(b.title).toMatch(/^⏳ הגלריה של זוג 1 נסגרת ב-\d{1,2}\.\d{1,2}, והאלבום עוד לא נשלח$/);
    expect(b.body).toContain('(תמונה אחת בפנים)');
    expect(await run()).toBe(0);
  });
  it('extended and about to close again: told once more', async () => {
    await db.exec(`update public.films_galleries set expires_at = now() + interval '30 days' where id = '${id(1)}'`);
    expect(await run()).toBe(0);
    await db.exec(`update public.films_galleries set expires_at = now() + interval '2 days' where id = '${id(1)}'`);
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);
  });
  it('nobody but the Worker may call it', async () => {
    const r = await db.query<{ role: string; ok: boolean }>(
      `select r as role, has_function_privilege(r, 'public.films_album_closing_bell(int)', 'execute') as ok from unnest(array['anon', 'authenticated', 'service_role']) r`,
    );
    expect(Object.fromEntries(r.rows.map((x) => [x.role, x.ok]))).toEqual({ anon: false, authenticated: false, service_role: true });
  });
  it('the clean-up asks in the daytime only', async () => {
    const at = async (iso: string) => {
      const store = new MemoryStore();
      let asked = 0;
      store.albumClosingBell = async () => ++asked;
      await nightly(store, fakeEnv() as unknown as Env, Date.parse(iso));
      return asked;
    };
    expect(await at('2026-12-27T01:00:00Z')).toBe(0);
    expect(await at('2026-12-27T09:00:00Z')).toBe(1);
    expect(await at('2026-12-27T19:00:00Z')).toBe(0);
  });
});
