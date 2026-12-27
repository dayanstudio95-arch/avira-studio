// What the album page (AlbumPage.tsx) and the album strip in the gallery (AlbumLive.tsx) both read of a couple's album.
import { FONTS_URL, type Album } from '../../shared/album';
import { canGuide, makeGuide, type Guide, type GuidePlanRow } from '../../shared/album-guide';
import { formatDate } from '../lib/format';
import type { PublicPhotos } from '../watch/types';

/** The studio's album numbers (fix plan P53): its extra-page price and included pages, null when not set. */
export type AlbumOrdering = { extraSpreadPrice: number | null; includedSpreads: number | null; status: string };

/** GET /api/watch/:id/album. `guide`: the album built chapter by chapter (Avira 0126): on for this couple, each chapter's
 * numbers, and when the photos were taken. */
export type AlbumAnswer = { album: Album | null; ordering?: AlbumOrdering | null; guide?: { on: boolean; plan: GuidePlanRow[]; times: Record<string, number> } };

/** The chapters of this couple's album, or null when it is not built chapter by chapter. An album built this way goes on
 * that way even after the studio switched it off for new ones. */
export function guideFor(r: AlbumAnswer, photos: PublicPhotos, couple: { coupleName: string; date: string }): Guide | null {
  if (!r.guide || !(r.guide.on || r.album?.guided) || !canGuide(photos.items, photos.sets)) return null;
  return makeGuide({
    photos: photos.items,
    sets: photos.sets,
    times: r.guide.times,
    plan: r.guide.plan,
    included: r.ordering?.includedSpreads,
    coupleName: couple.coupleName,
    date: formatDate(couple.date),
  });
}

/** The album's fonts load only where an album shows, so the rest of the site stays light. */
export function albumFonts() {
  if (document.querySelector('link[data-album-fonts]')) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = FONTS_URL;
  l.dataset.albumFonts = '1';
  document.head.appendChild(l);
}
