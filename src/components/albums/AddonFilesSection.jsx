import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Gift, Eye, Download, Link2, Copy, Loader2, ImageIcon } from "lucide-react";
import { supabase } from "@/api/supabaseClient";
import { base44 } from "@/api/base44Client";
import { generateRawToken, hashToken } from "@/lib/albumTokens";
import { Button } from "@/components/ui/button";
import { compressImageForThumb } from "@/lib/imageCompress";
import {
  readImageSize,
  sizeFromKey,
  fromGallery,
  sizeFromThumbName,
  findThumbName,
  thumbKeyFor,
  enlargementQuality,
  sizeText,
  printFileName,
  printShopMessage,
  withDownloadName,
} from "@/lib/albumEnlargement";

// The add-ons of an album order on the studio's order page (2026-12-09, the owner asked): each photo a couple
// uploaded (or picked from their gallery, §12קפז) for an enlargement shows as a row — a small preview, its pixel size and weight, "מתאים להגדלה" or
// "קטן מדי להגדלה", open / download in full quality / a print-shop link — and one button copies a ready message for
// the print shop with every link (src/lib/albumEnlargement.js). Storage calls run in the studio's own session
// (album-files policies: owner / admin / studio_manager / album_manager), as before.
// The preview is made once, here, from the original (a small JPEG saved next to it, `<original>.thumb-<w>x<h>.jpg`):
// Supabase's resize-on-read refuses the 25–30MB originals (CLAUDE.md), and the original is never re-encoded.

const BUCKET = "album-files";
const PRINT_LINK_DAYS = 30;
const dirOf = (key) => key.split("/").slice(0, -1).join("/");
const nameOf = (key) => key.split("/").pop();
const mbText = (bytes) => (bytes > 0 ? `${(bytes / 1048576).toFixed(1)}MB` : "");
const filesOf = (addon) => (Array.isArray(addon.uploadedFileKeys) ? addon.uploadedFileKeys.filter((k) => typeof k === "string" && k) : []);

const QUALITY = {
  ok: { text: "מתאים להגדלה", cls: "text-emerald-400" },
  small: { text: "קטן מדי להגדלה", cls: "text-amber-400" },
};

export default function AddonFilesSection({ orderId, addons, coupleName, dateText }) {
  const allFiles = useMemo(() => addons.flatMap(filesOf), [addons]);
  const folders = useMemo(() => [...new Set(allFiles.map(dirOf))], [allFiles]);

  // What is in each add-on folder: the files' weight and which previews were already made.
  const { data: listing } = useQuery({
    queryKey: ["albumAddonFiles", orderId, folders.join("|")],
    enabled: folders.length > 0,
    staleTime: 60_000,
    queryFn: async () => {
      const out = {};
      for (const folder of folders) {
        const { data } = await supabase.storage.from(BUCKET).list(folder, { limit: 1000 });
        out[folder] = data || [];
      }
      return out;
    },
  });

  const [previews, setPreviews] = useState({}); // key -> { url, size, making, failed }
  const started = useRef(new Set());

  // Each file is handled once per page (`started`); a refetch of the listing never leaves a preview half made.
  useEffect(() => {
    if (!listing) return;
    (async () => {
      const found = [];
      const missing = [];
      for (const key of allFiles) {
        if (started.current.has(key)) continue;
        started.current.add(key);
        const names = (listing[dirOf(key)] || []).map((e) => e.name);
        const thumbName = findThumbName(names, key);
        if (thumbName) found.push({ key, thumbPath: `${dirOf(key)}/${thumbName}`, size: sizeFromKey(key) || sizeFromThumbName(thumbName) });
        else missing.push(key);
      }
      if (found.length) {
        const { data } = await supabase.storage.from(BUCKET).createSignedUrls(found.map((f) => f.thumbPath), 60 * 60);
        setPreviews((prev) => {
          const next = { ...prev };
          found.forEach((f, i) => {
            next[f.key] = { url: data?.[i]?.signedUrl || null, size: f.size };
          });
          return next;
        });
      }
      // One at a time: an original can be 25–30MB.
      for (const key of missing) {
        setPreviews((prev) => ({ ...prev, [key]: { ...(prev[key] || {}), making: true, size: sizeFromKey(key) } }));
        try {
          const { data: signed, error } = await supabase.storage.from(BUCKET).createSignedUrl(key, 60 * 10);
          if (error || !signed?.signedUrl) throw error || new Error("sign failed");
          const res = await fetch(signed.signedUrl);
          if (!res.ok) throw new Error(`download ${res.status}`);
          const blob = await res.blob();
          const size = sizeFromKey(key) || (await readImageSize(blob));
          const thumb = await compressImageForThumb(blob, { maxDimension: 480, quality: 0.8 });
          // Saved for next time; if saving fails the preview still shows now.
          await supabase.storage.from(BUCKET).upload(thumbKeyFor(key, size), thumb, { contentType: "image/jpeg", upsert: true }).catch(() => {});
          setPreviews((prev) => ({ ...prev, [key]: { url: URL.createObjectURL(thumb), size } }));
        } catch (err) {
          console.error("[AddonFilesSection] preview failed:", err);
          setPreviews((prev) => ({ ...prev, [key]: { ...(prev[key] || {}), making: false, failed: true } }));
        }
      }
    })();
  }, [listing, allFiles]);

  const bytesOf = (key) => (listing?.[dirOf(key)] || []).find((e) => e.name === nameOf(key))?.metadata?.size || 0;

  const downloadName = (addon, key) => {
    const files = filesOf(addon);
    return printFileName({ coupleName, addonName: addon.addonNameSnapshot, index: files.indexOf(key), count: files.length, key });
  };

  const openOriginal = async (key) => {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(key, 60 * 10);
    if (error || !data?.signedUrl) return toast.error("שגיאה בפתיחת התמונה");
    window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  };

  const download = async (addon, key) => {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(key, 60 * 10);
    if (error || !data?.signedUrl) return toast.error("שגיאה בהורדת התמונה");
    window.open(withDownloadName(data.signedUrl, downloadName(addon, key)), "_blank", "noopener,noreferrer");
  };

  // A short link to the /print-access page for this one photo (0131, §12קצא): the print shop's order form takes up to
  // 512 characters, and a signed Storage link is longer. Only the token's hash is saved; asked again on the same page
  // it is the same link.
  const printLinks = useRef(new Map());
  const printLinkFor = async (addon, key) => {
    const name = downloadName(addon, key);
    const id = `${key}|${name}`;
    if (!printLinks.current.has(id)) {
      const raw = generateRawToken();
      await base44.entities.PrintAccessLink.create({
        albumOrderId: orderId,
        tokenHash: await hashToken(raw),
        fileKey: key,
        fileName: name,
        expiresAt: new Date(Date.now() + PRINT_LINK_DAYS * 86400000).toISOString(),
      });
      printLinks.current.set(id, `${window.location.origin}/print-access/${raw}`);
    }
    return printLinks.current.get(id);
  };

  const copyPrintLink = async (addon, key) => {
    try {
      await navigator.clipboard.writeText(await printLinkFor(addon, key));
      toast.success(`קישור לבית הדפוס הועתק — פעיל ${PRINT_LINK_DAYS} יום, מוריד באיכות מלאה`);
    } catch {
      toast.error("שגיאה ביצירת קישור");
    }
  };

  const [copyingMessage, setCopyingMessage] = useState(false);
  const copyPrintMessage = async () => {
    setCopyingMessage(true);
    try {
      const items = [];
      for (const addon of addons) {
        const files = filesOf(addon);
        if (!files.length) continue;
        const links = [];
        for (const key of files) links.push(await printLinkFor(addon, key));
        items.push({ addonName: addon.addonNameSnapshot, quantity: addon.quantity, links });
      }
      await navigator.clipboard.writeText(printShopMessage({ coupleName, dateText, items, days: PRINT_LINK_DAYS }));
      toast.success("ההודעה לבית הדפוס הועתקה — אפשר להדביק בוואטסאפ או במייל");
    } catch {
      toast.error("שגיאה בהכנת ההודעה");
    } finally {
      setCopyingMessage(false);
    }
  };

  if (!addons.length) return null;

  return (
    <div className="border-t border-gray-800 pt-3 space-y-2" data-testid="album-addons-section">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-gray-300 text-sm font-medium flex items-center gap-1.5">
          <Gift className="w-4 h-4 text-yellow-400" />
          תוספות
        </p>
        {allFiles.length > 0 && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={copyingMessage}
            onClick={copyPrintMessage}
            data-testid="album-enlargements-copy-message"
            className="h-8 border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700 gap-1.5"
          >
            {copyingMessage ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Copy className="w-3.5 h-3.5" />}
            העתק הודעה לבית הדפוס
          </Button>
        )}
      </div>
      {addons.map((a) => {
        const files = filesOf(a);
        const qty = Number(a.quantity) || 1;
        return (
          <div key={a.id} className="space-y-1.5">
            <div className="flex items-center justify-between text-sm">
              <span className="text-gray-400">
                {a.addonNameSnapshot} {qty > 1 ? `× ${qty}` : ""}
              </span>
              <span className="text-white">₪{Number((a.addonPriceSnapshot || 0) * qty).toLocaleString()}</span>
            </div>
            {files.map((key, i) => {
              const p = previews[key] || {};
              const size = p.size || sizeFromKey(key);
              const quality = QUALITY[enlargementQuality(size)];
              const picked = fromGallery(key);
              const note = files.length > 1 ? `תמונה ${i + 1} מתוך ${files.length}` : qty > 1 ? `תמונה אחת לכל ה-${qty}` : "";
              return (
                <div
                  key={key}
                  data-testid="album-enlargement-row"
                  className="flex items-center gap-3 bg-gray-800/50 border border-gray-700/70 rounded-lg p-2"
                >
                  <button
                    type="button"
                    onClick={() => openOriginal(key)}
                    title="פתח באיכות מלאה"
                    className="w-20 h-14 rounded-md overflow-hidden bg-gray-900 border border-gray-700 shrink-0 flex items-center justify-center"
                  >
                    {p.url ? (
                      <img src={p.url} alt="" className="w-full h-full object-cover" data-testid="album-enlargement-preview" />
                    ) : p.making ? (
                      <Loader2 className="w-4 h-4 text-yellow-400 animate-spin" />
                    ) : (
                      <ImageIcon className="w-5 h-5 text-gray-600" />
                    )}
                  </button>
                  <div className="flex-1 min-w-0 text-xs space-y-0.5">
                    {note && <p className="text-gray-400">{note}</p>}
                    {picked && (
                      <p className="text-gray-300 truncate" data-testid="album-enlargement-from-gallery">
                        נבחרה מהגלריה{picked.set ? `: ${picked.set}` : ""} · <span dir="ltr">{picked.name}</span>
                      </p>
                    )}
                    <p className="text-gray-500">
                      {[size ? <span key="s" dir="ltr">{sizeText(size)}</span> : null, mbText(bytesOf(key))]
                        .filter(Boolean)
                        .map((part, idx) => (
                          <React.Fragment key={idx}>
                            {idx > 0 && " · "}
                            {part}
                          </React.Fragment>
                        ))}
                      {quality && <span className={`${quality.cls} ms-1.5`}>{quality.text}</span>}
                      {p.making && !size && <span className="text-gray-500"> בודק גודל…</span>}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button size="icon" variant="ghost" title="פתח באיכות מלאה" onClick={() => openOriginal(key)} className="w-8 h-8 text-gray-300 hover:bg-gray-700">
                      <Eye className="w-4 h-4" />
                    </Button>
                    <Button size="icon" variant="ghost" title="הורדה באיכות מלאה" onClick={() => download(a, key)} className="w-8 h-8 text-gray-300 hover:bg-gray-700">
                      <Download className="w-4 h-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      title={`העתק קישור לבית הדפוס (${PRINT_LINK_DAYS} יום)`}
                      onClick={() => copyPrintLink(a, key)}
                      data-testid="album-enlargement-print-link"
                      className="w-8 h-8 text-gray-300 hover:bg-gray-700"
                    >
                      <Link2 className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
