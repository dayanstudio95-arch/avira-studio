import React, { useEffect, useRef, useState } from "react";
import { Ban, CircleHelp, Globe } from "lucide-react";
import { NOTE_MAX, PUBLISH_CHOICES, choiceOf, cleanLimit, limitWords, withChoice } from "@/lib/publishLimit";
import { useCoupleMark } from "./useCoupleMark";

const TONE = {
  ok: "border-emerald-400/60 bg-emerald-500/15 text-emerald-100",
  ask: "border-amber-400/70 bg-amber-500/20 text-amber-100",
  no: "border-rose-400/70 bg-rose-500/20 text-rose-100",
};
const TAG = {
  ask: "border-amber-500/40 bg-amber-500/15 text-amber-200",
  no: "border-rose-500/45 bg-rose-500/15 text-rose-200",
};

// "לא לפרסם" beside a couple's name, wherever couples are listed (2027-01-01). Nothing when publishing is allowed.
export function PublishTag({ limit, className = "" }) {
  const l = cleanLimit(limit);
  if (!l) return null;
  const Icon = l.level === "no" ? Ban : CircleHelp;
  return (
    <span className={`flex ${className}`}>
      <span
        title={`פרסום התמונות: ${limitWords(l)}${l.note ? ` · ${l.note}` : ""}`}
        className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-tight ${TAG[l.level]}`}
        data-testid="publish-tag"
      >
        <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
        {limitWords(l)}
      </span>
    </span>
  );
}

// The three choices and the free line. Only the fields — the saving is PublishLimitBox below, or the lead form's "שמור".
// The line is handed on when the typing rests, and at once when it is left or closed.
export function PublishLimitFields({ value, onChange }) {
  const [note, setNote] = useState(value?.note || "");
  const choice = choiceOf(value);
  const typed = useRef(null);
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  const send = () => {
    if (!typed.current) return;
    clearTimeout(typed.current.timer);
    const text = typed.current.text;
    typed.current = null;
    const { value: now, onChange: tell } = latest.current;
    if (now && text.trim() !== (now.note || "")) tell(cleanLimit({ level: now.level, note: text }));
  };
  useEffect(() => send, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!typed.current) setNote(value?.note || ""); }, [value?.note]);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="פרסום התמונות">
        {PUBLISH_CHOICES.map((c) => (
          <button
            key={c.value}
            type="button"
            aria-pressed={choice === c.value}
            onClick={() => {
              if (choice === c.value) return;
              const text = typed.current ? typed.current.text : note;
              if (typed.current) clearTimeout(typed.current.timer);
              typed.current = null;
              onChange(withChoice({ note: text }, c.value));
            }}
            className={`min-h-[32px] rounded-md border px-3 text-xs transition-colors ${choice === c.value ? `${TONE[c.value]} font-semibold` : "border-gray-600 text-gray-300 hover:text-white"}`}
          >
            {c.label}
          </button>
        ))}
      </div>
      {choice !== "ok" && (
        <input
          type="text"
          value={note}
          maxLength={NOTE_MAX}
          onChange={(e) => {
            const text = e.target.value;
            setNote(text);
            clearTimeout(typed.current?.timer);
            typed.current = { text, timer: setTimeout(send, 700) };
          }}
          onBlur={send}
          onKeyDown={(e) => { if (e.key === "Enter") send(); }}
          placeholder='מה בדיוק ביקשו? (לא חובה, לדוגמה: "רק בלי רשתות")'
          aria-label="מה בדיוק ביקשו"
          className="h-9 w-full rounded-md border border-gray-700 bg-gray-800/70 px-2.5 text-sm text-white placeholder:text-gray-500"
        />
      )}
    </div>
  );
}

// The box of one couple, saved by itself.
export default function PublishLimitBox({ eventId = null, leadId = null, onSaved }) {
  const { ready, failed, value, change } = useCoupleMark({ eventId, leadId, field: "publishLimit", column: "publish_limit", clean: cleanLimit, onSaved });
  const id = eventId || leadId;
  if (!id) return null;
  return (
    <div className="rounded-lg border border-slate-600/60 bg-slate-500/[0.06] p-3" data-testid="publish-box">
      <div className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-100">
        <Globe className="h-4 w-4" aria-hidden="true" /> פרסום התמונות
      </div>
      {failed ? (
        <div className="text-xs text-red-300">הסימון לא נטען. סגרו ופתחו שוב.</div>
      ) : !ready ? (
        <div className="text-xs text-gray-500">טוען…</div>
      ) : (
        <PublishLimitFields key={id} value={value} onChange={change} />
      )}
    </div>
  );
}
