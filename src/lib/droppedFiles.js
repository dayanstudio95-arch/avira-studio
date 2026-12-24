// Files dropped on the page or picked with the file dialog, with their folder paths (the gallery page's Drive upload and
// the photographers' upload page).

/** The files of a drop, with their folder paths ("חתונה/02 התארגנות/x.jpg"): folders are walked. */
export async function filesFromDrop(dataTransfer) {
  const entries = [...(dataTransfer?.items || [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...(dataTransfer?.files || [])].map((f) => ({ path: f.name, size: f.size, file: f }));
  const out = [];
  const walk = async (entry, prefix) => {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ path: `${prefix}${file.name}`, size: file.size, file });
      return;
    }
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const e of batch) await walk(e, `${prefix}${entry.name}/`);
    }
  };
  for (const e of entries) await walk(e, "");
  return out;
}

/** The files of a folder picked with the file dialog (webkitdirectory). */
export const filesFromInput = (fileList) => [...(fileList || [])].map((f) => ({ path: f.webkitRelativePath || f.name, size: f.size, file: f }));
