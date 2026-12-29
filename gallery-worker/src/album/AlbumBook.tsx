// The album on one screen (Avira, 2026-12-29, the owner's request: "as easy as SmartAlbums"; docs/FEATURES.md §12קפד):
// one large page, the ways to lay it out as pictures, a tray with the chapter's photos that are not in the album, and all
// the pages in a strip. Dragging: photo onto photo = they change places (from the tray: it takes that photo's place), onto
// a page in the strip = it moves there, onto the tray = it leaves the album. The same by tapping, for whoever does not
// drag. Used by the couple and by the studio's "עריכת הסקיצה". Saving and undo are in useAlbumDraft.ts.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { albumSize, usedPhotos, type Album } from '../../shared/album';
import {
  chooseLayout,
  dropEmpty,
  enlargePhoto,
  layoutChoices,
  movePhotos,
  moveToNewPage,
  moveToPage,
  OPENING,
  pageNeed,
  pageOf,
  pagePhotos,
  putOnPage,
  roomOn,
  sparePhotos,
  swapPhoto,
  swapShape,
  takeFromPage,
  tradePlaces,
  type Guide,
} from '../../shared/album-guide';
import { OpeningDesign } from './OpeningDesign';
import { Page, photosWord } from './parts';
import { photoDrag } from './photoDrag';
import { SpreadView } from './SpreadView';

/** A photo that was taken off the album, and the chapter of the page it was on. */
export type TakenOff = { key: string; chapter: string };
/** How many of them are kept in mind. */
const MOST_OUTS = 24;

interface Props {
  album: Album;
  guide: Guide;
  base: string;
  /** The page being looked at. */
  page: number;
  onPage: (index: number) => void;
  /** To a page that is new in the album just given to onChange. */
  onShow: (id: string) => void;
  outs: TakenOff[];
  onOuts: (outs: TakenOff[]) => void;
  /** What one more page costs now, in words; undefined = no page can be added. */
  newPage?: string;
  picked: string;
  onPick: (key: string) => void;
  onChange: (next: Album, group?: string) => void;
  onUndo: () => void;
  /** "להזיז במסגרת". */
  onFrame: (key: string) => void;
  /** To choose photos of a chapter that has no page yet. */
  onChoose: (chapter: string) => void;
  flash: (text: string) => void;
  /** The pages stay as many as were ordered, also when one is left empty. */
  studio: boolean;
  /** A dialog is open over the album: the keys are its own. */
  covered: boolean;
  /** One more page for a crowded chapter, or one less. */
  offer?: ReactNode;
}

/** Brings one item of a sideways row into sight, without moving the page around it. */
function showIn(row: HTMLElement | null, item: Element | null | undefined, atStart = false) {
  if (!row || !item) return;
  const r = row.getBoundingClientRect();
  const e = item.getBoundingClientRect();
  if (atStart || e.right > r.right) row.scrollLeft += e.right - r.right + 12;
  else if (e.left < r.left) row.scrollLeft += e.left - r.left - 12;
}

/** "חסרה כאן תמונה אחת לאורך". */
function lacks({ tall, wide }: { tall: number; wide: number }): string {
  const n = tall + wide;
  const kinds = tall && wide ? ': אחת לאורך ואחת לרוחב' : tall ? ' לאורך' : ' לרוחב';
  return n === 1 ? `חסרה כאן תמונה אחת${kinds}` : `חסרות כאן ${n} תמונות${kinds}`;
}

export function AlbumBook({ album, guide, base, page, onPage, onShow, outs, onOuts, newPage, picked, onPick, onChange, onUndo, onFrame, onChoose, flash, studio, covered, offer }: Props) {
  const spread = album.spreads[page];
  const chapter = guide.chapters.find((c) => c.id === spread?.chapter) ?? guide.chapters[0];
  const opening = chapter.id === OPENING;
  /** Of those taken off just now, the ones of this chapter or its pages: first in the tray. */
  const taken = useMemo(() => {
    const inside = usedPhotos(album);
    const own = new Set(chapter.photos.map((p) => p.key));
    return outs.filter((o) => !inside.has(o.key) && !inside.has(guide.twin.get(o.key) ?? '') && guide.ars.has(o.key) && (o.chapter === chapter.id || own.has(o.key))).map((o) => o.key);
  }, [outs, album, chapter, guide]);
  const spare = useMemo(
    () => [...taken.map((key) => ({ key, ar: guide.ars.get(key)! })), ...sparePhotos(album, chapter.id, guide).filter((p) => !taken.includes(p.key))],
    [album, chapter.id, guide, taken],
  );
  const choices = useMemo(() => (spread ? layoutChoices(album, page, guide) : []), [album, page, guide, spread]);
  // A page whose photos do not fill it: what would (§12קפה). "זה בסדר ככה" puts it away until the page's photos change.
  const need = useMemo(() => pageNeed(album, page, guide), [album, page, guide]);
  const [fine, setFine] = useState('');
  const asIs = spread ? `${spread.id}:${pagePhotos(spread).sort().join()}` : '';
  // In the place of the layouts: the page gets its layout from the photos that fill it, and the rows stay as many.
  const lacking = need && fine !== asIs;
  const size = albumSize(guide.size);
  const strip = useRef<HTMLDivElement>(null);
  const tray = useRef<HTMLDivElement>(null);
  const last = album.spreads.length - 1;
  /** "להעביר לדף אחר": the photos marked to move; null = not moving. */
  const [moving, setMoving] = useState<string[] | null>(null);
  useEffect(() => setMoving(null), [spread?.id, covered]);

  /** What a change left: for the couple a page with no photo goes; the studio's stays. */
  const put = (next: Album, said = '') => {
    const kept = studio ? next : dropEmpty(next);
    const after = usedPhotos(kept);
    const gone = album.spreads.flatMap((s) => pagePhotos(s).filter((k) => !after.has(k)).map((key) => ({ key, chapter: s.chapter ?? '' })));
    if (gone.length) {
      onOuts([...gone, ...outs.filter((o) => !gone.some((g) => g.key === o.key))].slice(0, MOST_OUTS));
      if (tray.current) tray.current.scrollLeft = 0;
    }
    onChange(kept);
    onPick('');
    if (kept.spreads.length < next.spreads.length) flash('הדף התרוקן, ולכן ירד מהאלבום');
    else if (said) flash(said);
  };
  const fullWords = opening ? 'בדף הפתיחה נכנסות עד שלוש תמונות. גררו תמונה על אחת מהן כדי להחליף.' : 'הדף מלא. גררו את התמונה על אחת התמונות שבו, והיא תיכנס במקומה.';

  const tap = (key: string) => {
    if (moving) return setMoving(moving.includes(key) ? moving.filter((k) => k !== key) : [...moving, key]);
    if (!picked) return onPick(key);
    if (picked !== key) onChange(tradePlaces(album, picked, key, guide));
    onPick('');
  };
  const out = (key: string) => put(takeFromPage(album, key, guide), 'התמונה ירדה מהאלבום. היא ראשונה בשורת התמונות למטה.');
  const went = (n: number, to: number) => (n === 1 ? `עברה לדף ${to + 1}` : `${n} תמונות עברו לדף ${to + 1}`);
  /** The marked photos, to a page of the strip. */
  const moveTo = (to: number) => {
    if (!moving?.length) return flash('סמנו קודם תמונה אחת לפחות');
    const next = movePhotos(album, moving, to, guide);
    if (next === 'full') return flash('אין בדף הזה מקום לכולן');
    setMoving(null);
    put(next, went(moving.length, to));
  };
  /** ...or to a page of their own. */
  const moveToNew = () => {
    if (!moving?.length) return flash('סמנו קודם תמונה אחת לפחות');
    const next = moveToNewPage(album, moving, guide);
    if (!next) return flash(moving.length === pagePhotos(spread).length ? 'סימנתם את כל התמונות בדף. השאירו בו לפחות אחת.' : 'האלבום כבר בגודל הכי גדול שאפשר');
    setMoving(null);
    put(next.album, went(moving.length, next.album.spreads.findIndex((s) => s.id === next.id)));
    onShow(next.id);
  };
  const add = (key: string, to: number) => {
    const next = putOnPage(album, key, to, guide);
    if (next === 'full') return flash(fullWords);
    put(next, to === page ? '' : `נוספה לדף ${to + 1}`);
  };
  /** A photo of the page was dropped. */
  const drop = (key: string, to: { page: number; key?: string }) => {
    if (to.page < 0) return out(key);
    if (to.key) return to.key === key ? undefined : put(tradePlaces(album, key, to.key, guide));
    if (to.page === page) return onPick('');
    const next = moveToPage(album, key, to.page, guide);
    if (next === 'full') return flash('הדף הזה מלא');
    put(next, went(1, to.page));
  };
  /** A photo of the tray was dropped. */
  const bring = (key: string, to: { page: number; key?: string }) => {
    if (to.page < 0) return;
    if (to.key) return put(swapPhoto(album, to.page, to.key, key, guide));
    add(key, to.page);
  };
  const enlarge = () => {
    const next = enlargePhoto(album, page, picked, guide);
    if (!next) return flash('אין סידור מלא שבו התמונה הזו גדולה יותר');
    onChange(next);
    onPick('');
  };

  const keys = useRef<(e: KeyboardEvent) => boolean>(() => false);
  keys.current = (e) => {
    if (covered || (e.target as HTMLElement | null)?.closest?.('input, textarea')) return false;
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.code === 'KeyZ') onUndo();
    else if (e.metaKey || e.ctrlKey || e.altKey) return false;
    // Hebrew reads right to left: the left arrow moves forward.
    else if (e.key === 'ArrowLeft' && page < last) onPage(page + 1);
    else if (e.key === 'ArrowRight' && page > 0) onPage(page - 1);
    else if ((e.key === 'Delete' || e.key === 'Backspace') && picked) out(picked);
    else if (e.key === 'Escape' && moving) setMoving(null);
    else if (e.key === 'Escape' && picked) onPick('');
    else return false;
    return true;
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e) && e.preventDefault();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    showIn(strip.current, strip.current?.querySelector('[aria-current="true"]'));
    // The tray opens near the page's own moment.
    const from = Math.min(...(spread ? pagePhotos(spread) : []).map((k) => guide.rank.get(k) ?? Infinity));
    // ...or at what was just taken off.
    const near = opening || from === Infinity || taken.length ? 0 : spare.findIndex((p) => (guide.rank.get(p.key) ?? 0) >= from);
    showIn(tray.current, tray.current?.children[Math.max(0, near)], true);
    // Only on the way to another page: the rows stay where the couple left them while they work on one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spread?.id]);

  const swipe = useRef<{ x: number; y: number; at: number } | null>(null);
  const isPicked = Boolean(picked) && pageOf(album, picked) === page;

  /** The strip: every page, and in its place a chapter with no page yet. */
  const tiles: ReactNode[] = [];
  album.spreads.forEach((s, i) => {
    const name = guide.chapters.find((c) => c.id === s.chapter)?.name ?? '';
    tiles.push(
      <button
        key={s.id}
        type="button"
        className="bk-mini"
        aria-current={i === page}
        aria-label={moving && i !== page ? `להעביר לדף ${i + 1}, ${name}` : `דף ${i + 1}, ${name}`}
        disabled={Boolean(moving) && i !== page && roomOn(s) < Math.max(1, moving!.length)}
        onClick={() => (moving ? i !== page && moveTo(i) : onPage(i))}
        data-drop-page={i}
        data-testid="ga-mini"
      >
        <SpreadView spread={s} sizeKey={guide.size} ars={guide.ars} base={base} editable={false} mini />
        <span>
          {i + 1} · {name}
        </span>
      </button>,
    );
    if (moving && newPage && i === page)
      tiles.push(
        <button key="new-page" type="button" className="bk-mini none new" onClick={moveToNew} data-testid="ga-new-page-tile">
          <i style={{ aspectRatio: `${size.widthCm} / ${size.heightCm}` }}>+ דף חדש</i>
          <span>{newPage}</span>
        </button>,
      );
  });
  if (!studio && !moving) {
    const order = guide.chapters.map((c) => c.id);
    guide.chapters.forEach((c, n) => {
      if (album.spreads.some((s) => s.chapter === c.id)) return;
      const at = album.spreads.reduce((to, s, i) => (order.indexOf(s.chapter ?? '') < n && order.includes(s.chapter ?? '') ? i + 1 : to), 0);
      const before = tiles.findIndex((t) => (t as { key: string }).key === album.spreads[at]?.id);
      tiles.splice(before < 0 ? tiles.length : before, 0, (
        <button key={`no-${c.id}`} type="button" className="bk-mini none" onClick={() => onChoose(c.id)} data-testid="ga-no-page" data-id={c.id}>
          <i style={{ aspectRatio: `${size.widthCm} / ${size.heightCm}` }}>+ לבחור תמונות</i>
          <span>{c.name}</span>
        </button>
      ));
    });
  }

  return (
    <main className="bk" data-testid="ga-album">
      {spread && (
        <>
          <div className="bk-nav">
            <button type="button" className="ga-arrow" onClick={() => onPage(page - 1)} disabled={page === 0} aria-label="הדף הקודם" data-testid="ga-page-prev">
              ›
            </button>
            <h1 aria-live="polite" data-testid="ga-page-title">
              דף {page + 1} <small>מתוך {last + 1}</small> · {chapter.name}
            </h1>
            <button type="button" className="ga-arrow" onClick={() => onPage(page + 1)} disabled={page === last} aria-label="הדף הבא" data-testid="ga-page-next">
              ‹
            </button>
          </div>

          <div
            className="bk-stage"
            style={{ '--ar': size.widthCm / size.heightCm } as React.CSSProperties}
            onClick={(e) => !moving && !(e.target as HTMLElement).closest('.bk-page') && onPick('')}
            onTouchStart={(e) => (swipe.current = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, at: Date.now() } : null)}
            onTouchEnd={(e) => {
              const from = swipe.current;
              swipe.current = null;
              // A quick swipe turns the page; holding a photo first is a drag.
              if (!from || Date.now() - from.at > 300) return;
              const dx = e.changedTouches[0].clientX - from.x;
              if (Math.abs(dx) < 50 || Math.abs(dx) < 2 * Math.abs(e.changedTouches[0].clientY - from.y)) return;
              const to = page + (dx > 0 ? 1 : -1);
              if (to >= 0 && to <= last) onPage(to);
            }}
          >
            <div className="bk-fit">
              <div className="bk-page" data-testid="ga-shown-page">
                <Page spread={spread} index={page} guide={guide} base={base} selected={isPicked && !moving ? picked : undefined} marked={moving ?? undefined} onPick={tap} onDrop={moving ? undefined : drop} />
              </div>
            </div>
          </div>

          <div className="bk-acts">
            {moving ? (
              <div className="ga-acts bk-moving" data-testid="ga-moving">
                <p aria-live="polite">
                  <b>{moving.length ? `${photosWord(moving.length)} להעברה.` : 'סמנו תמונות בדף.'}</b> אפשר לסמן עוד בדף, ואז לחצו למטה על הדף שאליו להעביר{newPage ? ', או:' : ''}
                </p>
                {newPage && (
                  <button type="button" className="ga-btn gold" onClick={moveToNew} data-testid="ga-new-page">
                    + דף חדש <small>{newPage}</small>
                  </button>
                )}
                <button type="button" className="ga-btn" onClick={() => setMoving(null)} data-testid="ga-move-cancel">
                  לא להעביר
                </button>
              </div>
            ) : isPicked ? (
              <div className="ga-acts" data-testid="ga-tools">
                <button type="button" className="ga-btn" onClick={() => out(picked)} data-testid="ga-remove">
                  להוציא מהדף
                </button>
                <button type="button" className="ga-btn" onClick={() => setMoving([picked])} data-testid="ga-move-page">
                  להעביר לדף אחר
                </button>
                <button type="button" className="ga-btn" onClick={enlarge} data-testid="ga-enlarge">
                  להגדיל
                </button>
                <button type="button" className="ga-btn" onClick={() => onFrame(picked)} data-testid="ga-move">
                  להזיז במסגרת
                </button>
                <button type="button" className="ga-btn" onClick={() => onPick('')} data-testid="ga-unpick">
                  סיום
                </button>
                <p>או לחצו על תמונה אחרת, בדף או למטה, כדי להחליף</p>
              </div>
            ) : pagePhotos(spread).length > 0 ? (
              <p>
                <span className="by-mouse">גררו תמונה על תמונה כדי להחליף ביניהן, או לחצו עליה לעוד אפשרויות</span>
                <span className="by-touch">לחצו על תמונה ואז על אחרת כדי להחליף ביניהן. אפשר גם ללחוץ לחיצה ארוכה ולגרור.</span>
              </p>
            ) : (
              <p>הדף ריק. לחצו על תמונות למטה כדי להוסיף אותן.</p>
            )}
          </div>
          {!moving && offer}

          {!moving && lacking && (
            <section className="bk-row bk-need" aria-label="מה ימלא את הדף" data-testid="ga-need">
              <h2>
                <span data-testid="ga-need-title">{need.add ? lacks(need.add) : 'התמונות האלה לא ממלאות את הדף'}</span>
                <small>{need.add ? 'לחיצה על תמונה מוסיפה אותה, והדף יתמלא יפה' : 'החלפה של תמונה אחת תסדר את זה'}</small>
                <button type="button" onClick={() => setFine(asIs)} data-testid="ga-need-fine">
                  זה בסדר ככה
                </button>
              </h2>
              <div className="bk-tray">
                {need.add?.photos.map((p) => (
                  <button key={p.key} type="button" className="ga-thumb" style={{ aspectRatio: String(p.ar) }} onClick={() => add(p.key, page)} aria-label="להוסיף את התמונה לדף" data-testid="ga-need-add" data-key={p.key}>
                    <img src={`${base}/${p.key}?s=m`} alt="" loading="lazy" draggable={false} />
                  </button>
                ))}
                {need.swap && (
                  <>
                    <span className="bk-or">
                      {need.add ? 'או ל' : 'ל'}החליף תמונה {need.swap.to === 'wide' ? 'לאורך באחת לרוחב' : 'לרוחב באחת לאורך'}:
                    </span>
                    {need.swap.photos.map((p) => (
                      <button key={p.key} type="button" className="ga-thumb" style={{ aspectRatio: String(p.ar) }} onClick={() => put(swapShape(album, page, p.key, guide, picked))} aria-label="להחליף תמונה בדף בתמונה הזו" data-testid="ga-need-swap" data-key={p.key}>
                        <img src={`${base}/${p.key}?s=m`} alt="" loading="lazy" draggable={false} />
                      </button>
                    ))}
                  </>
                )}
              </div>
            </section>
          )}

          {moving ? null : opening ? (
            <div className="ga-card">
              <OpeningDesign
                spread={spread}
                choices={choices}
                guide={guide}
                base={base}
                onText={(s, group) => onChange({ ...album, spreads: album.spreads.map((x, i) => (i === page ? s : x)) }, group)}
                onLayout={(s) => put(chooseLayout(album, page, s))}
              />
            </div>
          ) : (
            !lacking && choices.length > 1 && (
              <section className="bk-row" aria-label="סידור הדף">
                <h2>סידור הדף</h2>
                <div className="ga-layouts">
                  {choices.map((c, i) => (
                    <button key={c.spread.template + i} type="button" aria-pressed={c.on} aria-label={`סידור ${i + 1}`} onClick={() => !c.on && put(chooseLayout(album, page, c.spread))} data-testid="ga-layout-choice">
                      <SpreadView spread={c.spread} sizeKey={guide.size} ars={guide.ars} base={base} editable={false} mini />
                    </button>
                  ))}
                </div>
              </section>
            )
          )}

          <section className="bk-row" aria-label="תמונות שלא באלבום" data-drop-page={-1} hidden={Boolean(moving)} data-testid="ga-tray">
            <h2>
              {spare.length ? `עוד תמונות ${opening ? 'לדף הפתיחה' : `מ${chapter.the}`} שלא באלבום` : `כל התמונות ${opening ? 'לדף הפתיחה' : `מ${chapter.the}`} באלבום`}
              {spare.length > 0 && <small>{isPicked ? 'לחיצה תחליף את זו שסימנתם' : <>לחיצה מוסיפה לדף<span className="by-mouse">, גרירה על תמונה מחליפה אותה</span></>}</small>}
            </h2>
            {spare.length > 0 && (
              <div className="bk-tray" ref={tray}>
                {spare.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    className="ga-thumb"
                    style={{ aspectRatio: String(p.ar) }}
                    onClick={() => (isPicked ? put(swapPhoto(album, page, picked, p.key, guide)) : add(p.key, page))}
                    {...photoDrag(`${base}/${p.key}?s=m`, (to) => bring(p.key, to))}
                    aria-label={isPicked ? 'להכניס את התמונה הזו במקום המסומנת' : 'להוסיף את התמונה לדף'}
                    data-testid="ga-thumb"
                    data-key={p.key}
                  >
                    <img src={`${base}/${p.key}?s=m`} alt="" loading="lazy" draggable={false} />
                    {taken.includes(p.key) && <span data-testid="ga-just-out">הוצאתם עכשיו</span>}
                  </button>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      <section className="bk-row" aria-label="כל הדפים">
        <div className="bk-strip" ref={strip} data-scroll-x>
          {tiles}
        </div>
      </section>
    </main>
  );
}
