// "הזוג ביקש" (2027-01-01, the owner's design; 0133): which photographers the couple asked for, and how much —
// "חייב" (promised) or "אם אפשר". Marked once, on the event or its lead, and shown wherever crew is booked or asked:
// the crew window, the pickers, the availability checks and the event lists. Shown to the studio only. Pure.
import { eventDay } from "./missingTeam";
import { isPlaceholder } from "./sameDayCrew";

export const REQUEST_LEVELS = [
  { value: "must", label: "חייב" },
  { value: "prefer", label: "אם אפשר" },
];
export const levelLabel = (level) => (level === "prefer" ? "אם אפשר" : "חייב");

const nm = (s) => String(s || "").trim();
const canBeAsked = (s) => (s?.role === "photographer" || s?.role === "videographer") && nm(s.name) && !isPlaceholder(s.name);

/** "אני (דניאל)" — the owner's own row on the staff list: booked straight, never sent an availability check by itself. */
export const isSelf = (staffName) => /^אני(\s|$|\()/.test(nm(staffName));

/** The list as saved → clean: named people only, each once, a known level. */
export function cleanRequests(list) {
  const seen = new Set();
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    const name = nm(r?.name);
    const key = r?.staffMemberId || name;
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push({ staffMemberId: r.staffMemberId || null, name, level: r.level === "prefer" ? "prefer" : "must" });
  }
  return out;
}

export const sameRequest = (a, b) => (a?.staffMemberId || b?.staffMemberId ? a?.staffMemberId === b?.staffMemberId : a?.name === b?.name);

/** The request about this person, or null. By id; by name for one saved without an id. */
export function requestFor(staff, requests) {
  return cleanRequests(requests).find((r) => (r.staffMemberId ? r.staffMemberId === staff?.id : r.name === nm(staff?.name))) || null;
}

export function toggleRequest(requests, staff) {
  const list = cleanRequests(requests);
  const cur = requestFor(staff, list);
  return cur ? removeRequest(list, cur) : [...list, { staffMemberId: staff.id, name: nm(staff.name), level: "must" }];
}

export const removeRequest = (requests, request) => cleanRequests(requests).filter((r) => !sameRequest(r, request));

export function setRequestLevel(requests, request, level) {
  return cleanRequests(requests).map((r) => (sameRequest(r, request) ? { ...r, level } : r));
}

/**
 * Each request with the slot the person has on this event (null = not booked). The team carries names only; the name
 * is taken from the staff list when it is there, so a person renamed since is still found. An editor slot does not count.
 */
export function requestStatus(event, staffMembers = []) {
  const team = Array.isArray(event?.team) ? event.team : [];
  return cleanRequests(event?.requestedStaff).map((r) => {
    const now = nm((staffMembers || []).find((s) => s.id === r.staffMemberId)?.name) || r.name;
    const slot = team.find((m) => m?.role !== "editor" && [now, r.name].includes(nm(m?.staffMemberName)))?.role || null;
    return { ...r, name: now, slot };
  });
}

export const hasUnmetRequest = (event, staffMembers) => requestStatus(event, staffMembers).some((r) => !r.slot);
export const asksForSelf = (event, staffMembers) => requestStatus(event, staffMembers).some((r) => isSelf(r.name));

/** The filters of the crew page's event list. `missing` is its own rule (missingTeam.js). */
export function matchesRequestFilter(event, filter, staffMembers) {
  if (filter === "self") return asksForSelf(event, staffMembers);
  if (filter === "unmet") return hasUnmetRequest(event, staffMembers);
  return true;
}

/** The people the couple asked for first ("חייב" before "אם אפשר"), everyone else in the order they came. */
export function requestedFirst(staffList, requests) {
  const rank = (s) => { const r = requestFor(s, requests); return !r ? 2 : r.level === "must" ? 0 : 1; };
  return (staffList || []).map((s, i) => [rank(s), i, s]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
}

/**
 * Ticked in advance in the availability check: asked for by the couple, and there is a point in asking — a phone, not
 * the owner himself, not on this event, not booked elsewhere that day, not already asked about it.
 */
export function pretickRequested({ staffList, requests, team = [], bookings = null, askedIds = [] }) {
  const here = new Set((team || []).map((m) => nm(m?.staffMemberName)).filter(Boolean));
  const asked = new Set(askedIds);
  return (staffList || [])
    .filter((s) => requestFor(s, requests) && s.phoneNumber && !isSelf(s.name) && !here.has(nm(s.name)) && !bookings?.has(nm(s.name)) && !asked.has(s.id))
    .map((s) => s.id);
}

/** Names to offer when marking: the favourites and whoever is already marked; the rest behind "עוד". */
export function requestChoices(staffMembers, requests) {
  const order = (s) => (s.role === "photographer" ? 0 : 1);
  const all = (staffMembers || []).filter(canBeAsked)
    .map((s, i) => [order(s), isSelf(s.name) ? 0 : 1, s.orderIndex ?? 999, i, s])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]).map((x) => x[4]);
  const up = (s) => s.isFavorite || isSelf(s.name) || !!requestFor(s, requests);
  const main = all.filter(up);
  return main.length ? { main, more: all.filter((s) => !up(s)) } : { main: all, more: [] };
}

/** For one person and several events ("זמינות צוות"): the events whose couple asked for him. */
export function eventsAskingFor(staff, events) {
  return (events || []).map((e) => ({ event: e, request: requestFor(staff, e.requestedStaff) })).filter((x) => x.request);
}

export const isPastEvent = (event, today) => !!eventDay(event) && eventDay(event) < today;
