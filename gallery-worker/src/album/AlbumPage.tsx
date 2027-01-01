import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { autoAlbum, usedPhotos, type Album } from '../../shared/album';
import { adoptAlbum, canGuide, chosenCount, dropEmpty, freePages, heartsInOrder, makeGuide, startAlbum, type Guide } from '../../shared/album-guide';
import type { SketchAnswer } from '../../shared/sketch';
import { api, ApiError } from '../lib/api';
import { formatDate } from '../lib/format';
import type { WatchData } from '../watch/types';
import { AlbumEditor } from './AlbumEditor';
import { ClosingNote, GuidedAlbum } from './GuidedAlbum';
import { albumFonts, guideFor, type AlbumAnswer, type AlbumOrdering } from './loadAlbum';
import { albumSettled } from './settled';

const OPENED_WORDS = 'האלבום נפתח לעריכה אצל הזוג, ולכן העריכה כאן נעצרה. אפשר להמשיך אחרי שישלחו אותו.';
const ORDER_PENDING = 'ההזמנה עוד לא נפתחה. נסו שוב בעוד כמה דקות, או פנו לסטודיו.';

/**
 * The address of the album's order in the studio's portal. P57: when there is none yet (sending the album made it
 * only half way), the album is sent again — that makes the order; an album not sent yet stays as it is.
 */
async function orderUrl(id: string): Promise<string> {
  try {
    return (await api<{ url: string }>('GET', `/api/watch/${id}/album/order`)).url;
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 404) throw e;
  }
  const r = await api<{ orderPending?: boolean }>('POST', `/api/watch/${id}/album/submit`, {});
  if (r.orderPending) throw new Error(ORDER_PENDING);
  return (await api<{ url: string }>('GET', `/api/watch/${id}/album/order`)).url;
}

/** /<studio>/<gallery>/album: loads the gallery and the couple's draft (creating the first draft from their hearts). */
export function AlbumPage() {
  const { id = '', studio } = useParams();
  const navigate = useNavigate();
  // From the gallery's "האלבום שלכם": the album itself, at the page of the photo that was open there.
  const [look, setLook] = useState((useLocation().state as { look?: string } | null)?.look);
  const [data, setData] = useState<WatchData | null>(null);
  const [album, setAlbum] = useState<Album | null>(null);
  const [favs, setFavs] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  // A studio with album orders: sending leads on to the order (product, cover, engraving, payment) in the studio's
  // album portal, and pages above the included ones cost the studio's own price (none set: no pages above them).
  // Otherwise "send" goes to the studio.
  const [ordering, setOrdering] = useState<AlbumOrdering | null>(null);
  // A closed gallery (P57): its album page leads on to the order when there is one ('' = none).
  // The album built chapter by chapter (GuidedAlbum.tsx); null = this couple has the full editor only. `offer`: they have
  // no album yet, or one from the full editor they may keep; `advanced`: they went on to the full editor from it.
  const [guide, setGuide] = useState<Guide | null>(null);
  const [offer, setOffer] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  // "עריכת הסקיצה" (§12קעז): opened from the album's order in the hub (?edit=1), with the studio's preview token.
  const [editing] = useState(() => new URLSearchParams(window.location.search).get('edit') === '1');
  // "עריכת הסקיצה": what the couple asked for on the sketch page (§12קצח).
  const [answers, setAnswers] = useState<SketchAnswer[]>([]);
  const [closedOrder, setClosedOrder] = useState<string | null>(null);
  // When each photo was taken: the order of the editor's automatic album and of its pages (§12קצו).
  const [times, setTimes] = useState<Record<string, number>>({});
  const story = useMemo(
    () => (data?.photos ? makeGuide({ photos: data.photos.items, sets: data.photos.sets, times, coupleName: data.coupleName, date: formatDate(data.date) }) : null),
    [data, times],
  );

  useEffect(albumFonts, []);

  useEffect(() => {
    (async () => {
      try {
        // The studio, from the hub: its preview token becomes a cookie for this browser, and the address loses it.
        const pt = new URLSearchParams(window.location.search).get('pt');
        if (pt) window.history.replaceState(window.history.state, '', `${window.location.pathname}${editing ? '?edit=1' : ''}`);
        await albumSettled(id);
        const d = await api<WatchData>('GET', `/api/watch/${id}${pt ? `?pt=${encodeURIComponent(pt)}` : ''}`);
        if (editing) {
          const r = await api<AlbumAnswer & { album: Album; photos: NonNullable<WatchData['photos']> }>('GET', `/api/watch/${id}/album/studio`);
          document.title = `${d.coupleName} · עריכת הסקיצה`;
          const g = r.album.guided ? guideFor(r, r.photos, d) : null;
          setData({ ...d, photos: r.photos });
          setAnswers(r.answers ?? []);
          setFavs(new Set(d.favorites ?? []));
          setOrdering(r.ordering ?? null);
          setTimes(r.guide?.times ?? {});
          setGuide(g);
          setAlbum(g ? adoptAlbum(r.album, g) : r.album);
          return;
        }
        if (d.locked) throw new Error('הגלריה מוגנת בסיסמה. פתחו אותה קודם מהקישור שקיבלתם.');
        if (d.role === 'guest') throw new Error('עיצוב האלבום זמין רק בקישור של הזוג');
        if (d.expired) {
          // The order (product, cover, payment) lives on after the gallery closes.
          setClosedOrder(await orderUrl(id).catch(() => ''));
          return;
        }
        if (d.kind !== 'photos' || !d.photos) throw new Error('לגלריה הזו אין אלבום');
        setData(d);
        setFavs(new Set(d.favorites ?? []));
        const r = await api<AlbumAnswer>('GET', `/api/watch/${id}/album`);
        setOrdering(r.ordering ?? null);
        setTimes(r.guide?.times ?? {});
        const g = guideFor(r, d.photos, d);
        if (g) {
          setGuide(g);
          // Nothing in it (never started, or started over): the opening screen, with the hearts there are now.
          const blank = !r.album || (r.album.guided && r.album.status === 'draft' && chosenCount(r.album) === 0);
          const start = blank ? { ...startAlbum(g, d.favorites ?? [], freePages({ size: g.size }, r.ordering)), rev: r.album?.rev } : null;
          // Whoever came to see the photos they already marked sees them, not the explanation first.
          setOffer(start ? look === undefined || chosenCount(start) === 0 : !r.album?.guided && r.album?.status === 'draft');
          // A draft from before the pages followed the photos had empty ones waiting; a sent album stays as it was sent.
          const kept = () => (r.album!.status === 'draft' ? dropEmpty(adoptAlbum(r.album!, g)) : adoptAlbum(r.album!, g));
          setAlbum(start ?? (r.album!.guided ? kept() : r.album!));
          return;
        }
        if (r.album) setAlbum(r.album);
        else {
          // First visit: a draft from the hearts, in the wedding's order when the gallery's sets tell it (Avira
          // §12קפא), else as they appear in the gallery.
          const hearts = d.photos.items.filter((p) => (d.favorites ?? []).includes(p.key));
          const { items, sets } = d.photos;
          const times = r.guide?.times ?? {};
          const story = canGuide(items, sets)
            ? heartsInOrder(makeGuide({ photos: items, sets, times, coupleName: d.coupleName, date: formatDate(d.date) }), hearts.map((p) => p.key), times)
            : null;
          const byKey = new Map(hearts.map((p) => [p.key, p]));
          const draft = autoAlbum(story ? story.keys.map((k) => byKey.get(k)!) : hearts, d.coupleName, formatDate(d.date), undefined, story?.cover);
          try {
            const saved = await api<{ album: Album }>('PUT', `/api/watch/${id}/album`, { album: draft, rev: 0 });
            setAlbum(saved.album);
          } catch (e) {
            // The partner opened it first: their draft is the album.
            const current = e instanceof ApiError && e.status === 409 ? (e.data?.album as Album | null | undefined) : undefined;
            if (!current) throw e;
            setAlbum(current);
          }
        }
      } catch (e) {
        setError((e as Error).message);
      }
    })();
    // `look` only says how the page was entered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, editing]);

  const favorite = async (key: string) => {
    const r = await api<{ favorites: string[] }>('POST', `/api/watch/${id}/fav`, { key, on: true });
    setFavs(new Set(r.favorites));
  };

  const goToOrder = async () => {
    window.location.assign(await orderUrl(id));
  };

  if (closedOrder !== null)
    return (
      <div className="screen screen-center">
        <div className="card center" data-testid="album-closed">
          <p>הגלריה נסגרה</p>
          {closedOrder && (
            <a className="btn btn-white" href={closedOrder} data-testid="closed-go-order">
              להמשך ההזמנה
            </a>
          )}
        </div>
      </div>
    );

  if (error)
    return (
      <div className="screen screen-center">
        <div className="card center">{error}</div>
      </div>
    );
  if (!data || !album || !story) return <div className="screen screen-center muted">מכינים את האלבום…</div>;

  const opened = () => setError(OPENED_WORDS);
  // Straight to the photos, not to the cover again.
  const back = () => navigate(studio ? `/${studio}/${id}` : `/watch/${id}`, { state: { entered: true } });

  if (guide && offer) {
    const old = album.guided ? 0 : usedPhotos(album).size;
    const fresh = album.guided ? album : { ...startAlbum(guide, [...favs], freePages({ size: guide.size }, ordering)), rev: album.rev };
    const marked = chosenCount(fresh);
    return (
      <div className="ga ga-start" data-testid="ga-start">
        <div>
          <h1>בונים את האלבום שלכם</h1>
          <ClosingNote closes={data.expiresAt} />
          <ol>
            <li>עוברים פרק אחרי פרק ובוחרים תמונות לאלבום, כמה שבא לכם.</li>
            <li>התמונות מסתדרות לבד בדפים. ב"האלבום שלכם" רואים אותם, ומשנים מה שרוצים בגרירה.</li>
            <li>כשהכול מוכן, שולחים לנו.</li>
          </ol>
          <p>
            {ordering ? `האלבום כולל עד ${freePages(fresh, ordering)} דפים. ` : ''}הכול נשמר לבד, ואפשר לעצור ולהמשיך מתי שנוח.
          </p>
          {marked > 0 && <p>{marked === 1 ? 'תמונה אחת שכבר סימנתם בלב כבר נמצאת באלבום.' : `${marked} תמונות שכבר סימנתם בלב כבר נמצאות באלבום.`}</p>}
          <button
            type="button"
            className="ga-btn pri wide"
            onClick={() => {
              setAlbum(fresh);
              setLook(undefined);
              setOffer(false);
            }}
            data-testid="ga-begin"
          >
            {old > 0 ? 'להתחיל מחדש, בדרך הפשוטה' : 'מתחילים'}
          </button>
          {old > 0 && (
            <>
              <button
                type="button"
                className="ga-btn wide"
                onClick={() => {
                  setGuide(null);
                  setOffer(false);
                }}
                data-testid="ga-keep"
              >
                להמשיך את האלבום שהתחלתם ({old} תמונות)
              </button>
              <p className="ga-soft">התחלה מחדש מחליפה את האלבום שהתחלתם ברגע שתסמנו את התמונה הראשונה.</p>
            </>
          )}
          <button type="button" className="ga-link" onClick={back}>
            → לגלריה
          </button>
        </div>
      </div>
    );
  }

  if (guide && album.guided && !advanced)
    return (
      <GuidedAlbum
        galleryId={id}
        guide={guide}
        base={data.photos!.base}
        initial={album}
        onFavorites={(keys) => setFavs(new Set(keys))}
        heartsLocked={Boolean(data.choiceDoneAt)}
        closes={data.expiresAt}
        ordering={ordering}
        onOrder={goToOrder}
        onBack={back}
        onAdvanced={(a) => {
          setAlbum(a);
          setAdvanced(true);
          window.scrollTo({ top: 0 });
        }}
        onReplaced={(a) => (editing && a.status !== 'submitted' ? opened() : !a.guided && setAlbum(a))}
        studio={editing ? { coupleName: data.coupleName, answers } : undefined}
        look={look}
      />
    );

  return (
    <AlbumEditor
      galleryId={id}
      coupleName={data.coupleName}
      dateText={formatDate(data.date)}
      base={data.photos!.base}
      photos={data.photos!.items}
      sets={data.photos!.sets}
      story={story}
      favorites={favs}
      onFavorite={favorite}
      initial={album}
      onBack={back}
      onGuide={
        guide && album.guided
          ? (a) => {
              setAlbum(editing ? adoptAlbum(a, guide) : dropEmpty(adoptAlbum(a, guide)));
              setAdvanced(false);
              window.scrollTo({ top: 0 });
            }
          : undefined
      }
      ordering={ordering}
      onOrder={goToOrder}
      studio={editing ? { onOpened: opened, answers } : undefined}
    />
  );
}
