// One photo of a big download, tried again when it fails (Avira, §12קעג). It was asked for once: a wedding is ~2,500
// originals, Google refuses some of them in the middle, and each of those was simply missing from the couple's ZIP.

/** Waits before each new try, in ms. */
export const RETRY_WAITS = [1000, 3000, 8000];
/** Photos in a row that did not come after all their tries: the download stops, and the couple can complete it later. */
export const STALL_AFTER = 12;

/** This one photo can't come (it left the folder, it isn't a picture): the others can, so it never stops a download. */
export const GONE = 'gone';
const GONE_STATUS = new Set([400, 404, 415]);
/** The whole gallery doesn't answer (closed, a code is needed): another try won't change it. */
const REFUSED = new Set([401, 403, 410]);

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });

/** The computer has no internet at all: wait for it (a laptop that slept, a dropped Wi-Fi), at most five minutes. */
async function online(signal: AbortSignal): Promise<void> {
  for (let n = 0; n < 150 && typeof navigator !== 'undefined' && navigator.onLine === false && !signal.aborted; n++) await wait(2000, signal);
}

/** The photo; GONE; or null when it didn't come after every try (or the download was stopped). */
export async function fetchPhoto(url: string, signal: AbortSignal, waits: readonly number[] = RETRY_WAITS): Promise<Blob | typeof GONE | null> {
  for (let n = 0; ; n++) {
    if (signal.aborted) return null;
    try {
      const r = await fetch(url, { signal, credentials: 'same-origin' });
      if (r.ok) {
        // Only a picture is kept: an error page is a photo that failed (P66).
        if ((r.headers.get('Content-Type') ?? '').toLowerCase().startsWith('image/')) return await r.blob();
        await r.body?.cancel().catch(() => {});
        return GONE;
      }
      await r.body?.cancel().catch(() => {});
      if (GONE_STATUS.has(r.status)) return GONE;
      if (REFUSED.has(r.status)) return null;
    } catch {
      // The connection dropped, before the photo or in its middle: again.
    }
    if (n >= waits.length) return null;
    await wait(waits[n], signal);
    await online(signal);
  }
}

type Lock = { release: () => Promise<void> };

/** While a download runs: the computer doesn't fall asleep, and closing the page asks first. Answers how to end it. */
export function keepAwake(): () => void {
  let lock: Lock | null = null;
  let over = false;
  const take = async () => {
    if (over || document.visibilityState !== 'visible') return;
    try {
      const l = await (navigator as unknown as { wakeLock?: { request: (t: 'screen') => Promise<Lock> } }).wakeLock?.request('screen');
      if (over) await l?.release();
      else lock = l ?? null;
    } catch {
      // Not allowed (battery saving): the download just goes on.
    }
  };
  const ask = (e: BeforeUnloadEvent) => e.preventDefault();
  void take();
  document.addEventListener('visibilitychange', take);
  window.addEventListener('beforeunload', ask);
  return () => {
    over = true;
    document.removeEventListener('visibilitychange', take);
    window.removeEventListener('beforeunload', ask);
    void lock?.release().catch(() => {});
  };
}
