// What the couple asked for on the sketch page, above the studio's "עריכת הסקיצה" (Avira, §12קצח). A press opens the page.
import type { Album } from '../../shared/album';
import { pageLabel, sketchState, type SketchAnswer } from '../../shared/sketch';

const day = (at: string) => new Date(at).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', timeZone: 'Asia/Jerusalem' });

export function CoupleNotes({ album, answers, current, onOpen }: { album: Album; answers: SketchAnswer[]; current: number; onOpen: (page: number) => void }) {
  const { notes, approvedAt } = sketchState(album, answers);
  if (approvedAt) return <p className="cn cn-ok" data-testid="couple-approved">✓ הזוג אישר את הסקיצה ב-{day(approvedAt)}. שינוי כאן ידרוש אישור חדש שלהם.</p>;
  if (!notes.length) return null;
  return (
    <section className="cn" aria-label="ההערות של הזוג" data-testid="couple-notes">
      <b>ההערות של הזוג ({notes.length})</b>
      <ul>
        {notes.map((n, i) => (
          <li key={i}>
            <button type="button" disabled={!n.page} aria-current={n.page === current + 1} onClick={() => onOpen(n.page - 1)} data-testid="couple-note">
              <b>{pageLabel(n.page)}</b> <small>{day(n.at)}</small> <span>{n.text}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
