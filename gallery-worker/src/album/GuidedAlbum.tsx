// The couple builds the album themselves, chapter by chapter (Avira, 2026-12-27, the owner's request;
// docs/FEATURES.md §12קעה, §12קעט). One decision on every screen: "choose" shows one large photo and one button, as many
// photos as they like; "show" is the chapter as it is in the album, to change by tapping two photos; at the end the whole
// album, its price and sending it. Made for a phone too. What happens to the album is in shared/album-guide.ts; saving,
// undo and the hearts in useAlbumDraft.ts. The full editor (AlbumEditor) stays one tap away.
import { useEffect, useRef, useState } from 'react';
import { registerTemplates, type Album } from '../../shared/album';
import {
  addPage,
  addPhoto,
  chooseLayout,
  chosenCount,
  chosenIn,
  cropPhoto,
  dropEmpty,
  emptyPages,
  enlargePhoto,
  freePages,
  layoutChoices,
  makeRoom,
  moveToPage,
  nextLayout,
  OPENING,
  pageOf,
  pagePhotos,
  pagesOf,
  pagesShort,
  placedAs,
  priceOf,
  putOn,
  removePage,
  removePhoto,
  startAlbum,
  swapOptions,
  swapPhoto,
  takeOff,
  tradePlaces,
  type Guide,
} from '../../shared/album-guide';
import { FramePhoto } from './FramePhoto';
import { OpeningDesign } from './OpeningDesign';
import { FullAlbum, Heart, nextPageWords, Page, PAGES_FIXED_WORDS, pagesWord, photosWord, Sheet, shekel, Thumb } from './parts';
import { useAlbumDraft } from './useAlbumDraft';

export type Ordering = { extraSpreadPrice: number | null; includedSpreads: number | null; status: string } | null;

interface Props {
  galleryId: string;
  guide: Guide;
  base: string;
  initial: Album;
  onFavorites: (keys: string[]) => void;
  /** The hearts were already sent to the studio ("סיימנו לבחור"): the album no longer changes them. */
  heartsLocked: boolean;
  /** When the gallery closes (ISO): said on the page in its last week. */
  closes: string;
  ordering: Ordering;
  onOrder: () => Promise<void>;
  onBack: () => void;
  /** To the full editor, with the album as it is saved. */
  onAdvanced: (album: Album) => void;
  /** The album is another one now (another device replaced or sent it). */
  onReplaced: (album: Album) => void;
  /** "עריכת הסקיצה" (§12קעז): the studio changes the album the couple sent. Its pages stay as many as were ordered. */
  studio?: { coupleName: string };
}

type Screen = 'choose' | 'show' | 'album';
type Sheet = { kind: 'full'; key: string } | { kind: 'swap'; key: string } | { kind: 'frame'; key: string } | { kind: 'send' } | { kind: 'restart' } | null;

/** "The gallery closes on 30.12", in its last week; nothing before that. */
export function ClosingNote({ closes }: { closes: string }) {
  const end = new Date(closes);
  const days = Math.ceil((end.getTime() - Date.now()) / 86_400_000);
  if (!(days > 0 && days <= 7)) return null;
  return (
    <p className="ga-closing" data-testid="ga-closing">
      <b>הגלריה נסגרת ב-{end.toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', timeZone: 'Asia/Jerusalem' })}.</b> כדאי לשלוח את האלבום עד אז. צריכים עוד זמן? כתבו לנו.
    </p>
  );
}

/** Above the studio's edit: what a change here does. */
function StudioNote({ status }: { status?: string }) {
  const printing = ['in_print', 'delivered', 'completed'].includes(status ?? '');
  return (
    <p className={printing ? 'ga-closing' : 'ga-studio'} data-testid="ga-studio">
      {printing ? (
        <>
          <b>האלבום כבר נשלח להדפסה.</b> שינוי כאן לא מגיע לקבצים שכבר הורדו: צריך להוריד אותם שוב.
        </>
      ) : (
        'כל שינוי נשמר לבד, ונכנס גם לקבצים לדפוס. הזוג רואה את האלבום כמו שהוא כאן. מספר הדפים קבוע לפי ההזמנה שלהם.'
      )}
    </p>
  );
}

/** Where the couple stopped, on this device: the screen, the chapter and its photo. */
type Spot = { screen: Screen; chapter: string; photo?: string };
const spotKey = (id: string) => `album-at:${id}`;
function readSpot(id: string): Spot | null {
  try {
    return JSON.parse(localStorage.getItem(spotKey(id)) ?? 'null') as Spot | null;
  } catch {
    return null;
  }
}

export function GuidedAlbum({ galleryId, guide, base, initial, onFavorites, heartsLocked, closes, ordering, onOrder, onBack, onAdvanced, onReplaced, studio }: Props) {
  const [notice, setNotice] = useState('');
  const flash = (text: string) => {
    setNotice(text);
    window.setTimeout(() => setNotice((n) => (n === text ? '' : n)), 3200);
  };
  const draft = useAlbumDraft({
    galleryId,
    initial,
    hearts: !heartsLocked && !studio,
    studio: Boolean(studio),
    onHearts: onFavorites,
    onReplaced: (a) => {
      flash(a.status === 'submitted' ? 'האלבום נשלח לסטודיו ממכשיר אחר.' : 'האלבום עודכן ממכשיר אחר. מוצגת הגרסה העדכנית.');
      onReplaced(a);
    },
  });
  const { album } = draft;
  const change = (next: Album, group?: string) => {
    if (studio && next.spreads.length !== album.spreads.length) return flash(PAGES_FIXED_WORDS);
    draft.change(next, group);
  };
  registerTemplates(album.custom);
  const sent = !studio && album.status === 'submitted';
  const most = freePages(album, ordering);

  const [spot, setSpot] = useState<Spot>(() => {
    const was = studio ? null : readSpot(galleryId);
    const chapter = guide.chapters.find((c) => c.id === was?.chapter);
    if (studio) return { screen: 'album', chapter: guide.chapters[0].id };
    return chapter ? { ...was!, chapter: chapter.id } : { screen: 'choose', chapter: guide.chapters[0].id };
  });
  const now = guide.chapters.find((c) => c.id === spot.chapter) ?? guide.chapters[0];
  const chosen = chosenIn(album, now.id);
  // Nothing to show in a chapter with no photos.
  const screen: Screen = sent ? 'album' : spot.screen === 'show' && !chosen.length ? 'choose' : spot.screen;
  /** The photo each chapter was left at. */
  const left = useRef<Record<string, string | undefined>>({ [spot.chapter]: spot.photo });
  const [picked, setPicked] = useState('');
  const [sheet, openSheet] = useState<Sheet>(null);
  const setSheet = (next: Sheet) => {
    if (next) setNotice('');
    openSheet(next);
  };
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const steps = useRef<HTMLElement>(null);

  const go = (next: Spot) => {
    setPicked('');
    setNotice('');
    setSpot({ ...next, photo: next.photo ?? left.current[next.chapter] });
    window.scrollTo({ top: 0 });
  };
  const openChapter = (id: string) => go({ screen: chosenIn(album, id).length ? 'show' : 'choose', chapter: id });
  const nextChapter = guide.chapters[guide.chapters.indexOf(now) + 1];
  const goOn = () => go(nextChapter && !studio ? { screen: 'choose', chapter: nextChapter.id } : { screen: 'album', chapter: now.id });
  useEffect(() => {
    if (studio || sent) return;
    try {
      localStorage.setItem(spotKey(galleryId), JSON.stringify(spot));
    } catch {
      /* private mode */
    }
  }, [spot, studio, sent, galleryId]);
  useEffect(() => {
    steps.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [spot.chapter, screen]);

  const price = priceOf(album, ordering);
  /** The chapter after "ב" or "ל": without its "ה", when it is ours and not the start of the studio's own name. */
  const bare = (id: string) => {
    const c = guide.chapters.find((x) => x.id === id);
    return !c ? '' : c.the === c.name ? c.name : c.the.replace(/^ה/, '');
  };
  const empty = emptyPages(album);

  // ---------- choosing ----------
  const at = Math.max(0, now.photos.findIndex((p) => p.key === spot.photo));
  const photo = now.photos[at];
  const used = photo ? placedAs(album, guide, photo.key) : '';
  const usedIn = used ? (album.spreads[pageOf(album, used)].chapter ?? '') : '';
  const inHere = Boolean(used) && usedIn === now.id;
  const move = (step: number) => {
    const next = now.photos[at + step];
    if (!next) return;
    left.current[now.id] = next.key;
    setSpot({ ...spot, screen: 'choose', chapter: now.id, photo: next.key });
  };
  const toggle = () => {
    if (!photo) return;
    if (studio) {
      if (used) return change(takeOff(album, used, guide));
      const next = putOn(album, now.id, photo.key, guide);
      return next === 'full' ? flash(pagesOf(album, now.id).length ? `הדפים של ${now.the} מלאים. הוציאו קודם תמונה אחרת.` : `אין באלבום דף של ${now.the}. ${PAGES_FIXED_WORDS}`) : change(next);
    }
    // A photo of a chapter that is chosen for the opening moves there; anywhere else, a second tap takes it out.
    if (used && (inHere || now.id !== OPENING)) return change(removePhoto(album, used, guide, most));
    const next = addPhoto(album, now.id, used || photo.key, guide, most);
    if (next !== 'full') return change(next);
    if (now.id === OPENING) return flash('בדף הפתיחה נכנסות עד שלוש תמונות. כדי להכניס את זו, הוציאו אחת אחרת.');
    setSheet({ kind: 'full', key: photo.key });
  };
  const keys = useRef({ move, toggle, on: false });
  keys.current = { move, toggle, on: screen === 'choose' && !sheet };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!keys.current.on || e.metaKey || e.ctrlKey || e.altKey) return;
      // Hebrew reads right to left: the left arrow moves forward.
      if (e.key === 'ArrowLeft') keys.current.move(1);
      else if (e.key === 'ArrowRight') keys.current.move(-1);
      else if (e.key === '1' && !e.repeat) keys.current.toggle();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    // The neighbours are ready before the couple moves to them.
    if (screen === 'choose') for (const p of [now.photos[at + 1], now.photos[at - 1], now.photos[at + 2]]) if (p) new Image().src = `${base}/${p.key}?s=l`;
  }, [screen, now, at, base]);
  const touch = useRef<number | null>(null);

  // ---------- changing the pages ----------
  const pickedAt = picked ? pageOf(album, picked) : -1;
  const tap = (key: string) => {
    if (!picked || pickedAt < 0) return setPicked(key);
    if (picked !== key) change(tradePlaces(album, picked, key, guide));
    setPicked('');
  };
  /** A photo dragged onto another one changes places with it; onto a page, it moves there. */
  const drop = (key: string, to: { page: number; key?: string }) => {
    setPicked('');
    if (to.key) return to.key === key ? undefined : change(tradePlaces(album, key, to.key, guide));
    const next = moveToPage(album, key, to.page, guide);
    if (next === 'full') return flash('הדף הזה מלא. גררו את התמונה על אחת התמונות שבו, והן יתחלפו.');
    change(studio ? next : dropEmpty(next));
  };
  const other = (pages: number[]) => {
    const next = pages.reduce((a, i) => nextLayout(a, i, guide), album);
    if (next === album) return flash('לתמונות האלה יש רק סידור אחד');
    change(next);
  };
  const morePage = (id: string) => {
    const next = addPage(album, id, guide);
    if (!next) return;
    change(next);
    flash(`נוסף דף ל${bare(id)}: ${nextPageWords(price)}`);
  };
  const crowded = (id: string) => !studio && !sent && price.next !== null && pagesShort(album, id) > 0;
  const moreButton = (id: string) => (
    <button type="button" className="ga-btn gold" onClick={() => morePage(id)} data-testid="ga-more">
      + עוד דף <small>{nextPageWords(price)}</small>
    </button>
  );

  const send = async () => {
    setSending(true);
    setError('');
    try {
      // The pages as they are shown here, without an opening that was left empty.
      draft.change({ ...dropEmpty(album, true) });
      const r = await draft.submit();
      setSheet(null);
      if (!r) return;
      window.scrollTo({ top: 0 });
      if (r.orderPending) setError('האלבום נשלח לסטודיו. ההזמנה עוד לא נפתחה: לחצו "להמשך ההזמנה" בעוד רגע.');
      else if (ordering) await onOrder();
    } catch (e) {
      setSheet(null);
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };
  const goOrder = () => onOrder().catch((e) => setError((e as Error).message));

  const priceWords = (
    <span data-testid="ga-price">
      {price.extra > 0 ? (
        <>
          {pagesWord(price.pages)}: {price.included} כלולים במחיר ועוד {price.extra === 1 ? 'אחד נוסף' : `${price.extra} נוספים`}
          {price.cost !== null && (
            <>
              , <b>{shekel(price.cost)}</b>
            </>
          )}
        </>
      ) : ordering ? (
        `${pagesWord(price.pages)} מתוך ${price.included} שכלולים במחיר`
      ) : (
        pagesWord(price.pages)
      )}
    </span>
  );

  const openAt = pagesOf(album, OPENING)[0];
  const opening = openAt !== undefined && (
    <div className="ga-card">
      <OpeningDesign
        spread={album.spreads[openAt]}
        choices={layoutChoices(album, openAt, guide)}
        guide={guide}
        base={base}
        onText={(s, group) => change({ ...album, spreads: album.spreads.map((x, i) => (i === openAt ? s : x)) }, group)}
        onLayout={(s) => {
          change(chooseLayout(album, openAt, s));
          setPicked('');
        }}
      />
    </div>
  );
  const pagesList = (list: number[], live: boolean) => (
    <div className={`ga-pages${list.length === 1 ? ' one' : ''}`}>
      {list.map((i) => (
        <figure key={album.spreads[i].id} data-testid="ga-shown-page">
          <Page
            spread={album.spreads[i]}
            index={i}
            guide={guide}
            base={base}
            selected={live ? picked : undefined}
            onPick={live ? tap : sent ? undefined : () => openChapter(album.spreads[i].chapter ?? '')}
            onDrop={live ? drop : undefined}
          />
          {(studio || sent) && <figcaption>דף {i + 1}</figcaption>}
        </figure>
      ))}
    </div>
  );

  // One photo is tapped: what to do with it, instead of the screen's own buttons.
  const tools = pickedAt >= 0 && !sent && (
    <div className="ga-foot col" data-testid="ga-tools">
      <p>הקישו על תמונה אחרת כדי להחליף ביניהן</p>
      <div className="ga-acts">
        <button
          type="button"
          className="ga-btn"
          onClick={() => {
            change(studio ? takeOff(album, picked, guide) : removePhoto(album, picked, guide, most));
            setPicked('');
          }}
          data-testid="ga-remove"
        >
          להוציא מהאלבום
        </button>
        <button type="button" className="ga-btn" onClick={() => setSheet({ kind: 'frame', key: picked })} data-testid="ga-move">
          להזיז במסגרת
        </button>
        {studio && (
          <>
            <button type="button" className="ga-btn" onClick={() => setSheet({ kind: 'swap', key: picked })} data-testid="ga-swap">
              תמונה אחרת במקומה
            </button>
            <button
              type="button"
              className="ga-btn"
              onClick={() => {
                const next = enlargePhoto(album, pickedAt, picked, guide);
                if (next) change(next);
                else flash('זו כבר התמונה הגדולה בדף');
              }}
              data-testid="ga-enlarge"
            >
              להגדיל
            </button>
          </>
        )}
        {(studio || pagesOf(album, now.id).length > 1) && (
          <button type="button" className="ga-btn" onClick={() => other([pickedAt])} data-testid="ga-layout">
            סידור אחר לדף הזה
          </button>
        )}
        <button type="button" className="ga-btn" onClick={() => setPicked('')} data-testid="ga-unpick">
          ביטול
        </button>
      </div>
    </div>
  );

  const others = sheet?.kind === 'swap' ? swapOptions(album, album.spreads[pageOf(album, sheet.key)]?.chapter ?? '', sheet.key, guide).slice(0, 80) : [];
  const roomier = sheet?.kind === 'full' ? makeRoom(album, now.id, guide) : null;
  const canLess = !studio && price.extra > 0 && Boolean(removePage(album, now.id, guide));

  return (
    <div className={`ga ga-${screen}`} data-testid="guided-album">
      <header className="ga-bar">
        {!studio && (
          <button type="button" className="ga-link" onClick={() => void draft.saveNow().then(onBack, onBack)} data-testid="ga-back">
            → לגלריה
          </button>
        )}
        {studio && <b>עריכת הסקיצה · {studio.coupleName}</b>}
        <span className={`ga-save ${draft.save}`} data-testid="ga-save">
          {sent ? 'נשלח לסטודיו' : draft.save === 'saving' ? 'שומר…' : draft.save === 'saved' ? '✓ נשמר' : 'לא נשמר'}
        </span>
        {!sent && screen !== 'choose' && (
          <button type="button" className="ga-link" onClick={() => (setPicked(''), draft.undo())} disabled={!draft.canUndo} data-testid="ga-undo">
            ↶ ביטול
          </button>
        )}
      </header>

      {!sent && (
        <nav className="ga-steps" ref={steps} aria-label="פרקי האלבום">
          {guide.chapters.map((c) => {
            const on = screen !== 'album' && c.id === now.id;
            return (
              <button key={c.id} type="button" aria-current={on} onClick={() => openChapter(c.id)} data-testid="ga-chapter" data-id={c.id}>
                {chosenIn(album, c.id).length > 0 && !on && <span aria-label="יש בו תמונות">✓ </span>}
                {c.name}
              </button>
            );
          })}
          <button type="button" aria-current={screen === 'album'} onClick={() => go({ screen: 'album', chapter: now.id })} data-testid="ga-to-album">
            {studio ? 'כל האלבום' : 'האלבום שלכם'}
          </button>
        </nav>
      )}

      {!sent && !studio && screen !== 'show' && <ClosingNote closes={closes} />}
      {studio && screen === 'album' && <StudioNote status={ordering?.status} />}
      {(error || draft.error) && (
        <p className="ga-error" role="alert" data-testid="ga-error">
          {error || draft.error}
        </p>
      )}

      {screen === 'choose' && (
        <main
          className="ga-choosing"
          onTouchStart={(e) => (touch.current = e.touches.length === 1 ? e.touches[0].clientX : null)}
          onTouchEnd={(e) => {
            const d = touch.current === null ? 0 : e.changedTouches[0].clientX - touch.current;
            touch.current = null;
            // Right to left: a swipe to the right brings the next photo.
            if (Math.abs(d) > 50) move(d > 0 ? 1 : -1);
          }}
          data-testid="ga-choosing"
        >
          {photo && (
            <>
              <img key={photo.key} src={`${base}/${photo.key}?s=l`} style={{ backgroundImage: `url(${base}/${photo.key}?s=m)` }} alt={`תמונה ${at + 1} מתוך ${now.photos.length}`} draggable={false} data-testid="ga-photo" data-key={photo.key} />
              <button type="button" className="ga-arrow prev" onClick={() => move(-1)} disabled={at === 0} aria-label="התמונה הקודמת" data-testid="ga-prev">
                ›
              </button>
              <button type="button" className={`ga-toggle${inHere || (used && now.id !== OPENING) ? ' in' : ''}`} onClick={toggle} aria-pressed={inHere || (Boolean(used) && now.id !== OPENING)} data-testid="ga-toggle">
                {inHere ? '✓ באלבום' : used && now.id !== OPENING ? `✓ ב${bare(usedIn)}` : <><Heart /> לאלבום</>}
              </button>
              <button type="button" className="ga-arrow next" onClick={() => move(1)} disabled={at === now.photos.length - 1} aria-label="התמונה הבאה" data-testid="ga-next-photo">
                ‹
              </button>
            </>
          )}
          <footer className="ga-foot">
            <p aria-live="polite" data-testid="ga-count">
              {chosen.length ? `בחרתם ${photosWord(chosen.length)}` : now.id === OPENING ? 'שתיים או שלוש תמונות, ליד השמות שלכם' : 'בחרו כמה שבא לכם'}
            </p>
            <button type="button" className={`ga-btn${at === now.photos.length - 1 ? ' pri' : ''}`} onClick={() => (chosen.length ? go({ screen: 'show', chapter: now.id }) : goOn())} data-testid="ga-done">
              {chosen.length ? `סיימנו עם ${now.the}` : `לדלג על ${now.the}`} ←
            </button>
          </footer>
        </main>
      )}

      {screen === 'show' && (
        <main className="ga-main" data-testid="ga-show">
          <h1>{now.id === OPENING ? 'ככה דף הפתיחה שלכם נראה' : `ככה ${now.the} שלכם באלבום`}</h1>
          {pagesList(pagesOf(album, now.id), true)}
          {!studio && (price.extra > 0 || crowded(now.id)) && (
            <div className="ga-offer" data-testid="ga-offer">
              {price.extra > 0 && priceWords}
              {crowded(now.id) && (
                <>
                  <span>בחרתם הרבה תמונות, אז הן צפופות. עוד דף ייתן להן מקום.</span>
                  {moreButton(now.id)}
                </>
              )}
              {canLess && !crowded(now.id) && (
                <button type="button" className="ga-link" onClick={() => change(removePage(album, now.id, guide)!)} data-testid="ga-less">
                  להוריד דף ולצופף את התמונות
                </button>
              )}
            </div>
          )}
          {now.id === OPENING && opening}
          {tools || (
            <div className="ga-foot col">
              <p>רוצים לשנות? הקישו על תמונה</p>
              <div className="ga-acts">
                <button type="button" className="ga-btn pri" onClick={goOn} data-testid="ga-next">
                  {studio ? 'לכל האלבום' : `יפה, ממשיכים: ${nextChapter?.name ?? 'כל האלבום'}`}
                </button>
                {now.id !== OPENING && (
                  <button type="button" className="ga-btn" onClick={() => other(pagesOf(album, now.id))} data-testid="ga-other">
                    סידור אחר
                  </button>
                )}
                <button type="button" className="ga-btn" onClick={() => go({ screen: 'choose', chapter: now.id })} data-testid="ga-more-photos">
                  עוד תמונות
                </button>
              </div>
            </div>
          )}
        </main>
      )}

      {screen === 'album' && (
        <main className="ga-main" data-testid="ga-album">
          {sent ? (
            <div className="ga-sent" data-testid="ga-sent">
              <h1>האלבום נשלח לסטודיו ✓</h1>
              <p>רוצים לשנות משהו? כתבו לנו ונפתח לכם אותו מחדש.</p>
              {ordering && (
                <button type="button" className="ga-btn pri" onClick={goOrder} data-testid="ga-order">
                  {ordering.status && ordering.status !== 'draft' ? 'צפייה בהזמנה' : 'להמשך ההזמנה: כריכה ותשלום'}
                </button>
              )}
            </div>
          ) : (
            <h1>{studio ? 'האלבום של הזוג' : 'האלבום שלכם'}</h1>
          )}
          {guide.chapters.map((c) => {
            const pages = pagesOf(album, c.id);
            const n = chosenIn(album, c.id).length;
            if (sent && !pages.length) return null;
            return (
              <section key={c.id} className="ga-part" data-testid="ga-part" data-id={c.id}>
                <div className="ga-part-head">
                  <h2>{c.name}</h2>
                  {crowded(c.id) && moreButton(c.id)}
                  {!sent && (
                    <button type="button" className="ga-btn" onClick={() => go({ screen: n && !studio ? 'show' : 'choose', chapter: c.id })} data-testid="ga-change">
                      {n && !studio ? 'לשנות' : 'להוסיף תמונות'}
                    </button>
                  )}
                </div>
                {pages.length > 0 && pagesList(pages, Boolean(studio))}
                {c.id === OPENING && studio && opening}
              </section>
            );
          })}
          {!sent && (
            <div className="ga-ends">
              <button type="button" className="ga-link" onClick={() => void draft.saveNow().then(() => onAdvanced(draft.current())).catch(() => {})} data-testid="ga-advanced">
                עריכה מתקדמת (לכתוב טקסטים, לבנות דף מאפס ועוד)
              </button>
              {!studio && (
                <button type="button" className="ga-link" onClick={() => setSheet({ kind: 'restart' })} data-testid="ga-restart">
                  להתחיל מחדש
                </button>
              )}
            </div>
          )}
          {tools ||
            (!sent && !studio && (
              <div className="ga-foot">
                <p>
                  {priceWords}
                  {ordering && price.next !== null && ordering.extraSpreadPrice !== null && <small>כל דף נוסף מעבר ל-{price.included}: {shekel(ordering.extraSpreadPrice)}</small>}
                </p>
                <button type="button" className="ga-btn pri" onClick={() => (chosenCount(album) ? setSheet({ kind: 'send' }) : flash('עוד לא בחרתם תמונות לאלבום'))} data-testid="ga-finish">
                  האלבום מוכן, לשלוח לסטודיו
                </button>
              </div>
            ))}
        </main>
      )}

      {notice && (
        <div className="ga-notice" role="status" data-testid="ga-notice">
          {notice}
        </div>
      )}

      {sheet?.kind === 'full' && (
        <FullAlbum
          price={price}
          onAdd={() => {
            const next = addPhoto(album, now.id, sheet.key, guide, album.spreads.length + 1);
            if (next !== 'full') change(next);
            setSheet(null);
          }}
          onRoom={roomier ? () => {
            const next = addPhoto(roomier, now.id, sheet.key, guide, most);
            if (next !== 'full') change(next);
            setSheet(null);
          } : undefined}
          onClose={() => setSheet(null)}
        />
      )}

      {sheet?.kind === 'swap' && pageOf(album, sheet.key) >= 0 && (
        <Sheet title="להחליף בתמונה אחרת" onClose={() => setSheet(null)} testid="ga-swap-sheet">
          <p>{others.length ? 'קודם התמונות מאותו רגע, ואחריהן שאר הפרק.' : 'כל התמונות של הפרק הזה כבר באלבום.'}</p>
          <div className="ga-thumbs">
            {others
              .map((p) => (
                <Thumb
                  key={p.key}
                  photo={p.key}
                  ar={p.ar}
                  base={base}
                  onClick={() => {
                    change(swapPhoto(album, pageOf(album, sheet.key), sheet.key, p.key, guide));
                    setPicked(p.key);
                    setSheet(null);
                  }}
                  label="לבחור בתמונה הזו"
                />
              ))}
          </div>
        </Sheet>
      )}

      {sheet?.kind === 'frame' && pageOf(album, sheet.key) >= 0 && (
        <Sheet title="להזיז את התמונה במסגרת" onClose={() => setSheet(null)} testid="ga-frame-sheet">
          <FramePhoto
            spread={album.spreads[pageOf(album, sheet.key)]}
            photo={sheet.key}
            sizeKey={guide.size}
            ar={guide.ars.get(sheet.key) ?? 1.5}
            base={base}
            onSave={(crop) => {
              change(cropPhoto(album, pageOf(album, sheet.key), sheet.key, crop));
              setPicked('');
              setSheet(null);
            }}
          />
        </Sheet>
      )}

      {sheet?.kind === 'restart' && (
        <Sheet title="להתחיל את האלבום מחדש?" onClose={() => setSheet(null)} testid="ga-restart-sheet">
          <p>
            {chosenCount(album) === 1 ? 'התמונה שבחרתם תצא' : `כל ${photosWord(chosenCount(album))} ייצאו`} מהאלבום{heartsLocked ? '' : chosenCount(album) === 1 ? ' והלב שלה יירד' : ' והלב שלהן יירד'}. התמונות עצמן נשארות בגלריה. אם תתחרטו, "ביטול" למעלה מחזיר הכול.
          </p>
          <button
            type="button"
            className="ga-btn dark wide"
            onClick={() => {
              change({ ...startAlbum(guide), rev: album.rev });
              left.current = {};
              setSheet(null);
              go({ screen: 'album', chapter: guide.chapters[0].id });
            }}
            data-testid="ga-restart-yes"
          >
            כן, להתחיל מחדש
          </button>
          <button type="button" className="ga-btn wide" onClick={() => setSheet(null)}>
            לא, להשאיר
          </button>
        </Sheet>
      )}

      {sheet?.kind === 'send' && (
        <Sheet title="לשלוח את האלבום לסטודיו?" onClose={() => setSheet(null)} testid="ga-send">
          <ul className="ga-list">
            <li>
              {photosWord(chosenCount(album))} ב-{pagesWord(price.pages - empty.length)}
            </li>
            {price.extra > 0 && (
              <li data-testid="ga-send-extra">
                {pagesWord(price.extra)} מעבר ל-{price.included} הכלולים{price.cost !== null && <b>: תוספת של {shekel(price.cost)}</b>}
              </li>
            )}
            {ordering && price.spare > 0 && <li>נשארו לכם {pagesWord(price.spare + empty.length)} כלולים שלא השתמשתם בהם</li>}
            {empty.length > 0 && <li data-testid="ga-send-blank">לא בחרתם תמונות לדף הפתיחה, ולכן האלבום יישלח בלי הדף עם השמות שלכם</li>}
          </ul>
          <p>אחרי השליחה כבר לא משנים לבד. אם תרצו שינוי, הסטודיו יפתח לכם את האלבום מחדש.</p>
          {ordering && <p>בשלב הבא בוחרים כריכה, חריטה ותוספות, ומשלמים.</p>}
          <button type="button" className="ga-btn dark wide" onClick={send} disabled={sending} data-testid="ga-send-yes">
            {sending ? 'שולח…' : ordering ? 'שליחה והמשך להזמנה' : 'שליחה לסטודיו'}
          </button>
          <button type="button" className="ga-btn wide" onClick={() => setSheet(null)}>
            עוד לא
          </button>
        </Sheet>
      )}
    </div>
  );
}
