// Enlargement photos in an album order (2026-12-09, the owner asked). An add-on that needs a photo (canvas / glass
// enlargement, album_addons.requires_upload) gets the couple's ORIGINAL file — 4 of the first 6 were screenshots or
// WhatsApp copies (0.3–1.6MB) and went to print like that. Now:
//   - the couple's page reads the photo's pixel size before uploading and refuses one under MIN_ENLARGEMENT_LONG_SIDE
//     on its long side (the owner chose "don't accept, explain"), with how to get the original from the gallery;
//   - the size rides in the stored file's name (`<ms>-<w>x<h>-<name>`) so the studio sees it without opening the file;
//   - the studio's order page shows a small preview (made once in the studio's browser, kept next to the original as
//     `<original>.thumb-<w>x<h>.jpg` — never re-encodes the original), the size, a full-quality download and a print-shop
//     link with a clear file name, and one "copy a message for the print shop" with every link.
// Couples of the studio's own galleries pick the photo from the gallery instead (2026-12-29, §12קפז, src/lib/galleryPick.js):
// the gallery Worker copies the original into the same folder, its set in the name. Pixieset couples upload a file.

/** The long side, in pixels, an enlargement photo needs (60/90 cm at about 85 dpi; an original is about 6000). */
export const MIN_ENLARGEMENT_LONG_SIDE = 3000;

/** How many bytes of a file are read to find its pixel size (a camera's EXIF block comes before it). */
const HEADER_BYTES = 512 * 1024;

const isSof = (m) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;

/** Pixel size from the first bytes of a JPEG (SOF) or PNG (IHDR); null when it isn't in them. */
export function pixelSizeFromBytes(bytes) {
  if (!bytes || bytes.length < 24) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return null;
      const marker = bytes[i + 1];
      if (marker === 0xff) {
        i += 1; // fill byte
        continue;
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2; // markers with no length
        continue;
      }
      const len = (bytes[i + 2] << 8) | bytes[i + 3];
      if (len < 2) return null;
      if (isSof(marker)) {
        const height = (bytes[i + 5] << 8) | bytes[i + 6];
        const width = (bytes[i + 7] << 8) | bytes[i + 8];
        return width > 0 && height > 0 ? { width, height } : null;
      }
      i += 2 + len;
    }
    return null;
  }
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = v.getUint32(16);
    const height = v.getUint32(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  return null;
}

/** The browser decodes it (a format the header reader doesn't know, or a very long EXIF block). */
function decodedSize(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    const done = (size) => {
      URL.revokeObjectURL(url);
      resolve(size);
    };
    img.onload = () => done(img.naturalWidth > 0 ? { width: img.naturalWidth, height: img.naturalHeight } : null);
    img.onerror = () => done(null);
    img.src = url;
  });
}

/** A file's (or blob's) pixel size; null when the browser can't read it at all. */
export async function readImageSize(file) {
  try {
    const head = new Uint8Array(await file.slice(0, HEADER_BYTES).arrayBuffer());
    const fromHeader = pixelSizeFromBytes(head);
    if (fromHeader) return fromHeader;
  } catch {
    // fall through to decoding
  }
  if (typeof Image === "undefined") return null;
  return decodedSize(file);
}

export const longSide = (size) => (size ? Math.max(size.width, size.height) : 0);
export const sizeText = (size) => (size ? `${size.width}×${size.height}` : "");
/** The size inside Hebrew text: kept left-to-right (otherwise "1080×1350" shows as "1350×1080"). */
const sizeInText = (size) => `\u2066${sizeText(size)}\u2069`;

/** null = fine for an enlargement; otherwise what the couple sees (the file is not taken). */
export function enlargementFileProblem(size, fileName) {
  const name = fileName ? `"${fileName}" ` : "";
  if (!size) return `${name}לא נקלטה: לא הצלחנו לקרוא את הקובץ. העלו את התמונה כקובץ JPG מהגלריה.`;
  if (longSide(size) < MIN_ENLARGEMENT_LONG_SIDE) {
    return `${name}לא נקלטה: הקובץ קטן מדי להגדלה (${sizeInText(size)}). צריך את הקובץ המקורי מהגלריה, באיכות המלאה — לא צילום מסך ולא תמונה ששלחו בוואטסאפ.`;
  }
  return null;
}

/** The name sent to album-portal createAddonUploadUrl: the size first, so the stored name carries it. */
export function uploadNameWithSize(size, fileName) {
  const name = String(fileName || "image");
  return size ? `${size.width}x${size.height}-${name}` : name;
}

const lastPart = (key) => String(key || "").split("/").pop();

/** The size in a stored add-on file's name (`<ms>-<w>x<h>-…`); null for files uploaded before 2026-12-09. */
export function sizeFromKey(key) {
  const m = /^\d+-(\d{2,5})x(\d{2,5})-/.exec(lastPart(key));
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
}

/**
 * A photo the couple picked from their gallery (`<ms>-<w>x<h>-@<set, base64url>@-<file name>`, pickedName in
 * gallery-worker/worker/enlargements.ts) → { set, name }; null for a file they uploaded.
 */
export function fromGallery(key) {
  const m = /^\d+-\d+x\d+-@([A-Za-z0-9_-]*)@-(.+)$/.exec(lastPart(key));
  if (!m) return null;
  try {
    const bytes = Uint8Array.from(atob(m[1].replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    return { set: new TextDecoder().decode(bytes), name: m[2] };
  } catch {
    return { set: "", name: m[2] };
  }
}

/** The studio's preview of an add-on file, kept next to it. */
export const thumbKeyFor = (key, size) => `${key}.thumb${size ? `-${size.width}x${size.height}` : ""}.jpg`;
export const isThumbName = (name) => /\.thumb(?:-\d+x\d+)?\.jpg$/.test(String(name || ""));

/** A preview's name in the folder listing → the size it recorded (for files whose own name has none). */
export function sizeFromThumbName(name) {
  const m = /\.thumb-(\d+)x(\d+)\.jpg$/.exec(String(name || ""));
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
}

/** The preview in a folder listing (names only) for a stored file, if one was made. */
export function findThumbName(names, key) {
  const base = `${lastPart(key)}.thumb`;
  return (names || []).find((n) => String(n).startsWith(base) && isThumbName(n)) || null;
}

/** "ok" | "small" | "unknown" — what the studio's row says about the file. */
export function enlargementQuality(size) {
  if (!size) return "unknown";
  return longSide(size) >= MIN_ENLARGEMENT_LONG_SIDE ? "ok" : "small";
}

const cleanForFileName = (text) =>
  String(text || "")
    .replace(/(\d)\s*\/\s*(\d)/g, "$1x$2")
    .replace(/[\\/:*?"<>|\n\r\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The name the print shop's download gets: "<couple> - <add-on> - <n>.jpg" (50/70 → 50x70). */
export function printFileName({ coupleName, addonName, index = 0, count = 1, key }) {
  const ext = (/\.([a-zA-Z0-9]{2,5})$/.exec(lastPart(key)) || [, "jpg"])[1].toLowerCase();
  const parts = [cleanForFileName(coupleName), cleanForFileName(addonName)].filter(Boolean);
  if (count > 1) parts.push(String(index + 1));
  return `${parts.join(" - ") || "הגדלה"}.${ext}`;
}

/**
 * A signed Storage link that downloads under `name`. supabase-js's own `{ download }` option encodes the name twice
 * (checked on staging 2026-12-09: a Hebrew name arrived as "%D7%93…"), so it is added here, encoded once.
 */
export function withDownloadName(signedUrl, name) {
  return `${signedUrl}${signedUrl.includes("?") ? "&" : "?"}download=${encodeURIComponent(name)}`;
}

/**
 * The message the studio pastes to the print shop. items: [{ addonName, quantity, links: [url] }].
 * One photo for several copies says so; links stay valid for `days`.
 */
export function printShopMessage({ coupleName, dateText, items, days = 30 }) {
  const head = `הגדלות — ${coupleName || "הזמנת אלבום"}${dateText ? ` (${dateText})` : ""}`;
  const lines = [head, ""];
  let n = 0;
  for (const item of items || []) {
    const links = item.links || [];
    const qty = Number(item.quantity) > 1 ? ` × ${item.quantity}` : "";
    const same = links.length === 1 && Number(item.quantity) > 1 ? " (אותה תמונה לכולן)" : "";
    links.forEach((url, i) => {
      n += 1;
      const which = links.length > 1 ? ` — תמונה ${i + 1} מתוך ${links.length}` : "";
      lines.push(`${n}. ${item.addonName}${qty}${same}${which}`);
      lines.push(url);
    });
  }
  lines.push("", `הקבצים באיכות מלאה. הקישורים פעילים ${days} יום.`);
  return lines.join("\n");
}
