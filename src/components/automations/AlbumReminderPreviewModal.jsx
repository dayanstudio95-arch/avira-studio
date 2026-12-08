import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { X, Send, Loader2, BookImage, Pencil } from "lucide-react";
import { toast } from "sonner";
import { sendSummary } from "@/lib/actionOutcome";
import {
  ALBUM_REMINDER_TEMPLATE, pickAlbumReminderTemplate, reminderYears, monthChips, inPeriod, isDefaultSelected,
  reminderStatus, shortDate, renderReminder, chunks, addResults, HEBREW_MONTHS,
} from "@/lib/albumReminder";

// The album reminder by year and month (Avira, 2026-12-08, the owner approved): the couples whose event passed and who
// didn't do an album (no album order, album not "נשלח" — decided on the server, see _shared/albumReminder.ts), a year
// and a month to look at, ticked = not reminded yet and a month has passed. "כבר עשו אלבום" marks the event's album
// "נשלח" (the same marker as the dashboard's album column), so the couple leaves the list. The text is editable; what is
// sent is exactly the text on screen, and it is saved for next time. Only the ticked couples of the month in view go.
// The window sits at z-[60], above the yellow + button (QuickActionsFab, z-50) that covered "שלח" on the phone.
const STATUS_COLOR = { sent: "text-yellow-400", recent: "text-blue-400", none: "text-gray-400" };

export default function AlbumReminderPreviewModal({ automation, previews: initialPreviews, onClose, onSent }) {
  const [previews, setPreviews] = useState(initialPreviews);
  const years = useMemo(() => reminderYears(initialPreviews), [initialPreviews]);
  const [year, setYear] = useState(years[0] ?? new Date().getFullYear());
  const [month, setMonth] = useState(null);
  const [selectedIds, setSelectedIds] = useState(() => new Set(initialPreviews.filter(isDefaultSelected).map((p) => p.eventId)));
  const savedTemplate = automation.messageTemplate ?? automation.message_template ?? "";
  const [template, setTemplate] = useState(() => pickAlbumReminderTemplate(savedTemplate));
  const [editing, setEditing] = useState(false);
  const [markingId, setMarkingId] = useState(null);
  const [progress, setProgress] = useState(null); // { done, total } while sending
  const [lastResult, setLastResult] = useState(null);
  const sending = progress !== null;

  const chips = monthChips(previews, year);
  const visible = previews.filter((p) => inPeriod(p, year, month));
  const toSend = visible.filter((p) => selectedIds.has(p.eventId));
  const remindedCount = visible.filter((p) => p.album_reminder_sent).length;
  const periodLabel = month ? `${HEBREW_MONTHS[month - 1]} ${year}` : `כל ${year}`;
  const sample = toSend[0] || visible[0];
  const hasLink = template.includes("{albumGuideLink}");

  const toggle = (id, on) => setSelectedIds((prev) => {
    const next = new Set(prev);
    on ? next.add(id) : next.delete(id);
    return next;
  });
  const setMany = (ids, on) => setSelectedIds((prev) => {
    const next = new Set(prev);
    ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
    return next;
  });

  const close = () => {
    if (sending) return;
    if (lastResult) onSent?.();
    onClose();
  };

  // "כבר עשו אלבום": the event's album → "נשלח". Undo puts back what was there.
  const markDone = async (p) => {
    const wasSelected = selectedIds.has(p.eventId);
    setMarkingId(p.eventId);
    try {
      await base44.entities.Event.update(p.eventId, { albumStatus: "sent" });
      setPreviews((prev) => prev.filter((x) => x.eventId !== p.eventId));
      setMany([p.eventId], false);
      toast.success(`האלבום של ${p.name} סומן "נשלח" ויצא מהרשימה`, {
        duration: 8000,
        action: {
          label: "ביטול",
          onClick: async () => {
            try {
              await base44.entities.Event.update(p.eventId, { albumStatus: p.albumStatus || "pending" });
              setPreviews((prev) => (prev.some((x) => x.eventId === p.eventId) ? prev : [...prev, p]
                .sort((a, b) => String(b.eventDate).localeCompare(String(a.eventDate)))));
              if (wasSelected) setMany([p.eventId], true);
            } catch (e) {
              toast.error("הביטול נכשל: " + e.message);
            }
          },
        },
      });
    } catch (e) {
      toast.error("הסימון נכשל: " + e.message);
    }
    setMarkingId(null);
  };

  const handleSend = async () => {
    const text = template.trim();
    if (!text) { toast.error("ההודעה ריקה"); return; }
    if (toSend.length === 0) { toast.error("לא סומן אף זוג"); return; }
    const ids = toSend.map((p) => p.eventId);
    setLastResult(null);
    setProgress({ done: 0, total: ids.length });
    let total = {};
    let done = 0;
    const sentIds = [];
    try {
      // Saved first, so next time the window opens with the text that went out.
      if (text !== savedTemplate.trim()) {
        await base44.entities.Automation.update(automation.id, { messageTemplate: text });
      }
      for (const part of chunks(ids)) {
        const res = await base44.functions.invoke("automationEngine", {
          automation_id: automation.id,
          triggered_by: "manual",
          selectedEventIds: part,
          message_template_override: text,
        });
        const r = res.data?.results?.[0] || {};
        if (r.status === "error" || r.error) throw new Error(r.error || "שגיאה בשליחה");
        total = addResults(total, r);
        (r.logs || []).forEach((l) => l.status === "sent" && sentIds.push(l.eventId));
        done += part.length;
        setProgress({ done, total: ids.length });
      }
    } catch (e) {
      toast.error(`השליחה נעצרה אחרי ${done} מתוך ${ids.length}: ${e.message}`);
    }
    // The couples that got it: unticked, "תזכורת נשלחה ב-…" — the window stays open for the next month.
    if (sentIds.length) {
      const at = new Date().toISOString();
      const sentSet = new Set(sentIds);
      setPreviews((prev) => prev.map((p) => (sentSet.has(p.eventId) ? { ...p, album_reminder_sent: true, album_reminder_sent_at: at } : p)));
      setMany(sentIds, false);
    }
    if (done > 0) {
      const { text: summary, level } = sendSummary(total);
      toast[level](summary);
      setLastResult({ ...total, period: periodLabel });
    }
    setProgress(null);
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" dir="rtl" data-testid="album-reminder-modal">
      <div className="absolute inset-0 bg-black/75 backdrop-blur-sm" onClick={close} />
      <div className="relative bg-gray-900 border border-gray-700 rounded-2xl w-full max-w-2xl max-h-[92vh] flex flex-col shadow-2xl">

        <div className="border-b border-gray-700 px-5 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <BookImage className="w-5 h-5 text-pink-400" />
            <h2 className="text-lg font-bold text-white">תזכורת אלבום: אירועים בלי אלבום</h2>
          </div>
          <button onClick={close} disabled={sending} className="text-gray-400 hover:text-white p-2 rounded-lg hover:bg-gray-800 disabled:opacity-40" aria-label="סגור">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="overflow-y-auto flex-1 px-5 py-4 space-y-3">
          <div className="flex items-center gap-2">
            <span className="text-gray-400 text-sm">שנה</span>
            <select
              value={year}
              onChange={(e) => { setYear(Number(e.target.value)); setMonth(null); }}
              disabled={sending}
              className="bg-gray-800 border border-gray-600 text-white text-sm rounded-lg px-3 py-1.5"
              data-testid="album-reminder-year"
            >
              {years.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
          </div>

          <div className="flex flex-wrap gap-1.5" data-testid="album-reminder-months">
            {chips.map((c) => {
              const on = c.month === month;
              return (
                <button
                  key={c.month ?? "all"}
                  onClick={() => setMonth(c.month)}
                  disabled={sending}
                  className={`px-2.5 py-1 rounded-lg text-sm border transition-colors ${on ? "bg-pink-600 border-pink-500 text-white font-semibold" : "border-gray-600 text-gray-300 hover:bg-gray-800"}`}
                >
                  {c.label} <span className={on ? "text-pink-100" : "text-gray-500"}>{c.count}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-gray-400 text-xs" data-testid="album-reminder-summary">
              {periodLabel} · {visible.length === 1 ? "אירוע אחד" : `${visible.length} אירועים`} בלי אלבום · {toSend.length} מסומנים · {remindedCount} קיבלו כבר תזכורת
            </span>
            {visible.length > 0 && (
              <div className="flex gap-1.5">
                <button onClick={() => setMany(visible.map((p) => p.eventId), true)} disabled={sending} className="text-xs px-2 py-0.5 border border-gray-600 text-gray-300 rounded hover:bg-gray-800">סמן הכל</button>
                <button onClick={() => setMany(visible.map((p) => p.eventId), false)} disabled={sending} className="text-xs px-2 py-0.5 border border-gray-600 text-gray-300 rounded hover:bg-gray-800">נקה</button>
              </div>
            )}
          </div>

          <div className="border border-gray-700 rounded-xl divide-y divide-gray-800 max-h-[40vh] overflow-y-auto" data-testid="album-reminder-list">
            {visible.map((p) => {
              const st = reminderStatus(p);
              return (
                <label key={p.eventId} className={`flex items-center gap-3 px-3 py-2.5 cursor-pointer ${selectedIds.has(p.eventId) ? "bg-pink-950/20" : ""}`} data-testid="album-reminder-row">
                  <input
                    type="checkbox"
                    checked={selectedIds.has(p.eventId)}
                    onChange={(e) => toggle(p.eventId, e.target.checked)}
                    disabled={sending}
                    className="w-4 h-4 accent-pink-500 shrink-0"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="text-white text-sm font-semibold truncate">{p.name}</div>
                    <div className="text-xs text-gray-400 truncate">
                      {shortDate(p.eventDate)}{p.venueName ? ` · ${p.venueName}` : ""} · <span className={STATUS_COLOR[st.kind]}>{st.text}</span>
                    </div>
                  </div>
                  <button
                    onClick={(e) => { e.preventDefault(); markDone(p); }}
                    disabled={sending || markingId === p.eventId}
                    className="text-xs px-2 py-1 border border-gray-600 text-gray-300 rounded-lg hover:bg-gray-800 shrink-0 disabled:opacity-50"
                  >
                    {markingId === p.eventId ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "כבר עשו אלבום"}
                  </button>
                </label>
              );
            })}
            {visible.length === 0 && <p className="text-gray-500 text-sm text-center py-6">אין אירועים בלי אלבום בתקופה הזו</p>}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-gray-400 text-sm">{editing ? "עריכת ההודעה" : "ההודעה (אפשר לערוך)"}</span>
              <div className="flex gap-2">
                {editing && template !== ALBUM_REMINDER_TEMPLATE && (
                  <button onClick={() => setTemplate(ALBUM_REMINDER_TEMPLATE)} className="text-xs text-gray-400 hover:text-white">חזרה לנוסח המוצע</button>
                )}
                <button onClick={() => setEditing((v) => !v)} disabled={sending} className="text-xs text-pink-300 hover:text-pink-200 flex items-center gap-1" data-testid="album-reminder-edit">
                  {editing ? "סיום עריכה" : <><Pencil className="w-3 h-3" /> ערוך</>}
                </button>
              </div>
            </div>
            {editing ? (
              <>
                <textarea
                  value={template}
                  onChange={(e) => setTemplate(e.target.value)}
                  rows={7}
                  className="w-full bg-gray-800 border border-gray-600 rounded-lg p-2.5 text-sm text-white leading-relaxed"
                  dir="rtl"
                  data-testid="album-reminder-template"
                />
                <p className="text-[11px] text-gray-500 leading-relaxed">
                  <span dir="ltr">{"{coupleNames}"}</span> = שמות הזוג · <span dir="ltr">{"{albumGuideLink}"}</span> = הקישור למדריך האלבום · <span dir="ltr">{"{studioName}"}</span> = שם הסטודיו
                </p>
              </>
            ) : (
              <pre className="whitespace-pre-wrap [overflow-wrap:anywhere] font-sans text-sm leading-relaxed bg-green-950/30 border border-green-800/40 rounded-lg p-3 text-gray-100 [unicode-bidi:plaintext]" dir="rtl" data-testid="album-reminder-preview">
                {sample ? renderReminder(template, sample.vars || { coupleNames: sample.name }) : template}
              </pre>
            )}
            {!hasLink && <p className="text-xs text-yellow-400">בנוסח אין קישור למדריך האלבום ({"{albumGuideLink}"}).</p>}
          </div>

          {lastResult && (
            <p className="text-xs text-green-400" data-testid="album-reminder-result">
              {lastResult.period}: {sendSummary(lastResult).text}
            </p>
          )}
        </div>

        <div className="border-t border-gray-700 px-5 py-3.5 flex items-center justify-between gap-3">
          <span className="text-[11px] text-gray-500 leading-snug">
            {sending
              ? `שולח… ${progress.done} מתוך ${progress.total}. לא לסגור את החלון.`
              : "יוצא מהוואטסאפ של הסטודיו, בהדרגה. מי שביקש לא לקבל הודעות מדולג."}
          </span>
          <Button
            onClick={handleSend}
            disabled={sending || toSend.length === 0 || !template.trim()}
            className="bg-green-600 hover:bg-green-700 text-white font-semibold gap-2 shrink-0"
            data-testid="album-reminder-send"
          >
            {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            {toSend.length === 1 ? "שלח לזוג אחד" : `שלח ל-${toSend.length} זוגות`}
          </Button>
        </div>
      </div>
    </div>
  );
}
