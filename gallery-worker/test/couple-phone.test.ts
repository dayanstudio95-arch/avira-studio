// A gallery with no event (Avira, 2026-12-29; 0132): the couple's phone on the gallery, when their link went out, and
// never a word of either on the couple's or the guests' pages.
import { describe, expect, it } from 'vitest';
import worker from '../worker/index';
// @ts-expect-error the studio's screen is plain JavaScript
import { chatIdOf, cleanPhone, phoneProblem } from '../../src/lib/couplePhone.js';
import { storeFor } from '../worker/store';
import type { MemoryStore } from '../worker/store-memory';
import type { Env, Gallery } from '../worker/types';
import { fakeEnv } from './fake-kv';

const env = { ...fakeEnv(), CLOUD_MOCK: '1' } as unknown as Env;
const tid = '00000000-0000-4000-8000-0000000e1320';

describe("the couple's phone on a gallery", () => {
  it('numbers as people write them', () => {
    for (const p of ['050-1234567', '0501234567', '050 123 4567', '+972 50-123-4567', '972501234567', '00972501234567', '+972 (0)50-1234567', '501234567', '\u2066+972 50‑123‑4567\u2069']) {
      expect(phoneProblem(p), p).toBe('');
      expect(chatIdOf(p), p).toBe('972501234567@c.us');
    }
    // From abroad: its own country, never 972 before it.
    expect(phoneProblem('+1 (212) 555-0100')).toBe('');
    expect(chatIdOf('+1 (212) 555-0100')).toBe('12125550100@c.us');
    expect(chatIdOf('0044 20 7946 0958')).toBe('442079460958@c.us');
    for (const p of ['', '  ', '050-12345', '050-12345678', '050-123456a', 'מעיין', '123', '+12', '0601234567']) expect(phoneProblem(p), p).not.toBe('');
    expect(cleanPhone('\u202a050‑1234567\u202c')).toBe('050-1234567');
  });

  it('saved, marked sent, cleared with another number, and never on the public pages', async () => {
    const store = (await storeFor(env)) as MemoryStore;
    store.seedTenant({ id: tid, slug: 'couple-phone', photos: true });
    const send = (method: string, path: string, body?: unknown) =>
      worker.fetch(new Request(`https://films.test${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer test:u1:${tid}:owner` }, ...(body ? { body: JSON.stringify(body) } : {}) }), env);
    const json = async (r: Response) => (await r.json()) as Gallery;
    const g = await json(await send('POST', '/api/admin/galleries', { kind: 'photos', coupleName: 'מעיין ואליאור', couplePhone: '052-7654321' }));
    expect(g.couplePhone).toBe('052-7654321');
    expect((await send('PUT', `/api/admin/galleries/${g.id}`, { couplePhone: 'לא מספר' })).status).toBe(400);
    const sent = await json(await send('PUT', `/api/admin/galleries/${g.id}`, { linkSent: true }));
    expect(Date.parse(sent.linkSentAt!)).toBeGreaterThan(Date.now() - 60_000);
    // Another edit keeps it; the same number too.
    expect((await json(await send('PUT', `/api/admin/galleries/${g.id}`, { venue: 'גן', couplePhone: '052-7654321' }))).linkSentAt).toBe(sent.linkSentAt);
    const list = await (await send('GET', '/api/admin/galleries?limit=100&offset=0&which=all')).text();
    expect(list).toContain('052-7654321');
    const page = await worker.fetch(new Request(`https://films.test/api/watch/${g.id}`), env);
    expect(page.status).toBe(200);
    const words = await page.text();
    expect(words).not.toContain('7654321');
    expect(words).not.toContain('linkSentAt');
    const other = await json(await send('PUT', `/api/admin/galleries/${g.id}`, { couplePhone: '054-1111111' }));
    expect([other.couplePhone, other.linkSentAt]).toEqual(['054-1111111', undefined]);
    expect((await json(await send('PUT', `/api/admin/galleries/${g.id}`, { couplePhone: '' }))).couplePhone).toBeUndefined();
  });
});
