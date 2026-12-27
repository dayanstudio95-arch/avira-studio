import { useState } from "react";
import { ArrowDown, ArrowUp, Loader2, Pencil, Star, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

// What a couple said, on "דפי צלמים" (2026-12-27, the owner's request; 0125): its stars and its editing. Five stars get a
// card of their own on the couple's page (PhotographerPage.tsx in the gallery site).

/** Choosing 1 to 5 stars, or none (null). */
export function StarPicker({ value, onChange }) {
  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label="כמות כוכבים" data-testid="stars">
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" onClick={() => onChange(n)} aria-label={n === 1 ? "כוכב אחד" : `${n} כוכבים`} aria-pressed={value === n} className="p-0.5" data-testid={`star-${n}`}>
          <Star className={`h-6 w-6 ${n <= (value || 0) ? "fill-amber-400 text-amber-400" : "text-gray-600 hover:text-gray-400"}`} />
        </button>
      ))}
      <button type="button" onClick={() => onChange(null)} aria-pressed={!value} className={`mr-2 text-xs ${value ? "text-gray-400 hover:text-white" : "text-gray-600"}`} data-testid="star-none">
        {value ? "בלי כוכבים" : "בלי כוכבים (אפשר לבחור)"}
      </button>
    </div>
  );
}

/** One testimonial: as it is, or being edited. onSave gets { body, couple_name, stars } and answers whether it was saved. */
export function TestimonialRow({ t, picture, first, last, onMove, onRemove, onSave }) {
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!edit.body.trim() && !t.image_path) return toast.error("כתבו מה הזוג אמר");
    setBusy(true);
    const ok = await onSave({ body: edit.body.trim() || null, couple_name: edit.couple_name.trim() || null, stars: edit.stars });
    setBusy(false);
    if (ok) setEdit(null);
  };

  if (edit)
    return (
      <div className="flex gap-3 rounded-lg border border-brand-400 p-3" data-testid="pp-testimonial">
        {picture}
        <div className="min-w-0 flex-1 space-y-2">
          <StarPicker value={edit.stars} onChange={(stars) => setEdit({ ...edit, stars })} />
          <textarea
            value={edit.body}
            maxLength={1000}
            rows={4}
            autoFocus
            onChange={(e) => setEdit({ ...edit, body: e.target.value })}
            aria-label="מה הזוג כתב"
            placeholder="מה הזוג כתב"
            className="w-full rounded-md border border-gray-700 bg-gray-800 p-2 text-sm text-white"
            data-testid="pp-edit-body"
          />
          <Input
            value={edit.couple_name}
            maxLength={80}
            onChange={(e) => setEdit({ ...edit, couple_name: e.target.value })}
            aria-label="שם הזוג"
            placeholder="שם הזוג"
            className="w-48 max-w-full bg-gray-800 border-gray-700 text-white"
            data-testid="pp-edit-couple"
          />
          <div className="flex gap-2">
            <Button size="sm" className="bg-brand-400 hover:bg-brand-500 text-brand-fg" disabled={busy} onClick={save} data-testid="pp-edit-save">
              {busy && <Loader2 className="ml-1 h-4 w-4 animate-spin" />} שמירה
            </Button>
            <Button size="sm" variant="outline" className="border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700" disabled={busy} onClick={() => setEdit(null)} data-testid="pp-edit-cancel">
              ביטול
            </Button>
          </div>
        </div>
      </div>
    );

  return (
    <div className="flex gap-3 rounded-lg border border-gray-800 p-3" data-testid="pp-testimonial">
      {picture}
      <div className="min-w-0 flex-1 text-sm">
        {t.stars > 0 && (
          <div className="mb-1 flex gap-0.5" role="img" aria-label={`${t.stars} מתוך 5 כוכבים`} data-testid="pp-t-stars">
            {[1, 2, 3, 4, 5].map((n) => (
              <Star key={n} className={`h-3.5 w-3.5 ${n <= t.stars ? "fill-amber-400 text-amber-400" : "text-gray-700"}`} />
            ))}
          </div>
        )}
        {t.body && <p className="text-gray-200 whitespace-pre-line break-words">"{t.body}"</p>}
        {t.couple_name && <p className="text-xs text-gray-500 mt-1">— {t.couple_name}</p>}
      </div>
      <div className="flex flex-col gap-1">
        <button type="button" onClick={() => setEdit({ body: t.body || "", couple_name: t.couple_name || "", stars: t.stars || null })} className="text-brand-300 hover:text-white" aria-label="עריכה" title="עריכה" data-testid="pp-t-edit">
          <Pencil className="w-4 h-4" />
        </button>
        <button type="button" disabled={first} onClick={() => onMove(-1)} className="text-gray-500 hover:text-white disabled:opacity-30" aria-label="למעלה">
          <ArrowUp className="w-4 h-4" />
        </button>
        <button type="button" disabled={last} onClick={() => onMove(1)} className="text-gray-500 hover:text-white disabled:opacity-30" aria-label="למטה">
          <ArrowDown className="w-4 h-4" />
        </button>
        <button type="button" onClick={onRemove} className="text-red-400 hover:text-red-300" aria-label="מחיקה">
          <Trash2 className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
