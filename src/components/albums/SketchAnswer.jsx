// The couple's answer to the album's sketch, from their sketch page (§12קצח): approved, or notes on its pages.
// `sketch` comes from the gallery Worker (GET /api/admin/galleries/:id/album): { approvedAt, changed, notes }.
const when = (at) => new Date(at).toLocaleString("he-IL", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jerusalem" });
const pageName = (page) => (page === 0 ? "דף שכבר לא באלבום" : page === 1 ? "דף הפתיחה" : `דף ${page}`);

export default function SketchAnswer({ sketch }) {
  if (!sketch) return null;
  if (sketch.approvedAt) {
    return (
      <p className="rounded-lg border border-green-500/30 bg-green-500/10 p-3 text-sm text-green-300" data-testid="sketch-approved">
        ✓ הזוג אישר את הסקיצה · {when(sketch.approvedAt)}
      </p>
    );
  }
  if (!sketch.notes?.length) {
    return sketch.changed ? (
      <p className="text-sm text-amber-300" data-testid="sketch-changed">הסקיצה השתנתה אחרי שהזוג אישר אותה. הם צריכים לאשר שוב, באותו קישור.</p>
    ) : null;
  }
  return (
    <div className="space-y-2 rounded-lg border border-amber-800 bg-amber-950/30 p-3 text-sm" data-testid="sketch-notes">
      <p className="font-semibold text-amber-300">
        {sketch.notes.length === 1 ? "הזוג כתב הערה על הסקיצה" : `הזוג כתב ${sketch.notes.length} הערות על הסקיצה`}
      </p>
      <ul className="space-y-1 text-gray-200">
        {sketch.notes.map((n, i) => (
          <li key={i} className="whitespace-pre-wrap break-words">
            <b>{pageName(n.page)}</b> <span className="text-xs text-gray-400">{when(n.at)}</span> {n.text}
          </li>
        ))}
      </ul>
      <p className="text-xs text-gray-400">
        {sketch.changed ? "הסקיצה השתנתה אחרי ההערות. כשסיימתם לתקן, כתבו לזוג שאפשר לראות אותה שוב באותו קישור." : 'לתיקון: "עריכת הסקיצה". ההערות מופיעות גם שם.'}
      </p>
    </div>
  );
}
