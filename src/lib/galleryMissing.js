import { coupleMatches, withAmpersand } from "@films-shared/names";
import { dateKey } from "@/lib/dates";
import { uploadsOf } from "@/lib/galleryUploads";

// The weddings with no gallery yet (Avira, 2026-11-07, the owner's request; 2026-11-09: red rows inside the galleries
// list, in their month, today's weddings too — no strip above it any more): the weddings that already happened (up to
// and including today, Israel time) with a photographer on the team, not sent to the couple yet (work status "→ זוג",
// e.g. a Pixieset link) and with no photo gallery: none linked to the event, and no unlinked one with the couple's names
// on that day. A gallery in the trash does not count. Only from November 2026: before it the galleries went out on
// Pixieset. Pure — tested in scripts/test-whatsapp-bot.mjs.

export const MISSING_FROM = "2026-11-01";

/** The events columns the list needs. */
export const MISSING_EVENT_FIELDS = "id, date, couple_names, venue, team, photographer1_done, photographer2_done, final_done_manual";

const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

/**
 * `events`: rows with MISSING_EVENT_FIELDS; `galleries`: the galleries list (kind, eventId, coupleName, date, deletedAt);
 * `today`: Israel's day ('YYYY-MM-DD'). Oldest first: { id, date, names, venue, daysAgo, uploads }.
 */
export function missingGalleries(events, galleries, today, from = MISSING_FROM) {
  const photos = (galleries || []).filter((g) => g?.kind === "photos" && !g.deletedAt);
  const linked = new Set(photos.map((g) => g.eventId).filter(Boolean));
  const unlinked = photos.filter((g) => !g.eventId);
  return (events || [])
    .map((ev) => ({ ev, day: dateKey(ev?.date) }))
    .filter(({ ev, day }) => {
      if (!day || day < from || day > today) return false;
      if (ev.final_done_manual === true || linked.has(ev.id) || !uploadsOf(ev, "photos")) return false;
      return !unlinked.some((g) => dateKey(g.date) === day && coupleMatches(ev.couple_names || "", g.coupleName || ""));
    })
    .map(({ ev, day }) => ({
      id: ev.id,
      date: day,
      names: withAmpersand(String(ev.couple_names || "")),
      venue: String(ev.venue || "").trim(),
      daysAgo: daysBetween(day, today),
      uploads: uploadsOf(ev, "photos"),
      photographer: String((Array.isArray(ev.team) ? ev.team : []).find((m) => m?.role === "photographer1")?.staffMemberName || "").trim(),
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.names.localeCompare(b.names));
}

/** "היום" / "אתמול" / "לפני יומיים" / "לפני 5 ימים". */
export function agoText(days) {
  if (days <= 0) return "היום";
  if (days === 1) return "אתמול";
  if (days === 2) return "לפני יומיים";
  return `לפני ${days} ימים`;
}

/**
 * What the photographers uploaded from their own page (2026-12-24, photographer_uploads rows of one event) for its red
 * row: { people: [{ role, label, name, count, state: "done" | "adding" | "going" | "none" | "elsewhere" }], ready: { count, bytes, folderId } |
 * null, missing: [names still to come] }; null when none of them did (the row stays as it was). `ready` = a gallery can
 * be made: someone finished. `up` = uploadsOf(...): a photographer marked on work status without an upload here (his
 * photos came another way) is not waited for.
 */
export function shooterUploads(up, rows) {
  if (!up || !rows?.length) return null;
  const roleOfLabel = { "צלם 1": "photographer1", "צלם 2": "photographer2" };
  const people = up.items.map((i) => {
    const role = roleOfLabel[i.label];
    const row = rows.find((r) => r.role === role && String(r.photographer_name || "").trim() === i.name);
    // Photos went up after he finished: "הוספת תמונות" that is on its way, or stopped half way.
    const adding = Boolean(row?.finished_at) && Date.parse(row.last_upload_at) > Date.parse(row.finished_at);
    const state = adding ? "adding" : row?.finished_at ? "done" : row ? "going" : i.done ? "elsewhere" : "none";
    return { role, label: i.label, name: i.name || i.label, count: Number(row?.photo_count) || 0, state };
  });
  const finished = rows.filter((r) => r.finished_at && r.photo_count > 0);
  return {
    people,
    ready: finished.length
      ? { count: finished.reduce((s, r) => s + r.photo_count, 0), bytes: finished.reduce((s, r) => s + (Number(r.total_bytes) || 0), 0), folderId: finished[0].event_folder_id }
      : null,
    missing: people.filter((p) => ["none", "going", "adding"].includes(p.state)).map((p) => p.name),
  };
}

/** "1,300 תמונות" / "באמצע העלאה" / "עוד לא העלה" / "אצל הסטודיו". */
export function shooterText(p) {
  if (p.state === "done" || p.state === "adding") return `${p.count === 1 ? "תמונה אחת" : `${p.count.toLocaleString("he-IL")} תמונות`}${p.state === "adding" ? ", מוסיף עוד" : ""}`;
  return p.state === "going" ? "באמצע העלאה" : p.state === "elsewhere" ? "החומרים אצלך" : "עוד לא העלה";
}
