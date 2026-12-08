import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Copy, ExternalLink, Link2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/lib/SupabaseAuthContext";
import { copyText, filmsApi, filmsConfigured } from "@/lib/filmsApi";
import { formatDateShort } from "@/lib/dates";
import { confirmDialog } from "@/lib/confirmDialog";

// The print shop's link for an album the couple designed in their photo gallery (Avira, 2026-12-08, the owner: such an
// order should look like a regular one — make the print shop's link from the order and mark it sent to print).
// It is the gallery's own link (gallery Worker /api/admin/galleries/:id/print-link, fix plan P55), the same one the
// gallery's "האלבום של הזוג" card makes: one per album, 30 days from when it was made or renewed, only the album as the
// couple SENT it, at full size. Unlike a regular order's link (a hash in print_access_links, the raw link kept only in
// the browser that made it) the Worker gives the address back, so it shows on any device. `onLink(url)` hands it to the
// print shop's details ("קישור לקבצים").

// Why the link gives no files now (printLinkView's `paused`), in the order page's words.
const PAUSED = {
  album_open: "הקישור מושהה: האלבום פתוח לעריכה אצל הזוג. הוא יחזור לעבוד כשהזוג ישלח את האלבום שוב.",
  pages_changed: "הקישור מושהה: הזוג שלח מספר דפים שונה מההזמנה ששולמה. אשרו את מספר הדפים החדש בכרטיס \"עוצב על ידי הזוג\" למעלה.",
};

const btn = "border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700";

export default function DesignedPrintLink({ order, onLink }) {
  const { hasModule } = useAuth();
  const galleryId = order.filmsGalleryId;
  const photosOn = hasModule("photos");
  // printLinkView: { url, createdAt, expiresAt, expired, paused, hiddenInAlbum } | { failed: 'missing' | 'forbidden' | 'error' }
  const [shop, setShop] = useState(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const available = Boolean(galleryId) && filmsConfigured() && photosOn;

  // Read again when the page count on the order changes ("אישור N דפים" above releases a paused link).
  useEffect(() => {
    if (!available) return;
    let cancelled = false;
    setShop(null);
    filmsApi("GET", `/api/admin/galleries/${galleryId}/print-link`)
      .then((r) => !cancelled && setShop(r || {}))
      .catch((e) => {
        if (cancelled) return;
        const st = e?.status;
        setShop({ failed: st === 404 ? "missing" : st === 401 || st === 403 ? "forbidden" : "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [available, galleryId, order.designedSpreadCount, attempt]);

  const url = shop && !shop.failed ? shop.url || "" : "";
  useEffect(() => {
    onLink?.(url);
  }, [url, onLink]);

  const act = async (fn) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(e.message || "שגיאה");
    }
    setBusy(false);
  };

  const make = () =>
    act(async () => {
      const r = await filmsApi("POST", `/api/admin/galleries/${galleryId}/print-link`);
      setShop(r);
      if (r?.url && (await copyText(r.url))) toast.success("הקישור נוצר והועתק. אפשר לשלוח אותו לבית הדפוס.");
      else toast.success("הקישור לבית הדפוס נוצר");
    });

  const renew = () =>
    act(async () => {
      const r = await filmsApi("POST", `/api/admin/galleries/${galleryId}/print-link`, { renew: true });
      setShop(r);
      toast.success(`הקישור חודש עד ${formatDateShort(r.expiresAt)}`);
    });

  const revoke = () =>
    act(async () => {
      if (!(await confirmDialog("לבטל את הקישור? מי שקיבל אותו לא יוכל להוריד יותר. אותו קישור מופיע גם בגלריה, והוא יבוטל גם שם."))) return;
      await filmsApi("DELETE", `/api/admin/galleries/${galleryId}/print-link`);
      setShop((s) => ({ ...s, url: "", createdAt: "", expiresAt: "", expired: false }));
      toast.success("הקישור בוטל");
    });

  const copy = async () => {
    if (await copyText(url)) toast.success("הקישור הועתק");
  };

  if (!galleryId || shop?.failed === "missing") {
    return <p className="text-gray-500 text-sm" data-testid="designed-print-link-missing">הגלריה של האלבום נמחקה, ולכן אי אפשר ליצור קישור לבית הדפוס.</p>;
  }
  if (!available) {
    return <p className="text-gray-500 text-sm">הקישור לבית הדפוס זמין עם מודול גלריות התמונות.</p>;
  }
  if (!shop) return <p className="text-gray-500 text-sm">טוען…</p>;
  if (shop.failed === "forbidden") {
    return <p className="text-gray-500 text-sm" data-testid="designed-print-link-forbidden">את הקישור לבית הדפוס יוצרים מנהלי הסטודיו.</p>;
  }
  if (shop.failed) {
    return (
      <div className="flex items-center gap-3 flex-wrap" data-testid="designed-print-link-error">
        <p className="text-amber-400 text-sm">לא הצלחנו לטעון את הקישור לבית הדפוס. נסו שוב.</p>
        <Button variant="outline" size="sm" className={btn} onClick={() => setAttempt((n) => n + 1)}>
          <RefreshCw className="w-4 h-4 ml-2" />
          נסו שוב
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-2" data-testid="designed-print-link">
      <p className="text-gray-500 text-xs">
        קישור פרטי לבית הדפוס: מוריד את דפי האלבום כפי שהזוג שלח אותו, באיכות מלאה (300 DPI). זה אותו קישור כמו בגלריה, עובד 30 יום מיצירתו ואפשר לחדש.
      </p>
      {url && shop.expiresAt && (
        <p className={`text-xs ${shop.expired ? "text-red-300" : "text-gray-400"}`} data-testid="designed-print-link-dates">
          {shop.createdAt ? `נוצר ${formatDateShort(shop.createdAt)} · ` : ""}
          {shop.expired ? `פג ב-${formatDateShort(shop.expiresAt)}` : `בתוקף עד ${formatDateShort(shop.expiresAt)}`}
        </p>
      )}
      {url && PAUSED[shop.paused] && (
        <p className="text-xs text-amber-300" data-testid="designed-print-link-paused">
          {PAUSED[shop.paused]}
        </p>
      )}
      {shop.hiddenInAlbum > 0 && (
        <p className="text-xs text-amber-300" data-testid="designed-print-hidden">
          {shop.hiddenInAlbum === 1 ? "תמונה אחת באלבום מוסתרת" : `${shop.hiddenInAlbum} תמונות באלבום מוסתרות`} בגלריה. בית הדפוס עדיין יקבל אותן כחלק מהאלבום.
        </p>
      )}
      {url ? (
        <>
          <div className="flex gap-2">
            <Input readOnly value={url} dir="ltr" className="bg-gray-900 border-gray-700 text-white text-sm" data-testid="designed-print-link-url" />
            <Button size="icon" variant="outline" onClick={() => window.open(url, "_blank", "noopener")} title="פתח קישור" className="border-gray-700 bg-gray-800 hover:bg-gray-700 shrink-0">
              <ExternalLink className="w-4 h-4" />
            </Button>
            <Button size="icon" variant="outline" onClick={copy} title="העתק קישור" className="border-gray-700 bg-gray-800 hover:bg-gray-700 shrink-0">
              <Copy className="w-4 h-4" />
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" className={btn} disabled={busy} onClick={renew} data-testid="designed-print-link-renew">
              <RefreshCw className="w-4 h-4 ml-2" />
              {shop.expired ? "חידוש הקישור ל-30 יום" : "חידוש ל-30 יום"}
            </Button>
            <Button size="sm" variant="ghost" className="text-red-400 hover:bg-red-500/10" disabled={busy} onClick={revoke} data-testid="designed-print-link-revoke">
              ביטול הקישור
            </Button>
          </div>
        </>
      ) : shop.paused === "not_sent" ? (
        <p className="text-gray-500 text-sm" data-testid="designed-print-link-not-sent">
          אפשר ליצור קישור לבית הדפוס אחרי שהזוג שולח את האלבום.
        </p>
      ) : (
        <Button size="sm" disabled={busy} onClick={make} className="bg-yellow-400 text-gray-900 hover:bg-yellow-500" data-testid="designed-print-link-create">
          <Link2 className="w-4 h-4 ml-2" />
          יצירת קישור לבית הדפוס
        </Button>
      )}
    </div>
  );
}
