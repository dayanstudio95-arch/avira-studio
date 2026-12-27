import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { filmsApi } from "@/lib/filmsApi";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

// "האלבום שהזוג בונה לבד" (Avira, 2026-12-27, the owner's request; 0126, docs/FEATURES.md §12קעה): how many photos and
// pages each chapter of the wedding gets when a couple builds the album in their gallery, and whether every couple gets
// it or only the galleries switched on one by one (the switch is in the gallery's own page). The names and the agreed
// numbers are gallery-worker/shared/album-guide.ts; the Worker checks what is saved here (cleanGuide).

const NAMES = { open: "פתיחה (ליד השמות)", prep: "התארגנות", outdoor: "צילומי חוץ", venue: "אולם", families: "משפחות", chuppah: "טקס חופה", party: "מסיבה" };
const MAX_PER_PAGE = 8;

export default function AlbumGuideSettings({ s, onChange }) {
  const [rows, setRows] = useState(s.albumGuide?.plan || []);
  const [all, setAll] = useState(s.albumGuide?.all === true);
  const [busy, setBusy] = useState(false);
  const num = (v) => Math.max(0, Math.round(Number(v) || 0));
  const set = (id, key, value) => setRows((list) => list.map((r) => (r.id === id ? { ...r, [key]: value } : r)));
  const photos = rows.reduce((n, r) => n + num(r.photos), 0);
  const pages = rows.reduce((n, r) => n + num(r.pages), 0);
  const crowded = rows.filter((r) => num(r.photos) > num(r.pages) * (r.id === "open" ? 3 : MAX_PER_PAGE));

  const save = async () => {
    setBusy(true);
    try {
      const next = await filmsApi("PUT", "/api/admin/settings", { albumGuide: { all, plan: rows.map((r) => ({ id: r.id, photos: num(r.photos), pages: num(r.pages) })) } });
      onChange(next);
      setRows(next.albumGuide.plan);
      setAll(next.albumGuide.all);
      toast.success("נשמר");
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };

  return (
    <section className="rounded-xl border border-gray-800 bg-gray-900 p-5 space-y-4" data-testid="album-guide-settings">
      <h2 className="text-lg font-semibold text-white">האלבום שהזוג בונה לבד</h2>
      <p className="text-sm text-gray-400">
        הזוג עובר פרק אחרי פרק, לוחץ על תמונות והן נכנסות לדפים. כאן קובעים כמה תמונות ודפים יש לכל פרק. זוג שכבר התחיל אלבום ממשיך עם
        המספרים שהיו כשהתחיל.
      </p>
      <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
        <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} data-testid="album-guide-all" />
        פתוח לכל הזוגות (אחרת מפעילים בכל גלריה בנפרד, בחלק "גישה")
      </label>
      <table className="w-full max-w-md text-sm">
        <thead>
          <tr className="text-gray-500">
            <th className="py-1 text-right font-normal">פרק</th>
            <th className="py-1 text-right font-normal">תמונות</th>
            <th className="py-1 text-right font-normal">דפים</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} data-testid="album-guide-row" data-id={r.id}>
              <td className="py-1 text-gray-200">{NAMES[r.id] || r.id}</td>
              {["photos", "pages"].map((key) => (
                <td key={key} className="py-1 pl-3">
                  <Input
                    type="number"
                    min={0}
                    value={r[key]}
                    disabled={r.id === "open" && key === "pages"}
                    onChange={(e) => set(r.id, key, e.target.value)}
                    className="h-9 w-20 bg-gray-800 border-gray-700 text-white"
                    aria-label={`${NAMES[r.id] || r.id}: ${key === "photos" ? "תמונות" : "דפים"}`}
                  />
                </td>
              ))}
            </tr>
          ))}
          <tr className="border-t border-gray-800 font-semibold text-white" data-testid="album-guide-total">
            <td className="py-2">סך הכול</td>
            <td className="py-2">{photos}</td>
            <td className="py-2">{pages}</td>
          </tr>
        </tbody>
      </table>
      {crowded.length > 0 && (
        <p className="text-sm text-amber-400">
          יותר מדי תמונות לדף ב{crowded.map((r) => NAMES[r.id]).join(", ")}: עד {MAX_PER_PAGE} בדף (ו-3 בפתיחה). המספר יקוצר בשמירה.
        </p>
      )}
      <p className="text-xs text-gray-500">
        אם מספר הדפים שונה ממה שכלול באלבום לפי מחירון האלבומים, המערכת מתאימה את הפרקים למספר הכלול. דף נוסף נמכר לזוג במחיר של "עמוד
        נוסף לאלבום".
      </p>
      <Button type="button" onClick={save} disabled={busy} className="bg-brand-400 hover:bg-brand-500 text-brand-fg" data-testid="album-guide-save">
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : "שמירה"}
      </Button>
    </section>
  );
}
