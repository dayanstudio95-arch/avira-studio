import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronLeft, ChevronRight, X, ZoomIn } from "lucide-react";
import { largePreview } from "@/lib/galleryPick";

// "לבחור מהגלריה שלכם" in the album portal (2026-12-29, §12קפז): the couple's gallery by its sets. A tap marks a
// photo, the magnifier shows it large. `limit` photos at most; with 1, another tap moves the mark.
export default function GalleryPhotoPicker({ token, tabs, title, limit, onClose, onDone }) {
  const [tabId, setTabId] = useState(tabs[0].id);
  const [marked, setMarked] = useState([]); // photos, in the order they were marked
  const [large, setLarge] = useState(-1); // index in the tab
  const [note, setNote] = useState("");
  const tab = tabs.find((t) => t.id === tabId) || tabs[0];
  const grid = useRef(null);
  const box = useRef(null);

  const isMarked = (p) => marked.some((m) => m.id === p.id);
  const toggle = (p) => {
    setNote("");
    if (isMarked(p)) return setMarked(marked.filter((m) => m.id !== p.id));
    if (limit === 1) return setMarked([p]);
    if (marked.length >= limit) return setNote(`אפשר לסמן עד ${limit} תמונות, אחת לכל יחידה שהזמנתם`);
    setMarked([...marked, p]);
  };
  const openTab = (id) => {
    setTabId(id);
    if (grid.current) grid.current.scrollTop = 0;
  };

  const keys = useRef(null);
  keys.current = (e) => {
    if (e.key === "Escape") return large >= 0 ? setLarge(-1) : onClose();
    if (large < 0) return;
    // Hebrew reads right to left: the left arrow moves forward.
    if (e.key === "ArrowLeft") setLarge(Math.min(tab.photos.length - 1, large + 1));
    if (e.key === "ArrowRight") setLarge(Math.max(0, large - 1));
  };
  useEffect(() => {
    const onKey = (e) => keys.current(e);
    const before = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    box.current?.focus();
    return () => {
      document.body.style.overflow = overflow;
      window.removeEventListener("keydown", onKey);
      before?.focus?.();
    };
  }, []);

  const shown = tab.photos[large];
  // On the page itself: inside the wizard its spacing pushed the window down.
  return createPortal(
    <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label="בחירת תמונה מהגלריה" dir="rtl" className="fixed inset-0 z-50 bg-gray-950 flex flex-col outline-none" data-testid="gallery-picker">
      <div className="flex items-start justify-between gap-3 px-4 pt-3 pb-2 shrink-0">
        <div className="min-w-0">
          <h2 className="text-white font-bold text-lg leading-tight">{limit > 1 ? `אילו תמונות להגדיל? עד ${limit}` : "איזו תמונה להגדיל?"}</h2>
          <p className="text-gray-400 text-sm">{title}</p>
        </div>
        <button type="button" onClick={onClose} aria-label="סגירה" className="w-10 h-10 shrink-0 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center" data-testid="gallery-picker-close">
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="flex gap-2 overflow-x-auto px-4 pb-3 shrink-0" style={{ scrollbarWidth: "none" }}>
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={t.id === tab.id}
            onClick={() => openTab(t.id)}
            data-testid="gallery-picker-tab"
            className={`shrink-0 px-4 py-2 rounded-full text-sm font-medium ${t.id === tab.id ? "bg-yellow-400 text-gray-900" : "bg-gray-800 text-gray-200 hover:bg-gray-700"}`}
          >
            {t.name}
          </button>
        ))}
      </div>

      <div ref={grid} className="flex-1 min-h-0 overflow-y-auto px-4 pb-3">
        <div className="flex flex-wrap gap-1.5" key={tab.id}>
          {tab.photos.map((p, i) => (
            <div
              key={p.id}
              className={`relative h-28 sm:h-40 rounded overflow-hidden bg-gray-800 ${isMarked(p) ? "ring-4 ring-inset ring-yellow-400" : ""}`}
              style={{ aspectRatio: p.ar, flexGrow: p.ar, maxWidth: `${p.ar * 15}rem` }}
            >
              <button type="button" onClick={() => toggle(p)} aria-pressed={isMarked(p)} aria-label={`${tab.name}, תמונה ${i + 1}`} className="absolute inset-0 w-full h-full" data-testid="gallery-picker-photo" data-key={p.key}>
                <img src={p.src} alt="" loading="lazy" draggable={false} className={`w-full h-full object-cover ${isMarked(p) ? "opacity-80" : ""}`} />
                {isMarked(p) && (
                  <span className="absolute inset-0 border-4 border-yellow-400 rounded">
                    <span className="absolute top-1 right-1 w-7 h-7 rounded-full bg-yellow-400 text-gray-900 flex items-center justify-center">
                      <Check className="w-4 h-4" strokeWidth={3} />
                    </span>
                  </span>
                )}
              </button>
              <button type="button" onClick={() => setLarge(i)} aria-label="הגדלת התצוגה" className="absolute bottom-1 left-1 w-9 h-9 rounded-full bg-black/60 hover:bg-black/80 text-white flex items-center justify-center" data-testid="gallery-picker-zoom">
                <ZoomIn className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-gray-800 shrink-0" style={{ paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom, 0px))" }}>
        <p className={`text-sm ${note ? "text-orange-400" : "text-gray-300"}`} aria-live="polite" data-testid="gallery-picker-note">
          {note || (marked.length === 0 ? "לחצו על תמונה כדי לסמן אותה" : marked.length === 1 ? "סומנה תמונה אחת" : `סומנו ${marked.length} תמונות`)}
        </p>
        <button
          type="button"
          onClick={() => (marked.length ? onDone(marked) : setNote("סמנו קודם תמונה"))}
          className="shrink-0 px-5 py-2.5 rounded-lg bg-yellow-400 hover:bg-yellow-500 text-gray-900 font-bold text-sm"
          data-testid="gallery-picker-done"
        >
          {marked.length > 1 ? "אלה התמונות שלנו" : "זו התמונה שלנו"}
        </button>
      </div>

      {shown && (
        <LargePhoto
          key={shown.id}
          token={token}
          photo={shown}
          marked={isMarked(shown)}
          onToggle={() => {
            toggle(shown);
            setLarge(-1);
          }}
          onClose={() => setLarge(-1)}
          onPrev={large > 0 ? () => setLarge(large - 1) : null}
          onNext={large < tab.photos.length - 1 ? () => setLarge(large + 1) : null}
        />
      )}
    </div>,
    document.body,
  );
}

function LargePhoto({ token, photo, marked, onToggle, onClose, onPrev, onNext }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let made = "";
    let gone = false;
    largePreview(token, photo)
      .then((u) => {
        made = u;
        if (gone) URL.revokeObjectURL(u);
        else setUrl(u);
      })
      .catch(() => {}); // the small one stays
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [token, photo]);
  const arrow = "w-11 h-11 rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-30 text-white flex items-center justify-center";
  return (
    <div className="absolute inset-0 z-10 bg-black flex flex-col" data-testid="gallery-picker-large">
      <div className="flex justify-end p-3 shrink-0">
        <button type="button" onClick={onClose} aria-label="חזרה לכל התמונות" className={arrow}>
          <X className="w-5 h-5" />
        </button>
      </div>
      <div className="flex-1 min-h-0 flex items-center justify-center px-2">
        <img src={url || photo.src} alt="" className="w-full h-full object-contain" data-large={url ? "1" : "0"} />
      </div>
      <div className="flex items-center justify-between gap-3 p-3 shrink-0" style={{ paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom, 0px))" }}>
        <button type="button" onClick={onPrev || undefined} disabled={!onPrev} aria-label="התמונה הקודמת" className={arrow}>
          <ChevronRight className="w-6 h-6" />
        </button>
        <button type="button" onClick={onToggle} className="px-5 py-2.5 rounded-lg bg-yellow-400 hover:bg-yellow-500 text-gray-900 font-bold text-sm" data-testid="gallery-picker-large-mark">
          {marked ? "להוריד את הסימון" : "לסמן את התמונה הזו"}
        </button>
        <button type="button" onClick={onNext || undefined} disabled={!onNext} aria-label="התמונה הבאה" className={arrow}>
          <ChevronLeft className="w-6 h-6" />
        </button>
      </div>
    </div>
  );
}
