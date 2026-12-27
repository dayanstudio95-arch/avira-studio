// What the couple's album page (GuidedAlbum.tsx) and the album strip under the full-screen photo (AlbumLive.tsx) share.
import { useRef, type ReactNode } from 'react';
import { template, type Album, type AlbumSpread } from '../../shared/album';
import { chosenIn, OPENING, pagePhotos, pageRoom, quotaOf, type Guide } from '../../shared/album-guide';
import { useDialog } from '../lib/dialog';
import { photoDrag } from './photoDrag';
import { SpreadView } from './SpreadView';

export const photosWord = (n: number) => (n === 1 ? 'תמונה אחת' : `${n} תמונות`);
export const pagesWord = (n: number) => (n === 1 ? 'דף אחד' : `${n} דפים`);
export const shekel = (n: number) => `${n.toLocaleString('he-IL')} ₪`;

export const PAGES_FIXED_WORDS = 'מספר הדפים קבוע לפי ההזמנה של הזוג. כדי לשנות אותו, פתחו להם את האלבום לעריכה.';

export function Heart() {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.6 4.5c2.1 0 3.6 1.2 4.4 2.5.8-1.3 2.3-2.5 4.4-2.5 3.6 0 5.7 3.9 4.2 7.3C19.5 16.4 12 21 12 21z" />
    </svg>
  );
}

export function Sheet({ title, onClose, children, testid }: { title: string; onClose: () => void; children: ReactNode; testid: string }) {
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
export function Page({ spread, index, guide, base, mini, selected, fresh, onPick, onDrop }: { spread: AlbumSpread; index: number; guide: Guide; base: string; mini?: boolean; selected?: string; fresh?: string; onPick?: (key: string) => void; onDrop?: (key: string, to: { page: number; key?: string }) => void }) {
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

export function Thumb({ photo, ar, base, onClick, label }: { photo: string; ar: number; base: string; onClick: () => void; label: string }) {
  return (
    <button type="button" className="ga-thumb" style={{ aspectRatio: String(ar) }} onClick={onClick} aria-label={label} data-testid="ga-thumb" data-key={photo}>
      <img src={`${base}/${photo}?s=m`} alt="" loading="lazy" />
    </button>
  );
}

/** The chapter has all its photos: one more page, a page from another chapter, one photo instead of another, or a heart only. */
export function FullSheet({
  album,
  guide,
  chapter,
  base,
  pagePrice,
  onAddPage,
  onMovePage,
  onSwap,
  onHeartOnly,
  onClose,
}: {
  album: Album;
  guide: Guide;
  chapter: string;
  base: string;
  /** What one more page costs, in words; '' = no more pages can be added. */
  pagePrice: string;
  onAddPage: () => void;
  onMovePage?: () => void;
  onSwap: (key: string) => void;
  onHeartOnly?: () => void;
  onClose: () => void;
}) {
  const quota = quotaOf(album, chapter);
  const name = guide.chapters.find((c) => c.id === chapter)?.name ?? '';
  return (
    <Sheet title={`הפרק ${name} מלא`} onClose={onClose} testid="ga-full">
      <p>{quota === 0 ? 'לפרק הזה אין כרגע דפים.' : `יש בו כבר ${photosWord(quota)}, כמה שמומלץ.`} איך להכניס גם את התמונה הזו?</p>
      {chapter !== OPENING && pagePrice && (
        <button type="button" className="ga-btn gold wide" onClick={onAddPage} data-testid="ga-full-add">
          + להוסיף דף לפרק <b>{pagePrice}</b>
          <small>נכנסות בו {photosWord(pageRoom(album, chapter, guide))}</small>
        </button>
      )}
      {chapter !== OPENING && onMovePage && (
        <button type="button" className="ga-btn wide" onClick={onMovePage} data-testid="ga-full-move">
          להעביר לכאן דף מפרק אחר, בלי תוספת
        </button>
      )}
      {onHeartOnly && (
        <button type="button" className="ga-btn wide" onClick={onHeartOnly} data-testid="ga-full-heart">
          רק לסמן בלב, בלי האלבום
        </button>
      )}
      {quota > 0 && (
        <>
          <h3>או להחליף אחת מאלה:</h3>
          <div className="ga-thumbs">
            {chosenIn(album, chapter).map((k) => (
              <Thumb key={k} photo={k} ar={guide.ars.get(k) ?? 1.5} base={base} onClick={() => onSwap(k)} label="להחליף את התמונה הזו" />
            ))}
          </div>
        </>
      )}
    </Sheet>
  );
}
