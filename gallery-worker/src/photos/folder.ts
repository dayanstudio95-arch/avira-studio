// Many photos straight into a folder on the couple's computer (Avira, §12קעג; Chrome and Edge on a computer). No ZIP:
// a photo is on the disk the moment it arrives, so a download that stopped goes on from the same place — a file that is
// already in the folder is not downloaded again. (A file appears there only when it is whole: the browser writes it aside.)
import { fetchPhoto, GONE, STALL_AFTER } from './fetchPhoto';
import { ZIP_PARALLEL, zipNames, type ZipItem, type ZipProgress } from './zip';

interface FileHandle {
  getFile: () => Promise<{ size: number }>;
  createWritable: () => Promise<{ write: (b: Blob) => Promise<void>; close: () => Promise<void>; abort?: () => Promise<void> }>;
}
export interface FolderHandle {
  name: string;
  getDirectoryHandle: (name: string, o: { create: boolean }) => Promise<FolderHandle>;
  getFileHandle: (name: string, o?: { create: boolean }) => Promise<FileHandle>;
  removeEntry?: (name: string) => Promise<void>;
  entries: () => AsyncIterable<[string, { kind: 'file' | 'directory'; getFile?: () => Promise<{ size: number }> }]>;
}

/** Chrome and Edge on a computer. Phones that have it too keep the ZIP: a folder is hard to find there. */
export function canSaveToFolder(): boolean {
  if (typeof window === 'undefined' || typeof (window as { showDirectoryPicker?: unknown }).showDirectoryPicker !== 'function') return false;
  return !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
}

/** A folder name every computer takes: "נועה & איתי - כל הגלריה". */
export function folderName(name: string): string {
  return (
    name
      .replace(/[\\/:*?"<>|\u0000-\u001f\u200e\u200f\u202a-\u202e]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100)
      .replace(/^[. ]+|[. ]+$/g, '') || 'תמונות'
  );
}

/** The "choose a folder" window; null when it was closed. */
export async function pickFolder(): Promise<FolderHandle | null> {
  try {
    return await (window as unknown as { showDirectoryPicker: (o: object) => Promise<FolderHandle> }).showDirectoryPicker({ id: 'gallery-photos', mode: 'readwrite' });
  } catch (e) {
    if ((e as Error).name === 'AbortError') return null;
    throw e;
  }
}

/** The disk itself refused (full, the folder was moved, no permission): no point in going on. */
export class DiskError extends Error {
  constructor(public full: boolean) {
    super('disk');
    this.name = 'DiskError';
  }
}

export async function downloadToFolder(opts: {
  items: ZipItem[];
  base: string;
  quality: 'full' | 'small';
  /** The folder made inside the chosen one (choosing that folder itself goes on in it). */
  name: string;
  into: FolderHandle;
  signal: AbortSignal;
  onProgress: (p: ZipProgress) => void;
  query?: string;
  /** Tests: other waits between tries. */
  waits?: readonly number[];
}): Promise<ZipProgress> {
  const { items, base, signal, onProgress } = opts;
  const names = zipNames(items, opts.quality === 'small');
  const size = opts.quality === 'full' ? 'full' : 'l';
  const progress: ZipProgress = { done: 0, total: items.length, part: 1, bytes: 0, failed: 0, missing: [], already: 0 };
  const own = folderName(opts.name);
  const have = new Set<string>();
  let dir: FolderHandle;
  try {
    dir = opts.into.name === own ? opts.into : await opts.into.getDirectoryHandle(own, { create: true });
    for await (const [name, h] of dir.entries()) if (h.kind === 'file' && ((await h.getFile?.())?.size ?? 0) > 0) have.add(name.normalize('NFC').toLowerCase());
  } catch {
    throw new DiskError(false);
  }
  const missing = new Set<number>();
  let queue: number[] = [];
  items.forEach((_, i) => {
    if (have.has(names[i].normalize('NFC').toLowerCase())) progress.already!++;
    else queue.push(i);
  });
  progress.done = progress.already!;
  onProgress({ ...progress });

  let disk: DiskError | null = null;
  let inARow = 0;
  const stopped = () => signal.aborted || disk !== null || inARow >= STALL_AFTER;
  const save = async (i: number, blob: Blob) => {
    try {
      const w = await (await dir.getFileHandle(names[i], { create: true })).createWritable();
      try {
        await w.write(blob);
        await w.close();
      } catch (e) {
        await w.abort?.().catch(() => {});
        throw e;
      }
    } catch (e) {
      // The empty file its name was given: gone, so the next time it isn't taken for a photo.
      await dir.removeEntry?.(names[i]).catch(() => {});
      disk = new DiskError((e as Error).name === 'QuotaExceededError');
    }
  };
  const worker = async (first: boolean) => {
    while (queue.length && !stopped()) {
      const i = queue.shift()!;
      const got = await fetchPhoto(`${base}/${items[i].key}?s=${size}${opts.query ?? ''}`, signal, opts.waits);
      const blob = got === GONE ? null : got;
      if (blob) await save(i, blob);
      // Stopped, or the disk refused: this one isn't in the folder (a photo that was just saved is).
      if (disk || (signal.aborted && !blob)) {
        missing.add(i);
        return;
      }
      if (blob) {
        inARow = 0;
        progress.bytes += blob.size;
        if (first) progress.done++;
        else {
          missing.delete(i);
          progress.failed--;
        }
      } else {
        if (got !== GONE) inARow++;
        if (first) {
          missing.add(i);
          progress.done++;
          progress.failed++;
        }
      }
      onProgress({ ...progress });
    }
  };
  const round = (first: boolean) => Promise.all(Array.from({ length: ZIP_PARALLEL }, () => worker(first)));
  await round(true);
  // Those that failed get one more round at the end, when the cloud has usually calmed down.
  if (missing.size && !stopped()) {
    queue = [...missing].sort((a, b) => a - b);
    inARow = 0;
    await round(false);
  }
  if (disk) throw disk;
  // Those not asked for yet come first the next time.
  progress.missing = [...new Set([...queue, ...missing])].map((i) => items[i].key);
  progress.failed = progress.missing.length;
  progress.done = items.length;
  onProgress({ ...progress });
  return progress;
}
