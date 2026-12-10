import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Loader2, X } from "lucide-react";

/**
 * One photo of the gallery editor big, like the couple's gallery shows it (Avira, 2026-12-10, the owner's request):
 * a double click on a photo of the grid opens it. The arrows move through the photos on screen (the view, folder or
 * set chosen above the grid); the left arrow is the next photo, as on the couple's page (Hebrew reads right to
 * left). "קביעה כתמונת שער" makes the photo the gallery's cover.
 *
 * The grid's small preview shows at once and the big one (2048px) covers it when it arrives; the photos on each
 * side are fetched ahead. Drawn on <body>: the page behind doesn't scroll under the wheel.
 */
export default function PhotoViewer({ items, index, bigUrl, smallUrl, cover, describe, onMove, onClose, onCover }) {
  const item = items[index];
  const [loaded, setLoaded] = useState("");
  const [saving, setSaving] = useState(false);
  const last = items.length - 1;
  const next = () => index < last && onMove(index + 1);
  const prev = () => index > 0 && onMove(index - 1);

  useEffect(() => {
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft") next();
      else if (e.key === "ArrowRight") prev();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = before;
    };
  }, []);

  useEffect(() => {
    for (const i of [index + 1, index - 1]) {
      if (!items[i]) continue;
      const img = new Image();
      img.src = bigUrl(items[i].key);
    }
  }, [index, items, bigUrl]);

  if (!item) return null;
  const isCover = cover === item.key;
  const setCover = async () => {
    setSaving(true);
    try {
      await onCover(item.key);
    } finally {
      setSaving(false);
    }
  };
  const arrow = "absolute top-1/2 -translate-y-1/2 z-10 grid h-11 w-11 place-items-center rounded-full border border-white/20 bg-black/50 text-white hover:bg-black/80 disabled:opacity-25";

  return createPortal(
    <div className="fixed inset-0 z-[100] flex flex-col bg-black text-gray-200" dir="rtl" role="dialog" aria-modal="true" aria-label="צפייה בתמונה" data-testid="photo-viewer">
      <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
        <span className="min-w-0 truncate" data-testid="viewer-info">
          {describe(item)}
        </span>
        <span className="flex shrink-0 items-center gap-3">
          <span className="text-gray-400" data-testid="viewer-count">
            {(index + 1).toLocaleString("he-IL")} מתוך {items.length.toLocaleString("he-IL")}
          </span>
          <button type="button" onClick={onClose} className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/10" aria-label="סגירה" title="סגירה (Esc)" data-testid="viewer-close">
            <X className="h-5 w-5" />
          </button>
        </span>
      </div>

      <div className="relative min-h-0 flex-1 px-16">
        <button type="button" className={`${arrow} right-3`} onClick={prev} disabled={index === 0} aria-label="התמונה הקודמת" data-testid="viewer-prev">
          <ChevronRight className="h-6 w-6" />
        </button>
        <div className="grid h-full w-full" style={{ gridTemplate: "minmax(0, 1fr) / minmax(0, 1fr)" }} key={item.key}>
          <img src={smallUrl(item.key)} alt="" className="h-full w-full object-contain" style={{ gridArea: "1 / 1" }} />
          <img
            src={bigUrl(item.key)}
            alt={item.name}
            className="h-full w-full object-contain"
            style={{ gridArea: "1 / 1" }}
            onLoad={() => setLoaded(item.key)}
            data-testid="viewer-photo"
          />
          {loaded !== item.key && <Loader2 className="h-6 w-6 animate-spin place-self-center text-white/60" style={{ gridArea: "1 / 1" }} />}
        </div>
        <button type="button" className={`${arrow} left-3`} onClick={next} disabled={index === last} aria-label="התמונה הבאה" data-testid="viewer-next">
          <ChevronLeft className="h-6 w-6" />
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <span className="flex gap-2">
          {isCover ? (
            <span className="rounded-md border border-green-500/40 bg-green-500/15 px-4 py-2 text-sm font-medium text-green-300" data-testid="viewer-is-cover">
              ✓ זו תמונת השער
            </span>
          ) : (
            <button
              type="button"
              onClick={setCover}
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-md bg-brand-400 px-4 py-2 text-sm font-semibold text-brand-fg hover:bg-brand-500 disabled:opacity-60"
              data-testid="viewer-set-cover"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "★"} קביעה כתמונת שער
            </button>
          )}
          <button type="button" onClick={onClose} className="rounded-md border border-white/20 px-4 py-2 text-sm hover:bg-white/10">
            סגירה
          </button>
        </span>
        <span className="text-xs text-gray-500">חיצים במקלדת: מעבר בין תמונות · Esc: סגירה</span>
      </div>
    </div>,
    document.body,
  );
}
