// Choosing in the gallery and building the album are one thing (Avira, 2026-12-27, the owner's request;
// docs/FEATURES.md §12קעז). For a couple that builds the album themselves, a heart (or 1) puts the photo on its page at
// once, wherever in the gallery it is; in full screen the page shows under the photo and fills as they browse. It is the
// same album as the album page (GuidedAlbum.tsx): the same draft, saved the same way.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { registerTemplates, usedPhotos, type Album } from '../../shared/album';
import {
  addPage,
  addPhoto,
  adoptAlbum,
  homeOfPhoto,
  chosenCount,
  chosenIn,
  enoughFor,
  nextLayout,
  pageOf,
  pagePhotos,
  pagesOf,
  placedAs,
  priceOf,
  quotaOf,
  quotaTotal,
  removePhoto,
  startAlbum,
  swapPhoto,
  type Guide,
} from '../../shared/album-guide';
import { api } from '../lib/api';
import type { WatchData } from '../watch/types';
import { albumFonts, guideFor, type AlbumAnswer, type AlbumOrdering } from './loadAlbum';
import { FullSheet, Page, photosWord, shekel } from './parts';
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
  quota: number;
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
  /** The photo open in full screen, and where the strip under it goes. */
  photo: string | null;
  strip: HTMLElement | null;
  shut: boolean;
  onShut: (shut: boolean) => void;
  /** Opens a photo of the page in full screen. */
  onShow: (key: string) => void;
  albumPath: string;
}

const SENT_WORDS = 'האלבום כבר נשלח לסטודיו. לשינויים כתבו לנו ונפתח אותו מחדש.';

type Loaded = { album: Album; guide: Guide; ordering: AlbumOrdering | null };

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
        albumFonts();
        const blank = !r.album || (r.album.status === 'draft' && chosenCount(r.album) === 0);
        const album = blank ? { ...startAlbum(guide, [...hearted]), rev: r.album?.rev } : adoptAlbum(r.album!, guide);
        setLoaded({ album, guide, ordering: r.ordering ?? null });
      } catch {
        // The gallery goes on without the album under the photos.
        if (!gone) onReady(null);
      }
    })();
    return () => {
      gone = true;
    };
  }, [data]);
  return loaded ? <Live {...props} {...loaded} onGone={() => (setLoaded(null), props.onReady(null))} /> : null;
}

function Live({ data, guide, album: initial, ordering, hearted, onHearts, onNotice, onReady, onLook, photo, strip, shut, onShut, onShow, albumPath, onGone }: AlbumLiveProps & Loaded & { onGone: () => void }) {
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
  const base = data.photos!.base;
  // The photo that waits for an answer: its chapter is full.
  const [full, setFull] = useState<{ key: string; chapter: string } | null>(null);
  const [fresh, setFresh] = useState('');
  const nameOf = (id?: string) => guide.chapters.find((c) => c.id === id)?.name ?? '';

  // Before the screen is drawn: the heart and the page change together.
  useLayoutEffect(() => {
    const keys = [...usedPhotos(album)];
    onLook({ keys, marked: new Set(keys.flatMap((k) => [k, guide.twin.get(k) ?? k])), count: chosenCount(album), quota: quotaTotal(album), sent });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [album]);
  useEffect(() => {
    if (draft.error) onNotice(draft.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.error]);

  /** Into the page of its chapter; false = the chapter is full, or the photo has none. */
  const put = (key: string): boolean => {
    const now = draft.current();
    const chapter = homeOfPhoto(guide, key);
    if (!chapter) return false;
    const r = addPhoto(now, chapter, key, guide);
    if (r === 'full') return false;
    draft.change(r.album);
    setFresh(key);
    return true;
  };
  const add = (key: string) => {
    const chapter = homeOfPhoto(guide, key);
    if (!chapter) {
      onHearts([key], true);
      return onNotice('סימנו את התמונה בלב. היא לא מאחד הפרקים של האלבום, ולכן לא נכנסה לדף.');
    }
    if (!put(key)) return setFull({ key, chapter });
    if (photo === null || shut) onNotice(`נכנסה לאלבום: ${nameOf(chapter)}, דף ${pageOf(draft.current(), key) + 1}`);
  };
  /** The hearts of a photo that is not in the album (and of its copy in the teaser). */
  const loose = (key: string) => [key, guide.twin.get(key) ?? ''].filter((k) => k && hearted.has(k));

  const acts: AlbumApi = {
    toggle: (key) => {
      if (sent) return onNotice(SENT_WORDS);
      const now = draft.current();
      const used = placedAs(now, guide, key);
      if (used) {
        draft.change(removePhoto(now, used, guide));
        const rest = loose(key).filter((k) => k !== used);
        if (rest.length) onHearts(rest, false);
        if (photo === null || shut) onNotice('התמונה יצאה מהאלבום');
        return;
      }
      if (loose(key).length) return onHearts(loose(key), false);
      add(key);
    },
    many: (keys, on) => {
      if (sent) return onNotice(SENT_WORDS);
      if (!on) {
        const next = keys.reduce((a, k) => removePhoto(a, placedAs(a, guide, k), guide), draft.current() as Album);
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
        const r = chapter ? addPhoto(next, chapter, k, guide) : 'full';
        if (r === 'full') over.push(k);
        else next = r.album;
      }
      if (next !== start) draft.change(next);
      if (over.length) onHearts(over, true);
      const into = chosenCount(next) - chosenCount(start);
      onNotice(`${into === 1 ? 'תמונה אחת נכנסה' : `${into} תמונות נכנסו`} לאלבום${over.length ? `. ${photosWord(over.length)} רק בלב, כי הפרק מלא` : ''}`);
    },
  };
  const latest = useRef(acts);
  latest.current = acts;
  useEffect(() => {
    onReady({ toggle: (k) => latest.current.toggle(k), many: (k, on) => latest.current.many(k, on) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const price = priceOf(album, ordering);
  const pagePrice = price.next === null ? '' : price.next > 0 ? shekel(price.next) : 'כלול במחיר';

  const used = photo ? placedAs(album, guide, photo) : '';
  const chapter = photo ? (used ? album.spreads[pageOf(album, used)].chapter ?? '' : homeOfPhoto(guide, photo)) : '';
  const pages = pagesOf(album, chapter);
  // Its page; for a photo not in the album, the page the next one goes to.
  const at = used ? pageOf(album, used) : (pages.find((i) => pagePhotos(album.spreads[i]).length < (album.spreads[i].cap ?? 1)) ?? pages.at(-1) ?? -1);
  const have = chosenIn(album, chapter).length;
  const quota = quotaOf(album, chapter);
  const status = !chapter
    ? 'התמונה הזו לא מאחד הפרקים של האלבום'
    : used
      ? `✓ באלבום, דף ${at + 1}`
      : have >= quota
        ? 'הפרק מלא'
        : `הדף הבא שמתמלא: דף ${at + 1}`;

  const bar = photo && strip && (
    <div className={`al al-strip${shut ? ' shut' : ''}`} data-testid="album-strip" onTouchStart={(e) => e.stopPropagation()} onTouchEnd={(e) => e.stopPropagation()}>
      {!shut && at >= 0 && (
        <div className="al-page">
          <Page spread={album.spreads[at]} index={at} guide={guide} base={base} mini selected={used} fresh={fresh} onPick={onShow} />
        </div>
      )}
      <div className="al-side">
        <p data-testid="al-where">
          {chapter && (
            <b>
              {nameOf(chapter)} {have}/{Math.max(have, enoughFor(album, chapter))}
            </b>
          )}
          <span className={used ? 'in' : undefined}>{sent ? 'האלבום נשלח לסטודיו' : status}</span>
        </p>
        <div className="al-acts">
          {!sent && chapter && (
            <button
              type="button"
              className={`ga-btn${used ? '' : ' dark'}`}
              onClick={() => (used ? acts.toggle(photo) : add(photo))}
              aria-pressed={Boolean(used)}
              data-testid="al-toggle"
            >
              {/* The same key as the heart: said here, where the page fills. */}
              <span>
                <kbd>1</kbd> {used ? 'להוציא מהדף' : 'להכניס לאלבום'}
              </span>
            </button>
          )}
          {!sent && !shut && at >= 0 && pagePhotos(album.spreads[at]).length > 1 && (
            <button
              type="button"
              className="ga-btn"
              onClick={() => {
                const next = nextLayout(album, at, guide);
                if (next === album) onNotice('לתמונות האלה יש רק סידור אחד');
                else draft.change(next);
              }}
              data-testid="al-layout"
            >
              סידור אחר
            </button>
          )}
          <Link className="ga-link" to={albumPath} data-testid="al-open">
            לכל האלבום
          </Link>
          <button type="button" className="ga-link" onClick={() => onShut(!shut)} aria-expanded={!shut} data-testid="al-shut">
            {shut ? 'להציג את הדף' : 'להסתיר את הדף'}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {bar && createPortal(bar, strip)}
      {full && (
        <div className="al al-over">
          <FullSheet
            album={album}
            guide={guide}
            chapter={full.chapter}
            base={base}
            pagePrice={pagePrice}
            onAddPage={() => {
              const bigger = addPage(album, full.chapter, guide);
              const r = bigger && addPhoto(bigger, full.chapter, full.key, guide);
              if (r && r !== 'full') {
                draft.change(r.album);
                setFresh(full.key);
                onNotice(`נוסף דף ל${nameOf(full.chapter)}: ${pagePrice}`);
              }
              setFull(null);
            }}
            onSwap={(k) => {
              draft.change(swapPhoto(album, pageOf(album, k), k, full.key, guide));
              setFresh(full.key);
              setFull(null);
            }}
            onHeartOnly={
              hearted.has(full.key)
                ? undefined
                : () => {
                    onHearts([full.key], true);
                    setFull(null);
                  }
            }
            onClose={() => setFull(null)}
          />
        </div>
      )}
    </>
  );
}
