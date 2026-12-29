import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { base44 } from "@/api/base44Client";

// Album editor for the couple (stage 4) — loaded only when they open it.
const CoupleEditor = lazy(() => import("@/components/albumEditor/CoupleEditor"));
import { supabase } from "@/api/supabaseClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Loader2,
  CheckCircle2,
  AlertTriangle,
  ImageOff,
  Sparkles,
  Package,
  Truck,
  Landmark,
  Upload,
  CheckCircle,
  Clock,
  Plus,
  Minus,
  X,
  ZoomIn,
  ChevronRight,
  ChevronLeft,
  Pencil,
  Image as ImageIcon,
  Smartphone,
  Banknote,
} from "lucide-react";
import { engravingLinesProblem, shippingPhoneProblem, shippingFromOrder, PAYMENT_CHOICES } from "@/lib/albumChoice";
import GalleryPhotoPicker from "@/components/albums/GalleryPhotoPicker";
import { loadPickerTabs, pickPhoto } from "@/lib/galleryPick";
import { readImageSize, enlargementFileProblem, uploadNameWithSize, sizeFromKey, sizeText } from "@/lib/albumEnlargement";

// Public, no-login couple-facing wedding album portal -- /album/:token.
// Mirrors EventQuestionnaire.jsx's public-page structural pattern exactly
// (dir="rtl", dark theme, loading/error/success branches, base44.functions.invoke
// against a dedicated Edge Function). No Supabase session ever exists here --
// see CLAUDE.md's "Wedding Albums module" section.
//
// Redesigned to match the studio's old system's portal (reference screenshots,
// reconciled with the user) -- branded header + status badge, richer pill
// stepper, per-card product notes, filterable cover grid, and a fuller
// engraving step (type/scope/1-2 lines) backed by migration 0035.

const REVIEW_STATUSES = ["sketch_uploaded", "in_review", "revision_requested"];
const PURCHASE_STATUSES = ["approved", "product_selected", "awaiting_payment"];
const POST_PAYMENT_STATUSES = ["paid", "in_print", "delivered", "completed"];

const COVER_TYPE_LABELS = {
  denim: "ג'ינס",
  linen: "פשתן",
  faux_leather: "עור סינטטי",
  other: "אחר",
};
const COVER_TYPE_ORDER = ["denim", "linen", "faux_leather", "other"];

const ADDON_CATEGORY_LABELS = {
  glass: "זכוכית",
  canvas: "קנבס",
  mini_album: "מיני אלבום",
  parent_album: "אלבום הורים",
  extra_pages: "עמודים נוספים",
  other: "אחר",
};

// The couple never manually picks the "extra pages" addon (see the "addons" step
// below, which filters the 'extra_pages' catalog category out of the pickable
// list) -- every product's base price already includes this many pages per the
// order's current (approved) spread version; anything beyond it is billed
// automatically per page. Kept in sync manually with the identical constant in
// supabase/functions/album-portal/index.ts's submitPurchase, which is the
// authoritative, server-side computation -- this copy only drives the
// display-only estimatedTotal preview here.
const PAGE_BASELINE = 30;

const ENGRAVING_TYPE_OPTIONS = [
  { id: "colored", label: "חריטה צבעונית", description: "צבע בולט על גבי הכריכה" },
  { id: "blind", label: "הטבעה שקופה (ללא צבע)", description: "מומלץ בעיקר לכריכת עור סינטטי" },
];

const ENGRAVING_SCOPE_OPTIONS = [
  { id: "main_only", label: "אלבום ראשי בלבד" },
  { id: "full_set", label: "כל סט האלבומים" },
];

// Flat pricing matrix for engraving (there is no catalog table for this -- engraving
// type/scope are fixed studio options, not editable catalog rows, same as the
// hardcoded option lists above). Kept in sync manually with the identical matrix in
// supabase/functions/album-portal/index.ts, which is the authoritative, server-side
// computation -- this copy is display-only (estimatedTotal preview).
const ENGRAVING_PRICES = {
  colored: { main_only: 110, full_set: 220 },
  blind: { main_only: 100, full_set: 130 },
};
function getEngravingPrice(type, scope) {
  return ENGRAVING_PRICES[type]?.[scope] ?? 0;
}
// Blind (colorless) engraving only looks right on a faux-leather ("עור סינטטי") base
// cover -- enforced as a hard restriction (disabled option), not just a warning.
const BLIND_ENGRAVING_ALLOWED_COVER_TYPE = "faux_leather";

const STATUS_INFO = {
  sketch_uploaded: { label: "סקיצה מוכנה לצפייה", className: "bg-blue-500/15 text-blue-300 border-blue-500/30" },
  in_review: { label: "בבדיקה על ידכם", className: "bg-blue-500/15 text-blue-300 border-blue-500/30" },
  revision_requested: { label: "ממתין לתיקונים מהצוות", className: "bg-orange-500/15 text-orange-300 border-orange-500/30" },
  approved: { label: "מאושר · בחרו מוצר", className: "bg-green-500/15 text-green-300 border-green-500/30" },
  product_selected: { label: "השלימו את ההזמנה", className: "bg-yellow-500/15 text-yellow-300 border-yellow-500/30" },
  awaiting_payment: { label: "ממתין לתשלום", className: "bg-yellow-500/15 text-yellow-300 border-yellow-500/30" },
  paid: { label: "התשלום התקבל", className: "bg-green-500/15 text-green-300 border-green-500/30" },
  in_print: { label: "בהדפסה", className: "bg-purple-500/15 text-purple-300 border-purple-500/30" },
  delivered: { label: "נשלח אליכם", className: "bg-purple-500/15 text-purple-300 border-purple-500/30" },
  completed: { label: "הושלם", className: "bg-green-500/15 text-green-300 border-green-500/30" },
};

function formatCurrency(amount) {
  if (amount === null || amount === undefined) return "";
  return `₪${Number(amount).toLocaleString("he-IL")}`;
}

function formatDate(value) {
  if (!value) return "";
  try {
    return new Date(value).toLocaleDateString("he-IL", { year: "numeric", month: "long", day: "numeric" });
  } catch {
    return value;
  }
}

export default function AlbumPortal() {
  const { token } = useParams();

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [order, setOrder] = useState(null);

  const loadOrder = async () => {
    if (!token) {
      setError("קישור לא תקין");
      setIsLoading(false);
      return;
    }
    try {
      const res = await base44.functions.invoke("albumPortal", { token, action: "getOrder" });
      setOrder(res.data);
      setError("");
    } catch (e) {
      setError(e?.message || "אירעה שגיאה בטעינת ההזמנה");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadOrder();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  if (isLoading) {
    return (
      <div className="e-page min-h-screen bg-gray-950 flex items-center justify-center" dir="rtl">
        <Loader2 className="w-10 h-10 text-yellow-400 animate-spin" />
      </div>
    );
  }

  if (!order) {
    return (
      <div className="e-page min-h-screen bg-gray-950 flex items-center justify-center p-6" dir="rtl">
        <div className="max-w-md w-full bg-gray-900 border border-gray-800 rounded-2xl p-8 text-center space-y-3">
          <AlertTriangle className="w-10 h-10 text-red-400 mx-auto" />
          <h1 className="text-lg font-bold text-white">לא ניתן להציג את ההזמנה</h1>
          <p className="text-gray-400 text-sm">{error || "קישור לא תקין"}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="e-page min-h-screen bg-gray-950 py-8 px-4" dir="rtl">
      <div className="max-w-3xl mx-auto space-y-6">
        <PortalHeader order={order} />

        <DesignEditCard token={token} />

        {REVIEW_STATUSES.includes(order.workflowStatus) && (
          <ReviewGallery token={token} order={order} onReloaded={setOrder} />
        )}

        {PURCHASE_STATUSES.includes(order.workflowStatus) && (
          <PurchaseWizard token={token} order={order} onReloaded={setOrder} />
        )}

        {POST_PAYMENT_STATUSES.includes(order.workflowStatus) && <PostPaymentStatus order={order} />}
      </div>
    </div>
  );
}

// -------------------- Branded header --------------------

// "✏️ עריכת האלבום" (album editor stage 4, 2026-10-08). Shown only when the studio opened editing
// for this order in its editor; the couple edits a draft and sends it to the studio.
function DesignEditCard({ token }) {
  const [info, setInfo] = useState(null);
  const [open, setOpen] = useState(false);
  const load = () =>
    base44.functions
      .invoke("albumPortal", { token, action: "getDesign" })
      .then((r) => setInfo(r.data))
      .catch(() => setInfo(null));
  useEffect(() => {
    load();
  }, [token]);
  if (!info?.enabled) return null;
  return (
    <>
      <div className="bg-gray-900 border border-yellow-500/30 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
        <div>
          <p className="text-white font-semibold">✏️ רוצים לשנות משהו באלבום בעצמכם?</p>
          <p className="text-gray-400 text-sm">
            {info.submittedAt
              ? "השינויים שלכם נשלחו לסטודיו — נחזור אליכם עם גרסה מעודכנת."
              : "אפשר להחליף תמונות, לשנות סדר, להעלות תמונות משלכם — ולשלוח לנו. (במחשב)"}
          </p>
        </div>
        <Button onClick={() => setOpen(true)} className="bg-yellow-400 text-gray-900 hover:bg-yellow-500 font-bold shrink-0">
          {info.submittedAt ? "לצפייה" : "עריכת האלבום"}
        </Button>
      </div>
      {open && (
        <Suspense fallback={null}>
          <CoupleEditor
            token={token}
            onClose={() => {
              setOpen(false);
              load();
            }}
          />
        </Suspense>
      )}
    </>
  );
}

function PortalHeader({ order }) {
  const displayName = order.coupleNamesManual || "האלבום שלכם";
  const status = STATUS_INFO[order.workflowStatus];
  const versionNumber = order.currentVersion?.versionNumber;

  return (
    <div className="bg-gray-900 border border-gray-800 rounded-2xl overflow-hidden">
      <div className="bg-gradient-to-l from-yellow-500/10 via-gray-900 to-gray-900 px-5 py-3 border-b border-gray-800 flex items-center justify-between gap-3">
        <div>
          <p className="text-yellow-400 font-bold text-sm tracking-wide">Avira Album</p>
          <p className="text-gray-500 text-xs">פורטל הזוג</p>
        </div>
        {status && (
          <Badge variant="outline" className={`border shrink-0 ${status.className}`}>
            {status.label}
          </Badge>
        )}
      </div>
      <div className="px-5 py-4 text-center space-y-1">
        <p className="text-gray-400 text-sm">ברוכים הבאים,</p>
        <h1 className="text-2xl font-bold text-white">{displayName}</h1>
        {(order.weddingDateManual || versionNumber) && (
          <div className="flex items-center justify-center gap-2 text-gray-500 text-xs">
            {order.weddingDateManual && <span>{formatDate(order.weddingDateManual)}</span>}
            {order.weddingDateManual && versionNumber && <span>·</span>}
            {versionNumber && <span>גרסה {versionNumber}</span>}
          </div>
        )}
        <DesignedAlbumLink order={order} />
      </div>
    </div>
  );
}

// The couple designed this album in their photo gallery (2026-10-30, from Studio Plan): a way back to look at it.
const FILMS_BASE_URL = (import.meta.env.VITE_FILMS_BASE_URL || "").replace(/\/$/, "");
function DesignedAlbumLink({ order }) {
  if (order.source !== "couple_designer" || !order.filmsGalleryId || !FILMS_BASE_URL) return null;
  const href = `${FILMS_BASE_URL}/${order.studio?.slug || "watch"}/${order.filmsGalleryId}/album`;
  return (
    <p className="text-sm pt-1">
      <a href={href} className="text-yellow-400 hover:underline" data-testid="designed-album-link">
        האלבום שעיצבתם ←
      </a>
    </p>
  );
}

// -------------------- Review gallery phase --------------------

// Full-screen viewer for a single spread. Deliberately reuses the SAME
// `previewUrl` the gallery already rendered -- i.e. album_spreads.thumb_file_key,
// the 1600px/~190KB client-side thumbnail (see src/lib/imageCompress.js and
// 0043_album_spread_thumbnails.sql). The browser already has that exact URL in
// cache, so opening the viewer costs ZERO additional Storage egress.
//
// It deliberately does NOT sign or load the full-resolution original: those are
// 25-30MB each (measured: 123 files averaging 29.2MB), so a couple paging through
// a 122-spread order at full res would pull ~3.5GB in a single visit. That is
// precisely what produced the 45GB egress spike on 2026-08-23/24, before the
// thumbnail fix landed. 1600px on the long edge is already sharper than any phone
// (~1200 device px) or laptop viewport can display, and the zoom toggle below
// covers inspecting detail. Decision confirmed with the owner 2026-09-03.
function SpreadLightbox({ spreads, index, onClose, onNavigate }) {
  const [zoomed, setZoomed] = useState(false);
  const spread = spreads[index];

  // Reset zoom whenever a different spread is shown, otherwise the next spread
  // opens mid-zoom at a scroll offset that means nothing for it.
  useEffect(() => {
    setZoomed(false);
  }, [index]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
      // The portal is RTL, but ArrowRight/ArrowLeft are physical keys -- keep
      // them mapped to physical direction so it matches the on-screen arrows.
      else if (e.key === "ArrowLeft") onNavigate(1);
      else if (e.key === "ArrowRight") onNavigate(-1);
    };
    window.addEventListener("keydown", onKey);
    // Stop the page behind the overlay from scrolling on touch devices.
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose, onNavigate]);

  if (!spread) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/95 flex flex-col" dir="rtl">
      <div className="flex items-center justify-between p-3 shrink-0">
        <span className="text-white text-sm font-medium">עמוד {spread.sequenceNumber}</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="סגירה"
          className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className={`flex-1 min-h-0 flex ${zoomed ? "overflow-auto" : "items-center justify-center overflow-hidden"} p-2`}>
        <img
          src={spread.previewUrl}
          alt={`עמוד ${spread.sequenceNumber}`}
          onClick={() => setZoomed((z) => !z)}
          className={
            zoomed
              ? "w-[200%] max-w-none h-auto cursor-zoom-out"
              : "max-w-full max-h-full object-contain cursor-zoom-in m-auto"
          }
        />
      </div>

      <div className="flex items-center justify-between gap-3 p-3 shrink-0">
        {/* RTL: "previous" sits on the right, "next" on the left. */}
        <button
          type="button"
          onClick={() => onNavigate(1)}
          disabled={index >= spreads.length - 1}
          className="w-11 h-11 rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-30 text-white flex items-center justify-center"
          aria-label="העמוד הבא"
        >
          <ChevronLeft className="w-6 h-6" />
        </button>
        <span className="text-gray-400 text-xs">
          {zoomed ? "לחצו על התמונה כדי להקטין" : "לחצו על התמונה כדי להגדיל"} · {index + 1} מתוך {spreads.length}
        </span>
        <button
          type="button"
          onClick={() => onNavigate(-1)}
          disabled={index <= 0}
          className="w-11 h-11 rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-30 text-white flex items-center justify-center"
          aria-label="העמוד הקודם"
        >
          <ChevronRight className="w-6 h-6" />
        </button>
      </div>
    </div>
  );
}

function ReviewGallery({ token, order, onReloaded }) {
  const spreads = order.currentVersion?.spreads || [];
  const [decisions, setDecisions] = useState({});
  const [activePin, setActivePin] = useState(null); // spreadId currently being commented on
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [justSubmitted, setJustSubmitted] = useState(false);
  const [resultStatus, setResultStatus] = useState(null);
  const [lightboxIndex, setLightboxIndex] = useState(null); // index into sortedSpreads, or null

  // Hoisted out of the render map so the lightbox can page through the spreads
  // in exactly the same order the gallery shows them.
  const sortedSpreads = useMemo(
    () => spreads.slice().sort((a, b) => a.sequenceNumber - b.sequenceNumber),
    [spreads]
  );

  useEffect(() => {
    // Default every spread to "approved" -- couple only needs to flag problems.
    const initial = {};
    spreads.forEach((s) => {
      initial[s.id] = { decision: "approved", comment: "", pointX: null, pointY: null };
    });
    setDecisions(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.currentVersion?.id]);

  const toggleNeedsRevision = (spreadId) => {
    setDecisions((prev) => ({
      ...prev,
      [spreadId]: {
        ...prev[spreadId],
        decision: prev[spreadId]?.decision === "needs_revision" ? "approved" : "needs_revision",
      },
    }));
  };

  const setComment = (spreadId, comment) => {
    setDecisions((prev) => ({ ...prev, [spreadId]: { ...prev[spreadId], comment } }));
  };

  const handleImageClick = (spreadId, spreadIndex, e) => {
    // In "needs_revision" mode a tap means "place the correction pin here" --
    // that behaviour is unchanged and takes precedence. Only in the default
    // (approved) mode, where a tap previously did nothing at all, does it now
    // open the full-screen viewer.
    if (decisions[spreadId]?.decision !== "needs_revision") {
      setLightboxIndex(spreadIndex);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const pointX = Math.round(((e.clientX - rect.left) / rect.width) * 100);
    const pointY = Math.round(((e.clientY - rect.top) / rect.height) * 100);
    setDecisions((prev) => ({ ...prev, [spreadId]: { ...prev[spreadId], pointX, pointY } }));
    setActivePin(spreadId);
  };

  const handleSubmitRound = async () => {
    setSubmitting(true);
    setSubmitError("");
    try {
      const payload = Object.entries(decisions).map(([spreadId, d]) => ({
        spreadId,
        decision: d.decision,
        comment: d.comment || null,
        pointX: d.pointX,
        pointY: d.pointY,
      }));
      const res = await base44.functions.invoke("albumPortal", {
        token,
        action: "submitReviewRound",
        decisions: payload,
      });
      setResultStatus(res.data?.workflowStatus);
      setJustSubmitted(true);
      onReloaded((prev) => ({ ...prev, workflowStatus: res.data?.workflowStatus }));
    } catch (e) {
      setSubmitError(e?.message || "שגיאה בשליחת הביקורת");
    } finally {
      setSubmitting(false);
    }
  };

  if (!spreads.length) {
    return (
      <div className="bg-gray-900 border border-gray-800 rounded-2xl p-8 text-center space-y-2">
        <ImageOff className="w-8 h-8 text-gray-600 mx-auto" />
        <p className="text-gray-400 text-sm">הסקיצה עדיין לא הועלתה. נעדכן אתכם כשהיא תהיה מוכנה לצפייה.</p>
      </div>
    );
  }

  if (justSubmitted) {
    const approved = resultStatus === "approved";
    return (
      <div className="bg-gray-900 border border-gray-800 rounded-2xl p-8 text-center space-y-3">
        <CheckCircle2 className={`w-10 h-10 mx-auto ${approved ? "text-green-400" : "text-yellow-400"}`} />
        <h2 className="text-lg font-bold text-white">
          {approved ? "תודה! אישרתם את כל העמודים" : "תודה, קיבלנו את הערותיכם"}
        </h2>
        <p className="text-gray-400 text-sm">
          {approved
            ? "האלבום מאושר וניתן כעת להמשיך לבחירת המוצר והרכישה."
            : "הצוות שלנו יעדכן סקיצה מתוקנת ותקבלו הודעה כשהיא תהיה מוכנה לביקורת נוספת."}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-gray-900 border border-gray-800 rounded-2xl p-4 text-sm text-gray-300">
        כל עמוד (כפולה) מסומן כברירת מחדל כ״מאושר״ — אם הכול נראה טוב אין צורך לגעת בכלום.
        עבור עמוד שדורש שינוי: לחצו על הכפתור ליד העמוד כדי להפוך אותו ל״נדרש תיקון״, ואז לחצו
        במקום המדויק בתמונה וכתבו הערה. סבב התיקונים הראשון חינם.
      </div>

      <div className="space-y-6">
        {sortedSpreads
          .map((spread, spreadIndex) => {
            const d = decisions[spread.id] || {};
            const needsRevision = d.decision === "needs_revision";
            return (
              <div key={spread.id} className="bg-gray-900 border border-gray-800 rounded-2xl overflow-hidden">
                <div className="p-3 flex items-center justify-between border-b border-gray-800">
                  <span className="text-gray-300 text-sm font-medium">עמוד {spread.sequenceNumber}</span>
                  <Button
                    type="button"
                    size="sm"
                    variant={needsRevision ? "destructive" : "default"}
                    onClick={() => toggleNeedsRevision(spread.id)}
                    title="לחצו כדי לשנות את הסטטוס של העמוד הזה"
                    className={`gap-1.5 font-bold ${!needsRevision ? "bg-yellow-400 text-gray-900 hover:bg-yellow-500" : ""}`}
                  >
                    {needsRevision ? (
                      <AlertTriangle className="w-3.5 h-3.5" />
                    ) : (
                      <CheckCircle className="w-3.5 h-3.5" />
                    )}
                    {needsRevision ? "נדרש תיקון" : "מאושר · לחצו לשינוי"}
                  </Button>
                </div>
                <div className="relative bg-black">
                  {spread.previewUrl ? (
                    <>
                      <img
                        src={spread.previewUrl}
                        alt={`עמוד ${spread.sequenceNumber}`}
                        className={`w-full h-auto ${needsRevision ? "cursor-crosshair" : "cursor-zoom-in"}`}
                        onClick={(e) => handleImageClick(spread.id, spreadIndex, e)}
                        loading={spreadIndex < 2 ? "eager" : "lazy"}
                        decoding="async"
                      />
                      {/* Always available, including in "needs_revision" mode where a
                          tap on the image itself is reserved for placing the pin. */}
                      <button
                        type="button"
                        onClick={() => setLightboxIndex(spreadIndex)}
                        aria-label={`הגדלת עמוד ${spread.sequenceNumber}`}
                        title="הגדלה"
                        className="absolute top-2 left-2 w-10 h-10 rounded-full bg-black/60 hover:bg-black/80 text-white flex items-center justify-center backdrop-blur-sm"
                      >
                        <ZoomIn className="w-5 h-5" />
                      </button>
                    </>
                  ) : (
                    <div className="h-48 flex items-center justify-center text-gray-600">
                      <ImageOff className="w-8 h-8" />
                    </div>
                  )}
                  {needsRevision && d.pointX !== null && d.pointY !== null && (
                    <div
                      className="absolute w-4 h-4 -mt-2 -mr-2 rounded-full bg-red-500 border-2 border-white shadow"
                      style={{ left: `${d.pointX}%`, top: `${d.pointY}%` }}
                    />
                  )}
                </div>
                {needsRevision && (
                  <div className="p-3 space-y-2">
                    <Label className="text-gray-400 text-xs">
                      לחצו בתמונה על המקום המדויק, ותארו מה לתקן
                    </Label>
                    <Textarea
                      value={d.comment || ""}
                      onChange={(e) => setComment(spread.id, e.target.value)}
                      placeholder="לדוגמה: להחליף את התמונה השמאלית..."
                      className="bg-gray-800 border-gray-700 text-white"
                      rows={2}
                    />
                  </div>
                )}
              </div>
            );
          })}
      </div>

      {submitError && <p className="text-red-400 text-sm text-center">{submitError}</p>}

      <Button
        type="button"
        disabled={submitting}
        onClick={handleSubmitRound}
        className="w-full bg-yellow-400 text-gray-900 hover:bg-yellow-500 h-12 text-base font-bold"
      >
        {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : "שליחת הביקורת"}
      </Button>

      {lightboxIndex !== null && (
        <SpreadLightbox
          spreads={sortedSpreads}
          index={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
          onNavigate={(delta) =>
            setLightboxIndex((i) => Math.min(sortedSpreads.length - 1, Math.max(0, i + delta)))
          }
        />
      )}
    </div>
  );
}

// -------------------- Purchase wizard phase --------------------

const STEPS = ["product", "cover", "engraving", "addons", "shipping", "payment"];
const STEP_LABELS = ["מוצר", "כריכה", "חריטה", "תוספות", "משלוח", "תשלום"];
const NEXT_LABELS = {
  product: "המשך לכריכה",
  cover: "המשך לחריטה",
  addons: "המשך למשלוח",
  shipping: "המשך לתשלום",
};

function PurchaseWizard({ token, order, onReloaded }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [catalog, setCatalog] = useState({ products: [], covers: [], addons: [], engravingColors: [], engravingFonts: [] });

  const [stepIndex, setStepIndex] = useState(0);
  const [selectedProductId, setSelectedProductId] = useState(null);
  const [selectedCoverId, setSelectedCoverId] = useState(null);
  const [coverFilter, setCoverFilter] = useState("all");

  const [engravingEnabled, setEngravingEnabled] = useState(false);
  const [engravingLines, setEngravingLines] = useState(1);
  const [engravingText, setEngravingText] = useState("");
  const [engravingTextLine2, setEngravingTextLine2] = useState("");
  const [engravingType, setEngravingType] = useState("colored");
  const [engravingScope, setEngravingScope] = useState("main_only");
  const [selectedEngravingColorId, setSelectedEngravingColorId] = useState(null);
  const [selectedEngravingFontId, setSelectedEngravingFontId] = useState(null);

  const [selectedAddons, setSelectedAddons] = useState({}); // addonId -> quantity
  const [addonImages, setAddonImages] = useState({}); // addonId -> [{path, previewUrl, uploading}]
  const [addonUploadError, setAddonUploadError] = useState({}); // addonId -> message
  // The couple's own gallery, to pick an enlargement's photo from (2026-12-29, §12קפז); [] = none, they upload a file.
  const [galleryTabs, setGalleryTabs] = useState([]);
  const [pickingFor, setPickingFor] = useState(null); // the add-on
  // City and street separately (2026-10-29) — the print shop's order form wants them apart.
  const [shipping, setShipping] = useState({ name: "", phone: "", city: "", street: "", notes: "" });
  const [phoneTouched, setPhoneTouched] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  // "שינוי בחירה" (2026-12-08): from the payment screen back into the wizard, the choice so far pre-selected.
  const [changing, setChanging] = useState(false);
  const isAwaitingPayment = order.workflowStatus === "awaiting_payment";
  const showPayment = isAwaitingPayment && !changing;

  // What the couple chose before (order.currentChoice, from album-portal) and the shipping details on the order,
  // put back into the wizard — only what the catalog still offers; anything gone is simply not selected.
  const applyChoice = (cat) => {
    const c = order.currentChoice;
    setShipping(shippingFromOrder(order));
    setPhoneTouched(false);
    setStepIndex(0);
    if (!c) return;
    const has = (list, id) => !!id && (list || []).some((x) => x.id === id);
    setSelectedProductId(has(cat.products, c.productId) ? c.productId : null);
    setSelectedCoverId(has(cat.covers, c.coverId) ? c.coverId : null);
    const engraved = c.engravingType === "colored" || c.engravingType === "blind";
    setEngravingEnabled(engraved);
    if (engraved) {
      setEngravingType(c.engravingType);
      setEngravingScope(c.engravingScope === "full_set" ? "full_set" : "main_only");
    }
    setEngravingText(c.engravingText || "");
    setEngravingTextLine2(c.engravingTextLine2 || "");
    setEngravingLines(c.engravingTextLine2 ? 2 : 1);
    setSelectedEngravingColorId(has(cat.engravingColors, c.engravingColorId) ? c.engravingColorId : null);
    setSelectedEngravingFontId(has(cat.engravingFonts, c.engravingFontId) ? c.engravingFontId : null);
    const pickable = (cat.addons || []).filter((a) => a.category !== "extra_pages");
    const addons = {};
    const images = {};
    for (const a of c.addons || []) {
      if (!has(pickable, a.addonId)) continue;
      addons[a.addonId] = Math.max(1, Number(a.quantity) || 1);
      if (a.images?.length) {
        images[a.addonId] = a.images.map((img) => ({ localId: img.path, previewUrl: img.url, path: img.path, uploading: false, size: sizeFromKey(img.path) }));
      }
    }
    setSelectedAddons(addons);
    setAddonImages(images);
  };

  useEffect(() => {
    if (showPayment) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const res = await base44.functions.invoke("albumPortal", { token, action: "getCatalog" });
        if (cancelled) return;
        setCatalog(res.data);
        applyChoice(res.data);
      } catch (e) {
        if (!cancelled) setError(e?.message || "שגיאה בטעינת הקטלוג");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showPayment]);

  const wantsPhoto = catalog.addons.some((a) => a.requiresUpload);
  useEffect(() => {
    if (!wantsPhoto) return undefined;
    let cancelled = false;
    loadPickerTabs(token).then((tabs) => !cancelled && setGalleryTabs(tabs));
    return () => {
      cancelled = true;
    };
  }, [wantsPhoto, token]);

  const selectedProduct = catalog.products.find((p) => p.id === selectedProductId);
  const selectedCover = catalog.covers.find((c) => c.id === selectedCoverId);
  const selectedEngravingColor = (catalog.engravingColors || []).find((c) => c.id === selectedEngravingColorId);
  const selectedEngravingFont = (catalog.engravingFonts || []).find((f) => f.id === selectedEngravingFontId);
  const extraPagesAddon = catalog.addons.find((a) => a.category === "extra_pages");
  const pickableAddons = catalog.addons.filter((a) => a.category !== "extra_pages");

  // Real page count comes from the order's current (approved-by-purchase-time)
  // version's actual uploaded spreads -- never from anything the couple enters.
  // An album the couple designed in their gallery has no uploaded spreads: the count is their design's, as the
  // gallery Worker recorded it (the server charges by the same number — album-portal submitPurchase).
  const designed = order.source === "couple_designer";
  const spreadCount = designed ? Number(order.designedSpreadCount) || 0 : order.currentVersion?.spreads?.length || 0;
  const extraPagesCount = Math.max(0, spreadCount - PAGE_BASELINE);

  const coverTypesPresent = COVER_TYPE_ORDER.filter((t) => catalog.covers.some((c) => c.coverType === t));
  const filteredCovers = coverFilter === "all" ? catalog.covers : catalog.covers.filter((c) => c.coverType === coverFilter);

  const blindEngravingAllowed = selectedCover?.coverType === BLIND_ENGRAVING_ALLOWED_COVER_TYPE;
  const engravingPrice = engravingEnabled ? getEngravingPrice(engravingType, engravingScope) : 0;

  // If the couple picks "blind" engraving and then goes back and changes the cover
  // to something other than faux-leather, silently fall back to "colored" rather than
  // leaving an invalid combination selected (hard restriction, not just a warning).
  useEffect(() => {
    if (engravingType === "blind" && !blindEngravingAllowed) {
      setEngravingType("colored");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blindEngravingAllowed]);

  const estimatedTotal = useMemo(() => {
    let total = selectedProduct ? Number(selectedProduct.basePrice) : 0;
    if (selectedCover) total += Number(selectedCover.priceDelta || 0);
    if (engravingEnabled) total += getEngravingPrice(engravingType, engravingScope);
    Object.entries(selectedAddons).forEach(([addonId, qty]) => {
      if (extraPagesAddon && addonId === extraPagesAddon.id) return; // never manual, added below
      const addon = catalog.addons.find((a) => a.id === addonId);
      if (addon && qty > 0) total += Number(addon.price) * qty;
    });
    if (extraPagesAddon && extraPagesCount > 0) total += Number(extraPagesAddon.price) * extraPagesCount;
    return total;
  }, [
    selectedProduct,
    selectedCover,
    engravingEnabled,
    engravingType,
    engravingScope,
    selectedAddons,
    catalog.addons,
    extraPagesAddon,
    extraPagesCount,
  ]);

  // Addons flagged requiresUpload must have at least one uploaded image before the
  // couple can move past the addons step (mirrors the product/cover step's own
  // required-selection gating).
  const addonUploadsMissing = Object.entries(selectedAddons).some(([addonId, qty]) => {
    if (!qty) return false;
    const addon = catalog.addons.find((a) => a.id === addonId);
    if (!addon?.requiresUpload) return false;
    const images = (addonImages[addonId] || []).filter((img) => img.path && !img.uploading);
    return images.length === 0;
  });

  // Engraving switched on needs its text, and the shipping phone must be a real number (2026-12-08 — a couple
  // got through with neither). The server checks the same (album-portal submitPurchase).
  const engravingError = engravingLinesProblem({
    enabled: engravingEnabled,
    lines: engravingLines,
    text: engravingText,
    textLine2: engravingTextLine2,
  });
  const phoneError = shippingPhoneProblem(shipping.phone);

  const handleAddonFileSelected = async (addon, fileList) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const toUpload = addon.allowsMultipleImages ? files : [files[0]];
    setAddonUploadError((prev) => ({ ...prev, [addon.id]: "" }));
    const refused = [];
    for (const file of toUpload) {
      // An enlargement needs the original (2026-12-09): a screenshot or a WhatsApp copy is refused here, with how
      // to get the original (src/lib/albumEnlargement.js). Its size goes into the stored name for the studio.
      const size = await readImageSize(file);
      const problem = enlargementFileProblem(size, file.name);
      if (problem) {
        refused.push(problem);
        continue;
      }
      const localId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const previewUrl = URL.createObjectURL(file);
      setAddonImages((prev) => {
        const existing = addon.allowsMultipleImages ? prev[addon.id] || [] : [];
        return { ...prev, [addon.id]: [...existing, { localId, previewUrl, path: null, uploading: true, size }] };
      });
      try {
        const createRes = await base44.functions.invoke("albumPortal", {
          token,
          action: "createAddonUploadUrl",
          addonId: addon.id,
          fileName: uploadNameWithSize(size, file.name),
        });
        const { path, token: uploadToken } = createRes.data;
        const { error: uploadError } = await supabase.storage.from("album-files").uploadToSignedUrl(path, uploadToken, file);
        if (uploadError) throw new Error(uploadError.message || "העלאת התמונה נכשלה");
        setAddonImages((prev) => ({
          ...prev,
          [addon.id]: (prev[addon.id] || []).map((img) => (img.localId === localId ? { ...img, path, uploading: false } : img)),
        }));
      } catch (e) {
        setAddonUploadError((prev) => ({ ...prev, [addon.id]: e?.message || "שגיאה בהעלאת התמונה" }));
        setAddonImages((prev) => ({
          ...prev,
          [addon.id]: (prev[addon.id] || []).filter((img) => img.localId !== localId),
        }));
      }
    }
    if (refused.length) setAddonUploadError((prev) => ({ ...prev, [addon.id]: refused.join("\n") }));
  };

  // One photo for each unit ordered; with one unit, a new pick takes the place of the photo that is there.
  const photosFor = (addon) => (addon.allowsMultipleImages ? Math.max(1, selectedAddons[addon.id] || 1) : 1);
  const openPicker = (addon) => {
    const full = photosFor(addon) > 1 && (addonImages[addon.id] || []).length >= photosFor(addon);
    setAddonUploadError((prev) => ({ ...prev, [addon.id]: full ? "כבר יש תמונה לכל יחידה. כדי להחליף, הסירו קודם אחת מהן." : "" }));
    if (!full) setPickingFor(addon);
  };
  const handlePicked = async (addon, photos) => {
    setPickingFor(null);
    const replaces = photosFor(addon) === 1;
    const tiles = photos.map((photo, i) => ({ photo, localId: `${photo.id}-${Date.now()}-${i}` }));
    setAddonImages((prev) => ({
      ...prev,
      [addon.id]: [...(prev[addon.id] || []), ...tiles.map(({ photo, localId }) => ({ localId, previewUrl: photo.src, path: null, uploading: true }))],
    }));
    const problems = [];
    for (const { photo, localId } of tiles) {
      try {
        const { path, width, height } = await pickPhoto(token, addon.id, photo);
        setAddonImages((prev) => ({
          ...prev,
          [addon.id]: (prev[addon.id] || [])
            .filter((img) => !replaces || img.localId === localId)
            .map((img) => (img.localId === localId ? { ...img, path, uploading: false, size: { width, height } } : img)),
        }));
      } catch (e) {
        problems.push(e.message);
        setAddonImages((prev) => ({ ...prev, [addon.id]: (prev[addon.id] || []).filter((img) => img.localId !== localId) }));
      }
    }
    if (problems.length) setAddonUploadError((prev) => ({ ...prev, [addon.id]: [...new Set(problems)].join("\n") }));
  };

  const removeAddonImage = (addonId, localId) => {
    setAddonImages((prev) => ({ ...prev, [addonId]: (prev[addonId] || []).filter((img) => img.localId !== localId) }));
  };

  const incrementAddon = (addonId) => {
    setSelectedAddons((prev) => ({ ...prev, [addonId]: (prev[addonId] || 0) + 1 }));
  };

  const decrementAddon = (addonId) => {
    setSelectedAddons((prev) => {
      const current = prev[addonId] || 1;
      if (current <= 1) {
        const next = { ...prev };
        delete next[addonId];
        setAddonImages((imgPrev) => {
          const nextImgs = { ...imgPrev };
          delete nextImgs[addonId];
          return nextImgs;
        });
        return next;
      }
      return { ...prev, [addonId]: current - 1 };
    });
  };

  const goNext = () => setStepIndex((i) => Math.min(i + 1, STEPS.length - 1));
  const goBack = () => setStepIndex((i) => Math.max(i - 1, 0));

  const handleSubmitPurchase = async () => {
    setSubmitting(true);
    setSubmitError("");
    try {
      // Defensive: the "extra pages" addon is never shown as a manually-pickable
      // item (see the "addons" step below), but strip it here too in case it's
      // ever present in selectedAddons -- the server recomputes/charges it
      // authoritatively from the real spread count regardless of what's sent.
      const addonsPayload = Object.entries(selectedAddons)
        .filter(([addonId]) => !extraPagesAddon || addonId !== extraPagesAddon.id)
        .map(([addonId, quantity]) => ({
          addonId,
          quantity,
          imageKeys: (addonImages[addonId] || []).filter((img) => img.path).map((img) => img.path),
        }));
      const res = await base44.functions.invoke("albumPortal", {
        token,
        action: "submitPurchase",
        productId: selectedProductId,
        coverId: selectedCoverId,
        engravingText: engravingEnabled ? engravingText : "",
        engravingTextLine2: engravingEnabled && engravingLines === 2 ? engravingTextLine2 : "",
        engravingType: engravingEnabled ? engravingType : null,
        engravingScope: engravingEnabled ? engravingScope : null,
        engravingColorId: engravingEnabled ? selectedEngravingColorId : null,
        engravingFontId: engravingEnabled ? selectedEngravingFontId : null,
        addons: addonsPayload,
        shipping,
      });
      onReloaded((prev) => ({ ...prev, ...res.data }));
      setChanging(false);
    } catch (e) {
      setSubmitError(e?.message || "שגיאה בשליחת ההזמנה");
    } finally {
      setSubmitting(false);
    }
  };

  if (showPayment) {
    return (
      <PaymentStep
        token={token}
        order={order}
        onReloaded={onReloaded}
        onChangeChoice={() => {
          setSubmitError("");
          setChanging(true);
        }}
      />
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="w-8 h-8 text-yellow-400 animate-spin" />
      </div>
    );
  }

  if (error) {
    return <p className="text-red-400 text-sm text-center">{error}</p>;
  }

  const step = STEPS[stepIndex];
  const nextLabel =
    step === "engraving" ? (engravingEnabled ? "המשך לתוספות" : "דלג והמשך") : NEXT_LABELS[step] || "המשך";

  return (
    <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5 space-y-5">
      {changing && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-yellow-400/30 bg-yellow-400/5 px-4 py-2.5" data-testid="album-change-banner">
          <span className="text-gray-300 text-sm">משנים את הבחירה — הבחירה הקודמת מסומנת. הבחירה החדשה תחליף אותה.</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setChanging(false)}
            className="text-gray-400 hover:text-white hover:bg-gray-800 shrink-0"
          >
            ביטול
          </Button>
        </div>
      )}
      <WizardHeader stepIndex={stepIndex} />

      {step === "product" && (
        <div className="space-y-3">
          <h3 className="text-white font-bold flex items-center gap-2">
            <Package className="w-4 h-4 text-yellow-400" /> בחירת מוצר
          </h3>
          <div className="grid gap-3">
            {catalog.products.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedProductId(p.id)}
                className={`text-right p-4 rounded-xl border transition ${
                  selectedProductId === p.id
                    ? "border-yellow-400 bg-yellow-400/10"
                    : "border-gray-700 bg-gray-800/50 hover:border-gray-600"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-white font-medium">{p.name}</span>
                  <span className="text-yellow-400 font-bold">{formatCurrency(p.basePrice)}</span>
                </div>
                {p.description && <p className="text-gray-400 text-sm mt-1">{p.description}</p>}
                <p className="text-gray-500 text-xs mt-1.5">
                  כולל {PAGE_BASELINE} עמודים
                  {extraPagesAddon ? ` · עמוד נוסף ${formatCurrency(extraPagesAddon.price)}` : ""}
                  {extraPagesCount > 0
                    ? ` · האלבום שהועלה כולל ${spreadCount} עמודים -- תתווסף עלות של ${extraPagesCount} עמודים נוספים (${formatCurrency(
                        Number(extraPagesAddon?.price || 0) * extraPagesCount
                      )}) אוטומטית`
                    : ""}
                </p>
              </button>
            ))}
            {!catalog.products.length && (
              <p className="text-gray-500 text-sm">הקטלוג עדיין לא הוגדר. נא ליצור קשר עם הסטודיו.</p>
            )}
          </div>
        </div>
      )}

      {step === "cover" && (
        <div className="space-y-3">
          <h3 className="text-white font-bold">בחירת כריכה</h3>

          {!!coverTypesPresent.length && (
            <Tabs value={coverFilter} onValueChange={setCoverFilter}>
              <TabsList className="flex-wrap h-auto gap-1 bg-gray-800/70">
                <TabsTrigger value="all">הכל</TabsTrigger>
                {coverTypesPresent.map((t) => (
                  <TabsTrigger key={t} value={t}>
                    {COVER_TYPE_LABELS[t] || t}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {filteredCovers.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedCoverId(c.id)}
                className={`rounded-xl border overflow-hidden text-center transition ${
                  selectedCoverId === c.id
                    ? "border-yellow-400 ring-2 ring-yellow-400/40"
                    : "border-gray-700 bg-gray-800/50 hover:border-gray-600"
                }`}
              >
                <div className="aspect-square bg-gray-800 flex items-center justify-center overflow-hidden">
                  {c.previewImageUrl ? (
                    <img src={c.previewImageUrl} alt={c.name} className="w-full h-full object-cover" />
                  ) : (
                    <ImageOff className="w-6 h-6 text-gray-600" />
                  )}
                </div>
                <div className="p-2 space-y-0.5">
                  <p className="text-white text-xs font-medium truncate">{c.name}</p>
                  {c.coverType && (
                    <p className="text-gray-500 text-[10px]">{COVER_TYPE_LABELS[c.coverType] || c.coverType}</p>
                  )}
                  {Number(c.priceDelta) > 0 && (
                    <p className="text-yellow-400 text-[11px] font-medium">{formatCurrency(c.priceDelta)}+</p>
                  )}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {step === "engraving" && (
        <div className="space-y-5">
          <div className="flex items-center justify-between">
            <h3 className="text-white font-bold flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-yellow-400" /> חריטה על הכריכה
            </h3>
            <div className="flex items-center gap-2">
              <span className="text-gray-400 text-xs">{engravingEnabled ? "עם חריטה" : "ללא חריטה"}</span>
              <Switch checked={engravingEnabled} onCheckedChange={setEngravingEnabled} />
            </div>
          </div>

          {!engravingEnabled ? (
            <p className="text-gray-500 text-sm">
              לא תתווסף חריטה לאלבום. ניתן להפעיל את המתג למעלה כדי להוסיף הקדשה.
            </p>
          ) : (
            <div className="space-y-5">
              <div>
                <p className="text-gray-400 text-sm mb-2">סוג החריטה</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {ENGRAVING_TYPE_OPTIONS.map((opt) => {
                    const isBlindDisabled = opt.id === "blind" && !blindEngravingAllowed;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={isBlindDisabled}
                        onClick={() => !isBlindDisabled && setEngravingType(opt.id)}
                        className={`text-right p-3 rounded-xl border transition ${
                          isBlindDisabled
                            ? "border-gray-800 bg-gray-800/20 opacity-50 cursor-not-allowed"
                            : engravingType === opt.id
                            ? "border-yellow-400 bg-yellow-400/10"
                            : "border-gray-700 bg-gray-800/50 hover:border-gray-600"
                        }`}
                      >
                        <span className="text-white text-sm font-medium block">{opt.label}</span>
                        <span className="text-gray-500 text-xs">{opt.description}</span>
                      </button>
                    );
                  })}
                </div>
                {!blindEngravingAllowed && (
                  <p className="text-orange-400 text-xs mt-2 flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    הטבעה שקופה (ללא צבע) אפשרית רק על כריכות בסיס מסוג עור סינטטי — לא זמינה עבור הכריכה שנבחרה.
                  </p>
                )}
              </div>

              <div>
                <p className="text-gray-400 text-sm mb-2">היקף החריטה</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {ENGRAVING_SCOPE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setEngravingScope(opt.id)}
                      className={`text-right p-3 rounded-xl border transition ${
                        engravingScope === opt.id
                          ? "border-yellow-400 bg-yellow-400/10"
                          : "border-gray-700 bg-gray-800/50 hover:border-gray-600"
                      }`}
                    >
                      <span className="text-white text-sm font-medium block">{opt.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between rounded-xl border border-yellow-400/30 bg-yellow-400/5 px-4 py-3">
                <span className="text-gray-300 text-sm">תוספת עבור החריטה</span>
                <span className="text-yellow-400 font-bold">{formatCurrency(engravingPrice)}</span>
              </div>

              <div>
                <p className="text-gray-400 text-sm mb-2">מספר שורות</p>
                <Tabs value={String(engravingLines)} onValueChange={(v) => setEngravingLines(Number(v))}>
                  <TabsList className="bg-gray-800/70">
                    <TabsTrigger value="1">שורה אחת</TabsTrigger>
                    <TabsTrigger value="2">שתי שורות</TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>

              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label className="text-gray-400 text-xs flex items-center justify-between">
                    <span>שורה 1</span>
                    <span>{engravingText.length}/30</span>
                  </Label>
                  <Input
                    value={engravingText}
                    maxLength={30}
                    onChange={(e) => setEngravingText(e.target.value)}
                    placeholder="לדוגמה: דנה ומיקי"
                    className="bg-gray-800 border-gray-700 text-white"
                  />
                </div>
                {engravingLines === 2 && (
                  <div className="space-y-1.5">
                    <Label className="text-gray-400 text-xs flex items-center justify-between">
                      <span>שורה 2</span>
                      <span>{engravingTextLine2.length}/30</span>
                    </Label>
                    <Input
                      value={engravingTextLine2}
                      maxLength={30}
                      onChange={(e) => setEngravingTextLine2(e.target.value)}
                      placeholder="לדוגמה: 12.06.2026"
                      className="bg-gray-800 border-gray-700 text-white"
                    />
                  </div>
                )}
                {engravingError && (
                  <p className="text-orange-400 text-xs flex items-start gap-1.5" data-testid="album-engraving-error">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    {engravingError}
                  </p>
                )}
              </div>

              {!!(catalog.engravingColors || []).length && (
                <div>
                  <p className="text-gray-400 text-sm mb-2">צבע החריטה</p>
                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                    {catalog.engravingColors.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setSelectedEngravingColorId((prev) => (prev === c.id ? null : c.id))}
                        className={`flex flex-col items-center gap-1 p-1.5 rounded-lg border transition ${
                          selectedEngravingColorId === c.id
                            ? "border-yellow-400 bg-yellow-400/10"
                            : "border-gray-700 bg-gray-800/50"
                        }`}
                        title={c.name}
                      >
                        {c.previewImageUrl ? (
                          <img src={c.previewImageUrl} alt={c.name} className="w-full h-9 rounded object-cover" />
                        ) : (
                          <span className="w-full h-9 rounded bg-gray-950 border border-gray-700 flex items-center justify-center">
                            <span className="text-base font-serif" style={{ color: c.hexColor || "#ffffff" }}>
                              Aa
                            </span>
                          </span>
                        )}
                        <span className="text-gray-400 text-[10px] truncate w-full text-center">{c.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {!!(catalog.engravingFonts || []).length && (
                <div>
                  <p className="text-gray-400 text-sm mb-2">פונט החריטה</p>
                  <div className="grid grid-cols-3 gap-2">
                    {catalog.engravingFonts.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setSelectedEngravingFontId((prev) => (prev === f.id ? null : f.id))}
                        className={`flex flex-col items-center gap-1.5 text-center p-2 rounded-xl border transition ${
                          selectedEngravingFontId === f.id
                            ? "border-yellow-400 bg-yellow-400/10"
                            : "border-gray-700 bg-gray-800/50 hover:border-gray-600"
                        }`}
                      >
                        {f.previewImageUrl ? (
                          <img src={f.previewImageUrl} alt={f.name} className="w-full h-10 rounded object-cover" />
                        ) : (
                          <span
                            className="w-full h-10 rounded bg-gray-950 border border-gray-700 flex items-center justify-center text-white text-sm"
                            style={f.cssFontFamily ? { fontFamily: f.cssFontFamily } : undefined}
                          >
                            Aa
                          </span>
                        )}
                        <span className="text-gray-400 text-[10px] truncate w-full">{f.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {step === "addons" && (
        <div className="space-y-3">
          <h3 className="text-white font-bold">תוספות</h3>
          {extraPagesAddon && extraPagesCount > 0 && (
            <div className="p-3 rounded-xl border border-yellow-400/40 bg-yellow-400/10 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <span className="text-white text-sm font-medium block">עמודים נוספים -- מחושב אוטומטית</span>
                <span className="text-gray-400 text-xs block mt-0.5">
                  האלבום שהועלה כולל {spreadCount} עמודים, {PAGE_BASELINE} מתוכם כלולים במחיר הבסיס. {extraPagesCount}{" "}
                  עמודים נוספים x {formatCurrency(extraPagesAddon.price)}.
                </span>
              </div>
              <span className="text-yellow-400 font-bold shrink-0">
                {formatCurrency(Number(extraPagesAddon.price) * extraPagesCount)}
              </span>
            </div>
          )}
          <div className="grid gap-3">
            {pickableAddons.map((a) => {
              const qty = selectedAddons[a.id];
              const checked = !!qty;
              const images = addonImages[a.id] || [];
              const hasUploadedImage = images.some((img) => img.path && !img.uploading);
              const hasGallery = galleryTabs.length > 0;
              return (
                <div
                  key={a.id}
                  className={`p-3 rounded-xl border ${
                    checked ? "border-yellow-400 bg-yellow-400/10" : "border-gray-700 bg-gray-800/50"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    {a.previewImageUrl && (
                      <img src={a.previewImageUrl} alt={a.name} className="w-16 h-16 rounded-lg object-cover shrink-0 border border-gray-700" />
                    )}
                    <div className="flex-1 min-w-0">
                      <span className="text-white block">{a.name}</span>
                      {a.description && <span className="text-gray-500 text-xs block mt-0.5">{a.description}</span>}
                      <span className="text-yellow-400 text-sm block mt-0.5">
                        {formatCurrency(a.price)}
                        {a.priceType === "per_unit" ? " / יחידה" : ""}
                      </span>
                      {(a.category || a.requiresUpload) && (
                        <span className="text-gray-500 text-xs block mt-0.5">
                          {a.category ? ADDON_CATEGORY_LABELS[a.category] || a.category : ""}
                          {a.category && a.requiresUpload ? " · " : ""}
                          {a.requiresUpload ? `${hasGallery ? "בוחרים תמונה מהגלריה" : "דורש העלאת תמונה"}${a.allowsMultipleImages ? " (כמה תמונות)" : ""}` : ""}
                        </span>
                      )}
                    </div>
                    <div className="shrink-0">
                      {!checked ? (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => incrementAddon(a.id)}
                          className="bg-yellow-400 text-gray-900 hover:bg-yellow-500 font-bold gap-1"
                        >
                          <Plus className="w-3.5 h-3.5" /> הוסף
                        </Button>
                      ) : (
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            size="icon"
                            variant="outline"
                            onClick={() => decrementAddon(a.id)}
                            className="w-7 h-7 border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700 hover:text-white"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </Button>
                          <span className="text-white text-sm w-5 text-center">{qty}</span>
                          <Button
                            type="button"
                            size="icon"
                            variant="outline"
                            onClick={() => incrementAddon(a.id)}
                            className="w-7 h-7 border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700 hover:text-white"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>

                  {checked && a.requiresUpload && (
                    <div className="mt-3 pt-3 border-t border-gray-700/50 space-y-2">
                      {hasGallery && (
                        <>
                          <Button type="button" onClick={() => openPicker(a)} className="w-full bg-yellow-400 text-gray-900 hover:bg-yellow-500 font-bold gap-2" data-testid="album-enlargement-pick">
                            <ImageIcon className="w-4 h-4" />
                            {images.length && photosFor(a) === 1 ? "לבחור תמונה אחרת מהגלריה" : "לבחור מהגלריה שלכם"}
                          </Button>
                          <p className="text-gray-400 text-xs leading-relaxed" data-testid="album-enlargement-gallery-hint">
                            התמונה שתבחרו נשמרת כאן באיכות המלאה, בלי להוריד ולהעלות.
                          </p>
                        </>
                      )}
                      {!hasGallery && (
                      <p className="text-amber-200/90 text-xs leading-relaxed bg-amber-400/10 border border-amber-400/20 rounded-lg px-2.5 py-2" data-testid="album-enlargement-hint">
                        צריך את הקובץ המקורי באיכות מלאה — לא צילום מסך ולא תמונה ששלחו בוואטסאפ.
                        <br />
                        בגלריה: פתחו את התמונה ← הורדה ← האיכות הגבוהה ביותר (בפיקסיסט: High Resolution), ואז העלו אותה כאן.
                      </p>
                      )}
                      <div className="flex items-center justify-between">
                        <span className="text-gray-300 text-xs font-medium">
                          {hasGallery ? "התמונה לא בגלריה? העלו את הקובץ המקורי" : `תמונה להגדלה ${a.allowsMultipleImages ? "" : "(תמונה אחת)"}`}
                        </span>
                        <label className="cursor-pointer text-yellow-400 text-xs font-medium flex items-center gap-1 shrink-0">
                          <Upload className="w-3.5 h-3.5" />
                          {hasGallery ? "להעלות קובץ" : "העלה תמונה"}
                          <input
                            type="file"
                            accept="image/*"
                            multiple={!!a.allowsMultipleImages}
                            className="hidden"
                            onChange={(e) => {
                              handleAddonFileSelected(a, e.target.files);
                              e.target.value = "";
                            }}
                          />
                        </label>
                      </div>
                      {images.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {images.map((img) => (
                            <div key={img.localId} className="w-16 shrink-0">
                            <div className="relative w-16 h-16 rounded-lg overflow-hidden border border-gray-700">
                              <img src={img.previewUrl} alt="" className="w-full h-full object-cover" />
                              {img.uploading ? (
                                <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
                                  <Loader2 className="w-4 h-4 text-yellow-400 animate-spin" />
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => removeAddonImage(a.id, img.localId)}
                                  className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/70 flex items-center justify-center"
                                >
                                  <X className="w-2.5 h-2.5 text-white" />
                                </button>
                              )}
                            </div>
                            {img.size && (
                              <span className="block text-[10px] text-emerald-400 text-center mt-0.5 leading-tight whitespace-nowrap" dir="ltr">
                                ✓{sizeText(img.size)}
                              </span>
                            )}
                            </div>
                          ))}
                        </div>
                      )}
                      {hasGallery && images.some((img) => img.uploading) && (
                        <p className="text-gray-400 text-xs" aria-live="polite">שומרים את התמונה באיכות מלאה…</p>
                      )}
                      {hasUploadedImage && a.allowsMultipleImages && qty > 1 && images.length === 1 && (
                        <p className="text-gray-400 text-xs" data-testid="album-enlargement-same-photo">
                          {hasGallery ? "בחרתם" : "העליתם"} תמונה אחת ל-{qty} יחידות — כולן יודפסו מאותה תמונה. רוצים תמונות שונות? {hasGallery ? "בחרו" : "העלו"} עוד.
                        </p>
                      )}
                      {addonUploadError[a.id] && (
                        <p className="text-red-400 text-xs whitespace-pre-line" data-testid="album-enlargement-error">
                          {addonUploadError[a.id]}
                        </p>
                      )}
                      {!hasUploadedImage && (
                        <p className="text-orange-400 text-xs flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3 shrink-0" /> {hasGallery ? "צריך לבחור תמונה כדי להמשיך" : "יש להעלות תמונה כדי להמשיך"}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {!pickableAddons.length && !(extraPagesAddon && extraPagesCount > 0) && (
              <p className="text-gray-500 text-sm">אין תוספות זמינות כרגע.</p>
            )}
          </div>
          {pickingFor && (
            <GalleryPhotoPicker
              token={token}
              tabs={galleryTabs}
              title={pickingFor.name}
              limit={Math.max(1, photosFor(pickingFor) - (photosFor(pickingFor) > 1 ? (addonImages[pickingFor.id] || []).length : 0))}
              onClose={() => setPickingFor(null)}
              onDone={(photos) => handlePicked(pickingFor, photos)}
            />
          )}
        </div>
      )}

      {step === "shipping" && (
        <div className="space-y-3">
          <h3 className="text-white font-bold flex items-center gap-2">
            <Truck className="w-4 h-4 text-yellow-400" /> פרטי משלוח
          </h3>
          <Input
            placeholder="שם מלא"
            value={shipping.name}
            onChange={(e) => setShipping((s) => ({ ...s, name: e.target.value }))}
            className="bg-gray-800 border-gray-700 text-white"
          />
          <div className="space-y-1.5">
            <Input
              placeholder="טלפון"
              type="tel"
              inputMode="tel"
              value={shipping.phone}
              onChange={(e) => setShipping((s) => ({ ...s, phone: e.target.value }))}
              onBlur={() => setPhoneTouched(true)}
              className={`bg-gray-800 text-white ${phoneError && (phoneTouched || shipping.phone) ? "border-orange-400/70" : "border-gray-700"}`}
            />
            {phoneError && (phoneTouched || shipping.phone.trim()) ? (
              <p className="text-orange-400 text-xs flex items-start gap-1.5" data-testid="album-phone-error">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                {phoneError}
              </p>
            ) : (
              <p className="text-gray-500 text-xs">שדה חובה — לתיאום המשלוח</p>
            )}
          </div>
          <Input
            placeholder="עיר"
            value={shipping.city}
            onChange={(e) => setShipping((s) => ({ ...s, city: e.target.value }))}
            className="bg-gray-800 border-gray-700 text-white"
          />
          <Input
            placeholder="רחוב ומספר בית"
            value={shipping.street}
            onChange={(e) => setShipping((s) => ({ ...s, street: e.target.value }))}
            className="bg-gray-800 border-gray-700 text-white"
          />
          <Textarea
            placeholder="הערות למשלוח (אופציונלי)"
            value={shipping.notes}
            onChange={(e) => setShipping((s) => ({ ...s, notes: e.target.value }))}
            className="bg-gray-800 border-gray-700 text-white"
            rows={2}
          />
        </div>
      )}

      {step === "payment" && (
        <div className="space-y-4">
          <h3 className="text-white font-bold">סיכום הזמנה</h3>
          <div className="bg-gray-800/50 rounded-xl p-4 space-y-2 text-sm">
            <div className="flex justify-between text-gray-300">
              <span>{selectedProduct?.name || "-"}</span>
              <span>{formatCurrency(selectedProduct?.basePrice)}</span>
            </div>
            {selectedCover && (
              <div className="flex justify-between text-gray-300">
                <span>{selectedCover.name}</span>
                <span>{formatCurrency(selectedCover.priceDelta)}</span>
              </div>
            )}
            {engravingEnabled && (
              <div className="flex justify-between text-gray-300">
                <span>
                  חריטה
                  {` · ${engravingType === "colored" ? "צבעונית" : "הטבעה שקופה"}`}
                  {` · ${engravingScope === "main_only" ? "אלבום ראשי" : "כל הסט"}`}
                  {engravingLines === 2 ? " · שתי שורות" : " · שורה אחת"}
                  {selectedEngravingFont ? ` · ${selectedEngravingFont.name}` : ""}
                  {selectedEngravingColor ? ` · ${selectedEngravingColor.name}` : ""}
                </span>
                <span>{formatCurrency(engravingPrice)}</span>
              </div>
            )}
            {Object.entries(selectedAddons).map(([addonId, qty]) => {
              if (extraPagesAddon && addonId === extraPagesAddon.id) return null; // shown separately below, auto-computed
              const addon = catalog.addons.find((a) => a.id === addonId);
              if (!addon) return null;
              return (
                <div key={addonId} className="flex justify-between text-gray-300">
                  <span>
                    {addon.name} {qty > 1 ? `x${qty}` : ""}
                  </span>
                  <span>{formatCurrency(Number(addon.price) * qty)}</span>
                </div>
              );
            })}
            {extraPagesAddon && extraPagesCount > 0 && (
              <div className="flex justify-between text-gray-300">
                <span>
                  {extraPagesAddon.name} x{extraPagesCount}
                </span>
                <span>{formatCurrency(Number(extraPagesAddon.price) * extraPagesCount)}</span>
              </div>
            )}
            <div className="border-t border-gray-700 pt-2 flex justify-between text-white font-bold">
              <span>סה"כ</span>
              <span className="text-yellow-400">{formatCurrency(estimatedTotal)}</span>
            </div>
          </div>
          {submitError && <p className="text-red-400 text-sm text-center">{submitError}</p>}
          <Button
            type="button"
            disabled={submitting || !selectedProductId || !!engravingError || !!phoneError}
            onClick={handleSubmitPurchase}
            className="w-full bg-yellow-400 text-gray-900 hover:bg-yellow-500 h-12 text-base font-bold"
          >
            {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : "אישור הזמנה ומעבר לתשלום"}
          </Button>
        </div>
      )}

      <div className="flex items-center justify-between pt-2">
        <Button
          type="button"
          variant="outline"
          disabled={stepIndex === 0}
          onClick={goBack}
          className="border-gray-700 bg-gray-800 text-gray-300 hover:bg-gray-700"
        >
          חזרה
        </Button>
        {step !== "payment" && (
          <Button
            type="button"
            disabled={
              (step === "product" && !selectedProductId) ||
              (step === "cover" && !selectedCoverId) ||
              (step === "engraving" && !!engravingError) ||
              (step === "addons" && addonUploadsMissing) ||
              (step === "shipping" && !!phoneError)
            }
            onClick={goNext}
            className="bg-yellow-400 text-gray-900 hover:bg-yellow-500"
          >
            {nextLabel}
          </Button>
        )}
      </div>
    </div>
  );
}

function WizardHeader({ stepIndex }) {
  return (
    <div className="flex items-start">
      {STEP_LABELS.map((label, i) => {
        const isDone = i < stepIndex;
        const isCurrent = i === stepIndex;
        return (
          <div key={label} className="flex items-center flex-1 last:flex-none">
            <div className="flex flex-col items-center gap-1">
              <div
                className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${
                  isCurrent
                    ? "bg-yellow-400 text-gray-900"
                    : isDone
                    ? "bg-green-500 text-white"
                    : "bg-gray-800 text-gray-500 border border-gray-700"
                }`}
              >
                {isDone ? <CheckCircle2 className="w-4 h-4" /> : i + 1}
              </div>
              <span className={`text-[10px] whitespace-nowrap ${isCurrent ? "text-yellow-400 font-bold" : "text-gray-500"}`}>
                {label}
              </span>
            </div>
            {i < STEP_LABELS.length - 1 && (
              <div className={`h-0.5 flex-1 mx-1 mt-3.5 ${isDone ? "bg-green-500" : "bg-gray-800"}`} />
            )}
          </div>
        );
      })}
    </div>
  );
}

// -------------------- Payment (bank transfer) step --------------------

function PaymentStep({ token, order, onReloaded, onChangeChoice }) {
  const [file, setFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(order.paymentStatus === "transfer_pending_review");
  // "רוצים לשלם אחרת?" (2026-12-29, §12קפח): the couple asks to pay in bit / cash; the studio gets back to them.
  const [saving, setSaving] = useState(null); // the choice being saved ("" = back to the transfer)
  const [choiceError, setChoiceError] = useState("");
  const other = !done && PAYMENT_CHOICES[order.paymentChoice] ? order.paymentChoice : null;
  const offersOther = !done && order.paymentChoice !== undefined;

  const choosePayment = async (choice) => {
    setSaving(choice || "");
    setChoiceError("");
    try {
      const res = await base44.functions.invoke("albumPortal", { token, action: "setPaymentChoice", choice });
      onReloaded((prev) => ({ ...prev, paymentChoice: res.data.paymentChoice }));
    } catch (e) {
      setChoiceError(e?.message || "לא הצלחנו לשמור, נסו שוב");
    } finally {
      setSaving(null);
    }
  };

  const handleUpload = async () => {
    if (!file) return;
    setUploading(true);
    setError("");
    try {
      const createRes = await base44.functions.invoke("albumPortal", {
        token,
        action: "createTransferProofUploadUrl",
        fileName: file.name,
      });
      const { path, token: uploadToken } = createRes.data;
      const { error: uploadError } = await supabase.storage
        .from("album-files")
        .uploadToSignedUrl(path, uploadToken, file);
      if (uploadError) throw new Error(uploadError.message || "העלאת הקובץ נכשלה");

      await base44.functions.invoke("albumPortal", { token, action: "confirmTransferProofUploaded", path });
      setDone(true);
      onReloaded((prev) => ({ ...prev, paymentStatus: "transfer_pending_review" }));
    } catch (e) {
      setError(e?.message || "שגיאה בהעלאת האסמכתא");
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="bg-gray-900 border border-gray-800 rounded-2xl p-5 space-y-4">
      <div className="flex items-start gap-2.5 rounded-xl border border-green-500/30 bg-green-500/10 p-3" data-testid="album-order-received">
        <CheckCircle2 className="w-5 h-5 text-green-400 shrink-0 mt-0.5" />
        <div>
          <p className="text-white font-bold text-sm">ההזמנה שלכם התקבלה!</p>
          <p className="text-gray-300 text-sm">{done ? "קיבלנו גם את אסמכתת ההעברה." : "נשאר רק התשלום, ואז האלבום יוצא לדרך."}</p>
        </div>
      </div>

      {other ? (
        <div className="space-y-3" data-testid="album-pay-other-chosen">
          <h3 className="text-white font-bold flex items-center gap-2">
            {other === "bit" ? <Smartphone className="w-4 h-4 text-yellow-400" /> : <Banknote className="w-4 h-4 text-yellow-400" />} תשלום {PAYMENT_CHOICES[other]}
          </h3>
          <div className="bg-gray-800/50 rounded-xl p-4 text-sm text-gray-300 space-y-1">
            <p>סכום לתשלום: <span className="text-yellow-400 font-bold">{formatCurrency(order.totalAmount)}</span></p>
            <p>קיבלנו את הבקשה שלכם לשלם {PAYMENT_CHOICES[other]}. ניצור איתכם קשר לתיאום התשלום.</p>
          </div>
          <button type="button" disabled={saving !== null} onClick={() => choosePayment(null)} className="text-yellow-400 text-sm underline underline-offset-4 disabled:opacity-50" data-testid="album-pay-transfer">
            {saving === "" ? "שומרים…" : "בעצם נשלם בהעברה בנקאית"}
          </button>
          {choiceError && <p className="text-red-400 text-sm">{choiceError}</p>}
        </div>
      ) : (
      <>
      <h3 className="text-white font-bold flex items-center gap-2">
        <Landmark className="w-4 h-4 text-yellow-400" /> תשלום בהעברה בנקאית
      </h3>
      <div className="bg-gray-800/50 rounded-xl p-4 text-sm text-gray-300 space-y-1">
        <p>סכום לתשלום: <span className="text-yellow-400 font-bold">{formatCurrency(order.totalAmount)}</span></p>
        {order.bankDetails ? (
          <div className="pt-2 mt-2 border-t border-gray-700/50 space-y-1">
            {order.bankDetails.bankName && (
              <p>
                <span className="text-gray-500">בנק: </span>
                {order.bankDetails.bankName}
              </p>
            )}
            {order.bankDetails.branchNumber && (
              <p>
                <span className="text-gray-500">סניף: </span>
                {order.bankDetails.branchNumber}
              </p>
            )}
            {order.bankDetails.accountNumber && (
              <p>
                <span className="text-gray-500">מספר חשבון: </span>
                {order.bankDetails.accountNumber}
              </p>
            )}
            {order.bankDetails.accountHolderName && (
              <p>
                <span className="text-gray-500">שם בעל החשבון: </span>
                {order.bankDetails.accountHolderName}
              </p>
            )}
            {order.bankDetails.notes && <p className="text-gray-400 text-xs pt-1">{order.bankDetails.notes}</p>}
          </div>
        ) : (
          <p>לפרטי חשבון להעברה, אנא פנו לסטודיו בוואטסאפ או בטלפון.</p>
        )}
      </div>

      {done ? (
        <div className="flex items-center gap-2 text-green-400 text-sm">
          <CheckCircle className="w-5 h-5" /> אסמכתת ההעברה התקבלה, ממתינה לאישור הסטודיו.
        </div>
      ) : (
        <div className="space-y-3">
          <Label className="text-gray-400 text-sm flex items-center gap-2">
            <Upload className="w-4 h-4" /> העלאת אסמכתת העברה (צילום מסך / קובץ)
          </Label>
          <Input
            type="file"
            accept="image/*,application/pdf"
            onChange={(e) => setFile(e.target.files?.[0] || null)}
            className="bg-gray-800 border-gray-700 text-white file:text-yellow-400"
          />
          {error && <p className="text-red-400 text-sm">{error}</p>}
          <Button
            type="button"
            disabled={!file || uploading}
            onClick={handleUpload}
            className="w-full bg-yellow-400 text-gray-900 hover:bg-yellow-500"
          >
            {uploading ? <Loader2 className="w-5 h-5 animate-spin" /> : "שליחת אסמכתא"}
          </Button>
        </div>
      )}

      {offersOther && (
        <div className="pt-4 border-t border-gray-800 space-y-2" data-testid="album-pay-other">
          <p className="text-white text-sm font-bold">רוצים לשלם אחרת?</p>
          <p className="text-gray-400 text-xs">בחרו איך, וניצור איתכם קשר לתיאום. ההזמנה כבר אצלנו.</p>
          <div className="grid grid-cols-2 gap-2">
            {[["bit", "ביט", Smartphone], ["cash", "מזומן", Banknote]].map(([id, label, Icon]) => (
              <Button
                key={id}
                type="button"
                variant="outline"
                disabled={saving !== null || uploading}
                onClick={() => choosePayment(id)}
                className="border-gray-700 bg-gray-800 text-white hover:bg-gray-700 hover:text-white gap-2"
                data-testid={`album-pay-${id}`}
              >
                {saving === id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Icon className="w-4 h-4 text-yellow-400" />} {label}
              </Button>
            ))}
          </div>
          {choiceError && <p className="text-red-400 text-sm">{choiceError}</p>}
        </div>
      )}
      </>
      )}

      {/* "שינוי בחירה" (2026-12-08): back to the wizard until the transfer proof is sent; the new choice replaces this one. */}
      {!done && order.canChangeChoice && onChangeChoice && (
        <div className="pt-3 border-t border-gray-800 flex items-center justify-between gap-3">
          <p className="text-gray-500 text-xs">רוצים לשנות מוצר, כריכה, חריטה, תוספות או פרטי משלוח? אפשר עד ששולחים אסמכתא.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onChangeChoice}
            className="border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700 shrink-0"
            data-testid="album-change-choice"
          >
            <Pencil className="w-4 h-4 ml-1.5" />
            שינוי בחירה
          </Button>
        </div>
      )}
    </div>
  );
}

// -------------------- Post-payment status --------------------

function PostPaymentStatus({ order }) {
  const labels = {
    paid: { text: "התשלום התקבל, האלבום בהכנה", icon: CheckCircle },
    in_print: { text: "האלבום בהדפסה", icon: Clock },
    delivered: { text: "האלבום נשלח אליכם", icon: Truck },
    completed: { text: "ההזמנה הושלמה, מקווים שנהניתם!", icon: CheckCircle2 },
  };
  const info = labels[order.workflowStatus] || labels.paid;
  const Icon = info.icon;
  return (
    <div className="bg-gray-900 border border-gray-800 rounded-2xl p-8 text-center space-y-3">
      <Icon className="w-10 h-10 text-yellow-400 mx-auto" />
      <h2 className="text-lg font-bold text-white">{info.text}</h2>
      {order.totalAmount !== null && order.totalAmount !== undefined && (
        <p className="text-gray-400 text-sm">סכום ההזמנה: {formatCurrency(order.totalAmount)}</p>
      )}
    </div>
  );
}
