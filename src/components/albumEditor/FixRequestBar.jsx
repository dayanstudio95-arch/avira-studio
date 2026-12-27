import { useState } from "react";
import { MapPin } from "lucide-react";

// What the couple asked to fix, right above the spread being edited (2026-12-27). The page numbers jump between the
// spreads that have a request. After a newer version went out the requests fold into one line (they were handled),
// and can still be opened to compare.
export default function FixRequestBar({ fixes, placed, gone, page, names, onGo }) {
  const [showGone, setShowGone] = useState(false);
  const total = placed.length + gone.length;

  if (fixes.error && !fixes.loaded) {
    return (
      <div className="flex w-full max-w-[1400px] items-center gap-2 rounded-lg bg-rose-500/15 px-3 py-1.5 text-xs text-rose-100" data-testid="fix-error">
        לא הצלחנו לבדוק אם הזוג ביקש תיקונים.
        <button type="button" onClick={fixes.reload} className="font-semibold underline">לנסות שוב</button>
      </div>
    );
  }
  if (!total) return null;

  if (!fixes.open) {
    return (
      <div className="flex w-full max-w-[1400px] items-center gap-2 text-xs text-slate-400" data-testid="fix-folded">
        <MapPin className="h-3.5 w-3.5" />
        {total === 1 ? "בקשת תיקון אחת" : `${total} בקשות תיקון`} מגרסה {fixes.versionNumber}
        {fixes.old && fixes.currentNumber ? ` · מאז יצאה גרסה ${fixes.currentNumber}, והזוג עוד לא ענה עליה` : ""}
        <button type="button" onClick={() => fixes.setOpen(true)} className="text-amber-300 underline hover:text-amber-200">להציג</button>
      </div>
    );
  }

  const here = placed.filter((r) => r.pageId === page.id);
  return (
    <div className="w-full max-w-[1400px] space-y-2 rounded-lg border border-yellow-400/60 bg-yellow-400/10 px-3 py-2" data-testid="fix-bar">
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-yellow-100">
        <span className="me-1 flex items-center gap-1 font-semibold"><MapPin className="h-3.5 w-3.5" /> תיקונים שהזוג ביקש{fixes.old ? ` (גרסה ${fixes.versionNumber})` : ""} · דפים:</span>
        {placed.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => onGo(r.pageId)}
            title={r.comment || "סומן לתיקון בלי הערה"}
            className={`min-w-7 rounded px-1.5 py-0.5 font-semibold ${r.pageId === page.id ? "bg-yellow-400 text-gray-900" : "bg-white/10 text-yellow-100 hover:bg-white/20"}`}
          >
            {r.index + 1}
          </button>
        ))}
        {gone.length > 0 && (
          <button type="button" onClick={() => setShowGone((v) => !v)} className="rounded bg-white/10 px-2 py-0.5 hover:bg-white/20" data-testid="fix-gone">
            {gone.length === 1 ? "בקשה אחת על דף שכבר לא בסקיצה" : `${gone.length} בקשות על דפים שכבר לא בסקיצה`} {showGone ? "▲" : "▼"}
          </button>
        )}
        <button type="button" onClick={() => fixes.setOpen(false)} className="ms-auto text-yellow-100/70 hover:text-white">להסתיר</button>
      </div>
      {here.map((r) => (
        <div key={r.id} className="max-h-32 overflow-y-auto text-right" data-testid="fix-here">
          <div className="text-xs text-yellow-200/80">
            {names || "הזוג"} על הכפולה הזו
            {r.byNumber ? ` · לפי מספר העמוד (${r.seq}), כי הגרסה הועלתה ידנית` : r.index + 1 !== r.seq ? ` · בגרסה שנשלחה זה היה עמוד ${r.seq}` : ""}
          </div>
          <div className="whitespace-pre-wrap break-words text-[15px] leading-snug text-white">{r.comment || "סומן לתיקון בלי הערה"}</div>
        </div>
      ))}
      {showGone && gone.map((r) => (
        <div key={r.id} className="border-t border-yellow-400/20 pt-1.5 text-right text-sm text-white">
          <span className="text-xs text-yellow-200/80">עמוד {r.seq} בגרסה {fixes.versionNumber}: </span>
          <span className="whitespace-pre-wrap break-words">{r.comment || "סומן לתיקון בלי הערה"}</span>
        </div>
      ))}
    </div>
  );
}
