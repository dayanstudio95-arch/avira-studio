// "בנייה אוטומטית" (Avira, §12קצו): how many pages and which opening, and the whole album is laid out.
import { useMemo, useState } from 'react';
import type { Album } from '../../shared/album';
import { autoPhotos, autoRange, buildAlbum, openingChoices, suggestOpening } from '../../shared/album-auto';
import { usedPhotos } from '../../shared/album';
import { pagePhotos, type Guide } from '../../shared/album-guide';
import { SpreadView } from './SpreadView';

const MOST_OPENING = 2;

interface Props {
  album: Album;
  guide: Guide;
  base: string;
  /** Where the photos may come from; the first with photos is the one offered. */
  sources: { id: string; name: string; keys: string[] }[];
  /** The largest album, and the pages the studio includes (the rest cost `price` each, when it set one). */
  most: number;
  included: number;
  price: number | null;
  onBuild: (album: Album) => void;
  onClose: () => void;
}

export function AutoBuild({ album, guide, base, sources, most, included, price, onBuild, onClose }: Props) {
  const [source, setSource] = useState(() => (sources.find((s) => s.keys.length > 0) ?? sources[0]).id);
  const keys = sources.find((s) => s.id === source)?.keys ?? [];
  const [opening, setOpening] = useState<string[]>(() => suggestOpening(album, keys, guide));
  const [design, setDesign] = useState(0);
  const [asked, setAsked] = useState<number | null>(null);

  const choices = useMemo(() => openingChoices(album.spreads[0], opening, guide), [album.spreads, opening, guide]);
  // The photos that start on the opening are first in the row; the rest by time, and nothing jumps on a tap.
  const [first, setFirst] = useState(opening);
  const offered = useMemo(() => [...first, ...autoPhotos(keys, first, guide)], [keys, first, guide]);
  const inside = useMemo(() => autoPhotos(keys, opening, guide).length, [keys, opening, guide]);
  const range = autoRange(inside, most, included);
  const pages = range ? Math.max(range.min, Math.min(range.max, asked ?? range.suggested)) : 0;
  const per = inside / Math.max(1, pages - 1);
  const extra = Math.max(0, pages - included);

  const pick = (key: string) => {
    setDesign(0);
    setOpening((now) => (now.includes(key) ? now.filter((k) => k !== key) : [...now, key].slice(-MOST_OPENING)));
  };
  const choose = (id: string) => {
    setSource(id);
    setAsked(null);
    setDesign(0);
    const start = suggestOpening(album, sources.find((s) => s.id === id)?.keys ?? [], guide);
    setOpening(start);
    setFirst(start);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal ab" role="dialog" aria-modal="true" aria-labelledby="ab-title" onClick={(e) => e.stopPropagation()} data-testid="auto-modal">
        <h2 id="ab-title">בנייה אוטומטית של האלבום</h2>

        <section>
          <label className="ab-q" htmlFor="ab-pages">
            1. כמה דפים יהיו באלבום?
          </label>
          {range ? (
            <>
              <div className="ab-pages">
                <input id="ab-pages" type="range" min={range.min} max={range.max} value={pages} onChange={(e) => setAsked(Number(e.target.value))} data-testid="auto-pages" />
                <button type="button" className="btn btn-sm" onClick={() => setAsked(Math.max(range.min, pages - 1))} aria-label="דף אחד פחות" data-testid="auto-fewer">
                  −
                </button>
                <b data-testid="auto-pages-value">{pages}</b>
                <button type="button" className="btn btn-sm" onClick={() => setAsked(Math.min(range.max, pages + 1))} aria-label="דף אחד יותר" data-testid="auto-extra">
                  +
                </button>
              </div>
              <p className="muted" aria-live="polite" data-testid="auto-say">
                {inside + opening.length} תמונות, בערך {per.toFixed(1)} בדף. {per > 6.2 ? 'צפוף, תמונות קטנות.' : per >= 4 ? 'מאוזן, כמו ברוב האלבומים המודפסים.' : 'אוורירי, תמונות גדולות.'}
                {extra > 0 && price ? (
                  <b className="warn">
                    {' '}
                    {extra} דפים מעבר ל-{included} הכלולים: תוספת של {extra * price} ₪.
                  </b>
                ) : null}
              </p>
            </>
          ) : (
            <p className="warn" data-testid="auto-say">
              {inside + opening.length} תמונות הן יותר מדי לאלבום של עד {most} דפים. בחרו מקור אחר, או הורידו לבבות.
            </p>
          )}
          <label className="ab-src">
            מאיזה תמונות?
            <select value={source} onChange={(e) => choose(e.target.value)} data-testid="auto-source">
              {sources.map((s) => (
                <option key={s.id} value={s.id} disabled={!s.keys.length}>
                  {s.name} ({s.keys.length})
                </option>
              ))}
            </select>
          </label>
        </section>

        <section>
          <p className="ab-q">2. איך ייראה הדף הראשון?</p>
          <div className="ab-designs" role="group" aria-label="עיצוב הדף הראשון">
            {choices.map((c, i) => (
              <button key={c.spread.template + i} type="button" className="ab-design" aria-pressed={i === design} onClick={() => setDesign(i)} data-testid="auto-design">
                <SpreadView spread={c.spread} sizeKey={album.size} ars={guide.ars} base={base} editable={false} mini />
                {c.now ? 'כמו עכשיו' : `עיצוב ${i + 1}`}
              </button>
            ))}
          </div>
          <p className="muted">התמונות בדף הראשון: לחיצה בוחרת תמונה אחת או שתיים. את הכיתוב אפשר לשנות אחר כך בדף עצמו.</p>
          <div className="ab-photos" data-testid="auto-photos">
            {offered.map((k) => (
              <button key={k} type="button" className="bank-photo" aria-pressed={opening.includes(k)} aria-label="תמונה לדף הראשון" onClick={() => pick(k)} data-testid="auto-photo" data-key={k}>
                <img src={`${base}/${k}?s=m`} alt="" loading="lazy" draggable={false} />
                {opening.includes(k) && <span className="pt-tick">✓</span>}
              </button>
            ))}
          </div>
        </section>

        {usedPhotos(album).size > pagePhotos(album.spreads[0]).length && <p className="warn">העיצוב הנוכחי יוחלף. אם לא אהבתם, "↶ ביטול" מחזיר אותו.</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            ביטול
          </button>
          {range && inside > 0 && (
            <button type="button" className="btn btn-white" onClick={() => onBuild(buildAlbum(album, (choices[design] ?? choices[0]).spread, keys, pages, guide))} data-testid="auto-confirm">
              לבנות אלבום של {pages} דפים
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
