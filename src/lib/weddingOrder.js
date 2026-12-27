// The order of the weddings on a photographer's page (photographer_pages.wedding_order, 0125): those the studio placed,
// in its order, then the rest newest first. The couple's page does the same (inOrder, gallery-worker/worker/photographerPage.ts).
export function inOrder(weddings, order = []) {
  const at = new Map(order.map((id, i) => [id, i]));
  const place = (g) => at.get(g.id) ?? order.length;
  return [...weddings].sort((a, b) => place(a) - place(b) || (b.date || "").localeCompare(a.date || ""));
}
