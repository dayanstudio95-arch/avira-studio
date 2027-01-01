// The sketch to show the couple (Avira, 2027-01-01, the owner's request; docs/FEATURES.md §12קצז): the pages of the album
// that was sent, to look at only. The studio copies this address from the order or the gallery. No tools, no order and no
// prices; a change the studio makes ("עריכת הסקיצה") shows here at once, so the address never has to be sent again.
import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { albumSize, registerTemplates, type Album } from '../../shared/album';
import { makeGuide } from '../../shared/album-guide';
import { api } from '../lib/api';
import { formatDate } from '../lib/format';
import type { WatchData } from '../watch/types';
import { albumFonts, type AlbumAnswer } from './loadAlbum';
import { PageViewer } from './PageViewer';
import { SpreadView } from './SpreadView';

/** Instead of the pages: words, and for a gallery with a password the way in. */
type Stop = { text: string; toGallery?: boolean };

export function SketchPage() {
  const { id = '', studio } = useParams();
  const [data, setData] = useState<WatchData | null>(null);
  const [album, setAlbum] = useState<Album | null>(null);
  const [stop, setStop] = useState<Stop | null>(null);
  const [big, setBig] = useState<number | null>(null);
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
        const r = await api<AlbumAnswer>('GET', `/api/watch/${id}/album`);
        if (r.album?.status !== 'submitted') return setStop({ text: 'הסקיצה עוד לא מוכנה לצפייה. נעדכן אתכם ברגע שהיא תהיה מוכנה.' });
        document.title = `הסקיצה של האלבום · ${d.coupleName}`;
        setData(d);
        setAlbum(r.album);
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
  return (
    <div className="ga" data-testid="sketch-page">
      <main className="ga-main">
        <div className="ga-sent">
          <h1>הסקיצה של האלבום שלכם</h1>
          <p>
            {data.coupleName} · {album.spreads.length === 1 ? 'דף אחד' : `${album.spreads.length} דפים`} · {size.widthCm}×{size.heightCm} ס״מ
          </p>
          <p>לחצו על דף כדי לראות אותו בגדול, ולדפדף בין הדפים.</p>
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
              <figcaption>{i === 0 ? 'דף הפתיחה' : `דף ${i + 1}`}</figcaption>
            </figure>
          ))}
        </div>
        <p className="ga-sent">רוצים לשנות משהו? כתבו לנו את מספר הדף ומה לשנות.</p>
      </main>
      {big !== null && (
        <PageViewer
          album={album}
          guide={shown}
          base={data.photos!.base}
          page={big}
          onPage={setBig}
          onClose={() => {
            document.querySelectorAll('.ga-pages figure')[big]?.scrollIntoView({ block: 'nearest' });
            setBig(null);
          }}
        />
      )}
    </div>
  );
}
