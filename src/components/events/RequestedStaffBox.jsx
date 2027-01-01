import React, { useEffect, useState } from "react";
import { AlertTriangle, Check, Heart, X } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { REQUEST_LEVELS, cleanRequests, levelLabel, removeRequest, requestChoices, requestFor, requestStatus, setRequestLevel, toggleRequest } from "@/lib/requestedStaff";
import { eventTeamRoleLabel } from "@/lib/staffRoles";
import { useCoupleMark } from "./useCoupleMark";

// Marking who the couple asked for (2027-01-01): a name = a click, and "חייב" / "אם אפשר" beside each one marked.
// Only the fields — the saving is RequestedStaffBox below, or the lead form's own "שמור".
export function RequestedStaffFields({ value, onChange, staffMembers, team = null }) {
  const [showAll, setShowAll] = useState(false);
  const { main, more } = requestChoices(staffMembers, value);
  const status = requestStatus({ requestedStaff: value, team }, staffMembers);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {(showAll ? [...main, ...more] : main).map((s) => {
          const on = !!requestFor(s, value);
          return (
            <button
              key={s.id}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(toggleRequest(value, s))}
              className={`min-h-[32px] rounded-full border px-3 text-xs transition-colors ${
                on ? "border-pink-400 bg-pink-500/20 font-semibold text-pink-100" : "border-gray-600 text-gray-300 hover:border-pink-400/60 hover:text-white"
              }`}
            >
              {s.name}
            </button>
          );
        })}
        {more.length > 0 && (
          <button type="button" onClick={() => setShowAll((v) => !v)} className="min-h-[32px] px-2 text-xs text-sky-300 hover:underline">
            {showAll ? "פחות" : `עוד ${more.length}`}
          </button>
        )}
      </div>
      {status.map((r) => (
        <div key={r.staffMemberId || r.name} className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-700/60 pt-2" data-testid="request-row">
          <span className="min-w-0 text-sm text-white">
            {r.name}
            {team && (r.slot ? (
              <span className="flex items-center gap-1 text-[11px] text-emerald-300"><Check className="h-3 w-3" aria-hidden="true" />משובץ · {eventTeamRoleLabel(r.slot)}</span>
            ) : (
              <span className={`flex items-center gap-1 text-[11px] ${r.level === "must" ? "text-rose-300" : "text-amber-300"}`}>
                <AlertTriangle className="h-3 w-3" aria-hidden="true" />ביקשו ({levelLabel(r.level)}) ועדיין לא שובץ
              </span>
            ))}
          </span>
          <span className="flex items-center gap-1">
            {REQUEST_LEVELS.map((l) => (
              <button
                key={l.value}
                type="button"
                aria-pressed={r.level === l.value}
                onClick={() => onChange(setRequestLevel(value, r, l.value))}
                className={`min-h-[30px] rounded-md border px-2.5 text-xs ${
                  r.level === l.value
                    ? l.value === "must" ? "border-rose-400/70 bg-rose-500/20 text-rose-100" : "border-amber-400/70 bg-amber-500/20 text-amber-100"
                    : "border-gray-700 text-gray-400 hover:text-white"
                }`}
              >
                {l.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => onChange(removeRequest(value, r))}
              aria-label={`הסרת הסימון של ${r.name}`}
              className="flex h-[30px] w-[30px] items-center justify-center rounded-md text-gray-400 hover:text-red-300"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </span>
        </div>
      ))}
    </div>
  );
}

// The box of one couple, saved on every click (useCoupleMark).
export default function RequestedStaffBox({ eventId = null, leadId = null, team = null, staffMembers, onSaved }) {
  const { ready, failed, value, change } = useCoupleMark({ eventId, leadId, field: "requestedStaff", column: "requested_staff", clean: cleanRequests, onSaved });
  const [ownStaff, setOwnStaff] = useState([]);
  const id = eventId || leadId;

  const needStaff = !staffMembers?.length;
  useEffect(() => {
    if (!needStaff) return;
    let mounted = true;
    base44.entities.StaffMember.list().then((rows) => { if (mounted) setOwnStaff(rows || []); }).catch(() => {});
    return () => { mounted = false; };
  }, [needStaff]);

  if (!id) return null;
  return (
    <div className="rounded-lg border border-pink-500/30 bg-pink-500/[0.05] p-3" data-testid="requested-box">
      <div className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-pink-100">
        <Heart className="h-4 w-4" aria-hidden="true" /> הזוג ביקש
        {ready && !value.length && <span className="text-xs font-normal text-gray-400">· אף אחד במיוחד</span>}
      </div>
      {failed ? (
        <div className="text-xs text-red-300">הסימון לא נטען. סגרו ופתחו שוב.</div>
      ) : !ready ? (
        <div className="text-xs text-gray-500">טוען…</div>
      ) : (
        <RequestedStaffFields value={value} onChange={change} staffMembers={needStaff ? ownStaff : staffMembers} team={team} />
      )}
    </div>
  );
}
