// The album's order and sketch behind "סקיצה מהבחירה" in the gallery's choice window (2026-12-29, §12קפא). What the
// couple chose becomes a design by albumFromChoice.js; here it is read from the gallery and Drive, and saved.
import { supabase } from "@/api/supabaseClient";
import { base44 } from "@/api/base44Client";
import { filmsApi } from "./filmsApi";
import { readDriveFiles } from "./googleDrive";
import { chapterMap, docFromChoice, readChoice } from "./albumFromChoice";
import { loadChapterSettings } from "./albumStudioSettings";

/** The couple's newest album order and its design → { orderId, designId }, each null when there is none. */
export async function findSketch(eventId) {
  const { data: orders, error } = await supabase.from("album_orders").select("id").eq("event_id", eventId).order("created_at", { ascending: false }).limit(1);
  if (error) throw new Error("לא הצלחנו לבדוק אם יש לזוג הזמנת אלבום. נסו שוב.");
  const orderId = orders?.[0]?.id || null;
  if (!orderId) return { orderId: null, designId: null };
  const { data: design, error: failed } = await supabase.from("album_designs").select("id").eq("album_order_id", orderId).maybeSingle();
  if (failed) throw new Error("לא הצלחנו לבדוק אם יש לזוג סקיצה. נסו שוב.");
  return { orderId, designId: design?.id || null };
}

/**
 * A new design from the couple's choice. `data` = the gallery's photo list (GET /api/admin/galleries/:id/photos).
 * The order is made (when there is none) only after every photo was read, so a failure leaves nothing half made.
 * An order that has a design already is left as it is. → { orderId, existed, count, missing, cameraOffsets }
 */
export async function createSketch({ galleryId, eventId, coupleName, data, onProgress }) {
  const { chapters } = await loadChapterSettings();
  const choice = readChoice(data, chapters);
  if (!choice.photos.length) throw new Error("התמונות של הגלריה לא נמצאות ב-Google Drive, ולכן אי אפשר לפתוח מהן סקיצה.");
  const { assets, missing } = await readDriveFiles(choice.photos.map((p) => p.id), { onProgress });
  if (!assets.length) throw new Error("לא הצלחנו לקרוא את התמונות מ-Google Drive. בדקו שהתיקייה משותפת לכל מי שיש לו את הקישור.");
  const [event] = await base44.entities.Event.filter({ id: eventId });
  const found = await findSketch(eventId); // again: somebody may have opened one meanwhile
  if (found.designId) return { orderId: found.orderId, existed: true };
  const orderId = found.orderId || (await base44.entities.AlbumOrder.create({ eventId, workflowStatus: "draft", paymentStatus: "unpaid" })).id;
  const doc = docFromChoice({ choice, assets, names: event?.coupleNames || coupleName, date: event?.date || "", galleryId });
  const { data: { user } } = await supabase.auth.getUser();
  const { error } = await supabase.from("album_designs").insert({ album_order_id: orderId, doc, created_by: user?.id });
  if (error) throw new Error("שמירת הסקיצה נכשלה. נסו שוב.");
  return { orderId, existed: false, count: assets.length, missing: missing.length + choice.notInDrive, cameraOffsets: doc.cameraOffsets };
}

/** What the couple added to their choice since the design was made → { assets, chapterOf, missing }. */
export async function newInChoice(doc, chapters) {
  const data = await filmsApi("GET", `/api/admin/galleries/${doc.fromGallery}/photos`);
  const known = new Set(doc.assets.map((a) => a.id));
  const added = readChoice(data, chapters).photos.filter((p) => !known.has(p.id));
  const { assets, missing } = await readDriveFiles(added.map((p) => p.id));
  const got = new Set(assets.map((a) => a.id));
  return { assets, chapterOf: chapterMap(added.filter((p) => got.has(p.id))), missing: missing.length };
}
