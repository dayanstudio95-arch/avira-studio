// The galleries' "שלח לזוג" message (template_gallery_link) for the screen — the preview of "המלל לזוג" on the
// galleries page (2026-11-06). Mirrors supabase/functions/_shared/galleryLinkMessage.ts, which renders what is sent
// (the test checks the two give the same text).

export const GALLERY_LINK_TEMPLATE_KEY = "template_gallery_link";

export const DEFAULT_GALLERY_LINK_TEMPLATE = `היי {{names}} 😊
הגלריה מהחתונה שלכם מוכנה! 🎉
לצפייה, הורדה ובחירת תמונות: {{link}}
הגלריה פתוחה עד {{expires}}.
❤ סמנו לב על התמונות לאלבום, וכשסיימתם לחצו "סיימנו לבחור".
👥 לשיתוף עם האורחים — הכפתור "שתפו עם האורחים" בגלריה.
באהבה, אווירה סטודיו`;

// A gallery with no event (2026-12-29, the owner's request): short words for a brit, a birthday and the like — no wedding,
// no album. Shown for approval and editing before every send (PhoneSendDialog.jsx); sent as the text on the screen.
export const GALLERY_SHORT_TEMPLATE_KEY = "template_gallery_link_short";

export const DEFAULT_GALLERY_SHORT_TEMPLATE = `היי {{names}} 😊
התמונות שלכם מוכנות! 🤩
לצפייה ולהורדה: {{link}}
⚠️ הגלריה פתוחה עד {{expires}}. כדאי להוריד את התמונות ולשמור אותן אצלכם.
👥 לשיתוף עם האורחים: הכפתור "שתפו עם האורחים" בגלריה.
תהנו! צוות AVIRA צלמים`;

/** The words' variables for a gallery that has no event: its own names, date and venue. */
export function galleryMessageVars(gallery, link, expiresAt, albumGuideLink = "") {
  const closes = new Date(String(expiresAt || ""));
  const day = Number.isNaN(closes.getTime())
    ? ""
    : new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric", year: "numeric" }).formatToParts(closes);
  const get = (t) => day.find((p) => p.type === t)?.value ?? "";
  const date = /^(\d{4})-(\d{2})-(\d{2})/.exec(gallery.date || "");
  return {
    names: gallery.coupleName || "",
    link,
    expires: day ? `${Number(get("day"))}.${Number(get("month"))}.${get("year")}` : "",
    event_date: date ? `${Number(date[3])}.${Number(date[2])}.${date[1]}` : "",
    venue: gallery.venue || "",
    album_guide_link: albumGuideLink,
  };
}

// A line whose {{variable}} came out empty is dropped; an empty template falls back to the default.
export function renderGalleryLink(template, vars) {
  const tpl = String(template || "").trim() ? String(template) : DEFAULT_GALLERY_LINK_TEMPLATE;
  return tpl
    .split("\n")
    .filter((line) => [...line.matchAll(/\{\{(\w+)\}\}/g)].every((x) => String(vars[x[1]] ?? "").trim()))
    .map((line) => line.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? "")))
    .join("\n")
    .trim();
}
