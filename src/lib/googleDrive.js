// Google Drive, read-only, for the album editor (2026-10-08). The couple's photos stay in the
// studio's Drive folder (shared "anyone with the link"); nothing is copied to our storage.
// Verified on a real 150-photo folder (Chrome):
//   - list: Drive API v3 files.list with a browser API key (VITE_GOOGLE_API_KEY, restricted to
//     the Drive API and to our site's address) — one call, ~0.4s.
//   - thumbnails: lh3.googleusercontent.com/d/<id>=w<size> — ONLY with referrerPolicy
//     "no-referrer"; sent with our site as referrer Google refuses the image.
//   - originals: files/<id>?alt=media&key=… (needs our referrer for the key) ~2s per 10–19MB.
import { cameraOf } from "./albumDesign";
import { withRetry } from "./netRetry";

const KEY = import.meta.env?.VITE_GOOGLE_API_KEY; // `?.` so the pure helpers load in node tests
const API = "https://www.googleapis.com/drive/v3/files";

export const hasDriveKey = () => Boolean(KEY);

// Accepts a folder link (…/folders/<id>?usp=sharing, ?id=<id>) or a bare id.
export function parseFolderId(input) {
  const s = String(input || "").trim();
  const m = s.match(/\/folders\/([A-Za-z0-9_-]{10,})/) || s.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{10,}$/.test(s) ? s : null;
}

const SUPPORTED = new Set(["image/jpeg", "image/png"]);

const FILE_FIELDS = "id,name,mimeType,size,imageMediaMetadata(width,height,rotation,time)";

function assetOf(f) {
  const meta = f.imageMediaMetadata || {};
  const turned = meta.rotation === 1 || meta.rotation === 3;
  return {
    id: f.id,
    name: f.name,
    w: turned ? meta.height : meta.width,
    h: turned ? meta.width : meta.height,
    time: meta.time || null,
    size: Number(f.size) || 0,
    camera: cameraOf(f.name),
  };
}

// The same for single files, by their ids (a couple's choice in their gallery, albumFromChoice.js), a few at a time.
// → { assets, missing: [id] } (missing = deleted, not shared, or not JPG / PNG). Anything else throws: a sketch
// without some of the photos would look whole.
export async function readDriveFiles(ids, { onProgress = null, atOnce = 8 } = {}) {
  if (!KEY) throw new Error("חסר מפתח Google במערכת (VITE_GOOGLE_API_KEY)");
  const found = new Map();
  const missing = [];
  const queue = [...ids];
  let done = 0;
  const readOne = async (id) => {
    const res = await fetch(`${API}/${id}?fields=${encodeURIComponent(FILE_FIELDS)}&key=${KEY}`);
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      if (SUPPORTED.has(body.mimeType)) found.set(id, assetOf(body));
      else missing.push(id);
      return;
    }
    if (res.status === 404) {
      missing.push(id);
      return;
    }
    const e = new Error(`שגיאה מגוגל דרייב (${res.status}). נסו שוב בעוד דקה.`);
    e.status = res.status;
    e.transient = /ratelimit|quotaexceeded|backenderror/i.test(body?.error?.errors?.[0]?.reason || "");
    throw e;
  };
  const worker = async () => {
    while (queue.length) {
      const id = queue.shift();
      await withRetry(() => readOne(id));
      onProgress?.(++done, ids.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, ids.length) }, worker));
  return { assets: ids.map((id) => found.get(id)).filter(Boolean), missing };
}

// → { assets, skipped: [{ name, reason }] }. Throws an Error with a Hebrew message.
export async function listFolderImages(folderId) {
  if (!KEY) throw new Error("חסר מפתח Google במערכת (VITE_GOOGLE_API_KEY)");
  const fields = `nextPageToken,files(${FILE_FIELDS})`;
  const files = [];
  let pageToken = "";
  do {
    const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
    const url = `${API}?q=${q}&pageSize=1000&fields=${encodeURIComponent(fields)}&key=${KEY}${pageToken ? `&pageToken=${pageToken}` : ""}`;
    const res = await fetch(url);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = body?.error?.message || "";
      if (res.status === 404 || /not found/i.test(msg)) throw new Error("התיקייה לא נמצאה — צריך לשתף אותה ב\"כל מי שיש לו את הקישור\"");
      if (res.status === 403) throw new Error("גוגל לא מאשר גישה לתיקייה (שיתוף או מפתח)");
      throw new Error(`שגיאה מגוגל דרייב (${res.status})`);
    }
    files.push(...(body.files || []));
    pageToken = body.nextPageToken || "";
  } while (pageToken);

  const assets = [];
  const skipped = [];
  for (const f of files) {
    if (f.mimeType === "application/vnd.google-apps.folder") continue;
    if (!SUPPORTED.has(f.mimeType)) {
      skipped.push({ name: f.name, reason: /heic|heif/i.test(f.mimeType + f.name) ? "HEIC — צריך לייצא כ-JPG" : "לא JPG/PNG" });
      continue;
    }
    assets.push(assetOf(f));
  }
  if (!assets.length && !skipped.length) throw new Error("התיקייה ריקה");
  return { assets, skipped };
}

export const thumbUrl = (id, width = 400) => `https://lh3.googleusercontent.com/d/${id}=w${width}`;

// Throws with .status, and .transient for Drive's rate limits (a 403 that clears by itself), so the caller can
// retry those (netRetry.js) but not a file that's gone or no longer shared.
// After many big downloads in a row the API answers 503 for minutes, for every file, and without CORS headers — the
// browser only says "Failed to fetch" (measured 2026-11-05 on a 31-spread export; the owner's "אור ונועה" export
// stopped the same way). fetchDriveImage below falls back to Google's image server then.
export async function fetchOriginal(id) {
  const res = await fetch(`${API}/${id}?alt=media&key=${KEY}`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const reason = body?.error?.errors?.[0]?.reason || "";
    const e = new Error(`הורדת התמונה המקורית נכשלה (${res.status})`);
    e.status = res.status;
    e.transient = /ratelimit|quotaexceeded|backenderror/i.test(reason);
    throw e;
  }
  return res.blob();
}

// The same photo from Google's image server (the one the thumbnails come from), at full size (=s0). It answers with
// CORS (only with no referrer, like the thumbnails) and kept working while the API refused. Checked 2026-11-05 on 4
// photos: same width × height as the original, colour profile (ICC) kept; the file is 0–0.4% smaller — part of the
// camera metadata (EXIF / XMP) is left out, not the picture.
export async function fetchFullSizeImage(id) {
  const res = await fetch(`https://lh3.googleusercontent.com/d/${id}=s0`, { referrerPolicy: "no-referrer" });
  if (!res.ok) {
    const e = new Error(`הורדת התמונה נכשלה (${res.status})`);
    e.status = res.status;
    throw e;
  }
  return res.blob();
}

// The original for printing: the Drive API; while it refuses (503 / rate limit / connection dropped) the image server
// instead, and the API is left alone for 5 minutes (every refused call costs 7–10s). → { blob, via: "api" | "image" }
let apiRestUntil = 0;
export async function fetchDriveImage(id) {
  if (Date.now() >= apiRestUntil) {
    try {
      return { blob: await fetchOriginal(id), via: "api" };
    } catch (e) {
      const status = Number(e?.status);
      const refused = e?.name === "TypeError" || e?.transient || status === 429 || status >= 500;
      if (!refused) throw e;
      apiRestUntil = Date.now() + 5 * 60 * 1000;
    }
  }
  return { blob: await fetchFullSizeImage(id), via: "image" };
}
