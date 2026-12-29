// "סקיצה מהבחירה" (2026-12-29, the owner's request; docs/FEATURES.md §12קפא): the couple's choice in their gallery
// becomes a design in the sketch editor, with nothing downloaded or uploaded: the gallery's photos already live in the
// studio's Drive. The gallery's sets are the album's chapters, a photo hearted in the teaser goes to its own chapter,
// and a camera whose clock was off by whole hours is moved to the others' (gallery-worker/shared/wedding.ts).
// Pure (choiceSketch.js reads and saves); tested in scripts/test-whatsapp-bot.mjs.
import { cameraOf, chapterOfSet, clockShifts, NOT_ALBUM, TEASER } from "../../gallery-worker/shared/wedding";
import { emptyDoc, sortAssets } from "./albumDesign";

/** The gallery's chapter ids → the sketch editor's (albumChapters.js). */
const STUDIO_ID = { party: "dancing" };

/** The studio's chapter a set belongs to: the same name, else the chapter the name speaks of; null when it has none. */
export function chapterForSet(name, chapters) {
  const same = chapters.find((c) => c.label.trim() === String(name || "").trim());
  if (same) return same.id;
  const known = chapterOfSet(String(name || ""))?.id;
  const id = STUDIO_ID[known] || known;
  return chapters.some((c) => c.id === id) ? id : null;
}

const driveId = (ref) => (/^g:([A-Za-z0-9_-]{10,})$/.exec(String(ref || "")) || [])[1] || null;
const NEAR = 30 * 60000;

/**
 * What the couple chose, ready for the editor. `data` = the gallery's photo list as the studio gets it (sets, items,
 * favorites) → { photos: [{ id, name, chapterId }], cameraOffsets, notInDrive }. `id` = the Drive file. The same photo
 * hearted in the teaser and in its chapter comes once.
 */
export function readChoice(data, chapters) {
  const sets = data?.sets || [];
  const setName = Object.fromEntries(sets.map((s) => [s.id, s.name]));
  const items = data?.items || [];
  const nameOf = (i) => setName[i.set] || "";
  const own = items.filter((i) => !TEASER.test(nameOf(i)) && !NOT_ALBUM.test(nameOf(i)));
  const favs = new Set(data?.favorites || []);
  const cameraOffsets = clockShifts(items, sets);
  const rightTime = (i) => (i.t ? i.t + (cameraOffsets[cameraOf(i.name)] || 0) * 60000 : null);
  const known = own.map((i) => ({ i, t: rightTime(i), c: chapterForSet(nameOf(i), chapters) })).filter((x) => x.c);

  const chosen = items.filter((i) => favs.has(i.key) && !i.hidden && !NOT_ALBUM.test(nameOf(i)));
  const isTeaser = (i) => TEASER.test(nameOf(i));
  const twinOf = (i) => own.find((o) => i.t && o.t === i.t && Math.abs((o.ar || 1.5) - (i.ar || 1.5)) < 0.02);
  const chosenKeys = new Set(chosen.map((i) => i.key));
  const photos = [];
  let notInDrive = 0;
  for (const i of chosen) {
    const twin = isTeaser(i) ? twinOf(i) : null;
    if (twin && chosenKeys.has(twin.key)) continue;
    const id = driveId(i.ref);
    if (!id) {
      notInDrive++;
      continue;
    }
    let chapterId = chapterForSet(nameOf(twin || i), chapters);
    const t = rightTime(i);
    if (!chapterId && t) {
      // No chapter of its own (a teaser photo, a set with another name): the one that was going on when it was taken.
      let gap = NEAR;
      for (const k of known) {
        const d = k.t ? Math.abs(k.t - t) : Infinity;
        if (d < gap) {
          gap = d;
          chapterId = k.c;
        }
      }
    }
    photos.push({ id, name: i.name, chapterId });
  }
  return { photos, cameraOffsets, notInDrive };
}

export const chapterMap = (photos) => Object.fromEntries(photos.filter((p) => p.chapterId).map((p) => [p.id, p.chapterId]));

/** The new design: the photos in the order they were taken, their chapters marked, the pages still empty. */
export function docFromChoice({ choice, assets, names, date, galleryId }) {
  const used = new Set(assets.map((a) => a.camera));
  const cameraOffsets = Object.fromEntries(Object.entries(choice.cameraOffsets).filter(([c]) => used.has(c)));
  return {
    ...emptyDoc({ assets: sortAssets(assets, cameraOffsets), names, date, spreads: 30 }),
    cameraOffsets,
    chapterOf: chapterMap(choice.photos),
    fromGallery: galleryId,
  };
}

/** "השעון של AVIRA-E תוקן: שעה אחורה" — for the toast; "" when no clock was moved. */
export function clockNote(cameraOffsets) {
  return Object.entries(cameraOffsets || {})
    .filter(([, m]) => m)
    .map(([camera, m]) => {
      const h = Math.abs(m) / 60;
      return `השעון של ${camera} תוקן: ${h === 1 ? "שעה" : h === 2 ? "שעתיים" : `${h} שעות`} ${m < 0 ? "אחורה" : "קדימה"}`;
    })
    .join(" · ");
}
