import { useEffect, useRef, useState } from "react";
import { dropPlace } from "@films-shared/photoOrder";

// Dragging photos to another place in the gallery's grid (Avira, 2026-12-24, the owner's request). The browser's own
// drag, as in the album editor. A yellow line shows where the photos go in; near the top or the bottom of the screen
// the page scrolls by itself (a set can be hundreds of photos long).

const EDGE = 110; // px from the top / bottom of the screen where the page starts to scroll
const SPEED = 22; // px a frame at the very edge

function scrollerOf(el) {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    if (p.scrollHeight > p.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  }
  return document.scrollingElement;
}

/** What follows the mouse when a few photos move together: their number. */
function countBadge(n) {
  const el = document.createElement("div");
  el.textContent = `${n.toLocaleString("he-IL")} תמונות`;
  el.dir = "rtl";
  el.style.cssText = "position:fixed;top:-200px;right:0;padding:8px 14px;border-radius:999px;background:#facc15;color:#111;font:600 14px system-ui,sans-serif";
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 0);
  return el;
}

/**
 * `keys`: the photos on screen, in order. `selected`: dragging one of them takes all of them. `onMove(moved, before)`:
 * the photos to move and the photo they go before (null = the end). `bottom`: the height of a bar over the page's
 * bottom, so the page scrolls above it.
 * The drag is followed on the whole window, not on the grid: a message or a pill floating over the photos doesn't
 * swallow the drop.
 */
export function usePhotoDrag({ enabled, keys, selected, onMove, bottom = 0 }) {
  const grid = useRef(null);
  const line = useRef(null);
  const drag = useRef(null); // { moved, index, x, y, scroller, frame, stop }
  const [moving, setMoving] = useState(null);
  // The list may change while a photo is held (a save's answer): the drop reads what is on screen then.
  const now = useRef({ keys, onMove, bottom });
  now.current = { keys, onMove, bottom };

  const end = () => {
    const d = drag.current;
    drag.current = null;
    if (d) {
      cancelAnimationFrame(d.frame);
      d.stop();
    }
    if (line.current) line.current.style.display = "none";
    setMoving(null);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- leaving the page only
  useEffect(() => end, []);

  /** Where the photos would go in now, with the line there; null when the pointer is off the photos. */
  const place = () => {
    const d = drag.current;
    const el = grid.current;
    const first = el?.firstElementChild;
    const l = line.current;
    if (!d || !first || !l) return;
    const box = el.getBoundingClientRect();
    const off = d.x < box.left - 24 || d.x > box.right + 24 || d.y < box.top - 24 || d.y > box.bottom + 24 || d.y > window.innerHeight - now.current.bottom;
    d.index = null;
    l.style.display = off ? "none" : "block";
    if (off) return;
    const css = getComputedStyle(el);
    const gap = parseFloat(css.columnGap) || 0;
    const cell = first.getBoundingClientRect().width;
    const at = dropPlace({ x: d.x, y: d.y }, { left: box.left, top: box.top, width: box.width, cell, gap, columns: css.gridTemplateColumns.split(" ").length, count: now.current.keys.length, rtl: css.direction === "rtl" });
    d.index = at.index;
    l.style.insetInlineStart = `${at.column * (cell + gap) - gap / 2 - 2}px`;
    l.style.top = `${at.row * (cell + gap)}px`;
    l.style.height = `${cell}px`;
  };

  // The page scrolls while the photo is held near an edge, also over the bars that cover it — until the first or the
  // last photo is in view: past that the photos would run away from under the mouse.
  const scroll = () => {
    const d = drag.current;
    if (!d) return;
    const low = window.innerHeight - now.current.bottom;
    const box = grid.current?.getBoundingClientRect();
    const by = !box ? 0 : d.y < EDGE && box.top < 12 ? d.y - EDGE : d.y > low - EDGE && box.bottom > low - 12 ? d.y - (low - EDGE) : 0;
    if (by) {
      d.scroller.scrollTop += Math.max(-1, Math.min(1, by / EDGE)) * SPEED;
      place();
    }
    d.frame = requestAnimationFrame(scroll);
  };

  const start = (key, e) => {
    const moved = new Set(selected.has(key) ? keys.filter((k) => selected.has(k)) : [key]);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", "");
    if (moved.size > 1) e.dataTransfer.setDragImage(countBadge(moved.size), 20, 20);
    const over = (ev) => {
      const d = drag.current;
      if (!d) return;
      d.x = ev.clientX;
      d.y = ev.clientY;
      place();
      if (d.index === null) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = "move";
    };
    const drop = (ev) => {
      over(ev);
      const index = drag.current?.index ?? null;
      end();
      if (index === null) return;
      now.current.onMove([...moved], now.current.keys.slice(index).find((k) => !moved.has(k)) ?? null);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    drag.current = {
      moved,
      index: null,
      x: e.clientX,
      y: e.clientY,
      scroller: scrollerOf(grid.current),
      stop: () => {
        window.removeEventListener("dragover", over);
        window.removeEventListener("drop", drop);
      },
      // After the browser took its picture of the photo: a change to it now would end the drag.
      frame: requestAnimationFrame(() => {
        if (!drag.current) return;
        setMoving(moved);
        scroll();
      }),
    };
  };

  return {
    gridRef: grid,
    lineRef: line,
    moving,
    cell: (key) => (enabled ? { draggable: true, onDragStart: (e) => start(key, e), onDragEnd: end } : null),
  };
}
