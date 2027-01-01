// A page of the album over the whole screen (Avira, 2026-12-29, the owner's request; docs/FEATURES.md §12קפט): after the
// album was sent its pages were only a grid of small ones. Arrows, keys and a swipe turn the pages, right to left like the
// album; a double click (or two fingers) looks closer.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { albumSize, type Album } from '../../shared/album';
import { pagePhotos, type Guide } from '../../shared/album-guide';
import { useDialog } from '../lib/dialog';
import { useZoom } from '../lib/useZoom';
import { SpreadView } from './SpreadView';

interface Props {
  album: Album;
  guide: Guide;
  base: string;
  page: number;
  onPage: (page: number) => void;
  onClose: () => void;
  /** Under the page: the couple's note to it (the sketch page, §12קצח). */
  note?: ReactNode;
}

export function PageViewer({ album, guide, base, page, onPage, onClose, note }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const swipe = useRef<number | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const last = album.spreads.length - 1;
  const spread = album.spreads[page];
  const size = albumSize(guide.size);
  const onTop = useDialog(box, onClose);
  const go = (by: number) => page + by >= 0 && page + by <= last && onPage(page + by);
  const turn = useRef(go);
  turn.current = go;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!onTop() || e.metaKey || e.ctrlKey || e.altKey || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowLeft') turn.current(1);
      if (e.key === 'ArrowRight') turn.current(-1);
    };
    const overflow = document.body.style.overflow;
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [onTop]);
  useEffect(() => {
    // The pages next to this one, so turning feels instant.
    for (const s of [album.spreads[page + 1], album.spreads[page - 1]]) if (s) for (const k of pagePhotos(s)) new Image().src = `${base}/${k}?s=l`;
  }, [album, page, base]);

  if (!spread) return null;
  const chapter = guide.chapters.find((c) => c.id === spread.chapter)?.name;
  return (
    <div
      ref={box}
      className="pv"
      role="dialog"
      aria-modal="true"
      aria-label="דפי האלבום"
      tabIndex={-1}
      style={{ '--ar': size.widthCm / size.heightCm } as CSSProperties}
      onTouchStart={(e) => (swipe.current = e.touches.length === 1 && !zoomed && !(e.target instanceof HTMLTextAreaElement) ? e.touches[0].clientX : null)}
      onTouchEnd={(e) => {
        const from = swipe.current;
        swipe.current = null;
        if (from === null || zoomed) return;
        const d = e.changedTouches[0].clientX - from;
        // Right to left: a swipe to the right brings the next page.
        if (Math.abs(d) > 50) go(d > 0 ? 1 : -1);
      }}
      data-testid="page-viewer"
    >
      <header className="pv-top">
        <h2 aria-live="polite" data-testid="pv-title">
          דף {page + 1} <small>מתוך {last + 1}</small>
          {chapter && <> · {chapter}</>}
        </h2>
        <button type="button" className="pv-close" onClick={onClose} aria-label="חזרה לכל הדפים" data-testid="pv-close" data-autofocus>
          ✕
        </button>
      </header>
      <div className="pv-stage" onClick={(e) => e.target === e.currentTarget && onClose()}>
        <Sheet key={spread.id} empty={!pagePhotos(spread).length} onZoomed={setZoomed}>
          <SpreadView spread={spread} sizeKey={guide.size} ars={guide.ars} base={base} editable={false} sharp />
        </Sheet>
      </div>
      {note && <div className="pv-note">{note}</div>}
      <footer className="pv-foot">
        <button type="button" className="ga-arrow" onClick={() => go(-1)} disabled={page === 0} aria-label="הדף הקודם" data-testid="pv-prev">
          ›
        </button>
        <p>
          <span className="pv-mouse">לחיצה כפולה על הדף מגדילה עוד</span>
          <span className="pv-touch">לחיצה כפולה מגדילה. אפשר גם לסובב את הטלפון לרוחב</span>
        </p>
        <button type="button" className="ga-arrow" onClick={() => go(1)} disabled={page === last} aria-label="הדף הבא" data-testid="pv-next">
          ‹
        </button>
      </footer>
    </div>
  );
}

function Sheet({ empty, onZoomed, children }: { empty: boolean; onZoomed: (zoomed: boolean) => void; children: React.ReactNode }) {
  const el = useRef<HTMLDivElement>(null);
  const zoom = useZoom(el, onZoomed);
  // Turning the page puts a new sheet: it is not enlarged.
  useEffect(() => () => onZoomed(false), [onZoomed]);
  return (
    <div ref={el} className={`pv-page ga-page${empty ? ' empty' : ''}`} style={zoom.style} {...zoom.on} data-testid="pv-page" data-zoomed={zoom.zoomed}>
      {children}
    </div>
  );
}
