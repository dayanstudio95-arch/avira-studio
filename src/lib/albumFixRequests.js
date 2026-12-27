import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/api/supabaseClient";

// The couple's correction requests, for the sketch editor (2026-12-27: they were seen only on the order page, so
// whoever fixed a spread had to remember the request or go back and forth).
//
// A request belongs to a spread of an exported VERSION (a number, 1..n); the editor works on pages with their own ids,
// and pages get moved after the export. So a request follows the page that was in that place when the version went out:
// the export keeps a copy of the design (album_design_revisions, label "exported").

// Which version's requests to show: the one the couple sees now, or — when they haven't answered it yet — the newest
// one before it that they did answer. `newestFirst`: version ids, newest first; `reviewed`: ids with an answer.
export function reviewedVersionId(newestFirst, currentId, reviewed) {
  const from = Math.max(0, newestFirst.indexOf(currentId));
  return newestFirst.slice(from).find((id) => reviewed.has(id)) || null;
}

// decisions + the version's spreads + the pages at export time → requests that know their page.
// pageId null = the version did not come out of the editor (uploaded by hand), so only the number is known.
export function buildRequests({ decisions, spreads, exportedPages }) {
  const seqOf = new Map(spreads.map((s) => [s.id, s.sequence_number]));
  const known = Array.isArray(exportedPages) && exportedPages.length === spreads.length;
  return decisions
    .filter((d) => d.decision === "needs_revision" && seqOf.has(d.spread_id))
    .map((d) => {
      const seq = seqOf.get(d.spread_id);
      return {
        id: d.id,
        spreadId: d.spread_id,
        seq,
        comment: (d.comment || "").trim(),
        x: d.point_x == null ? null : Number(d.point_x),
        y: d.point_y == null ? null : Number(d.point_y),
        pageId: known ? exportedPages[seq - 1]?.id || null : null,
      };
    })
    .sort((a, b) => a.seq - b.seq);
}

// Requests → the pages as they are now. `gone`: the page was deleted (or the sketch was built again) — still shown,
// never dropped quietly.
export function placeRequests(requests, pages) {
  const at = new Map(pages.map((p, i) => [p.id, i]));
  const placed = [];
  const gone = [];
  for (const r of requests) {
    const index = r.pageId ? at.get(r.pageId) : r.seq <= pages.length ? r.seq - 1 : undefined;
    if (index == null) gone.push(r);
    else placed.push({ ...r, pageId: pages[index].id, index, byNumber: !r.pageId });
  }
  placed.sort((a, b) => a.index - b.index);
  return { placed, gone };
}

const must = ({ data, error }) => {
  if (error) throw error;
  return data;
};

const NONE = { requests: [], versionNumber: null, currentNumber: null, old: false };

// refreshKey: the last exported version — a new export makes these the requests of the version before it.
export function useFixRequests({ orderId, designId, refreshKey }) {
  const [state, setState] = useState({ ...NONE, loaded: false, error: false });
  const lastKey = useRef(null);

  const load = useCallback(async () => {
    try {
      const [order, versions, rounds] = await Promise.all([
        supabase.from("album_orders").select("current_version_id").eq("id", orderId).maybeSingle().then(must),
        supabase.from("album_versions").select("id, version_number, created_at").eq("album_order_id", orderId).order("version_number", { ascending: false }).then(must),
        supabase.from("album_review_rounds").select("id, version_id").eq("album_order_id", orderId).eq("status", "submitted").order("round_number", { ascending: false }).then(must),
      ]);
      const current = versions.find((v) => v.id === order?.current_version_id);
      const versionId = reviewedVersionId(versions.map((v) => v.id), order?.current_version_id, new Set(rounds.map((r) => r.version_id)));
      const round = versionId && rounds.find((r) => r.version_id === versionId); // the last answer on that version
      const key = `${round?.id || ""}|${order?.current_version_id || ""}`;
      if (key === lastKey.current) return;
      if (!round) {
        lastKey.current = key;
        setState({ ...NONE, loaded: true, error: false });
        return;
      }
      const at = versions.findIndex((v) => v.id === versionId);
      const version = versions[at];
      const next = versions[at - 1];
      let exported = supabase.from("album_design_revisions").select("created_at, pages:doc->pages").eq("design_id", designId).eq("label", "exported").gte("created_at", version.created_at);
      if (next) exported = exported.lt("created_at", next.created_at);
      const [decisions, spreads, revisions] = await Promise.all([
        supabase.from("album_spread_decisions").select("id, spread_id, decision, comment, point_x, point_y").eq("review_round_id", round.id).then(must),
        supabase.from("album_spreads").select("id, sequence_number").eq("version_id", versionId).then(must),
        exported.order("created_at", { ascending: true }).limit(1).then(must),
      ]);
      lastKey.current = key;
      setState({
        requests: buildRequests({ decisions, spreads, exportedPages: revisions[0]?.pages }),
        versionNumber: version.version_number,
        currentNumber: current?.version_number ?? null,
        old: versionId !== order?.current_version_id,
        loaded: true,
        error: false,
      });
    } catch {
      setState((s) => ({ ...s, error: true }));
    }
  }, [orderId, designId]);

  // The couple may answer while the editor is open.
  useEffect(() => {
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [load, refreshKey]);

  return { ...state, reload: load };
}
