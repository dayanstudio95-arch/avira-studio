// The couple builds the album themselves (Avira, 2026-12-27, the owner's request; docs/FEATURES.md §12קעה, §12קעט, §12קפד).
// Two screens: "choose" shows one large photo and one button, chapter after chapter, as many photos as they like, and how
// many are in; "album" is the album itself, already laid out, to change by hand (AlbumBook.tsx) and to send. Made for a
// phone too. What happens to the album is in shared/album-guide.ts; saving, undo and the hearts in useAlbumDraft.ts. The
// full editor (AlbumEditor) stays one tap away.
import { useEffect, useRef, useState } from 'react';
import { registerTemplates, type Album } from '../../shared/album';
import {
  addPage,
  addPhoto,
  chosenCount,
  chosenIn,
  cropPhoto,
  dropEmpty,
  emptyPages,
  freePages,
  makeRoom,
  OPENING,
  pageOf,
  pagesOf,
  pagesShort,
  placedAs,
  priceOf,
  putOn,
  removePage,
  removePhoto,
  startAlbum,
  takeOff,
  type Guide,
} from '../../shared/album-guide';
import { AlbumBook, type TakenOff } from './AlbumBook';
import { FramePhoto } from './FramePhoto';
import type { SketchAnswer } from '../../shared/sketch';
import { CoupleNotes } from './CoupleNotes';
import { PageViewer } from './PageViewer';
import { ChosenCount, FullAlbum, Heart, nextPageWords, Page, PAGES_FIXED_WORDS, pagesWord, photosWord, Sheet, shekel } from './parts';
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
  studio?: { coupleName: string; answers: SketchAnswer[] };
  /** From the gallery's "האלבום שלכם": straight to the album, at the page of this photo. */
  look?: string;
}

type Screen = 'choose' | 'album';
type Sheet = { kind: 'full'; key: string } | { kind: 'frame'; key: string } | { kind: 'send' } | { kind: 'restart' } | null;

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

/** Where the couple stopped, on this device: choosing (the chapter and its photo), or the album (the page's id). */
type Spot = { screen: Screen; chapter: string; photo?: string; page?: string };
const spotKey = (id: string) => `album-at:${id}`;
function readSpot(id: string): Spot | null {
  try {
    return JSON.parse(localStorage.getItem(spotKey(id)) ?? 'null') as Spot | null;
  } catch {
    return null;
  }
}

export function GuidedAlbum({ galleryId, guide, base, initial, onFavorites, heartsLocked, closes, ordering, onOrder, onBack, onAdvanced, onReplaced, studio, look }: Props) {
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
    const first = guide.chapters[0].id;
    if (studio) return { screen: 'album', chapter: first };
    if (look !== undefined && chosenCount(initial)) return { screen: 'album', chapter: first, page: initial.spreads[pageOf(initial, placedAs(initial, guide, look))]?.id };
    const was = readSpot(galleryId);
    const chapter = guide.chapters.find((c) => c.id === was?.chapter);
    // Any other name was a screen of an older version, between the two.
    return chapter ? { ...was!, chapter: chapter.id, screen: was!.screen === 'choose' ? 'choose' : 'album' } : { screen: 'choose', chapter: first };
  });
  const now = guide.chapters.find((c) => c.id === spot.chapter) ?? guide.chapters[0];
  const chosen = chosenIn(album, now.id);
  const screen: Screen = sent ? 'album' : spot.screen;
  /** The photo each chapter was left at. */
  const left = useRef<Record<string, string | undefined>>({ [spot.chapter]: spot.photo });
  const [picked, setPicked] = useState('');
  /** What was taken off the album here, the last first: found at once in the tray. */
  const [outs, setOuts] = useState<TakenOff[]>([]);
  const [sheet, openSheet] = useState<Sheet>(null);
  // The sent album: the page shown over the whole screen.
  const [big, setBig] = useState<number | null>(null);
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
  const openChapter = (id: string) => go({ screen: 'choose', chapter: id });
  /** The album, at the first page of the chapter they were choosing. */
  const openAlbum = (chapter = now.id) => go({ screen: 'album', chapter, page: album.spreads[pagesOf(album, chapter)[0]]?.id });
  const nextChapter = guide.chapters[guide.chapters.indexOf(now) + 1];
  const goOn = () => (nextChapter && !studio ? openChapter(nextChapter.id) : openAlbum(studio ? now.id : guide.chapters[0].id));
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

  // ---------- the album ----------
  // The page by its id: pages before it may come and go. Gone itself: the one now in its place.
  const lastPage = useRef(0);
  const found = album.spreads.findIndex((s) => s.id === spot.page);
  const page = found >= 0 ? found : Math.max(0, Math.min(lastPage.current, album.spreads.length - 1));
  lastPage.current = page;
  const toPage = (i: number) => {
    setPicked('');
    setSpot({ ...spot, page: album.spreads[i]?.id });
  };
  const pageChapter = album.spreads[page]?.chapter ?? now.id;
  const undo = () => {
    const before = album.spreads;
    setPicked('');
    draft.undo();
    // To the page that changed back, so it is seen.
    const after = draft.current().spreads;
    const at = after.findIndex((s, i) => s !== before[i]);
    if (at >= 0 && screen === 'album') setSpot({ ...spot, page: after[at].id });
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

  const roomier = sheet?.kind === 'full' ? makeRoom(album, now.id, guide) : null;
  const canLess = !studio && price.extra > 0 && Boolean(removePage(album, pageChapter, guide));
  const offer = !studio && (crowded(pageChapter) || canLess) && (
    <div className="ga-offer" data-testid="ga-offer">
      {crowded(pageChapter) ? (
        <>
          <span>בחרתם הרבה תמונות מ{guide.chapters.find((c) => c.id === pageChapter)?.the}, אז הן צפופות. עוד דף ייתן להן מקום.</span>
          {moreButton(pageChapter)}
        </>
      ) : (
        <button type="button" className="ga-link" onClick={() => change(removePage(album, pageChapter, guide)!)} data-testid="ga-less">
          להוריד דף ולצופף את התמונות
        </button>
      )}
    </div>
  );

  return (
    <div className={`ga ga-${sent ? 'done' : screen}`} data-testid="guided-album">
      <header className="ga-bar">
        {!studio && (
          <button type="button" className="ga-link" onClick={() => void draft.saveNow().then(onBack, onBack)} data-testid="ga-back">
            → לגלריה
          </button>
        )}
        {studio && <b>עריכת הסקיצה · {studio.coupleName}</b>}
        {!sent && (
          <nav className="ga-tabs" aria-label="בחירה ואלבום">
            <button type="button" aria-current={screen === 'choose'} onClick={() => screen !== 'choose' && openChapter(pageChapter)} data-testid="ga-to-choose">
              בחירת תמונות
            </button>
            <button type="button" aria-current={screen === 'album'} onClick={() => screen !== 'album' && openAlbum()} data-testid="ga-to-album">
              {studio ? 'האלבום' : 'האלבום שלכם'} <b>{chosenCount(album)}</b>
            </button>
          </nav>
        )}
        <span className={`ga-save ${draft.save}`} data-testid="ga-save">
          {sent ? 'נשלח לסטודיו' : draft.save === 'saving' ? 'שומר…' : draft.save === 'saved' ? '✓ נשמר' : 'לא נשמר'}
        </span>
        {!sent && screen === 'album' && (
          <button type="button" className="ga-link" onClick={undo} disabled={!draft.canUndo} data-testid="ga-undo">
            ↶ ביטול
          </button>
        )}
        {!sent && !studio && screen === 'album' && (
          <div className="ga-sum">
            <p>
              {priceWords}
              {ordering && price.next !== null && ordering.extraSpreadPrice !== null && <small>כל דף נוסף מעבר ל-{price.included}: {shekel(ordering.extraSpreadPrice)}</small>}
            </p>
            <button type="button" className="ga-btn pri" onClick={() => (chosenCount(album) ? setSheet({ kind: 'send' }) : flash('עוד לא בחרתם תמונות לאלבום'))} data-testid="ga-finish">
              שליחה לסטודיו
            </button>
          </div>
        )}
      </header>

      {!sent && screen === 'choose' && (
        <nav className="ga-steps" ref={steps} aria-label="פרקי האלבום">
          {guide.chapters.map((c) => (
            <button key={c.id} type="button" aria-current={c.id === now.id} onClick={() => openChapter(c.id)} data-testid="ga-chapter" data-id={c.id}>
              {c.name}
              {chosenIn(album, c.id).length > 0 && <small>{chosenIn(album, c.id).length}</small>}
            </button>
          ))}
        </nav>
      )}

      {!sent && !studio && <ClosingNote closes={closes} />}
      {studio && screen === 'album' && <StudioNote status={ordering?.status} />}
      {studio && screen === 'album' && <CoupleNotes album={album} answers={studio.answers} current={page} onOpen={toPage} />}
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
            <ChosenCount album={album} guide={guide} chapter={now.id} price={price} />
            <button type="button" className={`ga-btn${at === now.photos.length - 1 ? ' pri' : ''}`} onClick={goOn} data-testid="ga-done">
              {chosen.length ? `סיימנו עם ${now.the}` : `לדלג על ${now.the}`} ←
            </button>
          </footer>
        </main>
      )}

      {screen === 'album' && !sent && (
        <>
          <AlbumBook
            album={album}
            guide={guide}
            base={base}
            page={page}
            onPage={toPage}
            onShow={(id) => setSpot({ ...spot, page: id })}
            outs={outs}
            onOuts={setOuts}
            newPage={studio || price.next === null ? undefined : nextPageWords(price)}
            picked={picked}
            onPick={setPicked}
            onChange={change}
            onUndo={undo}
            onFrame={(key) => setSheet({ kind: 'frame', key })}
            onChoose={openChapter}
            flash={flash}
            studio={Boolean(studio)}
            covered={Boolean(sheet)}
            offer={offer}
          />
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
        </>
      )}

      {sent && (
        <main className="ga-main" data-testid="ga-album">
          <div className="ga-sent" data-testid="ga-sent">
            <h1>האלבום נשלח לסטודיו ✓</h1>
            <p>רוצים לשנות משהו? כתבו לנו ונפתח לכם אותו מחדש.</p>
            <p>לחצו על דף כדי לראות אותו בגדול, ולדפדף בין הדפים.</p>
            {ordering && (
              <button type="button" className="ga-btn pri" onClick={goOrder} data-testid="ga-order">
                {ordering.status && ordering.status !== 'draft' ? 'צפייה בהזמנה' : 'להמשך ההזמנה: כריכה ותשלום'}
              </button>
            )}
          </div>
          <div className="ga-pages">
            {album.spreads.map((s, i) => (
              <figure key={s.id} data-testid="ga-shown-page">
                <div className="ga-open">
                  <Page spread={s} index={i} guide={guide} base={base} />
                  <button type="button" onClick={() => setBig(i)} aria-label={`דף ${i + 1}: לראות בגדול`} data-testid="ga-open-page" />
                </div>
                <figcaption>
                  דף {i + 1} · {guide.chapters.find((c) => c.id === s.chapter)?.name}
                </figcaption>
              </figure>
            ))}
          </div>
          {big !== null && (
            <PageViewer
              album={album}
              guide={guide}
              base={base}
              page={big}
              onPage={setBig}
              onClose={() => {
                // Back in the grid at the page they were looking at.
                document.querySelectorAll('.ga-pages figure')[big]?.scrollIntoView({ block: 'nearest' });
                setBig(null);
              }}
            />
          )}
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
