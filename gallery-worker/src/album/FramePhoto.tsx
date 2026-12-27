// "להזיז במסגרת" (Avira, §12קעו): the photo in its own frame, large enough for a finger: dragged and enlarged until the
// right part of it shows. Nothing changes on the page until "שמירה".
import { useRef, useState, type PointerEvent } from 'react';
import { albumSize, centerFromOffset, placePhoto, slotAspect, template, type AlbumSpread, type SlotFill } from '../../shared/album';
import { plainCrop } from '../../shared/album-guide';

const MAX_ZOOM = 3;

export function FramePhoto({ spread, photo, sizeKey, ar, base, onSave }: { spread: AlbumSpread; photo: string; sizeKey: string; ar: number; base: string; onSave: (crop: Pick<SlotFill, 'zoom' | 'cx' | 'cy'>) => void }) {
  const i = spread.fills.findIndex((f) => f.photo === photo);
  const slot = template(spread.template).slots[i];
  const [fill, setFill] = useState<SlotFill>(() => spread.fills[i] ?? plainCrop(photo));
  const box = useRef<HTMLDivElement>(null);
  const from = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  if (!slot) return null;
  const aspect = slotAspect(slot, albumSize(sizeKey));
  const p = placePhoto(aspect, ar, fill);

  const down = (e: PointerEvent) => {
    from.current = { x: e.clientX, y: e.clientY, left: p.x, top: p.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    const d = from.current;
    const el = box.current;
    if (!d || !el) return;
    const x = Math.min(0, Math.max(1 - p.w, d.left + (e.clientX - d.x) / el.clientWidth));
    const y = Math.min(0, Math.max(1 - p.h, d.top + (e.clientY - d.y) / el.clientHeight));
    setFill({ ...fill, ...centerFromOffset(x, y, p.w, p.h) });
  };
  const up = () => (from.current = null);

  return (
    <>
      <p>גוררים את התמונה עד שרואים את מה שחשוב.</p>
      <div ref={box} className="ga-frame" style={{ aspectRatio: String(aspect), width: `min(100%, ${(46 * aspect).toFixed(2)}dvh)` }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} data-testid="ga-frame">
        <img src={`${base}/${photo}?s=l`} alt="" draggable={false} style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${p.w * 100}%`, height: `${p.h * 100}%` }} />
      </div>
      <label className="ga-zoomer">
        הגדלה
        <input type="range" min={1} max={MAX_ZOOM} step={0.01} value={Math.min(MAX_ZOOM, fill.zoom)} onChange={(e) => setFill({ ...fill, zoom: Number(e.target.value) })} data-testid="ga-frame-zoom" />
      </label>
      <div className="ga-frame-foot">
        <button type="button" className="ga-btn" onClick={() => setFill(plainCrop(photo))} data-testid="ga-frame-reset">
          כמו שהיה
        </button>
        <button type="button" className="ga-btn dark" onClick={() => onSave({ zoom: fill.zoom, cx: fill.cx, cy: fill.cy })} data-testid="ga-frame-save">
          שמירה
        </button>
      </div>
    </>
  );
}
