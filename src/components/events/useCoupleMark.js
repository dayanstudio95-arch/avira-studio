import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { base44 } from "@/api/base44Client";

// One mark of one couple, saved on every change: on the event when there is one, else on the lead (the database keeps
// the two equal, 0133 / 0134). It reads the row itself — the screens that host it hold copies from when they were opened.
// { ready, failed, value, change }: until it is read nothing can be marked over an answer we don't know.
export function useCoupleMark({ eventId = null, leadId = null, field, column, clean, onSaved }) {
  const [state, setState] = useState({ ready: false, failed: false, value: null });
  const chain = useRef(Promise.resolve());
  const saved = useRef(null);
  const wanted = useRef(null);
  const rowKey = useRef("");

  const entity = eventId ? base44.entities.Event : base44.entities.Lead;
  const id = eventId || leadId;

  useEffect(() => {
    setState({ ready: false, failed: false, value: null });
    rowKey.current = id || "";
    if (!id) return;
    let mounted = true;
    entity.filter({ id }, undefined, 1, `id, ${column}`)
      .then((rows) => {
        if (!mounted) return;
        saved.current = clean(rows?.[0]?.[field]);
        setState({ ready: true, failed: false, value: saved.current });
      })
      .catch(() => { if (mounted) setState({ ready: false, failed: true, value: null }); });
    return () => { mounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Shown at once; saved one after another, and only the newest of several quick changes.
  const change = (next) => {
    const forId = id;
    const mine = { next };
    setState((s) => ({ ...s, value: next }));
    wanted.current = mine;
    chain.current = chain.current.then(async () => {
      if (wanted.current !== mine) return;
      try {
        await entity.update(forId, { [field]: next });
        if (rowKey.current === forId) saved.current = next;
        if (wanted.current === mine) onSaved?.(next);
      } catch (e) {
        console.error(`saving ${column} failed:`, e);
        if (wanted.current === mine && rowKey.current === forId) setState((s) => ({ ...s, value: saved.current }));
        toast.error("הסימון לא נשמר", { description: e?.message });
      }
    });
  };

  return { ...state, change };
}
