import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2, Send } from "lucide-react";
import { closeFromSend } from "@films-shared/day";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/lib/SupabaseAuthContext";
import {
  DEFAULT_GALLERY_LINK_TEMPLATE,
  DEFAULT_GALLERY_SHORT_TEMPLATE,
  GALLERY_LINK_TEMPLATE_KEY,
  GALLERY_SHORT_TEMPLATE_KEY,
  galleryMessageVars,
  renderGalleryLink,
} from "@/lib/galleryLinkMessage";
import { sendToGalleryPhone } from "@/lib/gallerySend";

const KINDS = [
  { key: GALLERY_SHORT_TEMPLATE_KEY, label: "נוסח קצר (לא חתונה)", fallback: DEFAULT_GALLERY_SHORT_TEMPLATE },
  { key: GALLERY_LINK_TEMPLATE_KEY, label: "הנוסח הרגיל", fallback: DEFAULT_GALLERY_LINK_TEMPLATE },
];

/**
 * A gallery with no event (2026-12-29, the owner's request): the message as the couple will get it, short by default,
 * edited here for this couple only — nothing goes out before "שליחה". The fixed words are edited in "המלל לזוג".
 */
export default function PhoneSendDialog({ gallery, link, onClose, onSent }) {
  const { user } = useAuth();
  const [kind, setKind] = useState(KINDS[0].key);
  const [drafts, setDrafts] = useState(null); // { template key: this couple's message }
  const [busy, setBusy] = useState(false);
  // One closing day for the words and for the gallery: its access days count from the send.
  const [expiresAt] = useState(() => (gallery.days >= 1 ? closeFromSend(gallery.expiresAt, gallery.days, Date.now()) : gallery.expiresAt));

  useEffect(() => {
    let live = true;
    const guide = user?.tenant_id ? `${window.location.origin}/album-guide/${user.tenant_id}?v=gallery` : "";
    const vars = galleryMessageVars(gallery, link, expiresAt, guide);
    base44.entities.AppSetting.filter({ key: { $in: KINDS.map((k) => k.key) } })
      .catch(() => {
        toast.warning("הנוסח ששמרתם לא נקרא, אז מוצג הנוסח ההתחלתי. כדאי לבדוק אותו לפני השליחה.");
        return [];
      })
      .then((rows) => {
        if (!live) return;
        const saved = Object.fromEntries((rows || []).map((r) => [r.key, r.value]));
        setDrafts(Object.fromEntries(KINDS.map((k) => [k.key, renderGalleryLink(String(saved[k.key] || "").trim() ? saved[k.key] : k.fallback, vars)])));
      });
    return () => {
      live = false;
    };
    // read once: typing here is never replaced while the window is open
  }, []);

  const text = drafts?.[kind] ?? "";
  const noLink = drafts !== null && !text.includes(link);
  const send = async () => {
    if (busy || !drafts || noLink) return;
    setBusy(true);
    const sent = await sendToGalleryPhone(gallery, text.trim(), expiresAt);
    if (sent) onSent(sent);
    else setBusy(false);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      {/* A click outside never loses an edited message. */}
      <DialogContent className="bg-gray-900 border-gray-800 text-white max-w-lg" dir="rtl" onInteractOutside={(e) => e.preventDefault()} data-testid="phone-send-dialog">
        <DialogHeader>
          <DialogTitle className="text-right">ההודעה ל{gallery.coupleName}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-gray-400">
          תישלח בוואטסאפ ל־<bdi dir="ltr">{gallery.couplePhone}</bdi>. אפשר לערוך כאן, והשינוי הוא רק להודעה הזו.
        </p>
        {gallery.linkSentAt && <p className="text-sm text-amber-300" data-testid="phone-send-again">הקישור כבר נשלח למספר הזה. שליחה תשלח להם שוב.</p>}
        <div className="flex flex-wrap gap-2">
          {KINDS.map((k) => (
            <button
              key={k.key}
              type="button"
              aria-pressed={kind === k.key}
              onClick={() => setKind(k.key)}
              className={`rounded-full border px-3 py-1 text-sm ${kind === k.key ? "border-brand-400 bg-brand-400/15 text-brand-300" : "border-gray-700 text-gray-300"}`}
              data-testid={`phone-send-${k.key === GALLERY_SHORT_TEMPLATE_KEY ? "short" : "regular"}`}
            >
              {k.label}
            </button>
          ))}
        </div>
        {drafts === null ? (
          <div className="flex justify-center py-10">
            <Loader2 className="w-5 h-5 animate-spin text-gray-500" />
          </div>
        ) : (
          <textarea
            value={text}
            onChange={(e) => setDrafts((d) => ({ ...d, [kind]: e.target.value }))}
            rows={11}
            aria-label="ההודעה לזוג"
            className="w-full rounded-lg border border-gray-700 bg-gray-950 p-3 text-base sm:text-sm leading-relaxed text-white"
            data-testid="phone-send-text"
          />
        )}
        {noLink && <p className="text-xs text-red-400">הקישור לגלריה חסר בהודעה, או שהשתנה. הקישור הנכון: <bdi dir="ltr" className="break-all select-all">{link}</bdi></p>}
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy} className="text-gray-300">
            ביטול
          </Button>
          <Button onClick={send} disabled={busy || drafts === null || noLink} className="bg-brand-400 hover:bg-brand-500 text-brand-fg font-semibold" data-testid="phone-send-go">
            {busy ? <Loader2 className="w-4 h-4 ml-1 animate-spin" /> : <Send className="w-4 h-4 ml-1" />}
            שליחה לזוג
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
