// The album and its hearts are saved a moment after each change. Going from the gallery to the album page and back must
// read them only after what was just changed is in: each save is noted here, and the pages wait for it (a few seconds
// at most, so a lost connection never holds a page).
const open = new Map<string, Set<Promise<unknown>>>();
const WAIT = 4000;

export function albumSaving(galleryId: string, work: Promise<unknown>) {
  const set = open.get(galleryId) ?? new Set();
  open.set(galleryId, set);
  const done = work.catch(() => {}).then(() => void set.delete(done));
  set.add(done);
}

export async function albumSettled(galleryId: string): Promise<void> {
  const waiting = [...(open.get(galleryId) ?? [])];
  if (!waiting.length) return;
  await Promise.race([Promise.all(waiting), new Promise((r) => window.setTimeout(r, WAIT))]);
}
