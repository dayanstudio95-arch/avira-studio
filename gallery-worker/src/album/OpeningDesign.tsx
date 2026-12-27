// The opening page's own design, right under it (Avira, 2026-12-27, the owner's request): what is written, in which
// font and how large, and how the photos and the names share the page. Everything shows on the page at once.
import { FONTS, MAX_TEXT_LENGTH, type AlbumSpread } from '../../shared/album';
import type { Guide } from '../../shared/album-guide';
import { SpreadView } from './SpreadView';

const NAMES = 'guide-names';
const isOwn = (id: string) => id.startsWith('guide-');
const SMALLEST = 0.014;
const LARGEST = 0.12;

export function OpeningDesign({
  spread,
  choices,
  guide,
  base,
  onText,
  onLayout,
}: {
  spread: AlbumSpread;
  choices: { spread: AlbumSpread; on: boolean }[];
  guide: Guide;
  base: string;
  /** `group`: changes in quick succession that are undone together. */
  onText: (s: AlbumSpread, group?: string) => void;
  onLayout: (s: AlbumSpread) => void;
}) {
  const own = spread.texts.filter((t) => isOwn(t.id));
  const names = own.find((t) => t.id === NAMES) ?? own[0];
  const written = own.map((t) => t.text).join(' ');
  // A font without Hebrew letters is offered only when there are none to write.
  const fonts = FONTS.filter((f) => f.hebrew || !/[\u0590-\u05ff]/.test(written));
  const all = (to: (t: AlbumSpread['texts'][number]) => Partial<AlbumSpread['texts'][number]>, group?: string) =>
    onText({ ...spread, texts: spread.texts.map((t) => (isOwn(t.id) ? { ...t, ...to(t) } : t)) }, group);
  const resize = (by: number) => all((t) => ({ size: Math.max(SMALLEST, Math.min(LARGEST, t.size * by)) }), 'size');
  return (
    <section className="ga-opening" aria-label="עיצוב דף הפתיחה" data-testid="ga-opening">
      {own.length > 0 && (
        <div className="ga-texts">
          {own.map((t) => (
            <label key={t.id}>
              {t.id === NAMES ? 'השמות' : 'התאריך'}
              <input
                value={t.text}
                maxLength={MAX_TEXT_LENGTH / 4}
                onChange={(e) => {
                  const text = e.target.value;
                  onText({ ...spread, texts: spread.texts.map((x) => (x.id === t.id ? { ...x, text } : x)) }, t.id);
                }}
                data-testid={t.id}
              />
            </label>
          ))}
          <div className="ga-size" role="group" aria-label="גודל הכיתוב">
            <button type="button" className="ga-round" onClick={() => resize(1 / 1.12)} disabled={!names || names.size <= SMALLEST} aria-label="כיתוב קטן יותר" data-testid="ga-text-smaller">
              −
            </button>
            <span>גודל</span>
            <button type="button" className="ga-round" onClick={() => resize(1.12)} disabled={!names || names.size >= LARGEST} aria-label="כיתוב גדול יותר" data-testid="ga-text-larger">
              +
            </button>
          </div>
        </div>
      )}
      {names && (
        <div className="ga-fonts" role="group" aria-label="הפונט של השמות">
          {fonts.map((f) => (
            <button key={f.family} type="button" style={{ fontFamily: `'${f.family}'` }} aria-pressed={names.font === f.family} title={f.label} onClick={() => all(() => ({ font: f.family }))} data-testid="ga-font" data-font={f.family}>
              {names.text.trim() || f.label}
            </button>
          ))}
        </div>
      )}
      {choices.length > 1 && (
        <div className="ga-layouts" role="group" aria-label="מבנה הדף">
          {choices.map((c, i) => (
            <button key={c.spread.template + i} type="button" aria-pressed={c.on} aria-label={`מבנה ${i + 1}`} onClick={() => !c.on && onLayout(c.spread)} data-testid="ga-layout-choice">
              <SpreadView spread={c.spread} sizeKey={guide.size} ars={guide.ars} base={base} editable={false} mini />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
