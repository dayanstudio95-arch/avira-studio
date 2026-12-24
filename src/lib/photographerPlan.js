// The photographers' upload page (Avira, 2026-12-24): what goes where in his folder in the studio's Drive, and what is
// already there. planUpload (driveUploadPlan.js) reads the dropped folders; here they are fitted to his own folder, which
// sits inside the event's one. Pure — tested in scripts/test-whatsapp-bot.mjs.
import { planUpload } from "@/lib/driveUploadPlan";

/** Folders inside the photographer's own (as supabase/functions/_shared/photographerPortal.ts MAX_DIRS). */
export const MAX_DIRS = 2;
/** One photo is at most this big (as MAX_PHOTO_BYTES there). */
export const MAX_PHOTO_BYTES = 300 * 1024 * 1024;
const RAW_EXT = /\.(cr2|cr3|nef|nrw|arw|raf|rw2|orf|dng|pef|srw)$/i;

// The server takes no slash and no control character in a name.
const plain = (s) => [...String(s)].map((c) => (c === "/" || c === "\\" || c.charCodeAt(0) < 32 ? "-" : c)).join("").trim();

/** ["חתונה", "ייצוא", "מלא"] → ["חתונה", "ייצוא - מלא"]: the gallery reads no deeper. */
export function fitDir(dir) {
  const parts = (dir || []).map(plain).filter(Boolean);
  const out = parts.length <= MAX_DIRS ? parts : [...parts.slice(0, MAX_DIRS - 1), parts.slice(MAX_DIRS - 1).join(" - ")];
  return out.map((p) => p.slice(0, 150).trim());
}

/** planUpload for his folder: every photo's `dir` fits, `raw` = how many RAW files were left out, `big` = over the limit. */
export function planShooter(files) {
  const plan = planUpload(files);
  const items = plan.files.map((f) => ({ ...f, name: plain(f.name), dir: fitDir(f.dir) }));
  const ok = items.filter((f) => f.size > 0 && f.size <= MAX_PHOTO_BYTES && f.name.length <= 200);
  return {
    ...plan,
    files: ok,
    count: ok.length,
    bytes: ok.reduce((s, f) => s + f.size, 0),
    raw: (files || []).filter((f) => RAW_EXT.test(f?.path || "")).length,
    bad: items.length - ok.length,
  };
}

/** The folders of a plan, each once. */
export const dirsOf = (files) => [...new Map(files.filter((f) => f.dir.length).map((f) => [f.dir.join("/"), f.dir])).values()];

const numbered = (name, n) => (n === 1 ? name : name.replace(/(\.[^.]+)$/, ` (${n})$1`));

/**
 * What still has to go: `have` = what is in his folder ([{ d: "חופה", n: "A.jpg", s: 1234 }]). A photo of the same name
 * and size is there already (`there: true`: an upload that stopped and started again); the same name with another size is
 * another photo ("הוספת תמונות" from a second camera) and gets the next free name, "A (2).jpg".
 */
export function placeFiles(files, have) {
  const taken = new Map(); // "d/name" → size, or null once a photo of this upload has it
  for (const h of have || []) taken.set(`${h.d}/${h.n.toLowerCase()}`, Number(h.s) || 0);
  return files.map((f) => {
    const dir = f.dir.join("/");
    const base = f.name;
    for (let n = 1; ; n++) {
      const name = numbered(base, n);
      const key = `${dir}/${name.toLowerCase()}`;
      const size = taken.get(key);
      if (size === undefined || (size !== null && size === f.size)) {
        taken.set(key, null);
        return { ...f, name, there: size !== undefined };
      }
    }
  });
}

/** "3 קובצי RAW לא יעלו…": what was left out of the chosen folder, in words; "" when nothing was. */
export function leftOutText(plan) {
  if (!plan) return "";
  const parts = [];
  if (plan.raw) parts.push(`${plan.raw === 1 ? "קובץ RAW אחד לא יעלה" : `${plan.raw.toLocaleString("he-IL")} קובצי RAW לא יעלו`}, רק תמונות מוכנות (JPG)`);
  const other = plan.skipped - plan.raw + (plan.bad || 0);
  if (other > 0) parts.push(`${other === 1 ? "קובץ אחד שאינו תמונה לא יעלה" : `${other.toLocaleString("he-IL")} קבצים שאינם תמונות לא יעלו`}`);
  return parts.join(" · ");
}

/** The page's two lists: his photos are awaited (oldest first) / they are here (newest first). */
export function splitEvents(events) {
  const waiting = (events || []).filter((e) => e.state === "waiting" || e.state === "started").sort((a, b) => a.date.localeCompare(b.date));
  const here = (events || []).filter((e) => e.state === "uploaded" || e.state === "received").sort((a, b) => b.date.localeCompare(a.date));
  return { waiting, here };
}
