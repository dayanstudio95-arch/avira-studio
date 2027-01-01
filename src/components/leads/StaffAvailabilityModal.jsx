import React, { useState, useMemo, useEffect, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Loader2, Send, Camera, Video, ArrowRight, Star, ListChecks } from "lucide-react";
import { toast } from "sonner";
import { pauseBetweenSends } from "@/lib/pace";
import { format } from "date-fns";
import { STAFF_JOB_ROLES, AVAILABILITY_SLOT_LABELS, teamRoleSlotsForJobRole } from "@/lib/staffRoles";
import { generateRawToken, hashToken } from "@/lib/albumTokens";
import { pickReplacementCandidates } from "@/lib/staffReplacement";
import SameDayEventsCard from "@/components/events/SameDayEventsCard";
import { sameDayOthers, bookingsByName, bookingText, freeFirst } from "@/lib/sameDayCrew";
import { cleanRequests, isSelf, levelLabel, pretickRequested, requestFor, requestedFirst } from "@/lib/requestedStaff";
import { RequestedTag } from "@/components/events/RequestedStaffBadges";

// Only these two job roles are relevant for an "is a crew member free on this
// date" check — editors/graphic designers aren't booked per-event-date the
// same way, so the role picker deliberately only shows these two (a subset
// of the full STAFF_JOB_ROLES list, not a separate constant).
const AVAILABILITY_ROLES = STAFF_JOB_ROLES.filter((r) => r.value === "photographer" || r.value === "videographer");
const ROLE_ICON = { photographer: Camera, videographer: Video };
// The slot chips beside a ticked name (2026-10-07: "סלבה ערב (צלם 2), ג׳וני צלם ראשי").
const SLOT_CHIP = { photographer1: "ראשי (1)", photographer2: "ערב (2)", videographer: "וידאו 1", videographer2: "וידאו 2" };
// "{{role}}" for one person: the slot picked for them, else their general role.
export function roleLabelFor(staffMember, slot) {
  if (slot && AVAILABILITY_SLOT_LABELS[slot]) return AVAILABILITY_SLOT_LABELS[slot];
  return STAFF_JOB_ROLES.find((r) => r.value === staffMember?.role)?.label || "צלם";
}

function buildDefaultMessage({ roleLabel, eventDate, venue, coupleNames }) {
  const dateStr = eventDate ? format(new Date(eventDate), "d/M/yyyy") : "";
  const parts = [
    `היי! רציתי לבדוק זמינות שלך בתור ${roleLabel}${dateStr ? ` בתאריך ${dateStr}` : ""}${venue ? ` באולם ${venue}` : ""}${coupleNames ? ` (${coupleNames})` : ""}.`,
    "תוכל/י לאשר האם את/ה פנוי/ה?",
  ];
  return parts.join("\n");
}

// Applies the studio-editable template (Settings → תבניות הודעות → "בדיקת
// זמינות צלם/וידאוגרף") if one was saved, substituting the same {{var}}
// placeholders shown as chips there. Falls back to buildDefaultMessage's
// hardcoded string (mirrors the template's own defaultValue) if no template
// was saved yet or the fetch fails.
// `replacement` picks the "מצא מחליף" wording (template_staff_replacement_check) and
// falls back to the ordinary availability template when that one was never saved.
export async function buildMessage({ roleLabel, eventDate, venue, coupleNames, replacement = false }) {
  const dateStr = eventDate ? format(new Date(eventDate), "d/M/yyyy") : "";
  try {
    const keys = replacement
      ? ["template_staff_replacement_check", "template_staff_availability_check"]
      : ["template_staff_availability_check"];
    let tpl = null;
    for (const key of keys) {
      const rows = await base44.entities.AppSetting.filter({ key });
      if (rows?.[0]?.value) { tpl = rows[0].value; break; }
    }
    if (tpl) {
      return tpl
        .replace(/\{\{role\}\}/g, roleLabel || "")
        .replace(/\{\{event_date\}\}/g, dateStr)
        .replace(/\{\{venue\}\}/g, venue || "")
        .replace(/\{\{names\}\}/g, coupleNames || "");
    }
  } catch {
    // fall through to the hardcoded default below
  }
  return buildDefaultMessage({ roleLabel, eventDate, venue, coupleNames });
}

const STATUS_BADGE = {
  pending: { label: "⏳ ממתין", className: "text-yellow-400" },
  available: { label: "✅ פנוי", className: "text-green-400" },
  declined: { label: "❌ לא פנוי", className: "text-red-400" },
};

// Popup opened from the Lead panel's pink "זמינות צלם" button. Two-step flow:
// 1) pick a job role (photographer / videographer)
// 2) pick which staff members with that role get a WhatsApp availability
//    check for this event's date/venue, then send.
//
// Sending now mints a per-staff-member bearer token (same client-side mint+hash
// pattern as the album portal's link generation -- src/lib/albumTokens.js), stores
// only its hash on a new staff_availability_requests row, and appends the raw token
// as a /staff-availability/:token link to the WhatsApp message so the staff member
// can tap available/declined with no login. `existingRequests` (latest row per staff
// member, fetched by the parent) drives the status badges below each name.
export default function StaffAvailabilityModal({
  open,
  onClose,
  onSent,
  staffMembers,
  eventDate,
  venue,
  coupleNames,
  leadId,
  eventId,
  existingRequests,
  onStaffMembersChanged,
  // 2026-09-15 — "מצא מחליף". Non-null switches to replacement mode: everyone in the
  // picked role is pre-ticked except those with a reason not to be (already on this
  // event, booked elsewhere that day, no phone, or `excludeName` — the one who
  // cancelled). `{ jobRole }` skips the role picker; `{}` shows it.
  replacement = null,
  eventTeam = null,
  eventsOnDate = null,
  // 2026-11-11 — "זימון לצלם 2" on a card of "חסר צוות": { jobRole, slot } skips the role picker, and each person
  // ticked gets that slot (still changeable per person).
  initialRole = null,
}) {
  const isReplacement = !!replacement;
  // 'photographer' | 'videographer' | 'favorites' (send flow, combined roles) |
  // 'manage-favorites' (checklist to mark who's a favorite) | null (role picker)
  const [selectedRole, setSelectedRole] = useState(null);
  const [selectedIds, setSelectedIds] = useState(new Set());
  // staffId → team slot ("photographer1"…) picked for that person; none = general role.
  const [slotById, setSlotById] = useState({});
  const [message, setMessage] = useState("");
  const [isSending, setIsSending] = useState(false);
  // Local optimistic overrides for isFavorite so the manage-favorites checklist and the
  // "צלמים מועדפים" shortlist react instantly to a toggle, without waiting for the parent
  // (Leads.jsx) to refetch staffMembers over the network (onStaffMembersChanged is fired
  // in the background so the parent stays in sync for next time too).
  const [favoriteOverrides, setFavoriteOverrides] = useState(new Map());
  // Replacement mode needs to know who is booked that day on OTHER events. The caller
  // may pass `eventsOnDate`; otherwise fetched here, once per open.
  const [fetchedEventsOnDate, setFetchedEventsOnDate] = useState(null);

  // The other weddings that day are shown in every mode since 2026-10-25 (who is booked where).
  useEffect(() => {
    if (!open || eventsOnDate || !eventDate) return;
    let mounted = true;
    base44.entities.Event.filter({ date: eventDate })
      .then((rows) => { if (mounted) setFetchedEventsOnDate(rows || []); })
      .catch(() => { if (mounted) setFetchedEventsOnDate([]); });
    return () => { mounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, eventDate]);

  // Who the couple asked for (2027-01-01), read fresh on every open — the event's, else the lead's (the database keeps
  // them equal, 0133). null = not read yet.
  const [requested, setRequested] = useState(null);
  const preticked = useRef(null);
  useEffect(() => {
    if (!open) return;
    preticked.current = null;
    setRequested(null);
    if (!eventId && !leadId) { setRequested([]); return; }
    let mounted = true;
    (eventId ? base44.entities.Event : base44.entities.Lead)
      .filter({ id: eventId || leadId }, undefined, 1, "id, requested_staff")
      .then((rows) => { if (mounted) setRequested(cleanRequests(rows?.[0]?.requestedStaff)); })
      .catch(() => { if (mounted) setRequested([]); });
    return () => { mounted = false; };
  }, [open, eventId, leadId]);

  // Jump straight to the role when the caller already knows it.
  useEffect(() => {
    if (open && isReplacement && replacement?.jobRole) handlePickRole(replacement.jobRole);
    else if (open && !isReplacement && initialRole?.jobRole) handlePickRole(initialRole.jobRole);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isReplacement, replacement?.jobRole, initialRole?.jobRole]);
  // A person's slot: the one picked for him, else the slot the window was opened for (null = picked off).
  const slotOf = (s) =>
    Object.prototype.hasOwnProperty.call(slotById, s.id)
      ? slotById[s.id] || undefined
      : initialRole?.slot && teamRoleSlotsForJobRole(s.role).includes(initialRole.slot)
        ? initialRole.slot
        : undefined;

  useEffect(() => {
    if (!open) {
      // Reset on close so re-opening always starts fresh from the role picker.
      setSelectedRole(null);
      setSelectedIds(new Set());
      setSlotById({});
      setMessage("");
      setIsSending(false);
      setFavoriteOverrides(new Map());
      setFetchedEventsOnDate(null);
    }
  }, [open]);

  const staffMembersWithFavorites = useMemo(
    () => (staffMembers || []).map((s) => (favoriteOverrides.has(s.id) ? { ...s, isFavorite: favoriteOverrides.get(s.id) } : s)),
    [staffMembers, favoriteOverrides]
  );

  const manageStaff = useMemo(
    () => staffMembersWithFavorites.filter((s) => AVAILABILITY_ROLES.some((r) => r.value === s.role)),
    [staffMembersWithFavorites]
  );

  const sameDay = useMemo(() => sameDayOthers(eventsOnDate || fetchedEventsOnDate || [], { date: eventDate, eventId }), [eventsOnDate, fetchedEventsOnDate, eventDate, eventId]);
  const bookings = useMemo(() => bookingsByName(sameDay), [sameDay]);

  const roleStaff = useMemo(() => {
    if (!selectedRole || selectedRole === "manage-favorites") return [];
    if (selectedRole === "favorites") {
      return staffMembersWithFavorites.filter((s) => s.isFavorite && AVAILABILITY_ROLES.some((r) => r.value === s.role));
    }
    return staffMembersWithFavorites.filter((s) => s.role === selectedRole);
  }, [selectedRole, staffMembersWithFavorites]);

  // Replacement mode: why each person is (not) pre-ticked. Recomputed when the
  // same-day events arrive, and the pre-selection follows it.
  const candidates = useMemo(() => {
    if (!isReplacement || !selectedRole || selectedRole === "favorites" || selectedRole === "manage-favorites") return null;
    return pickReplacementCandidates({
      staffMembers: staffMembersWithFavorites,
      jobRole: selectedRole,
      eventTeam: eventTeam || [],
      eventsOnDate: eventsOnDate || fetchedEventsOnDate || [],
      eventId,
      eventDate,
      excludeName: replacement?.excludeName || null,
    });
  }, [isReplacement, selectedRole, staffMembersWithFavorites, eventTeam, eventsOnDate, fetchedEventsOnDate, eventId, eventDate, replacement?.excludeName]);
  const reasonFor = (staffId) => candidates?.find((c) => c.staff.id === staffId)?.reason || null;

  useEffect(() => {
    if (!candidates) return;
    setSelectedIds(new Set(candidates.filter((c) => c.preselected).map((c) => c.staff.id)));
  }, [candidates]);

  // The plain check opens with them ticked — once per role picked, so a name he unticked stays unticked. Waits for the
  // other weddings of that day: someone booked there is not ticked. (Replacement mode ticks everyone free already.)
  const dayKnown = !!(eventsOnDate || fetchedEventsOnDate || !eventDate);
  useEffect(() => {
    if (!open || isReplacement || !selectedRole || selectedRole === "manage-favorites" || !requested || !dayKnown || !roleStaff.length) return;
    if (preticked.current === selectedRole) return;
    preticked.current = selectedRole;
    const ids = pretickRequested({ staffList: roleStaff, requests: requested, team: eventTeam || [], bookings, askedIds: (existingRequests || []).map((r) => r.staffMemberId) });
    if (ids.length) setSelectedIds((prev) => new Set([...prev, ...ids]));
  }, [open, isReplacement, selectedRole, requested, dayKnown, roleStaff, bookings, eventTeam, existingRequests]);

  const handlePickRole = async (roleValue) => {
    preticked.current = null;
    setSelectedRole(roleValue);
    setSelectedIds(new Set());
    // {{role}} stays in the text and is filled per person when sending (roleLabelFor).
    setSlotById({});
    setMessage(buildDefaultMessage({ roleLabel: "{{role}}", eventDate, venue, coupleNames })); // instant fallback while the saved template loads
    const msg = await buildMessage({ roleLabel: "{{role}}", eventDate, venue, coupleNames, replacement: isReplacement });
    setMessage(msg);
  };

  const toggleFavorite = async (staffMember) => {
    const nextValue = !staffMember.isFavorite;
    setFavoriteOverrides((prev) => new Map(prev).set(staffMember.id, nextValue));
    try {
      await base44.entities.StaffMember.update(staffMember.id, { isFavorite: nextValue });
      onStaffMembersChanged?.();
    } catch {
      setFavoriteOverrides((prev) => new Map(prev).set(staffMember.id, !nextValue));
      toast.error("שגיאה בעדכון מועדפים");
    }
  };

  const toggleStaff = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    const withPhone = roleStaff.filter((s) => s.phoneNumber);
    setSelectedIds((prev) => (prev.size === withPhone.length ? new Set() : new Set(withPhone.map((s) => s.id))));
  };

  const latestStatusFor = (staffId) => existingRequests?.find((r) => r.staffMemberId === staffId)?.status;

  // Mints a per-target bearer token, stores only its hash on a new
  // staff_availability_requests row (append-only -- re-asking a staff member creates a
  // fresh row rather than mutating any prior answer), then sends the WhatsApp message
  // with the raw token appended as a link. Token creation happens before the send so a
  // WhatsApp failure never leaves an unreachable row with no way to resend.
  const sendToTarget = async (staffMember) => {
    const rawToken = generateRawToken();
    const tokenHash = await hashToken(rawToken);
    await base44.entities.StaffAvailabilityRequest.create({
      // Nullable since migration 0063: a request can stand on an event alone.
      leadId: leadId || null,
      eventId: eventId || null,
      staffMemberId: staffMember.id,
      staffNameSnapshot: staffMember.name,
      role: selectedRole === "favorites" ? staffMember.role : selectedRole,
      teamRole: slotOf(staffMember) || null,
      eventDateSnapshot: eventDate || null,
      venueSnapshot: venue || null,
      coupleNamesSnapshot: coupleNames || null,
      tokenHash,
    });
    const link = `${window.location.origin}/staff-availability/${rawToken}`;
    const text = message.replace(/\{\{role\}\}/g, roleLabelFor(staffMember, slotOf(staffMember)));
    return base44.functions.invoke("sendWhatsAppMessage", { to: staffMember.phoneNumber, message: `${text}\n\n${link}` });
  };

  const handleSend = async () => {
    const targets = roleStaff.filter((s) => selectedIds.has(s.id) && s.phoneNumber);
    if (targets.length === 0) {
      toast.error("בחר/י לפחות איש צוות אחד עם מספר טלפון");
      return;
    }
    if (!message.trim()) {
      toast.error("יש להזין תוכן הודעה");
      return;
    }
    setIsSending(true);
    try {
      // One after another with a short pause (AUTO-12) — not all at once.
      const results = [];
      for (const [i, s] of targets.entries()) {
        if (i > 0) await pauseBetweenSends();
        try {
          results.push({ status: "fulfilled", value: await sendToTarget(s) });
        } catch (reason) {
          results.push({ status: "rejected", reason });
        }
      }
      const failed = results.filter((r) => r.status === "rejected" || r.value?.data?.error);
      if (failed.length === 0) {
        toast.success(`נשלחה בדיקת זמינות ל-${targets.length} אנשי צוות`);
        onSent?.();
      } else if (failed.length < targets.length) {
        toast.error(`נשלח ל-${targets.length - failed.length} מתוך ${targets.length}, חלק נכשלו`);
        onSent?.();
      } else {
        toast.error("השליחה נכשלה");
      }
    } catch (error) {
      toast.error("שגיאה בשליחה");
    } finally {
      setIsSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose?.()}>
      <DialogContent dir="rtl" className="bg-gray-900 border-gray-700 text-white max-w-md">
        <DialogHeader>
          <DialogTitle className="text-right flex items-center gap-2">
            {selectedRole && (
              <button
                type="button"
                onClick={() => setSelectedRole(null)}
                className="text-gray-400 hover:text-white"
                title="חזרה"
              >
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
            {selectedRole === "manage-favorites" ? "בחירת מועדפים" : isReplacement ? "🔁 מצא מחליף" : "זמינות צלם"}
          </DialogTitle>
        </DialogHeader>

        {!selectedRole ? (
          <div className="space-y-2 py-2">
            {requested?.length > 0 && (
              <div className="flex flex-wrap gap-1.5" data-testid="asked-by-couple">
                {requested.map((r) => <RequestedTag key={r.staffMemberId || r.name} request={r}>{`הזוג ביקש: ${r.name} · ${levelLabel(r.level)}`}</RequestedTag>)}
              </div>
            )}
            <p className="text-sm text-gray-400 mb-3">
              {isReplacement ? "מי ביטל? בחר/י את התפקיד — כולם בתפקיד יסומנו, חוץ ממי שכבר משובץ באותו יום" : "בחר/י תפקיד כדי לראות את אנשי הצוות"}
            </p>
            {AVAILABILITY_ROLES.map((r) => {
              const Icon = ROLE_ICON[r.value];
              return (
                <Button
                  key={r.value}
                  onClick={() => handlePickRole(r.value)}
                  className="w-full flex items-center justify-center gap-2 bg-pink-600 hover:bg-pink-700 text-white font-semibold py-5 rounded-xl"
                >
                  {Icon && <Icon className="w-4 h-4" />}
                  {r.label}
                </Button>
              );
            })}
            {!isReplacement && <div className="pt-2 mt-2 border-t border-gray-700/50 space-y-2">
              <Button
                onClick={() => handlePickRole("favorites")}
                className="w-full flex items-center justify-center gap-2 bg-amber-500 hover:bg-amber-600 text-gray-900 font-semibold py-5 rounded-xl"
              >
                <Star className="w-4 h-4 fill-gray-900" />
                צלמים מועדפים
              </Button>
              <Button
                onClick={() => setSelectedRole("manage-favorites")}
                variant="outline"
                className="w-full flex items-center justify-center gap-2 border-amber-500/40 bg-transparent text-amber-400 hover:bg-amber-500/10 font-semibold py-5 rounded-xl"
              >
                <ListChecks className="w-4 h-4" />
                בחירת מועדפים
              </Button>
            </div>}
          </div>
        ) : selectedRole === "manage-favorites" ? (
          <div className="space-y-3 py-2">
            <p className="text-sm text-gray-400">
              סמנו אילו צלמים/וידאוגרפים הם מועדפים (אלו שבשימוש קבוע יותר) -- הבחירה נשמרת אוטומטית ומשמשת את כפתור
              &quot;צלמים מועדפים&quot;.
            </p>
            <div className="max-h-64 overflow-y-auto space-y-1.5 border border-gray-700/50 rounded-xl p-2">
              {manageStaff.length === 0 ? (
                <p className="text-sm text-gray-400 text-center py-4">אין אנשי צוות מוגדרים</p>
              ) : (
                manageStaff.map((s) => {
                  const Icon = ROLE_ICON[s.role];
                  return (
                    <label
                      key={s.id}
                      className="flex items-center justify-between gap-2 p-2 rounded-lg hover:bg-gray-800 cursor-pointer"
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={!!s.isFavorite}
                          onChange={() => toggleFavorite(s)}
                          className="w-4 h-4 accent-amber-500"
                        />
                        {Icon && <Icon className="w-3.5 h-3.5 text-gray-400" />}
                        <span className="text-sm text-white">{s.name}</span>
                      </div>
                      {s.isFavorite && <Star className="w-3.5 h-3.5 text-amber-400 fill-amber-400" />}
                    </label>
                  );
                })
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3 py-2">
            {roleStaff.length === 0 ? (
              <p className="text-sm text-gray-400 text-center py-4">
                {selectedRole === "favorites"
                  ? 'אין עדיין צלמים מסומנים כמועדפים -- לחצו על "בחירת מועדפים" כדי לסמן'
                  : "אין אנשי צוות עם תפקיד זה"}
              </p>
            ) : (
              <>
                <SameDayEventsCard others={sameDay} />
                <div className="flex items-center justify-between">
                  <span className="text-sm text-gray-400">
                    {selectedIds.size} מתוך {roleStaff.filter((s) => s.phoneNumber).length} נבחרו
                  </span>
                  <button type="button" onClick={toggleAll} className="text-sm text-pink-400 hover:text-pink-300">
                    {selectedIds.size === roleStaff.filter((s) => s.phoneNumber).length ? "נקה הכל" : "בחר הכל"}
                  </button>
                </div>
                <div className="max-h-52 overflow-y-auto space-y-1.5 border border-gray-700/50 rounded-xl p-2">
                  {requestedFirst(freeFirst(roleStaff, bookings), requested).map((s, i, list) => {
                    const request = requestFor(s, requested);
                    // the people booked elsewhere that day come last, under a heading (2026-10-25)
                    const busyText = bookingText(bookings, s.name);
                    const firstBusy = busyText && !request && (i === 0 || !bookingText(bookings, list[i - 1].name) || !!requestFor(list[i - 1], requested));
                    return (
                    <div key={s.id}>
                    {firstBusy && <div className="px-2 pt-1 text-[11px] text-gray-500">כבר משובצים באותו יום:</div>}
                    <label
                      className={`flex items-center justify-between gap-2 p-2 rounded-lg ${
                        s.phoneNumber ? "hover:bg-gray-800 cursor-pointer" : "opacity-50 cursor-not-allowed"
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          disabled={!s.phoneNumber}
                          checked={selectedIds.has(s.id)}
                          onChange={() => toggleStaff(s.id)}
                          className="w-4 h-4 accent-pink-600"
                        />
                        <span className="text-sm text-white">
                          {s.name}
                          {request && <span className="mt-0.5 block"><RequestedTag request={request} /></span>}
                          {request && isSelf(s.name) && <span className="block text-[11px] text-gray-400">זה אתה, אפשר לשבץ בלי לשלוח הודעה</span>}
                          {busyText && <span className="block text-[11px] text-amber-400/90">{busyText}</span>}
                        </span>
                        {s.isFavorite && <Star className="w-3 h-3 text-amber-400 fill-amber-400 shrink-0" />}
                      </div>
                      {!s.phoneNumber ? (
                        <span className="text-xs text-gray-500">אין טלפון</span>
                      ) : reasonFor(s.id) && !selectedIds.has(s.id) && !busyText ? (
                        <span className="text-xs text-amber-400/90">{reasonFor(s.id)}</span>
                      ) : (
                        latestStatusFor(s.id) && (
                          <span className={`text-xs ${STATUS_BADGE[latestStatusFor(s.id)]?.className || "text-gray-500"}`}>
                            {STATUS_BADGE[latestStatusFor(s.id)]?.label || latestStatusFor(s.id)}
                          </span>
                        )
                      )}
                    </label>
                    {selectedIds.has(s.id) && teamRoleSlotsForJobRole(s.role).length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pb-1.5 ps-8">
                        <span className="text-[11px] text-gray-400">תפקיד:</span>
                        {teamRoleSlotsForJobRole(s.role).map((slot) => {
                          const on = slotOf(s) === slot;
                          return (
                            <button
                              key={slot}
                              type="button"
                              onClick={() => setSlotById((m) => ({ ...m, [s.id]: on ? null : slot }))}
                              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                                on ? "border-pink-400 bg-pink-500/20 text-pink-200" : "border-gray-600 text-gray-300 hover:border-pink-400/60"
                              }`}
                            >
                              {SLOT_CHIP[slot] || slot}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    </div>
                    );
                  })}
                </div>
                <div>
                  <label className="text-xs text-gray-400 mb-1 block">תוכן ההודעה שתישלח</label>
                  <textarea
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    rows={4}
                    className="w-full bg-gray-800 border border-gray-700 rounded-lg p-2 text-sm text-white resize-none"
                  />
                  <p className="mt-1 text-[11px] text-gray-400">
                    {"{{role}}"} יוחלף אצל כל אחד בתפקיד שסימנת לו (בלי תפקיד: צלם / צלם וידאו).
                  </p>
                  {(() => {
                    const first = roleStaff.find((s) => selectedIds.has(s.id));
                    if (!first || !message.includes("{{role}}")) return null;
                    const line = message.replace(/\{\{role\}\}/g, roleLabelFor(first, slotOf(first))).split("\n")[0];
                    return <p className="mt-1 rounded-md bg-gray-800/70 px-2 py-1 text-[11px] text-gray-300">לדוגמה ל{first.name}: {line}</p>;
                  })()}
                </div>
              </>
            )}
          </div>
        )}

        {selectedRole && roleStaff.length > 0 && (
          <DialogFooter>
            <Button
              onClick={handleSend}
              disabled={isSending || selectedIds.size === 0}
              className="w-full flex items-center justify-center gap-2 bg-pink-600 hover:bg-pink-700 disabled:bg-pink-800 text-white font-semibold py-3 rounded-xl"
            >
              {isSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              שלח בדיקת זמינות ל-{selectedIds.size}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
