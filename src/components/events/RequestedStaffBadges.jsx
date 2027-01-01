import React from "react";
import { AlertTriangle, Heart } from "lucide-react";
import { requestStatus, levelLabel, isPastEvent } from "@/lib/requestedStaff";
import { israelToday } from "@/lib/missingTeam";

const TONE = {
  ok: "border-emerald-500/35 bg-emerald-500/15 text-emerald-300",
  must: "border-rose-500/45 bg-rose-500/15 text-rose-200",
  prefer: "border-amber-500/40 bg-amber-500/15 text-amber-200",
  past: "border-slate-600 bg-slate-500/10 text-slate-300",
};

// "ביקשו: ג׳וני" on an event, wherever events are listed (2027-01-01): green once the person is booked, red ("חייב")
// or amber ("אם אפשר") until then. An event that was already held only says who was asked for.
// `compact`: the icon and the name, for a narrow table column (the words are in the tooltip).
export default function RequestedStaffBadges({ event, staffMembers, compact = false, className = "" }) {
  const list = requestStatus(event, staffMembers);
  if (!list.length) return null;
  const past = isPastEvent(event, israelToday());
  return (
    <span className={`flex flex-wrap gap-1 ${className}`} data-testid="requested-badges">
      {list.map((r) => {
        const open = !r.slot && !past;
        const Icon = open ? AlertTriangle : Heart;
        return (
          <span
            key={r.staffMemberId || r.name}
            title={`הזוג ביקש את ${r.name} (${levelLabel(r.level)})${open ? " ועדיין לא שובץ" : ""}`}
            className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-tight ${TONE[open ? r.level : r.slot ? "ok" : "past"]}`}
          >
            <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
            {compact ? r.name : `ביקשו: ${r.name}${open ? " · לא שובץ" : ""}`}
          </span>
        );
      })}
    </span>
  );
}

// The small tag beside a person's name in a picker or an availability check.
export function RequestedTag({ request, children }) {
  if (!request) return null;
  return (
    <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-tight ${TONE[request.level]}`} data-testid="requested-tag">
      <Heart className="h-3 w-3 shrink-0" aria-hidden="true" />
      {children || `הזוג ביקש · ${levelLabel(request.level)}`}
    </span>
  );
}
