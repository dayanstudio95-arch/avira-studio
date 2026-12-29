import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type RefObject } from 'react';

/**
 * Pinch and double-tap zoom on phones, double-click on computers: for the gallery's full-screen photo and for a page of
 * the album (src/album/PageViewer.tsx). While zoomed in, a finger moves what is shown instead of moving to the next one.
 */
export function useZoom(ref: RefObject<HTMLElement | null>, onZoomed: (zoomed: boolean) => void) {
  const [z, setZ] = useState({ s: 1, x: 0, y: 0 });
  const [moving, setMoving] = useState(false);
  const points = useRef(new Map<number, { x: number; y: number }>());
  const start = useRef<{ d: number; s: number; x: number; y: number; px: number; py: number } | null>(null);
  const lastTap = useRef({ t: 0, x: 0, y: 0 });
  // A phone may send a "dblclick" of its own after two taps: it used to zoom straight back out.
  const tapped = useRef(0);
  const zoomed = z.s > 1.01;
  useEffect(() => onZoomed(zoomed), [zoomed, onZoomed]);

  /** Keeps what is enlarged covering its frame (no empty space at the edges). */
  const fit = (s: number, x: number, y: number) => {
    const w = ref.current?.offsetWidth ?? 0;
    const h = ref.current?.offsetHeight ?? 0;
    const mx = (w * (s - 1)) / 2;
    const my = (h * (s - 1)) / 2;
    return { s, x: Math.max(-mx, Math.min(mx, x)), y: Math.max(-my, Math.min(my, y)) };
  };
  /** Zoom in on a point (screen coordinates), or back out. */
  const toggleAt = (cx: number, cy: number) => {
    if (zoomed) return setZ({ s: 1, x: 0, y: 0 });
    const r = ref.current!.getBoundingClientRect();
    const s = 2.5;
    const dx = cx - (r.left + r.width / 2);
    const dy = cy - (r.top + r.height / 2);
    setZ(fit(s, -dx * (s - 1), -dy * (s - 1)));
  };
  const distance = () => {
    const [a, b] = [...points.current.values()];
    return Math.hypot(a.x - b.x, a.y - b.y) || 1;
  };

  const style: CSSProperties = {
    transform: `translate(${z.x}px, ${z.y}px) scale(${z.s})`,
    transition: moving ? 'none' : 'transform 0.2s ease',
    cursor: zoomed ? 'grab' : 'zoom-in',
    touchAction: 'none',
  };
  const on = {
    onDoubleClick: (e: MouseEvent) => Date.now() - tapped.current > 700 && toggleAt(e.clientX, e.clientY),
    onPointerDown: (e: PointerEvent) => {
      (e.target as Element).setPointerCapture?.(e.pointerId);
      points.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      setMoving(true);
      if (points.current.size === 2) {
        start.current = { d: distance(), s: z.s, x: z.x, y: z.y, px: 0, py: 0 };
        return;
      }
      if (e.pointerType === 'touch') {
        const now = Date.now();
        const last = lastTap.current;
        if (now - last.t < 300 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 30) {
          toggleAt(e.clientX, e.clientY);
          lastTap.current = { t: 0, x: 0, y: 0 };
          tapped.current = now;
          return;
        }
        lastTap.current = { t: now, x: e.clientX, y: e.clientY };
      }
      start.current = { d: 0, s: z.s, x: z.x, y: z.y, px: e.clientX, py: e.clientY };
    },
    onPointerMove: (e: PointerEvent) => {
      if (!points.current.has(e.pointerId) || !start.current) return;
      points.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const st = start.current;
      if (points.current.size >= 2 && st.d) {
        const s = Math.max(1, Math.min(4, (st.s * distance()) / st.d));
        setZ(fit(s, (st.x * s) / st.s, (st.y * s) / st.s));
      } else if (points.current.size === 1 && zoomed) {
        setZ(fit(z.s, st.x + e.clientX - st.px, st.y + e.clientY - st.py));
      }
    },
    onPointerUp: (e: PointerEvent) => {
      points.current.delete(e.pointerId);
      const left = [...points.current.values()][0];
      start.current = left ? { d: 0, s: z.s, x: z.x, y: z.y, px: left.x, py: left.y } : null;
      if (!left) setMoving(false);
      if (z.s < 1.05) setZ({ s: 1, x: 0, y: 0 });
    },
    onPointerCancel: (e: PointerEvent) => {
      points.current.delete(e.pointerId);
      if (points.current.size === 0) setMoving(false);
    },
  };
  return { zoomed, style, on };
}
