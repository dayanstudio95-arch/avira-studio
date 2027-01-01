// The sketch to show the couple (Avira, 2027-01-01, the owner's request; docs/FEATURES.md §12קצז): the pages of the album
// that was sent. The studio copies this address from the order or the gallery. No tools, no order and no prices; a change
// the studio makes ("עריכת הסקיצה") shows here at once, so the address never has to be sent again.
// Their answer (§12קצח): a note on any page, all sent together, or "מאשרים". Notes not sent yet stay in this browser.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { albumSize, registerTemplates, type Album } from '../../shared/album';
import { makeGuide } from '../../shared/album-guide';
import { MAX_NOTE, pageLabel, sketchState, type SketchAnswer } from '../../shared/sketch';
import { api, ApiError } from '../lib/api';
import { useDialog } from '../lib/dialog';
import { formatDate } from '../lib/format';
import type { WatchData } from '../watch/types';
import { albumFonts } from './loadAlbum';
import { PageViewer } from './PageViewer';
import { SpreadView } from './SpreadView';

/** Instead of the pages: words, and for a gallery with a password the way in. */
type Stop = { text: string; toGallery?: boolean };
type Sketch = { album: Album | null; answers: SketchAnswer[]; studio?: boolean };
type Notes = Record<string, string>;

const day = (at: string) => new Date(at).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', timeZone: 'Asia/Jerusalem' });
const kept = (id: string) => `sketch-notes:${id}`;
function readNotes(id: string): Notes {
  try {
    return JSON.parse(localStorage.getItem(kept(id)) ?? '{}') as Notes;
  } catch {
    return {};
  }
}
const countWords = (n: number) => (n === 1 ? 'ההערה' : `${n} הערות`);

/** A page's note: a button until it is pressed, then a place to write. What they already sent stays above it. */
function NoteBox({ label, text, sent, onText }: { label: string; text: string; sent: { at: string; text: string }[]; onText: (t: string) => void }) {
  const [open, setOpen] = useState(false);
  const shown = open || text !== '';
  return (
    <div className="sk-note">
      {sent.map((n, i) => (
        <p key={i} data-testid="sketch-sent-note">
          <b>ביקשתם ב-{day(n.at)}:</b> {n.text}
        </p>
      ))}
      {shown ? (
        <textarea
          value={text}
          maxLength={MAX_NOTE}
          rows={2}
          autoFocus={open}
          aria-label={`הערה ל${label}`}
          placeholder="מה לשנות בדף הזה?"
          onChange={(e) => onText(e.target.value)}
          onBlur={() => setOpen(false)}
          data-testid="sketch-note"
        />
      ) : (
        <button type="button" className="ga-link" onClick={() => setOpen(true)} data-testid="sketch-add-note">
          ✎ הערה ל{label}
        </button>
      )}
    </div>
  );
}

function Approve({ busy, error, onYes, onClose }: { busy: boolean; error: string; onYes: () => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, onClose);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div ref={box} className="modal" role="dialog" aria-modal="true" aria-labelledby="sk-sure" tabIndex={-1} onClick={(e) => e.stopPropagation()} data-testid="sketch-confirm">
        <h2 id="sk-sure">לאשר את הסקיצה?</h2>
        <p>עברתם על כל הדפים והכול מוצא חן בעיניכם? אחרי האישור נמשיך להכנת האלבום. אם יש משהו לשנות, כתבו קודם הערה לדף.</p>
        {error && <p className="warn">{error}</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="ga-btn" onClick={onClose}>
            עוד לא
          </button>
          <button type="button" className="ga-btn pri" disabled={busy} onClick={onYes} data-testid="sketch-approve-yes">
            {busy ? 'שולחים…' : 'כן, מאשרים'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function SketchPage() {
  const { id = '', studio } = useParams();
  const [data, setData] = useState<WatchData | null>(null);
  const [album, setAlbum] = useState<Album | null>(null);
  const [stop, setStop] = useState<Stop | null>(null);
  const [big, setBig] = useState<number | null>(null);
  const [answers, setAnswers] = useState<SketchAnswer[]>([]);
  const [preview, setPreview] = useState(false);
  const [notes, setNotes] = useState<Notes>({});
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const guide = useMemo(
    () => (data?.photos ? makeGuide({ photos: data.photos.items, sets: data.photos.sets, times: {}, coupleName: data.coupleName, date: formatDate(data.date) }) : null),
    [data],
  );

  useEffect(albumFonts, []);

  useEffect(() => {
    (async () => {
      try {
        // The studio, from the hub: its preview token becomes a cookie, and the address in the bar is the couple's own.
        const pt = new URLSearchParams(window.location.search).get('pt');
        if (pt) window.history.replaceState(window.history.state, '', window.location.pathname);
        const d = await api<WatchData>('GET', `/api/watch/${id}${pt ? `?pt=${encodeURIComponent(pt)}` : ''}`);
        if (d.locked) return setStop({ text: 'הגלריה שלכם מוגנת בסיסמה. היכנסו אליה פעם אחת, ואז פתחו שוב את הקישור לסקיצה.', toGallery: true });
        if (d.role === 'guest') return setStop({ text: 'הסקיצה פתוחה רק בקישור של הזוג.' });
        if (d.expired) return setStop({ text: 'הגלריה נסגרה, ולכן אי אפשר לראות את הסקיצה. כתבו לנו ונעזור.' });
        if (d.kind !== 'photos' || !d.photos) return setStop({ text: 'לגלריה הזו אין אלבום.' });
        const r = await api<Sketch>('GET', `/api/watch/${id}/album/sketch`);
        if (!r.album) return setStop({ text: 'הסקיצה עוד לא מוכנה לצפייה. נעדכן אתכם ברגע שהיא תהיה מוכנה.' });
        document.title = `הסקיצה של האלבום · ${d.coupleName}`;
        setData(d);
        setAlbum(r.album);
        setAnswers(r.answers);
        setPreview(r.studio === true);
        // Only of pages still in the album.
        const was = readNotes(id);
        setNotes(Object.fromEntries(r.album.spreads.flatMap((s) => (was[s.id] ? [[s.id, was[s.id]]] : []))));
      } catch (e) {
        setStop({ text: (e as Error).message });
      }
    })();
  }, [id]);

  if (stop)
    return (
      <div className="screen screen-center">
        <div className="card center" data-testid="sketch-stop">
          <p>{stop.text}</p>
          {stop.toGallery && (
            <a className="btn btn-white" href={studio ? `/${studio}/${id}` : `/watch/${id}`} data-testid="sketch-gallery">
              לגלריה
            </a>
          )}
        </div>
      </div>
    );
  if (!data || !album || !guide) return <div className="screen screen-center muted">פותחים את הסקיצה…</div>;

  // The layouts made for this album travel inside it; without them its pages show as another layout.
  registerTemplates(album.custom);
  const shown = { ...guide, size: album.size };
  const size = albumSize(album.size);
  const state = sketchState(album, answers);
  const written = album.spreads.filter((s) => notes[s.id]?.trim());
  const keep = (next: Notes) => {
    setNotes(next);
    setError('');
    try {
      localStorage.setItem(kept(id), JSON.stringify(next));
    } catch {
      /* a private window: the notes stay on the page */
    }
  };
  const noteFor = (i: number) => {
    const s = album.spreads[i];
    return (
      <NoteBox key={s.id} label={pageLabel(i + 1)} text={notes[s.id] ?? ''} sent={state.notes.filter((n) => n.spread === s.id)} onText={(t) => keep({ ...notes, [s.id]: t })} />
    );
  };
  const send = async (body: object, done: () => void) => {
    setBusy(true);
    setError('');
    try {
      const r = await api<Sketch>('POST', `/api/watch/${id}/album/sketch`, { ...body, rev: album.rev ?? 0 });
      if (r.album) setAlbum(r.album);
      setAnswers(r.answers);
      done();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      // The studio changed the sketch while they were looking: the new one is shown.
      const now = e instanceof ApiError ? (e.data as Sketch | null) : null;
      if (now?.album) {
        setAlbum(now.album);
        setAnswers(now.answers ?? answers);
        setAsking(false);
      }
      setError(e instanceof ApiError ? e.message : 'השליחה לא הצליחה. בדקו את החיבור לאינטרנט ונסו שוב.');
    }
    setBusy(false);
  };
  return (
    <div className="ga" data-testid="sketch-page">
      <main className="ga-main">
        <div className="ga-sent">
          <h1>הסקיצה של האלבום שלכם</h1>
          <p>
            {data.coupleName} · {album.spreads.length === 1 ? 'דף אחד' : `${album.spreads.length} דפים`} · {size.widthCm}×{size.heightCm} ס״מ
          </p>
          {preview && (
            <p className="cn" data-testid="sketch-preview">
              כך הזוג רואה את הסקיצה. זו תצוגה של הסטודיו, ומכאן לא נשלח כלום.
            </p>
          )}
          {state.approvedAt ? (
            <p className="cn cn-ok" role="status" data-testid="sketch-approved">
              ✓ אישרתם את הסקיצה ב-{day(state.approvedAt)}. תודה! נמשיך מכאן ונעדכן אתכם.
            </p>
          ) : state.changed ? (
            <p className="cn" role="status" data-testid="sketch-updated">
              הסקיצה עודכנה מאז שעניתם. עברו עליה שוב, ואז אשרו או כתבו הערות.
            </p>
          ) : (
            state.notes.length > 0 && (
              <p className="cn cn-ok" role="status" data-testid="sketch-notes-sent">
                ✓ קיבלנו את ההערות שלכם. נתקן ונעדכן אתכם.
              </p>
            )
          )}
          <p>לחצו על דף כדי לראות אותו בגדול.{state.approvedAt ? '' : ' רוצים לשנות משהו? כתבו הערה לדף. הכול טוב? לחצו "מאשרים".'}</p>
          <button type="button" className="ga-btn pri" onClick={() => setBig(0)} data-testid="sketch-start">
            לדפדף באלבום
          </button>
        </div>
        <div className="ga-pages">
          {album.spreads.map((s, i) => (
            <figure key={s.id} data-testid="sketch-shown">
              <div className="ga-open">
                <div className="ga-page">
                  <SpreadView spread={s} sizeKey={album.size} ars={guide.ars} base={data.photos!.base} editable={false} />
                </div>
                <button type="button" onClick={() => setBig(i)} aria-label={`דף ${i + 1}: לראות בגדול`} data-testid="sketch-open" />
              </div>
              <figcaption>{pageLabel(i + 1)}</figcaption>
              {noteFor(i)}
            </figure>
          ))}
        </div>
      </main>
      {(written.length > 0 || !state.approvedAt) && (
        <footer className="ga-foot" data-testid="sketch-foot">
          <p role={error ? 'alert' : undefined}>
            {error || (written.length === 0 ? 'עברתם על כל הדפים?' : written.length === 1 ? 'ההערה עוד לא נשלחה' : 'ההערות עוד לא נשלחו')}
          </p>
          {written.length > 0 ? (
            <button type="button" className="ga-btn pri" disabled={busy || preview} onClick={() => send({ notes: written.map((s) => ({ spread: s.id, text: notes[s.id] })) }, () => keep({}))} data-testid="sketch-send">
              {busy ? 'שולחים…' : `לשלוח ${countWords(written.length)}`}
            </button>
          ) : (
            <button type="button" className="ga-btn pri" disabled={preview} onClick={() => setAsking(true)} data-testid="sketch-approve">
              ✓ מאשרים
            </button>
          )}
        </footer>
      )}
      {asking && <Approve busy={busy} error={error} onYes={() => send({ approve: true }, () => setAsking(false))} onClose={() => setAsking(false)} />}
      {big !== null && (
        <PageViewer
          album={album}
          guide={shown}
          base={data.photos!.base}
          page={big}
          onPage={setBig}
          note={noteFor(big)}
          onClose={() => {
            document.querySelectorAll('.ga-pages figure')[big]?.scrollIntoView({ block: 'nearest' });
            setBig(null);
          }}
        />
      )}
    </div>
  );
}
