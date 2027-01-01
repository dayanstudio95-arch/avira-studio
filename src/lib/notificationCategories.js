// Which menu entry a notification "belongs to" (2026-09-24).
//
// The owner asked for a count next to each menu item that has news: "a contract was
// signed → 1 next to לידים; an album update → 1 next to הזמנות אלבומים". The bell
// already holds every notification; this file only says which menu row each type
// lights up. A type that maps to nothing (technical failures, backups) stays in the bell
// alone — a failed backup is not "news on the Payments page".
//
// Keyed by notification.type as written by the Edge Functions / triggers:
//   contract_signed              0026_notifications_trigger.sql
//   whatsapp_hot_lead            _shared/whatsappStudioAlerts.ts
//   whatsapp_return_reminder     _shared/whatsappHousekeeping.ts ("מתי לחזור אליהם")
//   album_*                      album-portal/index.ts
//   staff_availability_response  respond-staff-availability-public/index.ts
// A new type is one line here and it appears in the menu; nothing else to touch.
export const NAV_ROUTE_BY_NOTIFICATION_TYPE = {
  contract_signed: "/Leads",
  contract_viewed: "/Leads", // get-lead-public: the couple opened the contract (2026-10-13)
  whatsapp_hot_lead: "/chat", // the merged chat screen (2026-10-07); ChatApp marks these read
  album_round_approved: "/AlbumOrders",
  album_revision_requested: "/AlbumOrders",
  album_transfer_proof_uploaded: "/AlbumOrders",
  album_design_client_edits: "/AlbumOrders",
  album_pixieset_favorites_done: "/AlbumOrders", // pixieset-favorites-notify (2026-10-29)
  album_designed_by_couple: "/AlbumOrders", // the couple sent the album they designed in their gallery (0096)
  album_sketch_approved: "/AlbumOrders", // the couple approved the sketch on its page (gallery Worker, 0135)
  album_sketch_notes: "/AlbumOrders", // the couple wrote notes on the sketch's pages (gallery Worker, 0135)
  album_choice_changed: "/AlbumOrders", // album-portal: the couple changed their choice before paying (2026-12-08)
  album_payment_choice: "/AlbumOrders", // album-portal: the couple asked to pay in bit / cash, or went back to a transfer (0129)
  films_gallery_locked: "/photos", // a gallery locked after too many wrong passwords (gallery Worker)
  gallery_choice_done: "/photos", // the couple pressed "סיימנו לבחור" in their gallery (gallery-choice-notify, 0099)
  gallery_album_closing: "/photos", // the gallery closes within a week and the couple's album is not sent (0127)
  films_link_broken: "/photos", // Studio Plan's film-link check (films are off in Avira; kept for the same code)
  staff_availability_response: "/StaffScheduling",
  staff_film_ready: "/VideoEditing", // editor-portal: the editor pasted a film's link (2026-11-06)
  staff_film_fix: "/VideoEditing", // editor-portal: "עשיתי תיקונים" — a corrected film to send (2026-11-06)
  staff_photos_uploaded: "/photos", // photographer-portal: a photographer finished uploading a wedding (2026-12-24)
  staff_photos_problem: "/photos", // photographer-portal: a full / disconnected Drive stops the photographers' uploads
  meeting_reminder: "/Meetings",
  whatsapp_return_reminder: "/chat",
};

export function navRouteForNotification(type) {
  if (typeof type !== "string") return null;
  return NAV_ROUTE_BY_NOTIFICATION_TYPE[type] || null;
}

// { "/Leads": 1, "/AlbumOrders": 2 } — unread only, routes with zero left out.
export function unreadCountsByRoute(notifications) {
  const out = {};
  for (const n of notifications || []) {
    if (n?.isRead) continue;
    const route = navRouteForNotification(n?.type);
    if (!route) continue;
    out[route] = (out[route] || 0) + 1;
  }
  return out;
}

// The unread notifications that a visit to `route` should mark as read.
export function unreadNotificationsForRoute(notifications, route) {
  if (!route) return [];
  return (notifications || []).filter((n) => !n?.isRead && navRouteForNotification(n?.type) === route);
}

// The bell's tabs (2026-10-07, the owner: one long list was too crowded). Pure — PART 38.
export const NOTIFICATION_TABS = [
  { key: "all", label: "הכל", icon: "" },
  { key: "whatsapp", label: "וואטסאפ", icon: "💬" },
  { key: "staff", label: "צוות", icon: "👥" },
  { key: "contracts", label: "חוזים", icon: "✍️" },
  { key: "albums", label: "אלבומים", icon: "📒" },
  { key: "system", label: "מערכת", icon: "⚙️" },
];

export function notificationTab(type) {
  const t = String(type || "");
  if (t.startsWith("whatsapp_")) return "whatsapp";
  if (t.startsWith("staff_")) return "staff";
  if (t.startsWith("contract_")) return "contracts";
  if (t.startsWith("album_")) return "albums";
  return "system"; // backups, failures, meeting reminders, anything new
}

// A small emoji per notification, so the kind reads at a glance.
export function notificationEmoji(type) {
  const t = String(type || "");
  if (t.endsWith("_failed") || t === "staff_photos_problem") return "⚠️";
  if (t === "staff_photos_uploaded") return "📸";
  if (t === "whatsapp_hot_lead") return "🔥";
  if (t === "contract_viewed") return "👁";
  if (t === "whatsapp_opt_out") return "🚫";
  if (t === "meeting_reminder" || t === "whatsapp_return_reminder") return "⏰";
  if (t === "whatsapp_disconnected") return "🔌";
  if (t === "whatsapp_reconnected") return "✅";
  if (t === "ai_recovered") return "✅";
  return NOTIFICATION_TABS.find((x) => x.key === notificationTab(t))?.icon || "🔔";
}

// "היום" / "אתמול" / "קודם" by Israel date.
export function notificationDayGroup(iso, now = new Date()) {
  if (!iso) return "earlier";
  const day = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });
  const today = day(now);
  const yesterday = day(new Date(now.getTime() - 86400000));
  const d = day(iso);
  return d === today ? "today" : d === yesterday ? "yesterday" : "earlier";
}

// "הוואטסאפ לא מחובר למערכת" / "הוואטסאפ חזר לעבוד" (2026-12-08, _shared/whatsappHealth.ts): red / green in the bell,
// and a click opens Settings → אינטגרציות (the WhatsApp panel: status, QR).
export const CONNECTION_SETTINGS_URL = "/Settings?tab=integrations";
export function connectionTone(n) {
  if (n?.type === "whatsapp_disconnected") return "down";
  if (n?.type === "whatsapp_reconnected") return "up";
  return null;
}

// A staff availability answer in the bell (2026-10-09, the owner's request): green when the
// person is free, red when not. The answer is in the title the server writes
// ("<name> פנוי/ה — <couple>" / "<name> לא פנוי/ה — <couple>").
export function availabilityAnswer(n) {
  if (n?.type !== "staff_availability_response") return null;
  const t = String(n.title || "");
  if (t.includes("לא פנוי")) return "declined";
  if (t.includes("פנוי")) return "available";
  return null;
}
