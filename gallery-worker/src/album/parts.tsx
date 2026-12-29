// What the couple's album page (GuidedAlbum.tsx) and the gallery's hearts (AlbumLive.tsx) share.
import { useRef, type ReactNode } from 'react';
import { template, type Album, type AlbumSpread } from '../../shared/album';
import { chosenCount, chosenIn, OPENING, pagePhotos, type Guide, type PagePrice } from '../../shared/album-guide';
import { useDialog } from '../lib/dialog';
import { photoDrag } from './photoDrag';
import { SpreadView } from './SpreadView';

export const photosWord = (n: number) => (n === 1 ? 'תמונה אחת' : `${n} תמונות`);
export const pagesWord = (n: number) => (n === 1 ? 'דף אחד' : `${n} דפים`);
export const shekel = (n: number) => `${n.toLocaleString('he-IL')}\u00a0₪`;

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
export function Page({ spread, index, guide, base, mini, selected, marked, fresh, onPick, onDrop }: { spread: AlbumSpread; index: number; guide: Guide; base: string; mini?: boolean; selected?: string; marked?: string[]; fresh?: string; onPick?: (key: string) => void; onDrop?: (key: string, to: { page: number; key?: string }) => void }) {
  const slots = template(spread.template).slots;
  const empty = pagePhotos(spread).length === 0;
  return (
    <div className={`ga-page${empty ? ' empty' : ''}`} data-drop-page={onDrop ? index : undefined}>
      <SpreadView spread={spread} sizeKey={guide.size} ars={guide.ars} base={base} editable={false} mini={mini} />
      {empty && <span className="ga-page-empty">כאן ייכנסו התמונות שתבחרו</span>}
      {onPick &&
        spread.fills.map(
          (f, i) =>
            f.photo &&
            slots[i] && (
              <button
                key={f.photo}
                type="button"
                className={`ga-spot${selected === f.photo || marked?.includes(f.photo) ? ' on' : ''}${fresh === f.photo ? ' fresh' : ''}`}
                style={{ left: `${slots[i].x * 100}%`, top: `${slots[i].y * 100}%`, width: `${slots[i].w * 100}%`, height: `${slots[i].h * 100}%` }}
                onClick={() => onPick(f.photo)}
                {...(onDrop ? photoDrag(`${base}/${f.photo}?s=m`, (to) => onDrop(f.photo, to)) : {})}
                aria-label={marked ? 'תמונה בדף: לחצו כדי לסמן להעברה' : 'תמונה בדף: לחצו כדי לשנות'}
                aria-pressed={selected === f.photo || Boolean(marked?.includes(f.photo))}
                data-testid="ga-spot"
                data-key={f.photo}
              >
                {marked?.includes(f.photo) && <span className="ga-tick">✓</span>}
              </button>
            ),
        )}
    </div>
  );
}

/** How much was chosen, all in all and from this chapter: under the photo while choosing, here and in the gallery. */
export function ChosenCount({ album, guide, chapter, price }: { album: Album; guide: Guide; chapter: string; price: PagePrice }) {
  const all = chosenCount(album);
  const here = chapter ? chosenIn(album, chapter).length : 0;
  const the = guide.chapters.find((c) => c.id === chapter)?.the ?? '';
  const parts = [
    here > 0 && `${here === 1 ? 'אחת' : here} ${chapter === OPENING ? 'בדף הפתיחה' : `מ${the}`}`,
    all > 0 && (price.extra > 0 ? `${pagesWord(price.pages)}, ${price.included} כלולים במחיר` : `${pagesWord(price.pages)} מתוך ${price.included}`),
  ].filter(Boolean);
  return (
    <p className="ga-count" aria-live="polite" data-testid="ga-count">
      <b>{all ? `${photosWord(all)} באלבום` : 'עוד לא בחרתם תמונות'}</b>
      <span>{chapter === OPENING && here < 2 ? 'לפתיחה: שתיים או שלוש תמונות, ליד השמות שלכם' : parts.length ? parts.join(' · ') : 'בחרו כמה שבא לכם'}</span>
    </p>
  );
}

/** What one more page costs now, in words. */
export const nextPageWords = (price: PagePrice) => (price.next ? shekel(price.next) : 'כלול במחיר');

/** No page is left for a photo: one more page, with its price before it is added, or the other photos closer together. */
export function FullAlbum({ price, onAdd, onRoom, onClose }: { price: PagePrice; onAdd: () => void; onRoom?: () => void; onClose: () => void }) {
  return (
    <Sheet title={`כל ${price.pages} הדפים באלבום כבר בשימוש`} onClose={onClose} testid="ga-full">
      <p>איך להכניס גם את התמונה הזו?</p>
      {price.next !== null && (
        <button type="button" className="ga-btn gold wide" onClick={onAdd} data-testid="ga-full-add">
          + להוסיף דף לאלבום <b>{nextPageWords(price)}</b>
        </button>
      )}
      {onRoom && (
        <button type="button" className="ga-btn wide" onClick={onRoom} data-testid="ga-full-room">
          לצופף תמונות בפרקים האחרים, בלי תוספת
        </button>
      )}
      <button type="button" className="ga-btn wide" onClick={onClose}>
        לוותר על התמונה הזו
      </button>
    </Sheet>
  );
}
