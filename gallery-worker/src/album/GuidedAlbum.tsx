// The couple builds the album themselves, chapter by chapter (Avira, 2026-12-27, the owner's request;
// docs/FEATURES.md §12קעה). A tap on a photo puts it on its page at once, the page is drawn above the photos, and the
// last look shows the whole album. Made for a phone first. What happens to the album is in shared/album-guide.ts;
// saving, undo and the hearts in useAlbumDraft.ts. The full editor (AlbumEditor) stays one tap away.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MAX_TEXT_LENGTH, registerTemplates, template, type Album, type AlbumSpread } from '../../shared/album';
import {
  addPage,
  addPhoto,
  chosenCount,
  chosenIn,
  completeChapter,
  cropPhoto,
  dropEmpty,
  emptyPages,
  enlargePhoto,
  moveToPage,
  nextLayout,
  OPENING,
  pageOf,
  pagePhotos,
  pageRoom,
  pagesOf,
  photosOverWithoutPage,
  priceOf,
  quotaOf,
  quotaTotal,
  removePage,
  removePhoto,
  spreadOut,
  startAlbum,
  swapOptions,
  swapPhoto,
  tradePlaces,
  type Guide,
  type GuidePhoto,
} from '../../shared/album-guide';
import { useDialog } from '../lib/dialog';
import { justify } from '../photos/justify';
import { FramePhoto } from './FramePhoto';
import { photoDrag } from './photoDrag';
import { SpreadView } from './SpreadView';
import { useAlbumDraft } from './useAlbumDraft';

export type Ordering = { extraSpreadPrice: number | null; includedSpreads: number | null; status: string } | null;

interface Props {
  galleryId: string;
  guide: Guide;
  base: string;
  initial: Album;
  favorites: Set<string>;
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
}

type Sheet = { kind: 'full'; key: string } | { kind: 'pages' } | { kind: 'swap'; page: number; key: string } | { kind: 'photo'; key: string } | { kind: 'frame'; page: number; key: string } | { kind: 'send' } | { kind: 'restart' } | null;

const photosWord = (n: number) => (n === 1 ? 'תמונה אחת' : `${n} תמונות`);
const pagesWord = (n: number) => (n === 1 ? 'דף אחד' : `${n} דפים`);
const shekel = (n: number) => `${n.toLocaleString('he-IL')} ₪`;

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

function Heart() {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.6 4.5c2.1 0 3.6 1.2 4.4 2.5.8-1.3 2.3-2.5 4.4-2.5 3.6 0 5.7 3.9 4.2 7.3C19.5 16.4 12 21 12 21z" />
    </svg>
  );
}

function Sheet({ title, onClose, children, testid }: { title: string; onClose: () => void; children: ReactNode; testid: string }) {
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, onClose);
  return (
    <div className="ga-back" onClick={onClose}>
      <div ref={box} className="ga-sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onClick={(e) => e.stopPropagation()} data-testid={testid}>
        <div className="ga-sheet-head">
          <h2>{title}</h2>
          <button type="button" className="ga-x" onClick={onClose} aria-label="סגירה">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** One page as it will be printed, with its photos to tap. */
function Page({ spread, index, guide, base, mini, selected, fresh, onPick, onDrop }: { spread: AlbumSpread; index: number; guide: Guide; base: string; mini?: boolean; selected?: string; fresh?: string; onPick?: (key: string) => void; onDrop?: (key: string, to: { page: number; key?: string }) => void }) {
  const slots = template(spread.template).slots;
  const empty = pagePhotos(spread).length === 0;
  return (
    <div className={`ga-page${empty ? ' empty' : ''}`} data-drop-page={onDrop ? index : undefined}>
      <SpreadView spread={spread} sizeKey={guide.size} ars={guide.ars} base={base} editable={false} mini={mini} />
      {empty && <span className="ga-page-empty">כאן ייכנסו התמונות הבאות שתסמנו</span>}
      {onPick &&
        spread.fills.map(
          (f, i) =>
            f.photo &&
            slots[i] && (
              <button
                key={f.photo}
                type="button"
                className={`ga-spot${selected === f.photo ? ' on' : ''}${fresh === f.photo ? ' fresh' : ''}`}
                style={{ left: `${slots[i].x * 100}%`, top: `${slots[i].y * 100}%`, width: `${slots[i].w * 100}%`, height: `${slots[i].h * 100}%` }}
                onClick={() => onPick(f.photo)}
                {...(onDrop ? photoDrag(`${base}/${f.photo}?s=m`, (to) => onDrop(f.photo, to)) : {})}
                aria-label="תמונה בדף: לחצו כדי לשנות"
                aria-pressed={selected === f.photo}
                data-testid="ga-spot"
                data-key={f.photo}
              />
            ),
        )}
    </div>
  );
}

/** Rows of whole photos (nothing is cut), as in the gallery. */
function Rows({ photos, tile }: { photos: GuidePhoto[]; tile: (p: GuidePhoto) => ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const target = width < 600 ? 128 : width < 1000 ? 170 : 200;
  const rows = useMemo(() => justify(photos, width, target, 6), [photos, width, target]);
  return (
    <div ref={box} className="ga-rows">
      {rows.map((row) => (
        <div key={row[0].item.key} className="ga-row" style={{ height: row[0].height }}>
          {row.map((c) => (
            <div key={c.item.key} style={{ width: c.width, height: c.height }}>
              {tile(c.item)}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export function GuidedAlbum({ galleryId, guide, base, initial, favorites, onFavorites, heartsLocked, closes, ordering, onOrder, onBack, onAdvanced, onReplaced }: Props) {
  const [notice, setNotice] = useState('');
  const flash = (text: string) => {
    setNotice(text);
    window.setTimeout(() => setNotice((n) => (n === text ? '' : n)), 3200);
  };
  const draft = useAlbumDraft({
    galleryId,
    initial,
    hearts: !heartsLocked,
    onHearts: onFavorites,
    onReplaced: (a) => {
      flash(a.status === 'submitted' ? 'האלבום נשלח לסטודיו ממכשיר אחר.' : 'האלבום עודכן ממכשיר אחר. מוצגת הגרסה העדכנית.');
      onReplaced(a);
    },
  });
  const { album, change } = draft;
  registerTemplates(album.custom);
  const sent = album.status === 'submitted';

  const first = guide.chapters.find((c) => chosenIn(album, c.id).length < quotaOf(album, c.id)) ?? guide.chapters[0];
  const [chapter, setChapter] = useState(first.id);
  const [page, setPage] = useState(() => pagesOf(album, first.id)[0] ?? 0);
  const [review, setReview] = useState(sent || (chosenCount(album) > 0 && emptyPages(album).length === 0));
  const [picked, setPicked] = useState<{ page: number; key: string } | null>(null);
  const [fresh, setFresh] = useState('');
  const [sheet, openSheet] = useState<Sheet>(null);
  const setSheet = (next: Sheet) => {
    if (next) setNotice('');
    openSheet(next);
  };
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);

  const price = priceOf(album, ordering);
  const priced = price.next !== null && price.next > 0;
  const pagePrice = ordering?.extraSpreadPrice ?? null;
  const now = guide.chapters.find((c) => c.id === chapter) ?? guide.chapters[0];
  const nameOf = (id?: string) => guide.chapters.find((c) => c.id === id)?.name ?? '';
  const have = chosenIn(album, now.id).length;
  const quota = quotaOf(album, now.id);
  const at = Math.min(page, album.spreads.length - 1);
  const spread = album.spreads[at];
  const empty = emptyPages(album);
  const nextChapter = guide.chapters[guide.chapters.indexOf(now) + 1];

  const toTop = () => window.scrollTo({ top: 0 });
  const openChapter = (id: string) => {
    const pages = pagesOf(album, id);
    setChapter(id);
    // The page being filled: the first one with space, else the chapter's first.
    setPage(pages.find((i) => pagePhotos(album.spreads[i]).length < (album.spreads[i].cap ?? 1)) ?? pages[0] ?? 0);
    setPicked(null);
    setFresh('');
    setReview(false);
    toTop();
  };
  const openReview = () => {
    setReview(true);
    setPicked(null);
    toTop();
  };
  useEffect(() => {
    strip.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [chapter, review]);

  /** The photo as it is in the album: itself, or its copy from the teaser. */
  const inAlbum = (key: string) => (pageOf(album, key) >= 0 ? key : pageOf(album, guide.twin.get(key) ?? '') >= 0 ? guide.twin.get(key)! : '');

  const toggle = (key: string) => {
    if (sent) return;
    const used = inAlbum(key);
    setPicked(null);
    if (used) {
      const was = pageOf(album, used);
      // Choosing the opening from photos already in a chapter: the photo moves to the first page.
      if (now.id === OPENING && album.spreads[was].chapter !== OPENING) {
        const moved = addPhoto(removePhoto(album, used, guide), OPENING, used, guide);
        if (moved === 'full') return flash(`בדף הפתיחה כבר יש ${photosWord(quota)}. קודם מוציאים אחת.`);
        change(moved.album);
        setPage(moved.page);
        setFresh(used);
        return;
      }
      change(removePhoto(album, used, guide));
      setPage(was);
      if (album.spreads[was].chapter !== now.id) flash(`התמונה ירדה מהפרק ${nameOf(album.spreads[was].chapter)}`);
      return;
    }
    const r = addPhoto(album, now.id, key, guide);
    if (r === 'full') return setSheet({ kind: 'full', key });
    change(r.album);
    setPage(r.page);
    setFresh(key);
  };

  const complete = () => {
    const r = completeChapter(album, now.id, guide, favorites);
    if (!r.added.length) return flash('אין בפרק הזה עוד תמונות להוסיף');
    change(r.album);
    setPage(pagesOf(r.album, now.id)[0] ?? 0);
    flash(`הוספנו ${photosWord(r.added.length)}. מה שלא מתאים מורידים בלחיצה.`);
  };

  /** Everything that is still missing, in every chapter. */
  const completeAll = () => {
    const next = guide.chapters.reduce((a, c) => completeChapter(a, c.id, guide, favorites).album, album);
    change(next);
    flash(`הוספנו ${photosWord(chosenCount(next) - chosenCount(album))}. עברו על הדפים ושנו מה שלא מתאים.`);
  };

  /** One more page in a chapter, with its price said in the button that called it. */
  const morePages = (id: string, thenAdd?: string) => {
    if (price.next === null) return;
    const bigger = addPage(album, id, guide);
    if (!bigger) return;
    const r = thenAdd ? addPhoto(bigger, id, thenAdd, guide) : null;
    const next = r && r !== 'full' ? r.album : bigger;
    change(next);
    if (r && r !== 'full') {
      setPage(r.page);
      setFresh(thenAdd!);
    } else if (id === now.id) setPage(pagesOf(next, id).at(-1)!);
    flash(price.next > 0 ? `נוסף דף ל${nameOf(id)}: ${shekel(price.next)}` : `נוסף דף ל${nameOf(id)}, כלול במחיר`);
  };
  const lessPages = (id: string) => {
    const over = photosOverWithoutPage(album, id);
    if (over > 0) return flash(`כדי להוריד דף, קודם מוציאים ${photosWord(over)} מהפרק ${nameOf(id)}`);
    const next = removePage(album, id, guide);
    if (next) {
      change(next);
      setPicked(null);
    }
  };
  const nextPageWord = price.next === null ? '' : priced ? shekel(price.next!) : 'כלול במחיר';

  // ---------- the four things to do with a photo on a page ----------
  const tools = picked && album.spreads[picked.page] && pageOf(album, picked.key) === picked.page && !sent && (
    <div className="ga-tools" role="group" aria-label="שינויים בדף" data-testid="ga-tools">
      <button
        type="button"
        onClick={() => {
          const next = nextLayout(album, picked.page, guide);
          if (next === album) flash('לתמונות האלה יש רק סידור אחד');
          else change(next);
        }}
        data-testid="ga-layout"
      >
        סידור אחר
      </button>
      <button
        type="button"
        onClick={() => {
          const next = enlargePhoto(album, picked.page, picked.key, guide);
          if (next) change(next);
          else flash('זו כבר התמונה הגדולה בדף');
        }}
        data-testid="ga-enlarge"
      >
        להגדיל
      </button>
      <button type="button" onClick={() => setSheet({ kind: 'frame', page: picked.page, key: picked.key })} data-testid="ga-move">
        להזיז
      </button>
      <button type="button" onClick={() => setSheet({ kind: 'swap', page: picked.page, key: picked.key })} data-testid="ga-swap">
        להחליף
      </button>
      <button
        type="button"
        onClick={() => {
          change(removePhoto(album, picked.key, guide));
          setPicked(null);
        }}
        data-testid="ga-remove"
      >
        להוציא
      </button>
    </div>
  );
  /** A photo dragged onto another one changes places with it; onto a page, it moves there. */
  const drop = (key: string, to: { page: number; key?: string }) => {
    setPicked(null);
    if (to.key) {
      if (to.key !== key) change(tradePlaces(album, key, to.key, guide));
      return;
    }
    const r = moveToPage(album, key, to.page, guide);
    if (r === 'full') flash(`דף ${to.page + 1} מלא. גררו את התמונה על אחת התמונות שבו, והן יתחלפו.`);
    else change(r);
  };
  const pick = (i: number) => (key: string) => setPicked((p) => (p?.key === key ? null : { page: i, key }));

  const send = async () => {
    setSending(true);
    setError('');
    try {
      const r = await draft.submit();
      setSheet(null);
      if (!r) return;
      setReview(true);
      toTop();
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

  const priceLine = (
    <span data-testid="ga-price">
      {pagesWord(price.pages)}
      {price.extra > 0 ? (price.extra === 1 ? ' · אחד מהם נוסף' : ` · ${price.extra} מהם נוספים`) : price.spare > 0 ? ` · נשארו ${pagesWord(price.spare)} כלולים` : ' · כלולים במחיר'}
      {price.extra > 0 && price.cost !== null && <b> · {shekel(price.cost)}</b>}
    </span>
  );

  const thumb = (key: string, onClick: () => void, label: string) => (
    <button key={key} type="button" className="ga-thumb" style={{ aspectRatio: String(guide.ars.get(key) ?? 1.5) }} onClick={onClick} aria-label={label} data-testid="ga-thumb" data-key={key}>
      <img src={`${base}/${key}?s=m`} alt="" loading="lazy" />
    </button>
  );

  return (
    <div className="ga" ref={top} data-testid="guided-album">
      <header className="ga-bar">
        <button type="button" className="ga-link" onClick={() => void draft.saveNow().then(onBack, onBack)} data-testid="ga-back">
          → לגלריה
        </button>
        <b>האלבום שלכם</b>
        <span className={`ga-save ${draft.save}`} data-testid="ga-save">
          {sent ? 'נשלח לסטודיו' : draft.save === 'saving' ? 'שומר…' : draft.save === 'saved' ? '✓ נשמר' : 'לא נשמר'}
        </span>
        {!sent && (
          <button type="button" className="ga-link" onClick={draft.undo} disabled={!draft.canUndo} data-testid="ga-undo">
            ↶ ביטול
          </button>
        )}
      </header>

      {!sent && <ClosingNote closes={closes} />}

      {!sent && (
        <nav className="ga-chapters" ref={strip} aria-label="פרקי האלבום">
          {guide.chapters.map((c) => {
            const n = chosenIn(album, c.id).length;
            const q = quotaOf(album, c.id);
            return (
              <button key={c.id} type="button" className={n >= q ? 'done' : ''} aria-current={!review && c.id === now.id} onClick={() => openChapter(c.id)} data-testid="ga-chapter" data-id={c.id}>
                {c.name}
                <small>{n >= q ? `✓ ${n}` : `${n}/${q}`}</small>
              </button>
            );
          })}
          <button type="button" aria-current={review} onClick={openReview} data-testid="ga-to-review">
            מבט אחרון
            <small>{pagesWord(price.pages)}</small>
          </button>
        </nav>
      )}

      {(error || draft.error) && (
        <p className="ga-error" role="alert" data-testid="ga-error">
          {error || draft.error}
        </p>
      )}

      {!review ? (
        <>
          <section className="ga-stage" data-testid="ga-stage">
            <div className="ga-stage-in">
              <button type="button" className="ga-arrow" onClick={() => (setPage(Math.max(0, at - 1)), setPicked(null))} disabled={at === 0} aria-label="הדף הקודם">
                ›
              </button>
              <Page spread={spread} index={at} guide={guide} base={base} selected={picked?.key} fresh={fresh} onPick={pick(at)} onDrop={drop} />
              <button type="button" className="ga-arrow" onClick={() => (setPage(Math.min(album.spreads.length - 1, at + 1)), setPicked(null))} disabled={at === album.spreads.length - 1} aria-label="הדף הבא">
                ‹
              </button>
            </div>
            {tools || (
              <p className="ga-where" data-testid="ga-where">
                <b>
                  דף {at + 1} · {nameOf(spread.chapter)}
                </b>
                {(spread.cap ?? 0) > pagePhotos(spread).length ? <span>עוד {photosWord((spread.cap ?? 0) - pagePhotos(spread).length)} בדף הזה</span> : <span>הדף מלא ✓</span>}
                <span className="ga-total">
                  {chosenCount(album)} מתוך {quotaTotal(album)} באלבום
                </span>
              </p>
            )}
          </section>

          <div className="ga-intro">
            <h1>{now.id === OPENING ? 'דף הפתיחה' : now.name}</h1>
            <p>
              {now.id === OPENING
                ? `בחרו עד ${photosWord(quota)} לדף הראשון, ליד השמות שלכם.`
                : quota === 0
                  ? 'אין לפרק הזה דפים באלבום. אפשר להוסיף לו דף למטה.'
                  : `סימנתם ${have} מתוך ${quota}. לחיצה על תמונה מכניסה אותה לדף, ולחיצה נוספת מוציאה.`}
              {pagePhotos(spread).length > 1 && ' להחלפת מקום בדף, גררו תמונה על תמונה (בטלפון: לחיצה ארוכה ואז גרירה).'}
            </p>
          </div>
          <Rows
            photos={now.photos}
            tile={(p) => {
              const used = inAlbum(p.key);
              const marked = !used && favorites.has(p.key);
              return (
                <div className={`ga-tile${used ? ' in' : ''}`} data-testid="ga-tile" data-key={p.key}>
                  <button type="button" className="ga-tap" onClick={() => toggle(p.key)} aria-pressed={Boolean(used)} aria-label={used ? `באלבום, דף ${pageOf(album, used) + 1}: לחצו להוצאה` : 'הוספה לאלבום'}>
                    <img src={`${base}/${p.key}?s=m`} alt="" loading="lazy" />
                    {used && (
                      <span className="ga-badge">
                        <Heart /> דף {pageOf(album, used) + 1}
                      </span>
                    )}
                    {marked && (
                      <span className="ga-badge soft">
                        <Heart /> סימנתם
                      </span>
                    )}
                  </button>
                  <button type="button" className="ga-zoom" onClick={() => setSheet({ kind: 'photo', key: p.key })} aria-label="התמונה בגדול">
                    ⤢
                  </button>
                </div>
              );
            }}
          />
          <footer className="ga-foot">
            {have < quota ? (
              <button type="button" className="ga-btn" onClick={complete} data-testid="ga-complete">
                {now.id === OPENING ? 'השלימו לי' : 'השלימו לי את הפרק'} <small>עוד {quota - have}</small>
              </button>
            ) : (
              <span className="ga-ok">הפרק מלא ✓</span>
            )}
            {now.id !== OPENING && price.next !== null && (
              <button type="button" className="ga-btn gold" onClick={() => setSheet({ kind: 'pages' })} data-testid="ga-pages">
                + הוספת דפים <small>{priced ? `${shekel(price.next)} לדף` : nextPageWord}</small>
              </button>
            )}
            <button type="button" className="ga-btn dark" onClick={() => (nextChapter ? openChapter(nextChapter.id) : openReview())} data-testid="ga-next">
              {nextChapter ? `${nextChapter.name} ←` : 'מבט אחרון ←'}
            </button>
          </footer>
        </>
      ) : (
        <main className="ga-review" data-testid="ga-review">
          {sent ? (
            <div className="ga-card center" data-testid="ga-sent">
              <h1>האלבום נשלח לסטודיו ✓</h1>
              <p>רוצים לשנות משהו? כתבו לנו ונפתח לכם אותו מחדש.</p>
              {ordering && (
                <button type="button" className="ga-btn dark" onClick={goOrder} data-testid="ga-order">
                  {ordering.status && ordering.status !== 'draft' ? 'צפייה בהזמנה' : 'להמשך ההזמנה: כריכה ותשלום'}
                </button>
              )}
            </div>
          ) : (
            <div className="ga-card">
              <h1>ככה האלבום ייראה</h1>
              <p>
                {photosWord(chosenCount(album))} · {priceLine}
              </p>
              {empty.length > 0 && (
                <button type="button" className="ga-btn" onClick={completeAll} data-testid="ga-complete-all">
                  השלימו לי את כל מה שחסר <small>עוד {photosWord(Math.max(0, quotaTotal(album) - chosenCount(album)))}</small>
                </button>
              )}
              <p className="ga-soft">לחיצה על תמונה פותחת את האפשרויות שלה. כדי להחליף מקום בין שתי תמונות, גם מדפים שונים, גררו אחת על השנייה (בטלפון: לחיצה ארוכה ואז גרירה).</p>
              {price.next !== null && (
                <button type="button" className="ga-btn gold" onClick={() => setSheet({ kind: 'pages' })} data-testid="ga-pages">
                  + הוספת דפים לאלבום <small>{priced ? `${shekel(price.next)} לדף` : nextPageWord}</small>
                </button>
              )}
            </div>
          )}
          {guide.chapters.map((c) => {
            const pages = pagesOf(album, c.id);
            const blank = pages.filter((i) => empty.includes(i)).length;
            if (!pages.length) return null;
            return (
              <section key={c.id} className="ga-part" data-testid="ga-part" data-id={c.id}>
                <h2>
                  {c.name} <small>{photosWord(chosenIn(album, c.id).length)}</small>
                </h2>
                {blank > 0 && !sent && (
                  <div className="ga-warn" data-testid="ga-blank">
                    <p>{blank === 1 ? 'יש כאן דף אחד בלי תמונות.' : `יש כאן ${blank} דפים בלי תמונות.`} איך להמשיך?</p>
                    <div>
                      <button type="button" className="ga-btn" onClick={() => change(completeChapter(album, c.id, guide, favorites).album)} data-testid="ga-blank-complete">
                        השלימו לי תמונות
                      </button>
                      {c.id !== OPENING && chosenIn(album, c.id).length >= pages.length && (
                        <button type="button" className="ga-btn" onClick={() => change(spreadOut(album, c.id, guide))} data-testid="ga-blank-spread">
                          לפזר את מה שבחרנו על כל הדפים
                        </button>
                      )}
                      {c.id !== OPENING && (
                        <button type="button" className="ga-btn" onClick={() => change(dropEmpty(album, c.id))} data-testid="ga-blank-drop">
                          לוותר על {blank === 1 ? 'הדף' : 'הדפים'}
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {c.id === OPENING && !sent && <OpeningTexts spread={album.spreads[pages[0]]} onChange={(s) => change({ ...album, spreads: album.spreads.map((x, i) => (i === pages[0] ? s : x)) })} />}
                <div className="ga-pages">
                  {pages.map((i) => (
                    <figure key={album.spreads[i].id} data-testid="ga-review-page">
                      <Page spread={album.spreads[i]} index={i} guide={guide} base={base} mini selected={picked?.page === i ? picked.key : undefined} onPick={sent ? undefined : pick(i)} onDrop={sent ? undefined : drop} />
                      {picked?.page === i ? tools : <figcaption>דף {i + 1}</figcaption>}
                    </figure>
                  ))}
                </div>
              </section>
            );
          })}
          {!sent && (
            <>
              <button
                type="button"
                className="ga-link ga-advanced"
                onClick={() => void draft.saveNow().then(() => onAdvanced(draft.current())).catch(() => {})}
                data-testid="ga-advanced"
              >
                עריכה מתקדמת (לכתוב טקסטים, לבנות דף מאפס ועוד)
              </button>
              <button type="button" className="ga-link ga-advanced" onClick={() => setSheet({ kind: 'restart' })} data-testid="ga-restart">
                להתחיל מחדש
              </button>
              <footer className="ga-foot">
                <span className="ga-ok">{priceLine}</span>
                <button
                  type="button"
                  className="ga-btn dark"
                  onClick={() => {
                    if (!empty.length) return setSheet({ kind: 'send' });
                    flash(empty.length === 1 ? `דף ${empty[0] + 1} עוד ריק` : `יש עוד ${empty.length} דפים ריקים`);
                    document.querySelector('[data-testid="ga-blank"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }}
                  data-testid="ga-finish"
                >
                  סיימנו, לשלוח לסטודיו
                </button>
              </footer>
            </>
          )}
        </main>
      )}

      {notice && (
        <div className="ga-notice" role="status" data-testid="ga-notice">
          {notice}
        </div>
      )}

      {sheet?.kind === 'full' && (
        <Sheet title={`הפרק ${now.name} מלא`} onClose={() => setSheet(null)} testid="ga-full">
          <p>
            {quota === 0 ? 'לפרק הזה אין כרגע דפים.' : `יש בו כבר ${photosWord(quota)}, כמה שמומלץ.`} איך להכניס גם את התמונה הזו?
          </p>
          {now.id !== OPENING && price.next !== null && (
            <button
              type="button"
              className="ga-btn gold wide"
              onClick={() => {
                morePages(now.id, sheet.key);
                setSheet(null);
              }}
              data-testid="ga-full-add"
            >
              + להוסיף דף לפרק <b>{nextPageWord}</b>
              <small>נכנסות בו {photosWord(pageRoom(album, now.id, guide))}</small>
            </button>
          )}
          {now.id !== OPENING && price.next !== 0 && (
            <button type="button" className="ga-btn wide" onClick={() => setSheet({ kind: 'pages' })} data-testid="ga-full-move">
              להעביר לכאן דף מפרק אחר, בלי תוספת
            </button>
          )}
          {quota > 0 && (
            <>
              <h3>או להחליף אחת מאלה:</h3>
              <div className="ga-thumbs">
                {chosenIn(album, now.id).map((k) =>
                  thumb(
                    k,
                    () => {
                      const i = pageOf(album, k);
                      change(swapPhoto(album, i, k, sheet.key, guide));
                      setPage(i);
                      setFresh(sheet.key);
                      setSheet(null);
                    },
                    'להחליף את התמונה הזו',
                  ),
                )}
              </div>
            </>
          )}
        </Sheet>
      )}

      {sheet?.kind === 'pages' && (
        <Sheet title="כמה דפים לכל פרק" onClose={() => setSheet(null)} testid="ga-pages-sheet">
          <p>
            באלבום כלולים {pagesWord(price.included)}.{' '}
            {pagePrice ? (
              <>
                כל דף נוסף עולה <b>{shekel(pagePrice)}</b>, ואפשר גם להעביר דף מפרק לפרק בלי תוספת.
              </>
            ) : (
              'אפשר להעביר דף מפרק לפרק.'
            )}
          </p>
          <ul className="ga-steps">
            {guide.chapters
              .filter((c) => c.id !== OPENING)
              .map((c) => {
                const n = pagesOf(album, c.id).length;
                return (
                  <li key={c.id} data-testid="ga-step" data-id={c.id}>
                    <span>
                      <b>{c.name}</b>
                      <small>
                        {pagesWord(n)} · עד {photosWord(quotaOf(album, c.id))}
                      </small>
                    </span>
                    <button type="button" className="ga-round" onClick={() => lessPages(c.id)} disabled={n === 0} aria-label={`דף פחות ב${c.name}`} data-testid="ga-less">
                      −
                    </button>
                    <button type="button" className="ga-btn gold" onClick={() => morePages(c.id)} disabled={price.next === null} aria-label={`עוד דף ב${c.name}, ${nextPageWord}`} data-testid="ga-more">
                      + דף <small>{nextPageWord}</small>
                    </button>
                  </li>
                );
              })}
          </ul>
          {price.next === null && <p className="ga-soft">{price.pages >= 60 ? 'זה האלבום הכי גדול שאפשר.' : 'לדפים נוספים פנו לסטודיו.'}</p>}
          <div className="ga-sum">
            {priceLine}
            <button type="button" className="ga-btn dark" onClick={() => setSheet(null)} data-testid="ga-pages-done">
              סיימנו
            </button>
          </div>
        </Sheet>
      )}

      {sheet?.kind === 'swap' && (
        <Sheet title="להחליף בתמונה אחרת" onClose={() => setSheet(null)} testid="ga-swap-sheet">
          <p>קודם התמונות מאותו רגע, ואחריהן שאר הפרק.</p>
          <div className="ga-thumbs">
            {swapOptions(album, album.spreads[sheet.page]?.chapter ?? '', sheet.key, guide)
              .slice(0, 80)
              .map((p) =>
                thumb(
                  p.key,
                  () => {
                    change(swapPhoto(album, sheet.page, sheet.key, p.key, guide));
                    setPicked({ page: sheet.page, key: p.key });
                    setSheet(null);
                  },
                  'לבחור בתמונה הזו',
                ),
              )}
          </div>
        </Sheet>
      )}

      {sheet?.kind === 'frame' && album.spreads[sheet.page] && (
        <Sheet title="להזיז את התמונה במסגרת" onClose={() => setSheet(null)} testid="ga-frame-sheet">
          <FramePhoto
            spread={album.spreads[sheet.page]}
            photo={sheet.key}
            sizeKey={guide.size}
            ar={guide.ars.get(sheet.key) ?? 1.5}
            base={base}
            onSave={(crop) => {
              change(cropPhoto(album, sheet.page, sheet.key, crop));
              setSheet(null);
            }}
          />
        </Sheet>
      )}

      {sheet?.kind === 'restart' && (
        <Sheet title="להתחיל את האלבום מחדש?" onClose={() => setSheet(null)} testid="ga-restart-sheet">
          <p>
            כל {photosWord(chosenCount(album))} {chosenCount(album) === 1 ? 'תצא' : 'ייצאו'} מהאלבום{heartsLocked ? '' : ' והלב שלהן יירד'}, והדפים יחזרו להיות ריקים. התמונות עצמן נשארות בגלריה. אם תתחרטו, "ביטול" למעלה מחזיר הכול.
          </p>
          <button
            type="button"
            className="ga-btn dark wide"
            onClick={() => {
              const blank = startAlbum(guide);
              change({ ...blank, rev: album.rev });
              setSheet(null);
              setChapter(guide.chapters[0].id);
              setPage(0);
              setPicked(null);
              setReview(false);
              toTop();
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

      {sheet?.kind === 'photo' && (
        <BigPhoto
          photos={now.photos}
          at={sheet.key}
          base={base}
          used={(k) => Boolean(inAlbum(k))}
          onGo={(key) => setSheet({ kind: 'photo', key })}
          onToggle={(k) => {
            setSheet(null);
            toggle(k);
          }}
          onClose={() => setSheet(null)}
        />
      )}

      {sheet?.kind === 'send' && (
        <Sheet title="לשלוח את האלבום לסטודיו?" onClose={() => setSheet(null)} testid="ga-send">
          <ul className="ga-list">
            <li>
              {photosWord(chosenCount(album))} ב-{pagesWord(price.pages)}
            </li>
            {price.extra > 0 && (
              <li data-testid="ga-send-extra">
                {pagesWord(price.extra)} מעבר ל-{price.included} הכלולים{price.cost !== null && <b>: תוספת של {shekel(price.cost)}</b>}
              </li>
            )}
            {price.spare > 0 && <li>נשארו לכם {pagesWord(price.spare)} כלולים שלא השתמשתם בהם</li>}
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

/** What is written on the opening: the names and the date, changed in place. */
function OpeningTexts({ spread, onChange }: { spread: AlbumSpread; onChange: (s: AlbumSpread) => void }) {
  const own = spread.texts.filter((t) => t.id.startsWith('guide-'));
  if (!own.length) return null;
  return (
    <div className="ga-texts">
      {own.map((t) => (
        <label key={t.id}>
          {t.id === 'guide-names' ? 'השמות בפתיחה' : 'התאריך'}
          <input
            defaultValue={t.text}
            maxLength={MAX_TEXT_LENGTH / 4}
            onBlur={(e) => {
              const text = e.target.value.trim();
              if (text !== t.text) onChange({ ...spread, texts: spread.texts.map((x) => (x.id === t.id ? { ...x, text } : x)) });
            }}
            data-testid={t.id}
          />
        </label>
      ))}
    </div>
  );
}

function BigPhoto({ photos, at, base, used, onGo, onToggle, onClose }: { photos: GuidePhoto[]; at: string; base: string; used: (key: string) => boolean; onGo: (key: string) => void; onToggle: (key: string) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, onClose);
  const i = photos.findIndex((p) => p.key === at);
  const go = (d: number) => photos[i + d] && onGo(photos[i + d].key);
  const start = useRef(0);
  return (
    <div
      ref={box}
      className="ga-big"
      role="dialog"
      aria-modal="true"
      aria-label="התמונה בגדול"
      tabIndex={-1}
      onKeyDown={(e) => (e.key === 'ArrowLeft' ? go(1) : e.key === 'ArrowRight' ? go(-1) : undefined)}
      onTouchStart={(e) => (start.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        const d = e.changedTouches[0].clientX - start.current;
        // Right to left: a swipe to the right brings the next photo.
        if (Math.abs(d) > 50) go(d > 0 ? 1 : -1);
      }}
      data-testid="ga-big"
    >
      <img key={at} src={`${base}/${at}?s=l`} style={{ backgroundImage: `url(${base}/${at}?s=m)` }} alt="" />
      <div className="ga-big-bar">
        <button type="button" onClick={() => go(1)} disabled={i >= photos.length - 1} aria-label="הבאה">
          ‹
        </button>
        <button type="button" className="ga-btn gold" onClick={() => onToggle(at)} data-autofocus data-testid="ga-big-toggle">
          {used(at) ? 'להוציא מהאלבום' : 'להכניס לאלבום'}
        </button>
        <button type="button" onClick={() => go(-1)} disabled={i <= 0} aria-label="הקודמת">
          ›
        </button>
        <button type="button" onClick={onClose} aria-label="סגירה">
          ✕
        </button>
      </div>
    </div>
  );
}
