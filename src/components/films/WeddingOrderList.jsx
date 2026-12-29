import { useEffect, useRef, useState } from "react";
import { DragDropContext, Draggable, Droppable } from "@hello-pangea/dnd";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/api/supabaseClient";
import { inOrder } from "@/lib/weddingOrder";

// The weddings of one photographer's page, in the order the couple sees them (2026-12-27, the owner's request; 0125):
// dragged by the handle or moved with the arrows, saved by itself to photographer_pages.wedding_order.
export default function WeddingOrderList({ page, weddings, selectedId = null, onSaved, children }) {
  const [order, setOrder] = useState(page.wedding_order || []);
  const saved = useRef(page.wedding_order || []); // what the page has for sure
  const queue = useRef(Promise.resolve()); // one save after another: an earlier one never lands on a later one
  const latest = useRef(0);
  const box = useRef(null);
  const focus = useRef(null);
  const list = inOrder(weddings, order);

  const go = (from, to) => {
    if (to < 0 || to >= list.length || from === to) return;
    const next = [...list];
    next.splice(to, 0, ...next.splice(from, 1));
    const ids = next.map((g) => g.id);
    setOrder(ids);
    const mine = ++latest.current;
    queue.current = queue.current.then(async () => {
      if (mine !== latest.current) return; // moved again meanwhile: that save has it all
      const { error } = await supabase
        .from("photographer_pages")
        .update({ wedding_order: ids, updated_at: new Date().toISOString() })
        .eq("id", page.id)
        .select("id")
        .single();
      if (!error) {
        saved.current = ids;
        onSaved(ids);
      } else if (mine === latest.current) {
        setOrder(saved.current);
        toast.error("הסדר לא נשמר, נסו שוב");
      }
    });
  };
  // An arrow moves its row: the focus goes along, so it can be pressed again.
  const arrow = (g, from, by) => {
    focus.current = { id: g.id, by };
    go(from, from + by);
  };
  useEffect(() => {
    if (!focus.current) return;
    const { id, by } = focus.current;
    focus.current = null;
    const at = (d) => box.current?.querySelector(`[data-move="${id}:${d}"]`);
    const b = at(by);
    (b && !b.disabled ? b : at(-by))?.focus();
  }, [order]);

  const arrowCls = "p-0.5 text-gray-500 hover:text-white disabled:opacity-30";
  return (
    <div ref={box} data-testid="wedding-order">
      <DragDropContext onDragEnd={(r) => r.destination && go(r.source.index, r.destination.index)}>
        <Droppable droppableId={`weddings-${page.id}`}>
          {(drop) => (
            <div ref={drop.innerRef} {...drop.droppableProps} className="rounded-lg border border-gray-800">
              {list.map((g, i) => (
                <Draggable key={g.id} draggableId={g.id} index={i} isDragDisabled={list.length < 2}>
                  {(drag, snap) => (
                    <div
                      ref={drag.innerRef}
                      {...drag.draggableProps}
                      className={`flex items-center gap-1 pr-2 ${g.id === selectedId ? "bg-[#2a2a1f]" : "bg-gray-900"} ${i ? "border-t border-gray-800" : ""} ${snap.isDragging ? "rounded-lg ring-1 ring-brand-400" : ""}`}
                      data-testid="wedding-item"
                      data-selected={g.id === selectedId || undefined}
                    >
                      <span {...drag.dragHandleProps} className="cursor-grab p-1 text-gray-500 hover:text-white" aria-label={`גרירת ${g.coupleName}`} title="גררו כדי לשנות את הסדר" data-testid="wedding-grip">
                        <GripVertical className="h-4 w-4" />
                      </span>
                      <span className="w-5 text-center text-xs text-brand-300">{i + 1}</span>
                      <div className="min-w-0 flex-1">{children(g)}</div>
                      <span className="flex pl-2">
                        <button type="button" disabled={i === 0} onClick={() => arrow(g, i, -1)} data-move={`${g.id}:-1`} className={arrowCls} aria-label={`${g.coupleName} למעלה`} title="למעלה">
                          <ArrowUp className="h-4 w-4" />
                        </button>
                        <button type="button" disabled={i === list.length - 1} onClick={() => arrow(g, i, 1)} data-move={`${g.id}:1`} className={arrowCls} aria-label={`${g.coupleName} למטה`} title="למטה">
                          <ArrowDown className="h-4 w-4" />
                        </button>
                      </span>
                    </div>
                  )}
                </Draggable>
              ))}
              {drop.placeholder}
            </div>
          )}
        </Droppable>
      </DragDropContext>
    </div>
  );
}
