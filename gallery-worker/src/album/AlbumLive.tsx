// Choosing in the gallery and building the album are one thing (Avira, 2026-12-27, the owner's request;
// docs/FEATURES.md §12קעז, §12קעט, §12קפד). For a couple that builds the album themselves, a heart (or 1) puts the photo in its
// chapter at once, wherever in the gallery it is; under the full-screen photo there is one button for it, how many were
// chosen, and the way to the album. How the pages
// look is shown on the album page (GuidedAlbum.tsx): the same draft, saved the same way.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { registerTemplates, usedPhotos, type Album } from '../../shared/album';
import { addPhoto, adoptAlbum, chosenCount, dropEmpty, freePages, homeOfPhoto, makeRoom, OPENING, placedAs, priceOf, removePhoto, startAlbum, type Guide } from '../../shared/album-guide';
import { api } from '../lib/api';
import type { WatchData } from '../watch/types';
import { guideFor, type AlbumAnswer, type AlbumOrdering } from './loadAlbum';
import { ChosenCount, FullAlbum, Heart, photosWord } from './parts';
import { albumSettled } from './settled';
import { useAlbumDraft } from './useAlbumDraft';

/** What the gallery asks of the album. */
export interface AlbumApi {
  /** A heart on one photo: into the album, or out of it. */
  toggle: (key: string) => void;
  /** Hearts on the photos selected together. */
  many: (keys: string[], on: boolean) => void;
}

/** What the gallery shows of the album. */
export interface AlbumLook {
  /** The photos in it. */
  keys: string[];
  /** The same, with the copies of a teaser photo: every place that shows a heart. */
  marked: Set<string>;
  count: number;
  sent: boolean;
}

export interface AlbumLiveProps {
  data: WatchData;
  /** The photos hearted now (the album's and the others). */
  hearted: Set<string>;
  /** Everyone's hearts on these photos go on or off with the album. */
  onHearts: (keys: string[], on: boolean) => void;
  onNotice: (text: string) => void;
  /** Ready to take hearts; null = this couple's album is not built by chapters, hearts are only hearts. */
  onReady: (api: AlbumApi | null) => void;
  onLook: (look: AlbumLook) => void;
  /** The photo open in full screen, and where its button goes. */
  photo: string | null;
  strip: HTMLElement | null;
  albumPath: string;
}

const SENT_WORDS = 'האלבום כבר נשלח לסטודיו. לשינויים כתבו לנו ונפתח אותו מחדש.';

type Loaded = { album: Album; guide: Guide; ordering: AlbumOrdering | null };

/** A draft from before the pages followed the photos had empty ones waiting. */
const dropBlank = (album: Album) => (album.status === 'draft' ? dropEmpty(album) : album);

export function AlbumLive(props: AlbumLiveProps) {
  const { data } = props;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const first = useRef(props);
  first.current = props;
  useEffect(() => {
    let gone = false;
    (async () => {
      const { onReady, hearted } = first.current;
      try {
        await albumSettled(data.id);
        const r = await api<AlbumAnswer>('GET', `/api/watch/${data.id}/album`);
        if (gone) return;
        const guide = guideFor(r, data.photos!, data);
        // An album from the full editor stays the couple's: they decide on the album page whether to start this way.
        if (!guide || (r.album && !r.album.guided)) return onReady(null);
        const blank = !r.album || (r.album.status === 'draft' && chosenCount(r.album) === 0);
        const ordering = r.ordering ?? null;
        const album = blank ? { ...startAlbum(guide, [...hearted], freePages({ size: guide.size }, ordering)), rev: r.album?.rev } : dropBlank(adoptAlbum(r.album!, guide));
        setLoaded({ album, guide, ordering });
      } catch {
        // The gallery goes on without the album.
        if (!gone) onReady(null);
      }
    })();
    return () => {
      gone = true;
    };
  }, [data]);
  return loaded ? <Live {...props} {...loaded} onGone={() => (setLoaded(null), props.onReady(null))} /> : null;
}

function Live({ data, guide, album: initial, ordering, hearted, onHearts, onNotice, onReady, onLook, photo, strip, albumPath, onGone }: AlbumLiveProps & Loaded & { onGone: () => void }) {
  const draft = useAlbumDraft({
    galleryId: data.id,
    initial,
    hearts: true,
    sendHearts: onHearts,
    onReplaced: (a) => {
      if (!a.guided) return onGone();
      onNotice(a.status === 'submitted' ? 'האלבום נשלח לסטודיו ממכשיר אחר.' : 'האלבום עודכן ממכשיר אחר. מוצגת הגרסה העדכנית.');
    },
  });
  const { album } = draft;
  registerTemplates(album.custom);
  const sent = album.status === 'submitted';
  const most = freePages(album, ordering);
  // The photo that waits for an answer: every page is full.
  const [full, setFull] = useState<{ key: string; chapter: string } | null>(null);
  const theOf = (id?: string) => guide.chapters.find((c) => c.id === id)?.the ?? '';

  // Before the screen is drawn: the heart and the button change together.
  useLayoutEffect(() => {
    const keys = [...usedPhotos(album)];
    onLook({ keys, marked: new Set(keys.flatMap((k) => [k, guide.twin.get(k) ?? k])), count: chosenCount(album), sent });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [album]);
  useEffect(() => {
    if (draft.error) onNotice(draft.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.error]);

  const add = (key: string) => {
    const chapter = homeOfPhoto(guide, key);
    if (!chapter) {
      onHearts([key], true);
      return onNotice('סימנו את התמונה בלב. היא לא מאחד הפרקים של האלבום, ולכן לא נכנסה אליו.');
    }
    const next = addPhoto(draft.current(), chapter, key, guide, most);
    if (next !== 'full') {
      draft.change(next);
      if (photo === null) onNotice(`נכנסה לאלבום: ${theOf(chapter)}`);
    } else if (chapter === OPENING) {
      onHearts([key], true);
      onNotice('בדף הפתיחה כבר יש שלוש תמונות, ולכן סימנו את התמונה רק בלב.');
    } else setFull({ key, chapter });
  };
  /** The hearts of a photo that is not in the album (and of its copy in the teaser). */
  const loose = (key: string) => [key, guide.twin.get(key) ?? ''].filter((k) => k && hearted.has(k));

  const acts: AlbumApi = {
    toggle: (key) => {
      if (sent) return onNotice(SENT_WORDS);
      const now = draft.current();
      const used = placedAs(now, guide, key);
      if (used) {
        draft.change(removePhoto(now, used, guide, most));
        const rest = loose(key).filter((k) => k !== used);
        if (rest.length) onHearts(rest, false);
        if (photo === null) onNotice('התמונה יצאה מהאלבום');
        return;
      }
      if (loose(key).length) return onHearts(loose(key), false);
      add(key);
    },
    many: (keys, on) => {
      if (sent) return onNotice(SENT_WORDS);
      if (!on) {
        const next = keys.reduce((a, k) => removePhoto(a, placedAs(a, guide, k), guide, most), draft.current() as Album);
        draft.change(next);
        const rest = keys.flatMap(loose);
        if (rest.length) onHearts(rest, false);
        return onNotice(`${photosWord(keys.length)} ${keys.length === 1 ? 'יצאה' : 'יצאו'} מהבחירה`);
      }
      const start = draft.current() as Album;
      let next = start;
      const over: string[] = [];
      for (const k of keys) {
        if (placedAs(next, guide, k)) continue;
        const chapter = homeOfPhoto(guide, k);
        const r = chapter ? addPhoto(next, chapter, k, guide, most) : 'full';
        if (r === 'full') over.push(k);
        else next = r;
      }
      if (next !== start) draft.change(next);
      if (over.length) onHearts(over, true);
      const into = chosenCount(next) - chosenCount(start);
      onNotice(`${into === 1 ? 'תמונה אחת נכנסה' : `${into} תמונות נכנסו`} לאלבום${over.length ? `. ${photosWord(over.length)} רק בלב` : ''}`);
    },
  };
  const latest = useRef(acts);
  latest.current = acts;
  useEffect(() => {
    onReady({ toggle: (k) => latest.current.toggle(k), many: (k, on) => latest.current.many(k, on) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const used = photo ? placedAs(album, guide, photo) : '';
  const roomier = full ? makeRoom(album, full.chapter, guide) : null;
  // A photo of no chapter (the price list) is only hearted.
  const inside = Boolean(used) || Boolean(photo && loose(photo).length);
  const bar = photo && strip && (
    <div className="al al-bar" data-testid="album-bar" onTouchStart={(e) => e.stopPropagation()} onTouchEnd={(e) => e.stopPropagation()}>
      {!sent && <ChosenCount album={album} guide={guide} chapter={homeOfPhoto(guide, photo)} price={priceOf(album, ordering)} />}
      {sent ? (
        <p className="al-sent">האלבום נשלח לסטודיו ✓</p>
      ) : (
        <button type="button" className={`al-toggle${inside ? ' in' : ''}`} onClick={() => acts.toggle(photo)} aria-pressed={inside} data-testid="al-toggle">
          {used ? '✓ באלבום' : inside ? '✓ סימנתם בלב' : <><Heart /> לאלבום</>}
        </button>
      )}
      <Link className="al-open" to={albumPath} state={{ look: used || photo }} data-testid="al-open">
        האלבום שלכם <b>{chosenCount(album)}</b>
      </Link>
    </div>
  );

  return (
    <>
      {bar && createPortal(bar, strip)}
      {full && (
        <div className="al al-over">
          <FullAlbum
            price={priceOf(album, ordering)}
            onAdd={() => {
              const next = addPhoto(draft.current(), full.chapter, full.key, guide, album.spreads.length + 1);
              if (next !== 'full') draft.change(next);
              setFull(null);
            }}
            onRoom={roomier ? () => {
              const next = addPhoto(roomier, full.chapter, full.key, guide, most);
              if (next !== 'full') draft.change(next);
              setFull(null);
            } : undefined}
            onClose={() => setFull(null)}
          />
        </div>
      )}
    </>
  );
}
