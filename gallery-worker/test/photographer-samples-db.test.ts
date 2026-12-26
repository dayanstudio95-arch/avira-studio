// 0123 on the real migrations: who is already booked on a couple's date ("שליחת דף צלם"), and what a sample wedding may be.
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDb } from './pglite-supabase';

const T = '00000000-0000-4000-8000-00000000c001';
const OTHER = '00000000-0000-4000-8000-00000000c002';
const user = (n: number) => `00000000-0000-4000-8000-0000000c00${n}0`;
const LEAD = '00000000-0000-4000-8000-0000000c0e01';
let db: PGlite;

const as = (uid: string, sql: string) =>
  db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)`, [JSON.stringify({ sub: uid, role: 'authenticated' }), uid]);
    await tx.exec('set local role authenticated');
    return (await tx.query<Record<string, unknown>>(sql)).rows;
  });

beforeAll(async () => {
  db = await buildDb();
  await db.exec(`set session_replication_role = replica;
    insert into public.tenants (id, name, slug) values ('${T}', 'Avira', 'avira-s'), ('${OTHER}', 'Other', 'other-s');
    insert into public.profiles (id, tenant_id, role) values ('${user(1)}', '${T}', 'owner'), ('${user(2)}', '${T}', 'lead_coordinator'), ('${user(3)}', '${T}', 'album_manager');
    insert into public.events (id, tenant_id, date, couple_names, source_lead_id, total_amount_gross, team) values
      (gen_random_uuid(), '${T}', '2027-09-07', 'א', null, 0, '[{"role":"photographer1","staffMemberName":"ג׳וני "},{"role":"photographer2","staffMemberName":"סלבה"},{"role":"editor","staffMemberName":"אביהו"},{"role":"videographer","staffMemberName":""}]'),
      (gen_random_uuid(), '${T}', '2027-09-07', 'ב', '${LEAD}', 0, '[{"role":"photographer1","staffMemberName":"יריב"}]'),
      (gen_random_uuid(), '${T}', '2027-09-08', 'ג', null, 0, '[{"role":"photographer1","staffMemberName":"זיו"}]'),
      (gen_random_uuid(), '${OTHER}', '2027-09-07', 'ד', null, 0, '[{"role":"photographer1","staffMemberName":"זר"}]');
    set session_replication_role = origin;`);
}, 90_000);
afterAll(() => db?.close());

describe('photographers_booked_on', () => {
  const ask = async (uid: string, lead = 'null') => ((await as(uid, `select public.photographers_booked_on('2027-09-07', ${lead}) as n`))[0].n as string[]).sort();
  it("this studio's crew that day, not the editor, the couple's own event aside", async () => {
    expect(await ask(user(1))).toEqual(['ג׳וני', 'יריב', 'סלבה'].sort());
    expect(await ask(user(1), `'${LEAD}'`)).toEqual(['ג׳וני', 'סלבה'].sort());
  });
  it('the lead coordinator gets the names though the events themselves are closed to them', async () => {
    expect(await as(user(2), 'select id from public.events')).toEqual([]);
    expect(await ask(user(2))).toEqual(['ג׳וני', 'יריב', 'סלבה'].sort());
  });
  it('nobody else', async () => {
    await expect(ask(user(3))).rejects.toThrow(/not allowed/);
    await expect(db.transaction(async (tx) => { await tx.exec('set local role anon'); await tx.query(`select public.photographers_booked_on('2027-09-07')`); })).rejects.toThrow(/permission denied/);
  });
});

describe('a sample wedding', () => {
  it('is a photo gallery with no event; every other gallery is not one', async () => {
    const add = (id: string, cols: string, vals: string) => db.query(`insert into public.films_galleries (id, tenant_id, couple_name, expires_at${cols}) values ('${id}', '${T}', 'א', now()${vals})`);
    await add('00000000000000e1', ', kind', `, 'photos'`);
    expect((await db.query<{ sample: boolean }>(`select sample from public.films_galleries where id = '00000000000000e1'`)).rows[0].sample).toBe(false);
    await expect(add('00000000000000e2', ', kind, sample', `, 'films', true`)).rejects.toThrow(/sample_check/);
    const ev = (await db.query<{ id: string }>(`select id from public.events where tenant_id = '${T}' limit 1`)).rows[0].id;
    await expect(add('00000000000000e3', ', kind, sample, event_id', `, 'photos', true, '${ev}'`)).rejects.toThrow(/sample_check/);
    await add('00000000000000e4', ', kind, sample', `, 'photos', true`);
  });
});
