import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, Heart, X } from "lucide-react";
import { toast } from "sonner";
import { base44 } from "@/api/base44Client";
import { REQUEST_LEVELS, cleanRequests, levelLabel, removeRequest, requestChoices, requestFor, requestStatus, setRequestLevel, toggleRequest } from "@/lib/requestedStaff";
import { eventTeamRoleLabel } from "@/lib/staffRoles";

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

// The box of one couple, saved on every click: on the event when there is one, else on the lead (the database keeps the
// two equal, 0133). It reads the row itself — the screens that host it hold copies from when they were opened.
export default function RequestedStaffBox({ eventId = null, leadId = null, team = null, staffMembers, onSaved }) {
  const [value, setValue] = useState(null); // null = not read yet: nothing can be marked over an answer we don't know
  const [failed, setFailed] = useState(false);
  const [ownStaff, setOwnStaff] = useState([]);
  const chain = useRef(Promise.resolve());
  const saved = useRef([]);
  const wanted = useRef(null);
  const rowKey = useRef("");

  const entity = eventId ? base44.entities.Event : base44.entities.Lead;
  const id = eventId || leadId;

  useEffect(() => {
    setValue(null);
    setFailed(false);
    rowKey.current = id || "";
    if (!id) return;
    let mounted = true;
    entity.filter({ id }, undefined, 1, "id, requested_staff")
      .then((rows) => {
        if (!mounted) return;
        saved.current = cleanRequests(rows?.[0]?.requestedStaff);
        setValue(saved.current);
      })
      .catch(() => { if (mounted) setFailed(true); });
    return () => { mounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const needStaff = !staffMembers?.length;
  useEffect(() => {
    if (!needStaff) return;
    let mounted = true;
    base44.entities.StaffMember.list().then((rows) => { if (mounted) setOwnStaff(rows || []); }).catch(() => {});
    return () => { mounted = false; };
  }, [needStaff]);

  // Shown at once; saved one after another, and only the newest of several quick clicks.
  const change = (next) => {
    const forId = id;
    setValue(next);
    wanted.current = next;
    chain.current = chain.current.then(async () => {
      if (wanted.current !== next) return;
      try {
        await entity.update(forId, { requestedStaff: next });
        if (rowKey.current === forId) saved.current = next;
        if (wanted.current === next) onSaved?.(next);
      } catch (e) {
        console.error("saving the couple's request failed:", e);
        if (wanted.current === next && rowKey.current === forId) setValue(saved.current);
        toast.error("הסימון לא נשמר", { description: e?.message });
      }
    });
  };

  if (!id) return null;
  return (
    <div className="rounded-lg border border-pink-500/30 bg-pink-500/[0.05] p-3" data-testid="requested-box">
      <div className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-pink-100">
        <Heart className="h-4 w-4" aria-hidden="true" /> הזוג ביקש
        {value && !value.length && <span className="text-xs font-normal text-gray-400">· אף אחד במיוחד</span>}
      </div>
      {failed ? (
        <div className="text-xs text-red-300">הסימון לא נטען. סגרו ופתחו שוב.</div>
      ) : value === null ? (
        <div className="text-xs text-gray-500">טוען…</div>
      ) : (
        <RequestedStaffFields value={value} onChange={change} staffMembers={needStaff ? ownStaff : staffMembers} team={team} />
      )}
    </div>
  );
}
