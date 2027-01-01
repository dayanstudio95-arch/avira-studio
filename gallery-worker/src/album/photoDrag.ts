import type { PointerEvent as ReactPointerEvent, TouchEvent as ReactTouchEvent } from 'react';

const HOLD = 320;
const EDGE = 90;

/**
 * Dragging a photo of a page onto another photo or page (the album built chapter by chapter, GuidedAlbum.tsx): with a
 * mouse at once, with a finger after a short hold (a quick swipe still scrolls). A small copy follows the pointer, and
 * the page scrolls near the top and the bottom of the screen, a `data-scroll-x` row near its two ends. Targets carry
 * `data-key` (a photo) inside `data-drop-page` (its page); page -1 is the tray, where only the whole of it is a target.
 * `whole` (the full editor, §12קצו): only whole pages are targets, and the slots of the open page (`data-slot`; page -2).
 * `count`: how many photos move together. A `data-scroll-y` list scrolls near its top and bottom.
 */
export function photoDrag(src: string, onDrop: (to: { page: number; key?: string; slot?: number }) => void, opts: { whole?: boolean; count?: number } = {}) {
  const lift = (x0: number, y0: number, self: HTMLElement) => {
    let at = { x: x0, y: y0 };
    let over: HTMLElement | null = null;
    let raf = 0;
    const img = document.createElement('img');
    img.src = src;
    img.alt = '';
    let ghost: HTMLElement = img;
    if ((opts.count ?? 1) > 1) {
      ghost = document.createElement('div');
      ghost.dataset.count = String(opts.count);
      ghost.appendChild(img);
    }
    ghost.classList.add('touch-ghost');
    document.body.appendChild(ghost);
    self.classList.add('lifted');
    const mark = () => {
      ghost.style.transform = `translate(${at.x - 40}px, ${at.y - 40}px)`;
      const el = document.elementFromPoint(at.x, at.y) as HTMLElement | null;
      const page = el?.closest<HTMLElement>('[data-drop-page]') ?? null;
      const photo = el?.closest<HTMLElement>('[data-key]');
      const tray = page?.dataset.dropPage === '-1';
      const found = opts.whole ? (page ?? el?.closest<HTMLElement>('[data-slot]') ?? null) : !tray && page && photo && page.contains(photo) ? photo : page;
      // Not onto itself, and a photo of the tray not back onto the tray.
      const next = found === self || ((tray || opts.whole) && page?.contains(self)) ? null : found;
      if (next === over) return;
      over?.classList.remove('drop-over');
      over = next;
      over?.classList.add('drop-over');
    };
    const scroll = () => {
      const d = at.y < EDGE ? at.y - EDGE : at.y > window.innerHeight - EDGE ? at.y - (window.innerHeight - EDGE) : 0;
      if (d) {
        window.scrollBy(0, d / 6);
        mark();
      }
      const row = (document.elementFromPoint(at.x, at.y) as HTMLElement | null)?.closest<HTMLElement>('[data-scroll-x]');
      if (row) {
        const r = row.getBoundingClientRect();
        const by = at.x < r.left + EDGE / 2 ? -9 : at.x > r.right - EDGE / 2 ? 9 : 0;
        if (by) {
          row.scrollLeft += by;
          mark();
        }
      }
      const list = (document.elementFromPoint(at.x, at.y) as HTMLElement | null)?.closest<HTMLElement>('[data-scroll-y]');
      if (list && list.scrollHeight > list.clientHeight) {
        const r = list.getBoundingClientRect();
        const by = at.y < r.top + EDGE / 2 ? -9 : at.y > r.bottom - EDGE / 2 ? 9 : 0;
        if (by) {
          list.scrollTop += by;
          mark();
        }
      }
      raf = requestAnimationFrame(scroll);
    };
    mark();
    raf = requestAnimationFrame(scroll);
    return {
      move(x: number, y: number) {
        at = { x, y };
        mark();
      },
      /** `drop` false = given up (Escape, a second finger). */
      end(drop: boolean) {
        cancelAnimationFrame(raf);
        ghost.remove();
        self.classList.remove('lifted');
        over?.classList.remove('drop-over');
        const page = over?.closest<HTMLElement>('[data-drop-page]')?.dataset.dropPage;
        if (drop && over && page !== undefined) onDrop({ page: Number(page), key: over.dataset.key });
        else if (drop && over?.dataset.slot !== undefined) onDrop({ page: -2, slot: Number(over.dataset.slot) });
      },
    };
  };

  return {
    onPointerDown(e: ReactPointerEvent<HTMLElement>) {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      const self = e.currentTarget;
      const [x, y] = [e.clientX, e.clientY];
      let drag: ReturnType<typeof lift> | null = null;
      const move = (ev: PointerEvent) => {
        if (!drag && Math.hypot(ev.clientX - x, ev.clientY - y) > 6) drag = lift(x, y, self);
        drag?.move(ev.clientX, ev.clientY);
      };
      const stop = (drop: boolean) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', cancel);
        window.removeEventListener('keydown', esc);
        if (!drag) return;
        drag.end(drop);
        // The click the browser sends after a drag is not a tap on the photo.
        const eat = (ev: MouseEvent) => (ev.stopPropagation(), ev.preventDefault());
        window.addEventListener('click', eat, { capture: true, once: true });
        window.setTimeout(() => window.removeEventListener('click', eat, { capture: true }), 0);
      };
      const up = () => stop(true);
      const cancel = () => stop(false);
      const esc = (ev: KeyboardEvent) => ev.key === 'Escape' && stop(false);
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', cancel);
      window.addEventListener('keydown', esc);
    },
    onTouchStart(e: ReactTouchEvent<HTMLElement>) {
      if (e.touches.length !== 1) return;
      const self = e.currentTarget;
      const { clientX: x, clientY: y } = e.touches[0];
      let drag: ReturnType<typeof lift> | null = null;
      const timer = window.setTimeout(() => {
        navigator.vibrate?.(15);
        drag = lift(x, y, self);
      }, HOLD);
      const move = (ev: TouchEvent) => {
        const t = ev.touches[0];
        if (!drag) {
          if (Math.hypot(t.clientX - x, t.clientY - y) > 10) stop(false);
          return;
        }
        ev.preventDefault();
        drag.move(t.clientX, t.clientY);
      };
      const stop = (drop: boolean) => {
        window.clearTimeout(timer);
        document.removeEventListener('touchmove', move);
        document.removeEventListener('touchend', end);
        document.removeEventListener('touchcancel', cancel);
        drag?.end(drop);
        drag = null;
      };
      const end = (ev: TouchEvent) => {
        if (drag) ev.preventDefault(); // no click after a drag
        stop(true);
      };
      const cancel = () => stop(false);
      document.addEventListener('touchmove', move, { passive: false });
      document.addEventListener('touchend', end, { passive: false });
      document.addEventListener('touchcancel', cancel);
    },
    onContextMenu(e: { preventDefault: () => void }) {
      e.preventDefault(); // holding a photo would open the phone's menu
    },
  };
}
