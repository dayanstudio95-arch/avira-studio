// "שליחת דף צלם" (0102) shows first who is free on the couple's date (2026-12-26, the owner's request: a couple asks when
// he is taken, and he looked for whose gallery to send). "Free" = not on another event of the studio that day; a job
// outside the studio is not known here. Pure — tested in scripts/test-whatsapp-bot.mjs.

const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * pages = the photographers' pages; booked = the names on events that day (photographers_booked_on, 0123), or null when
 * there is no date / the answer didn't come → { free, busy, known }. Not known: everyone in `free`, as one list — never
 * "free" for someone nobody checked.
 */
export function splitByAvailability(pages, booked) {
  const list = pages || [];
  if (!Array.isArray(booked)) return { free: list, busy: [], known: false };
  const taken = new Set(booked.map(norm));
  const isBusy = (p) => taken.has(norm(p.staff_name));
  return { free: list.filter((p) => !isBusy(p)), busy: list.filter(isBusy), known: true };
}

/** Whose page is chosen at first: the first free one, else the first. */
export const firstChoice = ({ free, busy }) => free[0] || busy[0] || null;
