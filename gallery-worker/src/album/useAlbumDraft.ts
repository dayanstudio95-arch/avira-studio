import { useCallback, useEffect, useRef, useState } from 'react';
import { usedPhotos, type Album } from '../../shared/album';
import { api, ApiError } from '../lib/api';
import { albumSaving } from './settled';

/** A moment after the last change (the couple marks photos one after the other). */
const SAVE_DELAY = 1200;
const HISTORY = 60;
/** The server takes at most 500 photos in one request. */
const PER_REQUEST = 500;

export type SaveState = 'saved' | 'saving' | 'error';

interface Options {
  galleryId: string;
  initial: Album;
  /** The hearts follow the album: a photo put in it is hearted, one taken out is not. Off when the hearts are locked. */
  hearts: boolean;
  onHearts?: (favorites: string[]) => void;
  /** Who sends the hearts instead of this hook (the gallery, which shows them at once). */
  sendHearts?: (keys: string[], on: boolean) => void;
  /** The studio changes the album the couple sent (§12קעז): saved as sent, no hearts. */
  studio?: boolean;
  /** Another device sent the album, or replaced it: its copy is the album now. */
  onReplaced: (album: Album) => void;
}

/**
 * The album the couple builds chapter by chapter (Avira, GuidedAlbum.tsx): saving, undo and the hearts. The saving
 * rules are the full editor's (fix plan P57): one save at a time, each on the revision the last one got; a newer copy
 * from another device is shown and never overwritten.
 */
export function useAlbumDraft({ galleryId, initial, hearts, onHearts, sendHearts, studio, onReplaced }: Options) {
  const [album, setAlbum] = useState(initial);
  const [save, setSave] = useState<SaveState>('saved');
  const [error, setError] = useState('');
  const [undos, setUndos] = useState(0);
  const ref = useRef(initial);
  const rev = useRef(initial.rev ?? 0);
  const pending = useRef<Album | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const saves = useRef<Promise<unknown>>(Promise.resolve());
  const marks = useRef<Promise<unknown>>(Promise.resolve());
  const past = useRef<Album[]>([]);
  const took = useRef(false);
  const lastGroup = useRef({ name: '', at: 0 });
  const latest = useRef({ onHearts, sendHearts, onReplaced, hearts });
  latest.current = { onHearts, sendHearts, onReplaced, hearts };
  const path = `/api/watch/${galleryId}/album${studio ? '/studio' : ''}`;

  const take = (current: Album) => {
    took.current = true;
    window.clearTimeout(timer.current);
    pending.current = null;
    rev.current = current.rev ?? 0;
    past.current = [];
    setUndos(0);
    ref.current = current;
    setAlbum(current);
    setSave('saved');
    latest.current.onReplaced(current);
  };
  const conflict = (e: unknown) => (e instanceof ApiError && e.status === 409 ? (e.data?.album as Album | null | undefined) : undefined);

  const saveOne = async () => {
    const next = pending.current;
    if (!next) return;
    pending.current = null;
    try {
      const r = await api<{ album: Album }>('PUT', path, { album: next, rev: rev.current });
      rev.current = r.album.rev ?? rev.current + 1;
      if (!pending.current) setSave('saved');
      setError('');
    } catch (e) {
      const current = conflict(e);
      if (current) return take(current);
      pending.current = pending.current ?? next;
      setSave('error');
      setError(e instanceof ApiError ? e.message : 'השמירה נכשלה. בדקו את החיבור לאינטרנט, והמשיכו: ננסה שוב בשינוי הבא.');
      throw e;
    }
  };
  const saveNow = useCallback(() => {
    window.clearTimeout(timer.current);
    const run = saves.current.then(saveOne);
    saves.current = run.catch(() => {});
    albumSaving(galleryId, saves.current);
    return run;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Hearts for what came in and went out (out: whoever gave them), one request after the other; a failure never stops the album. */
  const follow = (before: Album, after: Album) => {
    if (!latest.current.hearts) return;
    const a = usedPhotos(before);
    const b = usedPhotos(after);
    const send = (keys: string[], on: boolean) => {
      if (!keys.length) return;
      if (latest.current.sendHearts) return latest.current.sendHearts(keys, on);
      for (let i = 0; i < keys.length; i += PER_REQUEST) {
        const part = keys.slice(i, i + PER_REQUEST);
        marks.current = marks.current.then(async () => latest.current.onHearts?.((await api<{ favorites: string[] }>('POST', `/api/watch/${galleryId}/fav`, { keys: part, on, ...(on ? {} : { all: true }) })).favorites)).catch(() => {});
      }
      albumSaving(galleryId, marks.current);
    };
    send([...a].filter((k) => !b.has(k)), false);
    send([...b].filter((k) => !a.has(k)), true);
  };

  const put = (next: Album) => {
    follow(ref.current, next);
    ref.current = next;
    pending.current = next;
    setAlbum(next);
    setSave('saving');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void saveNow().catch(() => {}), SAVE_DELAY);
  };
  /** Every change goes through here, so it can be undone. Changes of one `group` in quick succession (typing) are one step. */
  const change = (next: Album, group = '') => {
    if (next === ref.current) return;
    const now = Date.now();
    if (!group || lastGroup.current.name !== group || now - lastGroup.current.at > 1500) past.current = [...past.current, ref.current].slice(-HISTORY);
    lastGroup.current = { name: group, at: now };
    setUndos(past.current.length);
    put({ ...next, updatedAt: new Date().toISOString() });
  };
  const undo = () => {
    lastGroup.current = { name: '', at: 0 };
    const prev = past.current.pop();
    setUndos(past.current.length);
    if (prev) put(prev);
  };

  // Leaving the page or turning the phone's screen off: what waits is saved now.
  useEffect(() => {
    const onHide = () => document.visibilityState === 'hidden' && pending.current && void saveNow().catch(() => {});
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      if (pending.current) void saveNow().catch(() => {});
      else window.clearTimeout(timer.current);
    };
  }, [saveNow]);

  /** Sends the album to the studio; false = another device changed it meanwhile (its copy is shown now). */
  const submit = async (): Promise<{ album: Album; orderPending?: boolean } | false> => {
    took.current = false;
    await saveNow();
    if (took.current) return false;
    try {
      const r = await api<{ album: Album; orderPending?: boolean }>('POST', `/api/watch/${galleryId}/album/submit`, { rev: rev.current });
      rev.current = r.album.rev ?? rev.current;
      ref.current = r.album;
      past.current = [];
      setUndos(0);
      setAlbum(r.album);
      return r;
    } catch (e) {
      const current = conflict(e);
      if (!current) throw e;
      take(current);
      return false;
    }
  };

  /** The album as it is saved now, with its revision (to go on in the full editor). */
  const current = () => ({ ...ref.current, rev: rev.current });
  return { album, save, error, change, undo, canUndo: undos > 0, saveNow, submit, current };
}
