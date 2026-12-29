// The couple picks an enlargement's photo from their own gallery (2026-12-29, the owner's request; docs/FEATURES.md
// §12קפז). The gallery site answers with the portal link alone (gallery-worker/worker/enlargements.ts): the photos by
// their sets, a large preview, and the copy of the original into the order. The link goes in the body, never in an address.
const FILMS_BASE_URL = (import.meta.env?.VITE_FILMS_BASE_URL || "").replace(/\/$/, "");

const post = (path, data) =>
  fetch(`${FILMS_BASE_URL}/api/album-portal/gallery${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });

/**
 * The tabs of the picker: [{ id, name, photos: [{ id, key, galleryId, ar, src }] }] — the gallery's sets in their
 * order, photos in no set at the end; a second gallery of the same wedding after the first.
 */
export function pickerTabs(galleries, base = FILMS_BASE_URL) {
  const tabs = [];
  for (const g of galleries || []) {
    const photos = (g.photos || []).map((p) => ({
      id: `${g.id}/${p.key}`,
      key: p.key,
      galleryId: g.id,
      set: p.set,
      ar: p.ar > 0 ? p.ar : 1.5,
      src: `${base}/api/photos/${g.id}/v${g.gen || 0}/${p.key}?s=m&pt=${encodeURIComponent(g.thumbsToken)}`,
    }));
    const known = new Set((g.sets || []).map((s) => s.id));
    const add = (id, name, list) => list.length && tabs.push({ id: `${g.id}/${id}`, name, photos: list });
    for (const s of g.sets || []) add(s.id, s.name, photos.filter((p) => p.set === s.id));
    add("", known.size ? "תמונות נוספות" : "כל התמונות", photos.filter((p) => !known.has(p.set)));
  }
  return tabs;
}

/** The couple's photos by tabs; [] = no gallery of ours (a Pixieset couple), or it can't be read now: they upload a file. */
export async function loadPickerTabs(token) {
  if (!FILMS_BASE_URL) return [];
  try {
    const res = await post("", { token });
    return res.ok ? pickerTabs((await res.json()).galleries) : [];
  } catch {
    return [];
  }
}

/** A photo large, as an address for an <img> (revoke it after). */
export async function largePreview(token, photo) {
  const res = await post("/preview", { token, galleryId: photo.galleryId, key: photo.key });
  if (!res.ok) throw new Error("preview failed");
  return URL.createObjectURL(await res.blob());
}

/** Copies the original into the order → { path, width, height }. Throws with words for the couple. */
export async function pickPhoto(token, addonId, photo) {
  let res;
  try {
    res = await post("/pick", { token, addonId, galleryId: photo.galleryId, key: photo.key });
  } catch {
    throw new Error("אין חיבור לאינטרנט. נסו שוב.");
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || "לא הצלחנו לשמור את התמונה. נסו שוב.");
  return body;
}
