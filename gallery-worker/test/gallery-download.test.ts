// The couple's download (Avira, §12קעג): a photo that fails is tried again, what is missing is known and completed, a
// folder on the computer goes on from where it stopped, and the Google Drive button shows only where it may.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPhoto, GONE, STALL_AFTER } from '../src/photos/fetchPhoto';
import { DiskError, downloadToFolder, folderName, type FolderHandle } from '../src/photos/folder';
import { downloadPhotosZip, type ZipItem } from '../src/photos/zip';
import { driveFolderFor } from '../worker/galleries';
import worker from '../worker/index';
import { photoResponse } from '../worker/photos';
import { storeFor } from '../worker/store';
import type { MemoryStore } from '../worker/store-memory';
import type { Env, Gallery, PhotoData, Settings } from '../worker/types';
import { fakeEnv } from './fake-kv';

afterEach(() => vi.unstubAllGlobals());
const WAITS = [0, 0, 0];
const photos = (n: number): ZipItem[] => Array.from({ length: n }, (_, i) => ({ key: `p${String(i).padStart(3, '0')}`, name: `IMG_${i}.jpg` }));
const jpg = (n = 10) => new Response(new Uint8Array(n), { headers: { 'Content-Type': 'image/jpeg' } });
/** `fails[key]`: how many times it answers 502 before it comes. */
function server(fails: Record<string, number> = {}, gone: string[] = []) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (u: string) => {
    const key = /\/([^/?]+)\?/.exec(String(u))![1];
    asked.push(key);
    if (gone.includes(key)) return new Response('', { status: 404 });
    if (fails[key] > 0) {
      fails[key]--;
      return new Response('', { status: 502 });
    }
    return jpg();
  }));
  return asked;
}

interface Disk {
  at: FolderHandle;
  files: Map<string, number>;
  dirs: Map<string, Disk>;
}
/** A folder on a computer. */
function disk(name: string, o: { fullAfter?: number } = {}): Disk {
  const files = new Map<string, number>();
  const dirs = new Map<string, Disk>();
  let writes = 0;
  const at: FolderHandle = {
    name,
    getDirectoryHandle: async (n) => {
      if (!dirs.has(n)) dirs.set(n, disk(n, o));
      return dirs.get(n)!.at;
    },
    getFileHandle: async (n) => {
      if (!files.has(n)) files.set(n, 0);
      let size = 0;
      return {
        getFile: async () => ({ size: files.get(n)! }),
        createWritable: async () => ({
          write: async (b) => {
            if (o.fullAfter !== undefined && ++writes > o.fullAfter) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
            size = b.size;
          },
          close: async () => void files.set(n, size),
        }),
      };
    },
    removeEntry: async (n) => void files.delete(n),
    entries: async function* () {
      for (const [n, size] of files) yield [n, { kind: 'file' as const, getFile: async () => ({ size }) }] as [string, { kind: 'file'; getFile: () => Promise<{ size: number }> }];
    },
  };
  return { at, files, dirs };
}
const toFolder = (items: ZipItem[], into: FolderHandle, signal = new AbortController().signal, onProgress = (_: { done: number }) => {}) =>
  downloadToFolder({ items, base: '/api/photos/g/v1', quality: 'full', name: 'נועה & איתי - כל הגלריה', into, signal, onProgress, waits: WAITS });

describe('one photo', () => {
  it('is asked for again after a failure or a dropped connection, and not when it is gone or refused', async () => {
    const on = new AbortController().signal;
    let n = 0;
    vi.stubGlobal('fetch', async () => {
      if (++n === 1) throw new TypeError('network');
      return n === 2 ? new Response('', { status: 503 }) : jpg();
    });
    expect((await fetchPhoto('/x', on, WAITS)) instanceof Blob).toBe(true);
    expect(n).toBe(3);
    for (const [status, answer] of [[404, GONE], [403, null]] as const) {
      const f = vi.fn(async () => new Response('', { status }));
      vi.stubGlobal('fetch', f);
      expect(await fetchPhoto('/x', on, WAITS)).toBe(answer);
      expect(f).toHaveBeenCalledTimes(1);
    }
  });
});

describe('the ZIP', () => {
  const zip = (items: ZipItem[], save = (_: Blob) => {}) => downloadPhotosZip({ items, base: '/b', quality: 'full', name: 'z', signal: new AbortController().signal, onProgress: () => {}, waits: WAITS, save });
  it('nothing is missing when photos fail once, and it says which are when they keep failing', async () => {
    server({ p001: 1, p003: 2 });
    expect(await zip(photos(6))).toMatchObject({ failed: 0, missing: [], done: 6 });
    server({ p002: 99 }, ['p004']);
    expect(await zip(photos(6))).toMatchObject({ failed: 2, missing: ['p002', 'p004'], done: 6 });
  });
  it('stops when the cloud is down: keeps what came, and the rest is missing, those not asked for first', async () => {
    const items = photos(60);
    const asked = server(Object.fromEntries(items.slice(5).map((i) => [i.key, 999])));
    const saved: Blob[] = [];
    const r = await zip(items, (b) => saved.push(b));
    expect(saved.length).toBe(1);
    expect(r).toMatchObject({ failed: 55, done: 60 });
    expect(r.missing!.length).toBe(55);
    expect(r.missing![0]).toBe(items[5 + STALL_AFTER].key);
    expect(new Set(asked).size).toBeLessThan(30);
  });
  it('no empty file is saved when not one photo came; many gone photos do not stop it', async () => {
    const items = photos(30);
    server(Object.fromEntries(items.map((i) => [i.key, 999])));
    const saved: Blob[] = [];
    expect((await zip(items, (b) => saved.push(b))).failed).toBe(30);
    expect(saved).toEqual([]);
    server({}, items.slice(0, 20).map((i) => i.key));
    expect(await zip(items, (b) => saved.push(b))).toMatchObject({ failed: 20 });
    expect(saved.length).toBe(1);
  });
});

describe('a folder on the computer', () => {
  it('goes on from where it stopped, whether the same folder or the one made in it is chosen', async () => {
    const items = photos(40);
    const d = disk('חתונה');
    const c = new AbortController();
    server();
    const first = await toFolder(items, d.at, c.signal, (p) => p.done >= 10 && c.abort());
    const made = d.dirs.get('נועה & איתי - כל הגלריה')!;
    expect(made.files.size).toBeGreaterThanOrEqual(10);
    expect(made.files.size).toBeLessThan(40);
    expect(first.missing!.length).toBe(40 - made.files.size);
    const had = made.files.size;
    const asked = server();
    expect(await toFolder(items, d.at)).toMatchObject({ failed: 0, missing: [], already: had, done: 40 });
    expect(asked.length).toBe(40 - had);
    expect(made.files.size).toBe(40);
    const again = server();
    expect(await toFolder(items, made.at)).toMatchObject({ already: 40, failed: 0 });
    expect(again).toEqual([]);
    expect(made.dirs.size).toBe(0);
  });
  it('a photo that failed all its tries gets another round at the end', async () => {
    server({ p002: 5, p007: 99 });
    const d = disk('x');
    const seen: number[] = [];
    const r = await toFolder(photos(10), d.at, undefined, (p) => seen.push(p.done));
    expect(r).toMatchObject({ failed: 1, missing: ['p007'], done: 10 });
    expect(Math.max(...seen)).toBe(10);
    expect([...d.dirs.values()][0].files.size).toBe(9);
  });
  it('an empty file left by a crash is not taken for a photo; the cloud down stops it', async () => {
    const d = disk('x');
    await (await d.at.getDirectoryHandle('נועה & איתי - כל הגלריה', { create: true })).getFileHandle('IMG_3.jpg', { create: true });
    server();
    expect(await toFolder(photos(5), d.at)).toMatchObject({ already: 0, failed: 0 });
    const items = photos(80);
    const asked = server(Object.fromEntries(items.map((i) => [i.key, 999])));
    const r = await toFolder(items, disk('y').at);
    expect(r.missing!.length).toBe(80);
    expect(new Set(asked).size).toBeLessThan(30);
  });
  it('a full disk stops at once and leaves no empty file', async () => {
    server();
    const d = disk('x', { fullAfter: 3 });
    await expect(toFolder(photos(20), d.at)).rejects.toMatchObject({ name: 'DiskError', full: true } satisfies Partial<DiskError>);
    const files = [...d.dirs.values()][0].files;
    expect(files.size).toBe(3);
    expect([...files.values()].every((s) => s > 0)).toBe(true);
  });
  it('the folder name suits every computer', () => {
    expect(folderName('נועה & איתי - הרשימה "של/אמא". ')).toBe('נועה & איתי - הרשימה של אמא');
    expect(folderName('..')).toBe('תמונות');
  });
});

describe('the Google Drive button', () => {
  const F = 'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWx';
  const g = { id: 'a', kind: 'photos' } as Gallery;
  const data = (over: Partial<PhotoData> = {}) => ({ folderUrl: F, provider: 'gdrive', sets: [], items: [{ key: 'k', name: 'a.jpg', ref: 'g:x' }], ...over }) as PhotoData;
  it('only a Drive gallery, with nothing hidden, not turned off, not a sample, not films', () => {
    expect(driveFolderFor(g, data())).toContain('/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWx');
    expect(driveFolderFor(g, data({ items: [{ key: 'k', name: 'a.jpg', ref: 'g:x', hidden: true }] }))).toBe('');
    expect(driveFolderFor({ ...g, driveButtonOff: true }, data())).toBe('');
    expect(driveFolderFor({ ...g, sample: true }, data())).toBe('');
    expect(driveFolderFor({ ...g, kind: 'films' }, data())).toBe('');
    expect(driveFolderFor(g, data({ provider: 'dropbox' }))).toBe('');
    expect(driveFolderFor(g, null)).toBe('');
  });
});

describe('the Google Drive button on the couple\'s page', () => {
  it('the couple only: not guests, not before the download code, not after closing; the studio turns it off', async () => {
    const env = { ...fakeEnv(), CLOUD_MOCK: '1', HUB_URL: 'https://hub.example' } as unknown as Env;
    const store = (await storeFor(env)) as MemoryStore;
    const tid = '00000000-0000-4000-8000-0000000d1001';
    store.seedTenant({ id: tid, slug: 'dl', photos: true });
    const id = 'd100000000000001';
    const F = 'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWx';
    await store.putGallery({ id, tenantId: tid, kind: 'photos', guestId: 'd1000000000000aa', coupleName: 'מאי & אופק', date: '2026-09-01', films: [], createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(), days: 30, hasCover: false, views: 0, downloads: 0 } as unknown as Gallery);
    const items = [1, 2].map((n) => ({ key: `0000000${n}`, name: `${n}.jpg`, ref: `g:1AbCdEfGhIjKlMnOpQr${n}`, ar: 1.5, size: 1000 * n }));
    await store.savePhotos(tid, id, { folderUrl: F, provider: 'gdrive', sets: [], items });
    const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => worker.fetch(new Request(`https://films.test${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    const view = async (x: string) => (await (await call('GET', `/api/watch/${x}`)).json()) as { folderDownloadUrl: string; folderProvider: string; photos?: { bytes: number } };
    expect(await view(id)).toMatchObject({ folderDownloadUrl: F, folderProvider: 'gdrive', photos: { bytes: 3000 } });
    expect(JSON.stringify(await view('d1000000000000aa'))).not.toContain('drive.google.com');
    const studio = { Authorization: `Bearer test:u-dl:${tid}:owner`, Origin: 'https://hub.example' };
    const put = async (driveButtonOff: boolean) => ((await (await call('PUT', `/api/admin/galleries/${id}`, { driveButtonOff }, studio)).json()) as Gallery).driveButtonOff;
    expect(await put(true)).toBe(true);
    expect((await view(id)).folderDownloadUrl).toBe('');
    expect(await put(false)).toBeUndefined();
    expect((await view(id)).folderDownloadUrl).toBe(F);
    await store.patchGallery(tid, id, { downloadPin: '123456' });
    expect(JSON.stringify(await view(id))).not.toContain('drive.google.com');
    await store.patchGallery(tid, id, { downloadPin: undefined, expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(JSON.stringify(await view(id))).not.toContain('drive.google.com');
  });
});

describe('an original from Google Drive', () => {
  const item = { key: 'k', name: 'a.jpg', ref: 'g:1AbCdEfGhIjKlMnOpQr', size: 1000 };
  const list = { folderUrl: '', provider: 'gdrive', sets: [], items: [item] } as unknown as PhotoData;
  const get = (env = { GOOGLE_API_KEY: 'KEY' } as Env) => photoResponse(env, { googleApiKey: 'KEY' } as Settings, list, item, 'full', new Request('https://x.test/p'), false, 'g');
  const cloud = (api: () => Response, other: () => Response) => {
    const hosts: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      const h = new URL(String(u)).hostname;
      hosts.push(h);
      return h === 'www.googleapis.com' ? api() : other();
    }));
    return hosts;
  };
  const file = (n: number) => new Response(new Uint8Array(n), { headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(n) } });
  it('comes from the picture server when the files API refuses, only as the whole file', async () => {
    const hosts = cloud(() => new Response('{}', { status: 403, headers: { 'Content-Type': 'application/json' } }), () => file(1000));
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.headers.get('Content-Type')).toBe('image/jpeg');
    expect((await r.arrayBuffer()).byteLength).toBe(1000);
    expect(hosts).toEqual(['www.googleapis.com', 'lh3.googleusercontent.com']);
    cloud(() => new Response('', { status: 503 }), () => file(400));
    expect((await get()).status, 'a smaller copy is never sent as the original').toBe(502);
    cloud(() => new Response('', { status: 503 }), () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }));
    expect((await get()).status).toBe(502);
  });
  it('the API first, and a file that is gone says so', async () => {
    const hosts = cloud(() => file(1000), () => file(1000));
    expect((await get()).status).toBe(200);
    expect(hosts).toEqual(['www.googleapis.com']);
    cloud(() => new Response('', { status: 404 }), () => file(1000));
    expect((await get()).status).toBe(404);
  });
});
