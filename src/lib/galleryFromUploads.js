// "יצירת גלריה מהתמונות" (Avira, 2026-12-24): a gallery from the photos the photographers uploaded on their own page — the
// event's names, date, venue and first photographer (as the new-gallery form fills them; the rest is the studio's own
// defaults, given by the gallery Worker), then the event's Drive folder is shared and loaded into it in the background
// (driveUpload.js, as after an upload from the gallery page).

import { filmsApi } from "@/lib/filmsApi";
import { galleryPath } from "@/lib/galleryRoutes";
import { startUpload } from "@/lib/driveUpload";

/** `r` = a red row (galleryMissing.js) with shooters.ready. → the new gallery's address in the system. */
export async function createFromUploads(r) {
  const { count, bytes, folderId } = r.shooters.ready;
  const g = await filmsApi("POST", "/api/admin/galleries", { kind: "photos", coupleName: r.names, date: r.date, venue: r.venue, photographer: r.photographer, eventId: r.id });
  startUpload({
    galleryId: g.id,
    coupleName: g.coupleName || r.names,
    date: r.date,
    eventId: r.id,
    plan: { files: [], groups: [], count: 0, bytes: 0 },
    folderId,
    ready: { count, bytes },
  });
  return galleryPath({ ...g, kind: "photos" });
}
