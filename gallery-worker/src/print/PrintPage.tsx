import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { downloadZip } from 'client-zip';
import { albumSize, type Album } from '../../shared/album';
import { api } from '../lib/api';
import { canStreamToDisk } from '../photos/zip';
import { canRenderFullSize, loadAlbumFonts, renderSpread, type PhotoSource } from './render';

// /print/<token>: the print shop downloads the album's spreads without logging in.
// Avira, 2026-12-08 (the owner: "like it always was, like the second example"): the same page as a regular album
// order's print-shop link (Avira's /print-access/<token>, AlbumPrintAccess.jsx) — the couple's names, the date,
// "הורדת כל הקבצים (ZIP)" and "או: הורדת הקבצים אחד-אחד (001.jpg, 002.jpg…)", the same colours and the same file
// names. The one difference: a designed album has no files yet, so each spread is built here from the original photos
// (renderSpread, full size, 300 DPI) as the download reaches it, and the progress says "מכין קבצים… 3/30".
// Nothing big is held in memory on Chrome/Edge: the ZIP is written straight to the file the print shop picks.
// The studio's own export (StudioPrint → PrintExport, page ranges, preview) is unchanged.

interface PrintData {
  coupleName: string;
  studioName: string;
  date?: string;
  album: Album;
  base: string;
}

type SavePicker = (o: { suggestedName: string; types?: { description: string; accept: Record<string, string[]> }[] }) => Promise<{ createWritable: () => Promise<WritableStream> }>;

const canStream = canStreamToDisk();

/** "2026-06-16" → "16 ביוני 2026" (as the regular page shows it); any other text as it is. */
function formatDate(value?: string): string {
  if (!value) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return value;
  try {
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString('he-IL', { year: 'numeric', month: 'long', day: 'numeric' });
  } catch {
    return value;
  }
}

/** 1 → "001.jpg": the regular link's names, in album order. */
export const numberedName = (n: number) => `${String(n).padStart(3, '0')}.jpg`;

function zipNameOf(coupleName: string) {
  return `${coupleName.replace(/[^֐-׿a-zA-Z0-9\-_ ]/g, '').trim() || 'album'}.zip`;
}

// The regular page's colours (Tailwind gray-950 / gray-900 / gray-800 / gray-400, yellow-400).
const C = { page: '#030712', card: '#111827', border: '#1f2937', muted: '#9ca3af', dim: '#6b7280', yellow: '#facc15', yellowHover: '#eab308', ink: '#111827', red: '#f87171', green: '#4ade80', amber: '#fcd34d' };

const pageStyle: React.CSSProperties = { minHeight: '100dvh', background: C.page, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1.5rem', fontFamily: 'var(--font-body)' };
const cardStyle: React.CSSProperties = { maxWidth: '28rem', width: '100%', background: C.card, border: `1px solid ${C.border}`, borderRadius: '1rem', padding: '2rem', textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '1.25rem', color: '#fff' };

function FileDownIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M12 18v-6" />
      <path d="m9 15 3 3 3-3" />
    </svg>
  );
}

function Spinner({ size = 20, color = 'currentColor' }: { size?: number; color?: string }) {
  return <span aria-hidden="true" style={{ width: size, height: size, borderRadius: '50%', border: `2px solid ${color}`, borderTopColor: 'transparent', display: 'inline-block', animation: 'fm-spin 0.9s linear infinite' }} />;
}

export function PrintPage() {
  const { token = '' } = useParams();
  const [data, setData] = useState<PrintData | null>(null);
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [downloadError, setDownloadError] = useState('');
  const [downloadDone, setDownloadDone] = useState(false);
  const [lowRes, setLowRes] = useState(0);
  const [hover, setHover] = useState(false);
  const busy = useRef(false);

  useEffect(() => {
    api<PrintData>('GET', `/api/print/${token}`)
      .then((d) => {
        setData(d);
        document.title = `${d.coupleName} · הורדה לדפוס`;
      })
      .catch((e: Error) => setError(e.message || 'קישור לא תקין'));
  }, [token]);

  const supported = useMemo(() => {
    if (!data) return true;
    const size = albumSize(data.album.size);
    return canRenderFullSize(size.spreadPx[0], size.spreadPx[1]);
  }, [data]);

  const source: PhotoSource | null = data ? { full: (k) => `${data.base}/${k}?s=full`, fallback: (k) => `${data.base}/${k}?s=l` } : null;

  const start = () => {
    busy.current = true;
    setDownloading(true);
    setDownloadError('');
    setDownloadDone(false);
    setLowRes(0);
  };
  const finish = () => {
    busy.current = false;
    setDownloading(false);
  };

  /** Builds spread n (1-based) at print size. */
  const build = async (n: number) => {
    const res = await renderSpread(data!.album.spreads[n - 1], data!.album, source!);
    if (res.lowRes.length) setLowRes((x) => x + res.lowRes.length);
    return res.blob;
  };

  const handleZip = async () => {
    if (!data || busy.current) return;
    start();
    try {
      const zipName = zipNameOf(data.coupleName);
      // Ask where to save first — the picker needs the click's user activation.
      const handle = canStream ? await (window as unknown as { showSaveFilePicker: SavePicker }).showSaveFilePicker({ suggestedName: zipName, types: [{ description: 'ZIP', accept: { 'application/zip': ['.zip'] } }] }) : null;
      const total = data.album.spreads.length;
      setProgress({ done: 0, total });
      await loadAlbumFonts(data.album);
      async function* entries() {
        for (let n = 1; n <= total; n++) {
          const blob = await build(n);
          yield { name: numberedName(n), input: blob, lastModified: new Date() };
          setProgress({ done: n, total });
        }
      }
      const zip = downloadZip(entries());
      if (handle) {
        await zip.body!.pipeTo(await handle.createWritable());
      } else {
        // No streaming to disk in this browser — the "one by one" link below is the safe path for a big album.
        const url = URL.createObjectURL(await zip.blob());
        const a = document.createElement('a');
        a.href = url;
        a.download = zipName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
      setDownloadDone(true);
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') setDownloadError((e as Error)?.message || 'שגיאה בהורדת הקבצים'); // AbortError = picker closed
    } finally {
      finish();
    }
  };

  const handleOneByOne = async () => {
    if (!data || busy.current) return;
    start();
    try {
      const total = data.album.spreads.length;
      setProgress({ done: 0, total });
      await loadAlbumFonts(data.album);
      for (let n = 1; n <= total; n++) {
        const blob = await build(n);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = numberedName(n);
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        setProgress({ done: n, total });
        await new Promise((r) => setTimeout(r, 600));
      }
      setDownloadDone(true);
    } catch (e) {
      setDownloadError((e as Error)?.message || 'שגיאה בהורדת הקבצים');
    } finally {
      finish();
    }
  };

  if (error) {
    return (
      <div style={pageStyle} dir="rtl">
        <div style={{ ...cardStyle, gap: '0.75rem' }} data-testid="print-error">
          <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke={C.red} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ margin: '0 auto' }} aria-hidden="true">
            <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
            <path d="M12 9v4" />
            <path d="M12 17h.01" />
          </svg>
          <h1 style={{ fontSize: '1.125rem', fontWeight: 700, margin: 0 }}>לא ניתן להציג את הקישור</h1>
          <p style={{ color: C.muted, fontSize: '0.875rem', margin: 0 }}>{error}</p>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div style={pageStyle} dir="rtl">
        <Spinner size={40} color={C.yellow} />
      </div>
    );
  }

  const date = formatDate(data.date);

  return (
    <div style={pageStyle} dir="rtl">
      <div style={cardStyle} data-testid="print-shop">
        <h1 style={{ fontSize: '1.25rem', fontWeight: 700, margin: 0 }} data-testid="print-couple">{data.coupleName || 'הזמנת אלבום'}</h1>
        {date && <p style={{ color: C.muted, fontSize: '0.875rem', margin: 0 }} data-testid="print-date">{date}</p>}

        {!supported ? (
          <p style={{ color: C.red, fontSize: '0.875rem', margin: 0 }}>הדפדפן או המכשיר הזה לא יכול לבנות קבצים בגודל הדפסה. פתחו את הקישור בכרום במחשב.</p>
        ) : (
          <>
            {downloading && progress.total > 0 && (
              <p style={{ color: C.muted, fontSize: '0.875rem', margin: 0 }} data-testid="print-progress">
                מכין קבצים... {progress.done}/{progress.total}
                <br />
                <span style={{ fontSize: '0.75rem', color: C.dim }}>הקבצים נבנים מהתמונות המקוריות. השאירו את הדף פתוח עד הסוף.</span>
              </p>
            )}
            {downloadError && <p style={{ color: C.red, fontSize: '0.875rem', margin: 0 }}>{downloadError}</p>}
            {downloadDone && (
              <p style={{ color: C.green, fontSize: '0.875rem', margin: 0 }} data-testid="print-done">
                ✓ ההורדה הושלמה
              </p>
            )}
            {lowRes > 0 && (
              <p style={{ color: C.amber, fontSize: '0.75rem', margin: 0 }}>
                ב-{lowRes} תמונות הדפדפן לא הצליח לקרוא את הקובץ המקורי (למשל HEIC), ונעשה שימוש בגרסה מוקטנת. כדאי לעדכן את הסטודיו.
              </p>
            )}
            <button
              type="button"
              disabled={downloading}
              onClick={handleZip}
              onMouseEnter={() => setHover(true)}
              onMouseLeave={() => setHover(false)}
              data-testid="print-zip"
              style={{ width: '100%', height: '3rem', border: 0, borderRadius: '0.375rem', background: hover && !downloading ? C.yellowHover : C.yellow, color: C.ink, fontSize: '1rem', fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem', cursor: downloading ? 'default' : 'pointer', opacity: downloading ? 0.6 : 1, fontFamily: 'inherit' }}
            >
              {downloading ? <Spinner /> : <FileDownIcon />}
              {downloading ? 'מוריד...' : 'הורדת כל הקבצים (ZIP)'}
            </button>
            <button
              type="button"
              disabled={downloading}
              onClick={handleOneByOne}
              data-testid="print-one-by-one"
              style={{ width: '100%', background: 'none', border: 0, color: C.muted, fontSize: '0.875rem', textDecoration: 'underline', cursor: downloading ? 'default' : 'pointer', opacity: downloading ? 0.5 : 1, fontFamily: 'inherit', padding: 0 }}
            >
              או: הורדת הקבצים אחד-אחד (<bdi dir="ltr">001.jpg, 002.jpg…</bdi>)
            </button>
            {!canStream && <p style={{ fontSize: '0.75rem', color: C.dim, margin: 0 }}>לאלבום גדול מומלץ להוריד מ-Chrome או Edge, או להשתמש בהורדה אחד-אחד.</p>}
          </>
        )}
      </div>
    </div>
  );
}
