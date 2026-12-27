import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { filmsApi } from "@/lib/filmsApi";
import { Button } from "@/components/ui/button";

// "האלבום שהזוג בונה לבד" (Avira, 2026-12-27, the owner's request; 0126, docs/FEATURES.md §12קעה): whether every couple
// gets it or only the galleries switched on one by one (the switch is in the gallery's own page). Since §12קעט the pages
// follow the photos the couple chooses, so there are no numbers per chapter to set.

export default function AlbumGuideSettings({ s, onChange }) {
  const [all, setAll] = useState(s.albumGuide?.all === true);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      const next = await filmsApi("PUT", "/api/admin/settings", { albumGuide: { all } });
      onChange(next);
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
        הזוג עובר פרק אחרי פרק, בוחר כמה תמונות שהוא רוצה, ורואה אותן מסודרות בדפים (בערך חמש תמונות בדף). מספר הדפים
        נקבע לפי מה שבחרו.
      </p>
      <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
        <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} data-testid="album-guide-all" />
        פתוח לכל הזוגות (אחרת מפעילים בכל גלריה בנפרד, בחלק "גישה")
      </label>
      <p className="text-xs text-gray-500">
        עד מספר הדפים הכלול במחירון האלבומים אין תוספת. דף מעבר לזה נוסף רק כשהזוג לוחץ "עוד דף", אחרי שראה את המחיר של "עמוד
        נוסף לאלבום".
      </p>
      <Button type="button" onClick={save} disabled={busy} className="bg-brand-400 hover:bg-brand-500 text-brand-fg" data-testid="album-guide-save">
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : "שמירה"}
      </Button>
    </section>
  );
}
