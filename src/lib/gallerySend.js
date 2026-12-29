import { toast } from "sonner";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/api/supabaseClient";
// Avira's in-app question, as work status asks it (the galleries' @/lib/confirmDialog has no window mounted here).
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { closeFromSend } from "@films-shared/day";
import { filmsApi } from "@/lib/filmsApi";
import { chatIdOf, phoneProblem } from "@/lib/couplePhone";
import { uploadsOf } from "@/lib/galleryUploads";
import { markGallerySentInDrive } from "@/lib/driveUpload";

// "שלח לזוג" from the galleries (Avira, 2026-10-31, the owner's request): the work-status "→ זוג" button's
// send-to-couple function, with the gallery's couple link as the final link — in the gallery's own words since
// 2026-11-02 (template "gallery": template_gallery_link, with the day the gallery closes). Then the event's "לינק סופי"
// is that link, and the function marks it sent, so the work-status row turns green by itself. A gallery is sent through
// the event it is linked to (the couple's names and phone are the event's) — or, with no event in the system (0132, 2026-12-29), to the phone kept
// on the gallery itself, with the gallery's names, date and venue.

/** The wedding's main photographer: the event's "צלם 1" ('' when none). */
export const mainPhotographer = (team) => (Array.isArray(team) ? team.find((m) => m?.role === "photographer1")?.staffMemberName || "" : "");

/** What the galleries list shows of each linked event, by event id: sent to the couple (work status), photographer, venue,
 *  and who uploaded their material (2026-11-06: the dot beside the photo count — work status' photographer squares). */
// Throws when the events could not be read (2026-11-07): "nothing was read" must not look like "nothing was sent" — the
// list would offer every couple "שלח לזוג" again, and the Drive colours would turn the sent folders red. 100 ids a
// request, so a long list never outgrows the address.
export async function eventsInfo(eventIds) {
  const ids = [...new Set(eventIds.filter(Boolean))];
  if (ids.length === 0) return {};
  const chunks = [];
  for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
  const answers = await Promise.all(
    chunks.map((part) => supabase.from("events").select("id, final_done_manual, team, venue, photographer1_done, photographer2_done, video1_done, video2_done").in("id", part)),
  );
  const failed = answers.find((a) => a.error);
  if (failed) throw new Error(failed.error.message || "האירועים לא נקראו");
  const data = answers.flatMap((a) => a.data || []);
  return Object.fromEntries(
    data.map((e) => [
      e.id,
      { sent: e.final_done_manual === true, photographer: mainPhotographer(e.team), venue: e.venue || "", uploads: { photos: uploadsOf(e, "photos"), films: uploadsOf(e, "films") } },
    ])
  );
}

/**
 * Sends the gallery's link to the couple on WhatsApp. `gallery` ({ id, kind, days, expiresAt }): its access days count
 * from the send (2026-11-03) — the message says the new closing day and the gallery gets it once the message went out;
 * work status shows it was sent from the galleries (0109: final_sent_via / final_sent_at / final_sent_gallery).
 * false when nothing was sent, else { expiresAt } — the gallery's closing time now.
 */
export async function sendGalleryToCouple(eventId, link, { gallery = null } = {}) {
  if (!eventId && gallery?.couplePhone) return sendToGalleryPhone(link, gallery);
  const expiresAt = gallery?.days >= 1 ? closeFromSend(gallery.expiresAt, gallery.days, Date.now()) : gallery?.expiresAt;
  if (!eventId) {
    toast.error("צריך לבחור את האירוע של הזוג, או לכתוב בגלריה את הטלפון שלהם");
    return false;
  }
  const { data: ev, error } = await supabase
    .from("events")
    .select("id, couple_names, date, venue, phone_number, final_link, final_done_manual")
    .eq("id", eventId)
    .maybeSingle();
  if (error || !ev) {
    toast.error("האירוע של הגלריה לא נמצא");
    return false;
  }
  if (!ev.phone_number) {
    toast.error("חסר טלפון זוג לאירוע");
    return false;
  }
  const names = ev.couple_names || "הזוג";
  const other = String(ev.final_link || "").trim();
  // Daniel's decision R4 (a second send only after asking), and never overwrite another final link unasked.
  const asks = [];
  if (other && other !== link) asks.push(`ב"לינק סופי" בסטטוס עבודה כתוב קישור אחר:\n${other}\nהוא יוחלף בקישור לגלריה.`);
  if (ev.final_done_manual) asks.push(`${names} כבר סומנו בסטטוס עבודה כמי שקיבלו את הלינק הסופי.`);
  if (asks.length && !(await confirmDialog(`${asks.join("\n\n")}\n\nלשלוח ל${names} את הקישור לגלריה?`))) return false;
  try {
    await base44.functions.invoke("sendToCouple", {
      eventId: ev.id,
      coupleNames: ev.couple_names,
      eventDate: ev.date,
      venue: ev.venue,
      phoneNumber: ev.phone_number,
      finalLink: link,
      template: "gallery",
      expiresAt: expiresAt || null,
    });
  } catch (err) {
    toast.error("שגיאה בשליחה: " + (err?.message || ""));
    return false;
  }
  // After the send: a failed send never leaves the event looking done ("סופי" is green as soon as there is a link).
  const sent = { expiresAt: gallery?.expiresAt };
  // The gallery's folder in Drive turns green (2026-11-06) — in the background, only a folder the system made.
  if (gallery?.id) markGallerySentInDrive(gallery.id);
  if (gallery?.id && expiresAt && expiresAt !== gallery.expiresAt) {
    try {
      sent.expiresAt = (await filmsApi("PUT", `/api/admin/galleries/${gallery.id}`, { expiresAt })).expiresAt;
    } catch (e) {
      toast.warning(`נשלח, אבל תאריך הסגירה של הגלריה לא עודכן: ${e.message}`);
    }
  }
  try {
    await base44.entities.Event.update(ev.id, {
      finalLink: link,
      finalSentVia: "gallery",
      finalSentAt: new Date().toISOString(),
      finalSentGallery: gallery?.id ? `${gallery.kind === "films" ? "films" : "photos"}/${gallery.id}` : null,
    });
  } catch {
    toast.warning(`נשלח ל${names}, אבל הקישור לא נשמר ב"לינק סופי" בסטטוס עבודה`);
    return sent;
  }
  toast.success(`נשלח ל${names} ✅`);
  return sent;
}

// No event: the same message and the same closing-day rule; the gallery itself remembers that it was sent.
async function sendToGalleryPhone(link, gallery) {
  if (phoneProblem(gallery.couplePhone)) {
    toast.error("מספר הטלפון שבגלריה לא תקין");
    return false;
  }
  const names = gallery.coupleName || "הזוג";
  if (gallery.linkSentAt && !(await confirmDialog(`${names} כבר קיבלו את הקישור לגלריה (${gallery.couplePhone}).\n\nלשלוח להם שוב?`))) return false;
  const expiresAt = gallery.days >= 1 ? closeFromSend(gallery.expiresAt, gallery.days, Date.now()) : gallery.expiresAt;
  try {
    await base44.functions.invoke("sendToCouple", {
      coupleNames: gallery.coupleName,
      eventDate: gallery.date || null,
      venue: gallery.venue || "",
      phoneNumber: chatIdOf(gallery.couplePhone),
      finalLink: link,
      template: "gallery",
      expiresAt: expiresAt || null,
    });
  } catch (err) {
    toast.error("שגיאה בשליחה: " + (err?.message || ""));
    return false;
  }
  markGallerySentInDrive(gallery.id);
  const sent = { expiresAt: gallery.expiresAt, linkSentAt: new Date().toISOString() };
  try {
    const saved = await filmsApi("PUT", `/api/admin/galleries/${gallery.id}`, { linkSent: true, ...(expiresAt && expiresAt !== gallery.expiresAt ? { expiresAt } : {}) });
    sent.expiresAt = saved.expiresAt;
    sent.linkSentAt = saved.linkSentAt || sent.linkSentAt;
  } catch (e) {
    toast.warning(`נשלח ל${names}, אבל הסימון ותאריך הסגירה לא נשמרו בגלריה: ${e.message}`);
    return sent;
  }
  toast.success(`נשלח ל${names} ✅`);
  return sent;
}
