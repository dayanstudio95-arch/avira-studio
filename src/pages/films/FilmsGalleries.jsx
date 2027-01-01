import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { Camera, Clapperboard, Copy, ExternalLink, HardDrive, Images, LayoutGrid, List, Loader2, MessageSquareText, Pencil, Plus, RotateCcw, ScanFace, Search, Send, Star, Timer, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { parseEventList } from "@films-shared/event";
import { coupleMatches, withAmpersand } from "@films-shared/names";
import { galleryHome, galleryKindOfPath, galleryPath } from "@/lib/galleryRoutes";
import { useAuth } from "@/lib/SupabaseAuthContext";
import { useBottomBar } from "@/lib/bottomBar";
import { coupleLink, copyText, filmsApi, filmsConfigured, FILMS_BASE_URL, studioPreviewLink } from "@/lib/filmsApi";
import { batchMessages, needsConfirm, readAllGalleries, runBatch, withoutSkipped } from "@/lib/filmsBatch";
import { makeFilmThumb } from "@/lib/filmThumbs";
import FilmsNotConfigured from "@/components/films/FilmsNotConfigured";
import GalleriesSummary from "@/components/films/GalleriesSummary";
import { MissingCard, MissingRow, useMissingGalleries } from "@/components/films/MissingGalleries";
import ShooterDots from "@/components/films/ShooterDots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { confirmDialog } from "@/lib/confirmDialog";
import { cleanPhone, phoneProblem } from "@/lib/couplePhone";
import { PublishTag } from "@/components/events/PublishLimit";
import { starWarning } from "@/lib/publishLimit";
import { eventsInfo, mainPhotographer, sendGalleryToCouple } from "@/lib/gallerySend";
import { galleryAlert } from "@/lib/galleryUploads";
import { syncFolderColors } from "@/lib/driveUpload";
import ChoiceDialog from "@/components/films/ChoiceDialog";
import EventPicker from "@/components/films/EventPicker";
import PhoneSendDialog from "@/components/films/PhoneSendDialog";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/api/supabaseClient";
import { WORKFLOW_STATUS_COLORS, WORKFLOW_STATUS_LABELS } from "@/pages/AlbumOrders";
import { bytesText, driveSpace } from "@/lib/driveSpace";
import MessageTextsDialog from "@/components/common/MessageTextsDialog";
import { DEFAULT_GALLERY_LINK_TEMPLATE, DEFAULT_GALLERY_SHORT_TEMPLATE, GALLERY_LINK_TEMPLATE_KEY, GALLERY_SHORT_TEMPLATE_KEY, renderGalleryLink } from "@/lib/galleryLinkMessage";

// "המלל לזוג" (2026-11-06, the owner's request, as on "עריכת וידאו"): the words of "שלח לזוג" (template_gallery_link),
// edited from the galleries page — the same setting as Settings ← תבניות הודעה. "→ זוג" on work status (Pixieset)
// keeps its own message (the owner's choice).
const GALLERY_TEXTS = [
  { key: GALLERY_LINK_TEMPLATE_KEY, label: "הגלריה לזוג", fallback: DEFAULT_GALLERY_LINK_TEMPLATE, render: renderGalleryLink },
  { key: GALLERY_SHORT_TEMPLATE_KEY, label: "נוסח קצר (לא חתונה)", fallback: DEFAULT_GALLERY_SHORT_TEMPLATE, render: renderGalleryLink },
];
const GALLERY_TEXT_VARS = [
  ["{{link}}", "= הקישור לגלריה"],
  ["{{names}}", "= שמות הזוג"],
  ["{{expires}}", "= היום שהגלריה נסגרת"],
  ["{{event_date}}", "= תאריך"],
  ["{{venue}}", "= אולם"],
  ["{{album_guide_link}}", "= מדריך האלבום (הגרסה של הגלריה שלנו)"],
];
const GALLERY_SAMPLE = {
  link: "https://gallery.avira-studio.com/…",
  names: "נועה ונועם",
  expires: "6.1.2027",
  event_date: "22.10.2026",
  venue: "חוות צאן קידר",
  album_guide_link: "https://new.avira-studio.com/album-guide/…?v=gallery",
};

// The couples' galleries: photo galleries under "גלריות" (/photos), film galleries under "סרטים" (/films).
// Ported from the films app's admin: same filters, month grouping and actions; data from the
// films Worker via filmsApi.

const FILTERS = [
  { key: "all", label: "הכל" },
  // The studio's own favourites (Avira, 0100) — later the photographer's landing page shows these.
  { key: "fav", label: "⭐ מועדפות" },
  { key: "nofilms", label: "ריקות" },
  { key: "open", label: "פתוחות" },
  { key: "soon", label: "נסגרות בקרוב" },
  { key: "closed", label: "נסגרו" },
  { key: "trash", label: "סל מחזור" },
];

function matches(g, f) {
  // The trash is its own list: 30 days to restore, then removed for good.
  if (f === "trash") return Boolean(g.deletedAt);
  if (g.deletedAt) return false;
  switch (f) {
    case "fav":
      return g.studioFavorite === true;
    case "nofilms":
      return isEmpty(g);
    case "open":
      return !g.expired && g.daysLeft > 7;
    case "soon":
      return !g.expired && g.daysLeft <= 7;
    case "closed":
      return g.expired;
    default:
      return true;
  }
}

const kindOf = (g) => (g.kind === "photos" ? "photos" : "films");
const contentCount = (g) => (kindOf(g) === "photos" ? g.photoCount || 0 : g.films.length);
const isEmpty = (g) => contentCount(g) === 0;

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Newest wedding first; galleries without a date go last, newest created first. */
function byEventDate(a, b) {
  const da = ISO.test(a.date) ? a.date : "";
  const db = ISO.test(b.date) ? b.date : "";
  if (da && db) return db.localeCompare(da) || b.createdAt.localeCompare(a.createdAt);
  if (da) return -1;
  if (db) return 1;
  return b.createdAt.localeCompare(a.createdAt);
}

const MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];
function monthOf(date) {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(date || "");
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "ללא תאריך";
}

export function formatDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
  if (!m) return value || "";
  return `${Number(m[3])}.${Number(m[2])}.${m[1].slice(2)}`;
}

function readFilter() {
  try {
    const f = localStorage.getItem("films:filter");
    return FILTERS.some((x) => x.key === f) ? f : "all";
  } catch {
    return "all";
  }
}

function State({ g }) {
  const base = "inline-block rounded-full px-2 py-0.5 text-xs border";
  if (g.expired) return <span className={`${base} border-gray-600 text-gray-400`}>נסגרה</span>;
  if (isEmpty(g)) return <span className={`${base} border-gray-600 text-gray-300`}>{kindOf(g) === "photos" ? "ללא תמונות" : "ללא סרטים"}</span>;
  // Calendar days in Israel (P72): 0 = it closes at the end of today.
  const when = g.daysLeft <= 0 ? "היום" : g.daysLeft === 1 ? "מחר" : `בעוד ${g.daysLeft} ימים`;
  if (g.daysLeft <= 7) return <span className={`${base} border-amber-500/40 bg-amber-500/10 text-amber-300`}>נסגרת {when}</span>;
  return <span className={`${base} border-green-500/30 bg-green-500/10 text-green-300`}>פתוחה · {g.daysLeft} ימים</span>;
}

/** The open/closed state as one small line under the date (Avira, 2026-11-02: no column of its own). */
function DaysLeft({ g }) {
  if (g.expired) return <span className="text-red-400">נסגרה</span>;
  if (isEmpty(g)) return <span className="text-gray-500">{kindOf(g) === "photos" ? "ללא תמונות" : "ללא סרטים"}</span>;
  if (g.daysLeft <= 0) return <span className="text-amber-300">נסגרת היום</span>;
  if (g.daysLeft <= 7) return <span className="text-amber-300">נסגרת בעוד {g.daysLeft === 1 ? "יום" : `${g.daysLeft} ימים`}</span>;
  return <span className="text-gray-500">נשארו {g.daysLeft} יום</span>;
}

/** A starred gallery's folder on the way into "גלריות מועדפים" (the Drive helper, 0101). */
function DriveMove({ t }) {
  if (t.kind !== "to_favorites") return null;
  if (t.status === "done") return <span className="block text-[10px] leading-tight text-green-300" title="התיקייה בדרייב נמצאת ב'גלריות מועדפים'">📁</span>;
  if (t.status === "failed") return <span className="block text-[10px] leading-tight text-red-400" title={`ההעברה בדרייב נכשלה: ${t.error || ""}`}>!</span>;
  return <span className="block text-[10px] leading-tight text-amber-300" title="התיקייה תעבור ל'גלריות מועדפים' בדרייב (עד 5 דקות)">⏳</span>;
}

function readShooter() {
  try {
    return localStorage.getItem("films:shooter") || "";
  } catch {
    return "";
  }
}

/** The gallery's picture on the films site (a photo, the film cover or a frame); '' when none yet. */
function thumbSrc(g, big = false) {
  if (!g.thumb) return "";
  return FILMS_BASE_URL + (big ? g.thumb.replace("?s=m", "?s=md") : g.thumb);
}

/** A picture of the couple next to the name (like Pixieset's collections). */
function Thumb({ g }) {
  const src = thumbSrc(g);
  return (
    <Link to={galleryPath(g)} tabIndex={-1} aria-hidden="true" className="shrink-0 w-24 h-[68px] rounded-md overflow-hidden bg-gray-800 border border-gray-700/60 flex items-center justify-center" data-testid="g-thumb">
      {src ? <img src={src} alt="" loading="lazy" className="w-full h-full object-cover" /> : kindOf(g) === "photos" ? <Images className="w-5 h-5 text-gray-600" /> : <Clapperboard className="w-5 h-5 text-gray-600" />}
    </Link>
  );
}

// Cards or table, as last chosen on this computer; never chosen: cards on a phone (2026-11-09 — the table is 1,300px
// wide there, "שלח לזוג" far off to the side), the table on a computer.
function readCards() {
  try {
    const v = localStorage.getItem("films:cards");
    if (v === "1" || v === "0") return v === "1";
  } catch {
    /* private mode: by the screen */
  }
  return typeof window !== "undefined" && window.matchMedia?.("(max-width: 767px)").matches === true;
}

export default function FilmsGalleries() {
  const { tenant, hasModule } = useAuth();
  // "גלריות" (/photos) lists the photo galleries, "סרטים" (/films) the film galleries.
  const kind = galleryKindOfPath(useLocation().pathname);
  // A studio with only the other gallery module goes to its own list (an old link, a notification).
  const otherKind = kind === "photos" ? "films" : "photos";
  const goOther = !hasModule(kind) && hasModule(otherKind);
  const [list, setList] = useState(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(readFilter);
  const [importing, setImporting] = useState(false);
  const [editTexts, setEditTexts] = useState(false);
  const [picked, setPicked] = useState(() => new Set());
  const [extending, setExtending] = useState(null); // galleries to extend (one, or the picked ones)
  // The couple's choice for the album (Avira, 0099): the gallery whose choice window is open.
  const [choiceOf, setChoiceOf] = useState(null);
  // Reopened galleries (extended, restored) whose face search went off when its data was deleted (fix plan P68).
  const [faceOff, setFaceOff] = useState([]);
  const slug = tenant?.slug;
  const navigate = useNavigate();
  // From each linked event (Avira, 2026-10-31 / 11-02): whether the couple got their final link (work status "→ זוג"),
  // the main photographer ("צלם 1") and the venue, by event id.
  const canEvents = hasModule("crm");
  const [infoByEvent, setInfoByEvent] = useState({});
  const [infoReady, setInfoReady] = useState(false);
  // The galleries being sent now, each on its own (2026-11-07: one shared mark let a second click re-send the first).
  const [sending, setSending] = useState(() => new Set());
  const eventKey = (list || []).map((g) => g.eventId || "").join(",");
  useEffect(() => {
    if (!canEvents || !eventKey) return;
    let live = true;
    eventsInfo(eventKey.split(","))
      .then((m) => {
        if (!live) return;
        setInfoByEvent(m);
        setInfoReady(true);
      })
      // Not read: nothing is painted in Drive (a failed read is not "not sent") — the next visit tries again.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [canEvents, eventKey]);
  // Whether the couple got their link: the event's mark, or — a gallery with no event (0132) — the gallery's own.
  const sentOf = (g) => (g.eventId ? infoByEvent[g.eventId]?.sent === true : Boolean(g.linkSentAt));
  const photographerOf = (g) => g.photographer || infoByEvent[g.eventId]?.photographer || "";
  const uploadsFor = (g) => (g.eventId ? infoByEvent[g.eventId]?.uploads?.[kindOf(g)] || null : null);
  // "חיפוש לפי צלם" finds both photographers of the wedding (2026-11-09: the column shows both).
  const shooterText = (g) => [photographerOf(g), ...(uploadsFor(g)?.items || []).map((i) => i.name)].join(" ").toLowerCase();
  // Why a photo gallery's row is red (2026-11-09): not sent to the couple and / or material missing — linked events only.
  const alertFor = (g) => {
    const info = g.eventId && !g.deletedAt && kindOf(g) === "photos" ? infoByEvent[g.eventId] : null;
    return info ? galleryAlert(info.sent, info.uploads?.photos) : null;
  };
  // The folders in Google Drive (2026-11-06, the owner's request): a gallery uploaded through the system is red there until
  // it went to the couple, then green — painted once the "sent" states are in, only when one changed (driveUpload.js).
  const colorKey = (list || [])
    .filter((g) => kindOf(g) === "photos" && g.folderProvider === "gdrive")
    .map((g) => `${g.id}:${sentOf(g) ? 1 : 0}`)
    .join(",");
  useEffect(() => {
    if (!canEvents || !colorKey || (eventKey.replace(/,/g, "") && !infoReady)) return;
    syncFolderColors(colorKey.split(",").map((x) => ({ galleryId: x.split(":")[0], sent: x.endsWith(":1") })));
  }, [canEvents, colorKey, infoReady, eventKey]);
  // The couple's album order (Avira, 2026-11-02): by the gallery (an album they designed, 0096) or by its event; the newest.
  const [ordersBy, setOrdersBy] = useState({ event: {}, gallery: {} });
  const galleryKey = (list || []).filter((g) => kindOf(g) === "photos").map((g) => g.id).join(",");
  useEffect(() => {
    if (!canEvents || kind !== "photos" || (!eventKey.replace(/,/g, "") && !galleryKey)) return;
    let live = true;
    const evs = [...new Set(eventKey.split(",").filter(Boolean))];
    const gal = galleryKey.split(",").filter(Boolean);
    const or = [evs.length ? `event_id.in.(${evs.join(",")})` : "", gal.length ? `films_gallery_id.in.(${gal.join(",")})` : ""].filter(Boolean).join(",");
    supabase
      .from("album_orders")
      .select("id, event_id, films_gallery_id, workflow_status, created_at")
      .or(or)
      .order("created_at", { ascending: false })
      .then(({ data }) => {
        if (!live) return;
        const event = {};
        const gallery = {};
        for (const o of data || []) {
          if (o.event_id && !event[o.event_id]) event[o.event_id] = o;
          if (o.films_gallery_id && !gallery[o.films_gallery_id]) gallery[o.films_gallery_id] = o;
        }
        setOrdersBy({ event, gallery });
      });
    return () => {
      live = false;
    };
  }, [canEvents, kind, eventKey, galleryKey]);
  const orderOf = (g) => ordersBy.gallery[g.id] || (g.eventId ? ordersBy.event[g.eventId] : null) || null;
  // A gallery without an event: first "which event is it?", then what was asked (send to the couple / an album order).
  const [linking, setLinking] = useState(null); // { g, then: "send" | "album" }
  const [phoneSend, setPhoneSend] = useState(null); // the gallery whose message is being approved
  const showNewClosing = async (g, sent) => {
    if (sent.expiresAt === g.expiresAt) return;
    const fresh = await filmsApi("GET", `/api/admin/galleries/${g.id}`).catch(() => null);
    setList((l) => l?.map((x) => (x.id === g.id ? { ...x, expiresAt: sent.expiresAt, ...(fresh ? { daysLeft: fresh.daysLeft, expired: fresh.expired } : {}) } : x)) ?? l);
  };
  const phoneSent = (sent) => {
    const g = phoneSend;
    setPhoneSend(null);
    setList((l) => l?.map((x) => (x.id === g.id ? { ...x, linkSentAt: sent.linkSentAt } : x)) ?? l);
    showNewClosing(g, sent);
  };
  const sendToCouple = async (g) => {
    if (!g.eventId && !g.couplePhone) {
      setLinking({ g, then: "send" });
      return;
    }
    // No event: the message is read and approved first, and goes to the gallery's phone.
    if (!g.eventId) {
      setPhoneSend(g);
      return;
    }
    if (sending.has(g.id)) return;
    setSending((s) => new Set(s).add(g.id));
    try {
      // The access days count from the send (2026-11-03): gallerySend moves the closing day once the message went out.
      const sent = await sendGalleryToCouple(g.eventId, coupleLink(slug, g.id), { gallery: { ...g, kind } });
      if (sent) {
        setInfoByEvent((m) => ({ ...m, [g.eventId]: { ...(m[g.eventId] || {}), sent: true } }));
        await showNewClosing(g, sent);
      }
    } finally {
      setSending((s) => {
        const next = new Set(s);
        next.delete(g.id);
        return next;
      });
    }
  };
  const createOrder = async (g) => {
    if (!g.eventId) {
      setLinking({ g, then: "album" });
      return;
    }
    // The event may have an order already (2026-11-07: a gallery just linked to its event — the list knew only the
    // orders of the events it had): that order opens, never a second one.
    const { data: had, error: hadError } = await supabase.from("album_orders").select("id").eq("event_id", g.eventId).order("created_at", { ascending: false }).limit(1);
    if (hadError) return toast.error("לא הצלחנו לבדוק אם יש לזוג הזמנת אלבום. נסו שוב.");
    if (had?.[0]) {
      toast.info(`ל${g.coupleName} כבר יש הזמנת אלבום`);
      navigate(`/AlbumOrders/${had[0].id}`);
      return;
    }
    if (!(await confirmDialog({ title: `אין הזמנת אלבום ל${g.coupleName}`, message: "ליצור לזוג הזמנת אלבום חדשה?", confirmText: "יצירת הזמנה" }))) return;
    try {
      const order = await base44.entities.AlbumOrder.create({ eventId: g.eventId, workflowStatus: "draft", paymentStatus: "unpaid" });
      toast.success("הזמנת אלבום נוצרה");
      navigate(`/AlbumOrders/${order.id}`);
    } catch (e) {
      toast.error(e.message || "שגיאה ביצירת ההזמנה");
    }
  };
  // No event in the system: the phone is kept on the gallery, and the link goes out to it.
  const phoneSaved = (saved) => {
    const g = { ...linking.g, couplePhone: saved.couplePhone, linkSentAt: saved.linkSentAt };
    setLinking(null);
    setList((l) => l?.map((x) => (x.id === g.id ? { ...x, couplePhone: g.couplePhone, linkSentAt: g.linkSentAt } : x)) ?? l);
    sendToCouple(g);
  };
  const linked = (saved, ev) => {
    const then = linking?.then;
    setLinking(null);
    const g = { ...linking.g, eventId: saved.eventId, photographer: saved.photographer };
    setList((l) => l?.map((x) => (x.id === g.id ? { ...x, eventId: saved.eventId, photographer: saved.photographer } : x)) ?? l);
    setInfoByEvent((m) => ({ ...m, [saved.eventId]: { sent: ev?.final_done_manual === true, photographer: mainPhotographer(ev?.team), venue: ev?.venue || "" } }));
    if (then === "send") sendToCouple(g);
    if (then === "album") createOrder(g);
  };
  // The studio's star (Avira, 0100).
  const toggleStar = async (g) => {
    const on = !g.studioFavorite;
    const warning = on && kindOf(g) === "photos" ? starWarning(infoByEvent[g.eventId]?.publishLimit) : "";
    setList((l) => l?.map((x) => (x.id === g.id ? { ...x, studioFavorite: on } : x)) ?? l);
    try {
      await filmsApi("PUT", `/api/admin/galleries/${g.id}`, { studioFavorite: on });
      if (warning) toast.warning(warning);
    } catch (e) {
      setList((l) => l?.map((x) => (x.id === g.id ? { ...x, studioFavorite: !on } : x)) ?? l);
      toast.error(e.message);
    }
  };
  // Guest face search per gallery (the face icon): on → the studio's scan; off → asked, switched on, then the scan.
  const [faceOn, setFaceOn] = useState(() => new Set());
  const listSize = list?.length ?? 0;
  useEffect(() => {
    if (kind !== "photos" || !listSize) return;
    filmsApi("GET", "/api/admin/galleries/face-states")
      .then((r) => setFaceOn(new Set(r?.on || [])))
      .catch(() => {});
  }, [kind, listSize]);
  const openFaces = async (g) => {
    const on = faceOn.has(g.id);
    if (!on && !(await confirmDialog({ title: `זיהוי הפנים כבוי בגלריה של ${g.coupleName}`, message: "להפעיל ולפתוח את הסריקה? אחרי הסריקה האורחים יוכלו למצוא את התמונות שלהם עם סלפי.", confirmText: "להפעיל ולסרוק" }))) return;
    const tab = window.open("", "_blank");
    try {
      if (!on) {
        await filmsApi("PUT", `/api/admin/galleries/${g.id}/photos`, { faceSearch: true });
        setFaceOn((s) => new Set([...s, g.id]));
      }
      const { previewToken } = await filmsApi("GET", `/api/admin/galleries/${g.id}`);
      if (!previewToken) throw new Error("לא ניתן לפתוח את הסריקה כרגע. נסו שוב.");
      const href = `${coupleLink(slug, g.id)}/faces?pt=${encodeURIComponent(previewToken)}`;
      if (tab) {
        tab.opener = null;
        tab.location.href = href;
      } else window.open(href, "_blank", "noopener");
    } catch (e) {
      tab?.close();
      toast.error(e.message);
    }
  };
  // The owner's Google Drive helper (0101): the Drive's space, whether it runs, and each starred gallery's folder move.
  const [drive, setDrive] = useState(null); // { connected, used, limit }
  const [driveBy, setDriveBy] = useState({}); // gallery id → its latest favourites move { kind, status, error }
  useEffect(() => {
    if (kind !== "photos") return;
    supabase
      .from("app_settings")
      .select("key, value")
      .in("key", ["drive_helper_token_hash", "drive_storage_used", "drive_storage_limit"])
      .then(({ data }) => {
        const v = Object.fromEntries((data || []).map((r) => [r.key, r.value]));
        setDrive({ connected: Boolean(v.drive_helper_token_hash), used: v.drive_storage_used, limit: v.drive_storage_limit });
      });
  }, [kind]);
  const starredKey = (list || []).filter((g) => g.studioFavorite && g.folderProvider === "gdrive").map((g) => g.id).join(",");
  useEffect(() => {
    if (!drive?.connected || !starredKey) return;
    let live = true;
    supabase
      .from("drive_tasks")
      .select("gallery_id, kind, status, error, created_at")
      .in("gallery_id", starredKey.split(","))
      .in("kind", ["to_favorites", "restore"])
      .neq("status", "cancelled")
      .order("created_at", { ascending: false })
      .then(({ data }) => {
        if (!live) return;
        const m = {};
        for (const t of data || []) if (!m[t.gallery_id]) m[t.gallery_id] = t;
        setDriveBy(m);
      });
    return () => {
      live = false;
    };
  }, [drive?.connected, starredKey]);
  const space = drive ? driveSpace(drive.used, drive.limit) : null;
  // Removed for good: a Drive gallery's folder goes to the Drive trash (when the helper is connected).
  const driveWords = (g) => (drive?.connected && g.folderProvider === "gdrive" ? "התיקייה שלה בגוגל דרייב תעבור לפח של הדרייב (אפשר לשחזר משם 30 יום)." : "הקבצים בענן לא נמחקים.");
  // "חיפוש לפי צלם" (remembered on this computer).
  const [shooter, setShooterState] = useState(readShooter);
  const setShooter = (v) => {
    setShooterState(v);
    try {
      localStorage.setItem("films:shooter", v);
    } catch {
      /* ignore */
    }
  };
  // Table or cards (like Pixieset's collections), remembered on this computer.
  const [cards, setCards] = useState(readCards);
  const toggleCards = (on) => {
    setCards(on);
    try {
      localStorage.setItem("films:cards", on ? "1" : "0");
    } catch {
      /* ignore */
    }
  };
  // Film galleries without a picture: take a frame from their highlights, a few per visit, one at a time.
  const tried = useRef(new Set());
  useEffect(() => {
    if (kind !== "films" || !list) return;
    const todo = list.filter((g) => kindOf(g) === "films" && !g.thumb && g.previewToken && !g.deletedAt && g.films.some((f) => f.playable) && !tried.current.has(g.id)).slice(0, 8);
    if (todo.length === 0) return;
    let stop = false;
    (async () => {
      for (const g of todo) {
        if (stop) return;
        tried.current.add(g.id);
        const thumb = await makeFilmThumb(g);
        if (thumb && !stop) setList((l) => l?.map((x) => (x.id === g.id ? { ...x, thumb, hasThumb: true } : x)) ?? l);
      }
    })();
    return () => {
      stop = true;
    };
  }, [kind, list]);

  // Every gallery, 500 per request (fix plan P70).
  const load = () =>
    readAllGalleries((path) => filmsApi("GET", path))
      .then(setList)
      .catch((e) => setError(e.message));
  useEffect(() => {
    if (filmsConfigured()) load();
  }, []);

  const pickFilter = (f) => {
    setFilter(f);
    setPicked(new Set());
    try {
      localStorage.setItem("films:filter", f);
    } catch {
      /* ignore */
    }
  };

  const shown = useMemo(() => {
    if (!list) return [];
    const q = query.trim().toLowerCase();
    const sq = shooter.trim().toLowerCase();
    // The names in any order and spelling ("דן ודניאלה" finds "דניאלה & דן"), or the venue / date as typed.
    return [...list]
      .sort(byEventDate)
      .filter((g) => kindOf(g) === kind)
      .filter((g) => matches(g, filter))
      .filter((g) => !q || coupleMatches(g.coupleName, query) || `${g.coupleName} ${g.venue || ""} ${formatDate(g.date)} ${g.date}`.toLowerCase().includes(q))
      .filter((g) => !sq || shooterText(g).includes(sq));
  }, [list, query, filter, kind, shooter, infoByEvent]);

  // The weddings with no gallery yet (2026-11-09, the owner's request): red rows in their month — under "הכל" only, and
  // found by the same searches. `rows` = the galleries + those, newest first (on the same day the missing one first).
  const missingAll = useMissingGalleries(list, kind === "photos" && canEvents);
  const missing =
    filter !== "all"
      ? []
      : missingAll
          .filter((r) => !query.trim() || coupleMatches(r.names, query) || `${r.names} ${r.venue} ${formatDate(r.date)} ${r.date}`.toLowerCase().includes(query.trim().toLowerCase()))
          .filter((r) => !shooter.trim() || r.uploads.items.some((i) => i.name.toLowerCase().includes(shooter.trim().toLowerCase())));
  const rows = missing.length ? [...shown, ...missing.map((r) => ({ ...r, missing: true, createdAt: "9999" }))].sort(byEventDate) : shown;

  // The bulk bar is fixed at the bottom: the Layout floats its "המשך הקמה" pill above it.
  const bulkBarRef = useBottomBar();
  if (!filmsConfigured()) return <FilmsNotConfigured />;

  const remove = async (g) => {
    // A starred gallery stays until its star is taken off (the owner's choice, 2026-11-02; the Worker refuses too).
    if (g.studioFavorite) {
      toast.error("הגלריה מסומנת בכוכב. כדי למחוק אותה, קודם להוריד את הכוכב.");
      return;
    }
    if (!(await confirmDialog(`להעביר את הגלריה של ${g.coupleName} לסל המחזור?\nהקישור יפסיק לעבוד מיד. אפשר לשחזר עד 30 יום, ואחר כך היא נמחקת לגמרי — ${driveWords(g)}`))) return;
    try {
      try {
        await filmsApi("DELETE", `/api/admin/galleries/${g.id}`);
      } catch (e) {
        // The couple sent the album they designed here (P71): only with an explicit yes.
        if (e.code !== "album_submitted" || !(await confirmDialog(e.message))) throw e;
        await filmsApi("DELETE", `/api/admin/galleries/${g.id}?force=1`);
      }
      toast.success("הגלריה הועברה לסל המחזור");
      load();
    } catch (e) {
      if (e.code !== "album_submitted") toast.error(e.message);
    }
  };

  const restore = async (g) => {
    try {
      const r = await filmsApi("POST", `/api/admin/galleries/${g.id}/restore`);
      toast.success("הגלריה שוחזרה");
      if (r?.faceSearchOff) setFaceOff([{ id: g.id, coupleName: g.coupleName }]);
      load();
    } catch (e) {
      toast.error(e.message);
    }
  };

  const removeForever = async (g) => {
    if (!(await confirmDialog({ title: `למחוק לצמיתות את הגלריה של ${g.coupleName}?`, message: `הגלריה והקישורים נמחקים מהמערכת, ואי אפשר לבטל. ${driveWords(g)}`, confirmText: "מחק", danger: true }))) return;
    try {
      await filmsApi("DELETE", `/api/admin/galleries/${g.id}?forever=1`);
      toast.success("הגלריה נמחקה לצמיתות");
      load();
    } catch (e) {
      toast.error(e.message);
    }
  };

  /**
   * Several at once (the bar at the bottom). The Worker answers how many it did and which it skipped and why;
   * photo galleries whose face data waits for another request are sent again by runBatch (fix plan P70).
   */
  const batch = async (action, galleries, extra = {}) => {
    try {
      const send = (body) => filmsApi("POST", "/api/admin/galleries/batch", body);
      let r = await runBatch(send, action, galleries.map((g) => g.id), extra);
      // Galleries whose couple sent a designed album go to the trash only after an explicit yes (P71): asked once, then sent with `force`.
      const ask = action === "trash" ? needsConfirm(r) : [];
      if (ask.length) {
        const names = galleries.filter((g) => ask.includes(g.id)).map((g) => g.coupleName);
        const shown = names.slice(0, 3).join(", ") + (names.length > 3 ? ` ועוד ${names.length - 3}` : "");
        r = withoutSkipped(r, "album_submitted");
        if (await confirmDialog(`${ask.length === 1 ? "בגלריה אחת" : `ב-${ask.length} גלריות`} (${shown}) הזוג כבר שלח אלבום שעיצב. בסל המחזור הקישור יפסיק לעבוד ואחרי 30 יום העיצוב יימחק. להעביר גם אותן?`)) {
          const again = await runBatch(send, action, ask, { ...extra, force: true });
          r = { ...r, done: r.done + again.done, doneIds: [...r.doneIds, ...again.doneIds], skipped: [...r.skipped, ...again.skipped] };
        } else r = { ...r, skipped: [...r.skipped, ...ask.map((id) => ({ id, reason: "album_submitted" }))] };
      }
      const { success, warning } = batchMessages(r, action, Object.fromEntries(galleries.map((g) => [g.id, g.coupleName])));
      if (success) toast.success(success);
      if (warning) toast.warning(warning, { duration: 10000 });
      if (r.faceSearchOff?.length) setFaceOff(galleries.filter((g) => r.faceSearchOff.includes(g.id)).map((g) => ({ id: g.id, coupleName: g.coupleName })));
      setPicked(new Set());
      load();
    } catch (e) {
      toast.error(e.message);
      load();
    }
  };
  const pickedList = shown.filter((g) => picked.has(g.id));
  const togglePick = (id) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allPicked = shown.length > 0 && shown.every((g) => picked.has(g.id));
  const copyLinks = () => {
    const text = pickedList.map((g) => `${g.coupleName}: ${coupleLink(slug, g.id)}`).join("\n");
    copyText(text).then((ok) => ok && toast.success(`${pickedList.length} קישורים הועתקו, עם השמות`));
  };
  const inTrash = filter === "trash";
  // "פתיחה כמו הזוג" (U1): the list carries only a thumbs token, which does not open a gallery as the studio, so the
  // gallery's own preview token is asked for first and the link is built exactly as on the gallery's page. A plain
  // couple's link counted a couple's view and a terms acceptance. The tab opens at once (no popup block), then loads.
  const openAsCouple = async (g) => {
    const tab = window.open("", "_blank");
    try {
      const { previewToken } = await filmsApi("GET", `/api/admin/galleries/${g.id}`);
      if (!previewToken) throw new Error("לא ניתן לפתוח את הגלריה כמו הזוג כרגע. נסו שוב.");
      const href = studioPreviewLink(slug, g.id, previewToken);
      if (tab) {
        tab.opener = null;
        tab.location.href = href;
      } else window.open(href, "_blank", "noopener,noreferrer");
    } catch (e) {
      tab?.close();
      toast.error(e.message || "לא ניתן לפתוח את הגלריה כמו הזוג כרגע. נסו שוב.");
    }
  };

  if (goOther) return <Navigate to={galleryHome(otherKind)} replace />;
  return (
    <div className="min-h-screen bg-gray-950 p-4 md:p-8" dir="rtl">
      <div className="mx-auto max-w-[1800px] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            {kind === "photos" ? <Images className="w-6 h-6 text-brand-400" /> : <Clapperboard className="w-6 h-6 text-brand-400" />}
            {kind === "photos" ? "גלריות תמונות" : "גלריות סרטים"}
          </h1>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setEditTexts(true)} className="border-amber-400/40 bg-amber-400/10 text-amber-200 hover:bg-amber-400/20" data-testid="gallery-edit-texts">
              <MessageSquareText className="w-4 h-4 ml-2" />
              המלל לזוג
            </Button>
            {kind === "photos" && (
              <Button asChild variant="outline" className="border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700">
                <Link to="/photos/photographers" data-testid="photographer-pages-link">
                  <Camera className="w-4 h-4 ml-2" />
                  דפי צלמים
                </Link>
              </Button>
            )}
            <Button variant="outline" onClick={() => setImporting(true)} className="border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700">
              <Upload className="w-4 h-4 ml-2" />
              ייבוא רשימה
            </Button>
            <Button asChild className="bg-brand-400 hover:bg-brand-500 text-brand-fg font-semibold">
              <Link to={`${galleryHome(kind)}/new`}>
                <Plus className="w-4 h-4 ml-2" />
                {kind === "photos" ? "גלריה חדשה" : "סרט חדש"}
              </Link>
            </Button>
          </div>
        </div>

        {faceOff.length > 0 && (
          <div className="rounded-xl border border-amber-700/60 bg-amber-950/40 p-3 text-sm text-amber-200 flex flex-wrap items-center gap-2" data-testid="face-off-notice">
            <span>זיהוי הפנים כובה כי הנתונים נמחקו — הדליקו וסרקו מחדש:</span>
            {faceOff.map((g) => (
              <Link key={g.id} to={galleryPath(g)} className="underline text-amber-100 hover:text-white" data-testid="face-off-link">
                {g.coupleName}
              </Link>
            ))}
            <button type="button" className="ms-auto text-amber-300 hover:text-white" onClick={() => setFaceOff([])} aria-label="סגירה">
              ✕
            </button>
          </div>
        )}

        {kind === "photos" && drive && (
          <div className="rounded-xl border border-gray-800 bg-gray-900 px-4 py-3" data-testid="drive-space">
            {space ? (
              <div className="flex items-center gap-3">
                <HardDrive className="w-5 h-5 shrink-0 text-gray-400" />
                <div className="flex-1 space-y-1.5">
                  <div className="flex flex-wrap justify-between gap-2 text-sm">
                    <span className="text-gray-300">גוגל דרייב</span>
                    <span className="text-gray-200">
                      <b>{bytesText(space.used)}</b> בשימוש מתוך {bytesText(space.limit)} · נשארו {bytesText(space.free)}
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-gray-800">
                    <div className={`h-full ${space.level === "full" ? "bg-red-500" : space.level === "high" ? "bg-amber-400" : "bg-sky-500"}`} style={{ width: `${space.pct}%` }} />
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-xs text-gray-500">
                {drive.connected ? "שטח האחסון בגוגל דרייב יופיע כאן אחרי שהסקריפט ירוץ (עד 5 דקות)." : "חיבור גוגל דרייב (שטח אחסון, מחיקה לפח הדרייב ומועדפים): הגדרות ← חיבורים ← גוגל דרייב."}
              </p>
            )}
          </div>
        )}

        <GalleriesSummary
          kind={kind}
          refreshKey={list}
          onExtend={(g) => setExtending([g])}
        />

        {error && <p className="text-red-400 text-sm">{error}</p>}
        {!list && !error && (
          <div className="p-10 flex justify-center">
            <Loader2 className="w-6 h-6 text-brand-400 animate-spin" />
          </div>
        )}

        {list && list.length > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-gray-500 absolute right-3 top-1/2 -translate-y-1/2" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="חיפוש לפי שמות, אולם או תאריך"
                className="bg-gray-900 border-gray-800 text-white pr-9"
              />
            </div>
            {kind === "photos" && (
              <div className="relative min-w-[180px]">
                <Camera className="w-4 h-4 text-gray-500 absolute right-3 top-1/2 -translate-y-1/2" />
                <Input value={shooter} onChange={(e) => setShooter(e.target.value)} placeholder="חיפוש לפי צלם" className="bg-gray-900 border-gray-800 text-white pr-9" data-testid="search-photographer" />
              </div>
            )}
            <div className="flex flex-wrap gap-1.5">
              {FILTERS.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => pickFilter(f.key)}
                  className={`rounded-full border px-3 py-1 text-sm transition-colors ${
                    filter === f.key ? "border-brand-400 bg-brand-400/15 text-brand-300" : "border-gray-700 text-gray-400 hover:text-gray-200"
                  }`}
                >
                  {f.label} <span className="opacity-70">{list.filter((g) => kindOf(g) === kind && matches(g, f.key)).length}</span>
                </button>
              ))}
            </div>
            <div className="inline-flex rounded-lg border border-gray-700 overflow-hidden" role="group" aria-label="תצוגה">
              <button type="button" onClick={() => toggleCards(false)} aria-pressed={!cards} title="טבלה" className={`px-2.5 py-1.5 ${!cards ? "bg-brand-400/15 text-brand-300" : "text-gray-400 hover:text-gray-200"}`} data-testid="view-table">
                <List className="w-4 h-4" />
              </button>
              <button type="button" onClick={() => toggleCards(true)} aria-pressed={cards} title="כרטיסים" className={`px-2.5 py-1.5 ${cards ? "bg-brand-400/15 text-brand-300" : "text-gray-400 hover:text-gray-200"}`} data-testid="view-cards">
                <LayoutGrid className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {list && list.length === 0 && (
          <div className="rounded-xl border border-gray-800 bg-gray-900 p-10 text-center text-gray-400">
            עוד אין גלריות. צרו את הראשונה מהכפתור למעלה, או ייבאו רשימה שלמה.
          </div>
        )}
        {list && list.length > 0 && rows.length === 0 && (
          <div className="rounded-xl border border-gray-800 bg-gray-900 p-10 text-center text-gray-400">אין גלריות שמתאימות לחיפוש.</div>
        )}

        {rows.length > 0 && cards && (
          <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" data-testid="gallery-cards">
            {rows.map((g) => {
              if (g.missing) return <MissingCard key={`m-${g.id}`} r={g} />;
              const src = thumbSrc(g, true);
              const link = coupleLink(slug, g.id);
              const alert = alertFor(g);
              return (
                <div key={g.id} className={`relative rounded-xl border bg-gray-900 overflow-hidden ${picked.has(g.id) ? "border-brand-400" : alert ? "border-rose-500/60" : "border-gray-800"}`} data-testid="gallery-card">
                  <Link to={galleryPath(g)} className="block aspect-[3/2] bg-gray-800" aria-label={`עריכת ${g.coupleName}`}>
                    {src ? (
                      <img src={src} alt="" loading="lazy" className="w-full h-full object-cover" />
                    ) : (
                      <span className="w-full h-full flex items-center justify-center text-sm text-gray-500">{kindOf(g) === "photos" ? "ללא תמונות" : "ללא תמונת שער"}</span>
                    )}
                  </Link>
                  <input type="checkbox" className="absolute top-2 right-2 w-4 h-4" checked={picked.has(g.id)} onChange={() => togglePick(g.id)} aria-label={`בחירת ${g.coupleName}`} />
                  <div className="p-3 space-y-2">
                    <Link to={galleryPath(g)} className="block font-semibold text-white hover:text-brand-400 truncate">
                      {g.coupleName}
                    </Link>
                    <PublishTag limit={infoByEvent[g.eventId]?.publishLimit} />
                    {alert && <div className="text-xs text-rose-400" data-testid="row-alert">{alert}</div>}
                    <div className="text-xs text-gray-400 truncate">
                      {kindOf(g) === "photos" ? `${(g.photoCount || 0).toLocaleString("he-IL")} תמונות` : `${g.films.length} סרטים`}
                      {g.date && <> · {formatDate(g.date)}</>}
                      {g.venue && <> · {g.venue}</>}
                      {!uploadsFor(g) && photographerOf(g) && <> · 📷 {photographerOf(g)}</>}
                    </div>
                    {uploadsFor(g) && (
                      <div className="text-gray-300">
                        <ShooterDots up={uploadsFor(g)} inline />
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2">
                      {g.deletedAt ? <TrashState g={g} /> : <State g={g} />}
                      {g.deletedAt ? (
                        <Button size="sm" variant="outline" className="border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700" onClick={() => restore(g)}>
                          שחזור
                        </Button>
                      ) : (
                        <div className="flex gap-1">
                          <IconButton onClick={() => toggleStar(g)} title={g.studioFavorite ? "מועדפת (לחיצה מורידה)" : "סימון כמועדפת"} icon={Star} />
                          {canEvents && !isEmpty(g) && (
                            <IconButton onClick={() => sendToCouple(g)} title={sentOf(g) ? "נשלח לזוג (לחיצה שולחת שוב, אחרי אישור)" : "שלח לזוג בוואטסאפ"} icon={Send} />
                          )}
                          {kindOf(g) === "photos" && !isEmpty(g) && <IconButton onClick={() => openFaces(g)} title={faceOn.has(g.id) ? "זיהוי פנים פעיל — פתיחת הסריקה" : "זיהוי פנים כבוי"} icon={ScanFace} />}
                          <IconButton onClick={() => copyText(link).then((ok) => ok && toast.success("הקישור הועתק"))} title="העתקת הקישור לזוג" icon={Copy} />
                          <IconButton onClick={() => openAsCouple(g)} title="פתיחה כמו הזוג" icon={ExternalLink} />
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {rows.length > 0 && !cards && (
          <div className="rounded-xl border border-gray-800 bg-gray-900 overflow-x-auto">
            <table className="w-full text-sm text-white">
              <thead className="text-gray-400 border-b border-gray-800">
                <tr>
                  <th className="p-3 w-8">
                    <input
                      type="checkbox"
                      className="w-4 h-4"
                      aria-label="בחירת כל הגלריות ברשימה"
                      checked={allPicked}
                      onChange={() => setPicked(allPicked ? new Set() : new Set(shown.slice(0, 50).map((g) => g.id)))}
                      data-testid="pick-all"
                    />
                  </th>
                  <th className="p-1 w-6" aria-label="מועדפת" />
                  {/* The owner's order (2026-11-02); the open/closed state is a line under the date. */}
                  <th className="p-3 text-right font-medium">תאריך</th>
                  <th className="p-3 text-right font-medium">זוג</th>
                  <th className="p-3 text-right font-medium">אולם</th>
                  {/* Both photographers, a dot each: uploaded or not (2026-11-09, as on work status). */}
                  <th className="p-3 text-right font-medium">צלמים</th>
                  <th className="p-3 text-right font-medium">{kind === "photos" ? "תמונות" : "סרטים"}</th>
                  {kind === "photos" && <th className="p-3 text-right font-medium">בחירת אלבום</th>}
                  {kind === "photos" && canEvents && <th className="p-3 text-right font-medium">אלבום</th>}
                  <th className="p-3 text-right font-medium">צפיות / הורדות</th>
                  <th className="p-3" />
                </tr>
              </thead>
              <tbody>
                {rows.map((g, i) => {
                  const month = monthOf(g.date);
                  const newMonth = i === 0 || monthOf(rows[i - 1].date) !== month;
                  const inMonth = newMonth ? rows.filter((x) => monthOf(x.date) === month).length : 0;
                  const monthRow = newMonth && (
                    <tr className="bg-gray-950/60">
                      <td colSpan={kind === "photos" ? (canEvents ? 11 : 10) : 9} className="px-3 py-2 text-xs text-gray-400">
                        <bdi className="font-semibold text-gray-300">{month}</bdi> · {inMonth === 1 ? "אירוע אחד" : `${inMonth} אירועים`}
                      </td>
                    </tr>
                  );
                  if (g.missing) {
                    return (
                      <Fragment key={`m-${g.id}`}>
                        {monthRow}
                        <MissingRow r={g} />
                      </Fragment>
                    );
                  }
                  const link = coupleLink(slug, g.id);
                  const order = kind === "photos" ? orderOf(g) : null;
                  const sent = sentOf(g);
                  const alert = alertFor(g);
                  return (
                    <Fragment key={g.id}>
                      {monthRow}
                      <tr className={`border-t border-gray-800 ${alert ? "bg-rose-500/[0.07] hover:bg-rose-500/10" : "hover:bg-gray-800/40"}`} data-testid="gallery-row" data-alert={alert ? "1" : "0"}>
                        <td className={`p-3 ${alert ? "border-r-2 border-rose-500" : ""}`}>
                          <input type="checkbox" className="w-4 h-4" aria-label={`בחירת ${g.coupleName}`} checked={picked.has(g.id)} onChange={() => togglePick(g.id)} data-testid="pick" />
                        </td>
                        <td className="p-1">
                          {!g.deletedAt && (
                            <button type="button" onClick={() => toggleStar(g)} title={g.studioFavorite ? "מועדפת (לחיצה מורידה)" : "סימון כמועדפת"} aria-pressed={g.studioFavorite === true} data-testid="star">
                              <Star className={`w-4 h-4 ${g.studioFavorite ? "fill-yellow-400 text-yellow-400" : "text-gray-600 hover:text-gray-400"}`} />
                            </button>
                          )}
                          {g.studioFavorite && driveBy[g.id] && <DriveMove t={driveBy[g.id]} />}
                        </td>
                        <td className="p-3 whitespace-nowrap">
                          <div>{formatDate(g.date)}</div>
                          <div className="text-xs" data-testid="days-left">{g.deletedAt ? <TrashState g={g} /> : <DaysLeft g={g} />}</div>
                        </td>
                        <td className="p-2 font-medium">
                          <div className="flex items-center gap-3 min-w-[200px]">
                            <Thumb g={g} />
                            <div className="min-w-0">
                              <Link to={galleryPath(g)} className="hover:text-brand-400">
                                {g.coupleName}
                              </Link>
                              {g.studioName && <div className="text-xs text-gray-500">{g.studioName}</div>}
                              <PublishTag limit={infoByEvent[g.eventId]?.publishLimit} />
                              {alert && <div className="text-xs font-normal text-rose-400" data-testid="row-alert">{alert}</div>}
                            </div>
                          </div>
                        </td>
                        <td className="p-3 text-gray-400">{g.venue || ""}</td>
                        <td className="p-3 text-gray-300 whitespace-nowrap" data-testid="photographer">
                          <ShooterDots up={uploadsFor(g)} fallback={photographerOf(g)} />
                        </td>
                        <td className="p-3">{contentCount(g).toLocaleString("he-IL")}</td>
                        {kind === "photos" && (
                          <td className="p-3">
                            {g.choiceDoneAt ? (
                              <button
                                type="button"
                                onClick={() => setChoiceOf(g)}
                                className="rounded-full border border-green-500/50 bg-green-500/20 px-2.5 py-0.5 text-xs text-green-300 whitespace-nowrap hover:bg-green-500/30"
                                title="הזוג סיים לבחור. לחיצה: התמונות, הורדה, קישור ושליחה לקבוצת האלבומים"
                                data-testid="choice-pill"
                              >
                                ✓ סיימו · {(g.choiceDoneCount || 0).toLocaleString("he-IL")}
                              </button>
                            ) : (
                              !isEmpty(g) &&
                              !g.deletedAt && (
                                <button type="button" onClick={() => setChoiceOf(g)} className="text-xs text-gray-500 hover:text-gray-300 whitespace-nowrap" title="הזוג עוד לא לחץ 'סיימנו לבחור'. לחיצה מציגה מה סימנו עד עכשיו" data-testid="choice-pending">
                                  עוד בוחרים
                                </button>
                              )
                            )}
                          </td>
                        )}
                        {kind === "photos" && canEvents && (
                          <td className="p-3">
                            {order ? (
                              <button
                                type="button"
                                onClick={() => navigate(`/AlbumOrders/${order.id}`)}
                                className={`rounded-full border px-2.5 py-0.5 text-xs whitespace-nowrap hover:brightness-125 ${WORKFLOW_STATUS_COLORS[order.workflow_status] || "border-gray-600 text-gray-300"}`}
                                title="פתיחת ההזמנה בהזמנות אלבומים"
                                data-testid="album-pill"
                              >
                                {WORKFLOW_STATUS_LABELS[order.workflow_status] || order.workflow_status}
                              </button>
                            ) : (
                              !g.deletedAt && (
                                <button type="button" onClick={() => createOrder(g)} className="rounded-full border border-dashed border-gray-600 px-2.5 py-0.5 text-xs text-gray-400 whitespace-nowrap hover:text-white" data-testid="album-create">
                                  + יצירת הזמנה
                                </button>
                              )
                            )}
                          </td>
                        )}
                        <td className="p-3">
                          <span title={g.guestViews ? `הזוג: ${g.views} · אורחים: ${g.guestViews}` : undefined}>
                            {g.views}
                            {g.guestViews ? <span className="text-gray-500"> (+{g.guestViews} אורחים)</span> : null}
                          </span>{" "}
                          / {g.downloads}
                        </td>
                        <td className="p-3">
                          {g.deletedAt ? (
                            <div className="flex gap-1 justify-end">
                              <Button size="sm" variant="outline" className="border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700" onClick={() => restore(g)} data-testid="restore">
                                <RotateCcw className="w-3.5 h-3.5 ml-1" />
                                שחזור
                              </Button>
                              <IconButton onClick={() => removeForever(g)} title="מחיקה לצמיתות" icon={Trash2} danger />
                            </div>
                          ) : (
                          <div className="flex gap-1 justify-end whitespace-nowrap">
                            {isEmpty(g) ? (
                              <Button asChild size="sm" className="bg-brand-400 hover:bg-brand-500 text-brand-fg">
                                <Link to={galleryPath(g)}>{kindOf(g) === "photos" ? "הוספת תמונות" : "הוספת סרטים"}</Link>
                              </Button>
                            ) : (
                              <>
                                {canEvents && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={sending.has(g.id)}
                                    onClick={() => sendToCouple(g)}
                                    className={sent ? "border-green-500/50 bg-green-500/20 text-green-300 hover:bg-green-500/30" : "border-purple-500/40 bg-purple-600/20 text-purple-300 hover:bg-purple-600/30"}
                                    title={sent ? "הזוג כבר קיבל את הקישור. לחיצה שולחת שוב (אחרי אישור)" : g.eventId ? "הקישור לזוג בוואטסאפ" : g.couplePhone ? `הקישור לזוג בוואטסאפ, ל-${g.couplePhone}` : "הקישור לזוג בוואטסאפ (קודם בוחרים אירוע או כותבים טלפון)"}
                                    data-testid="row-send-to-couple"
                                  >
                                    <Send className="w-3.5 h-3.5 ml-1" />
                                    {sending.has(g.id) ? "שולח…" : sent ? "✓ נשלח" : "שלח לזוג"}
                                  </Button>
                                )}
                                <Button size="sm" className="bg-brand-400 hover:bg-brand-500 text-brand-fg" onClick={() => copyText(link).then((ok) => ok && toast.success("הקישור הועתק"))}>
                                  <Copy className="w-3.5 h-3.5 ml-1" />
                                  קישור לזוג
                                </Button>
                              </>
                            )}
                            <IconButton onClick={() => openAsCouple(g)} title="פתיחה כמו הזוג" icon={ExternalLink} />
                            {kindOf(g) === "photos" && !isEmpty(g) && (
                              <Button type="button" size="icon" variant="ghost" onClick={() => openFaces(g)} title={faceOn.has(g.id) ? "זיהוי פנים פעיל — פתיחת הסריקה" : "זיהוי פנים כבוי — לחיצה מפעילה ופותחת סריקה"} className={faceOn.has(g.id) ? "text-green-400 hover:text-green-300" : "text-gray-500 hover:text-white"} data-testid="face-icon" data-on={faceOn.has(g.id) ? "1" : "0"}>
                                <ScanFace className="w-4 h-4" />
                              </Button>
                            )}
                            <IconButton onClick={() => setExtending([g])} title="הארכה" icon={Timer} />
                            <IconLink to={galleryPath(g)} title="עריכה" icon={Pencil} />
                            <IconButton onClick={() => remove(g)} title="העברה לסל המחזור" icon={Trash2} danger />
                          </div>
                          )}
                        </td>
                      </tr>
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {pickedList.length > 0 && (
        <>
          <div style={{ height: 80 }} aria-hidden="true" />
          <div ref={bulkBarRef} className="fixed bottom-0 inset-x-0 z-40 border-t border-gray-700 bg-gray-950/95 backdrop-blur p-3" data-testid="bulk-bar" dir="rtl">
            <div className="mx-auto max-w-[1800px] flex flex-wrap items-center gap-2">
              <b className="text-white ml-2">נבחרו {pickedList.length}</b>
              {inTrash ? (
                <>
                  <Button size="sm" className="bg-brand-400 hover:bg-brand-500 text-brand-fg" onClick={() => batch("restore", pickedList)} data-testid="bulk-restore">
                    שחזור
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="border-red-500/40 bg-gray-800 text-red-300 hover:bg-gray-700"
                    onClick={async () =>
                      (await confirmDialog({ title: `למחוק לצמיתות ${pickedList.length} גלריות?`, message: `אי אפשר לבטל. ${drive?.connected ? "התיקיות שלהן בגוגל דרייב יעברו לפח של הדרייב (אפשר לשחזר משם 30 יום)." : "הקבצים בענן לא נמחקים."}`, confirmText: "מחק", danger: true })) && batch("purge", pickedList)
                    }
                    data-testid="bulk-purge"
                  >
                    מחיקה לצמיתות
                  </Button>
                </>
              ) : (
                <>
                  <Button size="sm" className="bg-brand-400 hover:bg-brand-500 text-brand-fg" onClick={() => setExtending(pickedList)} data-testid="bulk-extend">
                    הארכה
                  </Button>
                  <Button size="sm" variant="outline" className="border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700" onClick={copyLinks} data-testid="bulk-copy">
                    העתקת הקישורים
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700"
                    onClick={async () => (await confirmDialog(`לסגור עכשיו ${pickedList.length} גלריות? הזוגות לא יוכלו לצפות עד שתאריכו.`)) && batch("close", pickedList)}
                    data-testid="bulk-close"
                  >
                    סגירה עכשיו
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="border-red-500/40 bg-gray-800 text-red-300 hover:bg-gray-700"
                    onClick={async () => (await confirmDialog(`להעביר ${pickedList.length} גלריות לסל המחזור? הקישורים יפסיקו לעבוד מיד. אפשר לשחזר עד 30 יום.`)) && batch("trash", pickedList)}
                    data-testid="bulk-trash"
                  >
                    העברה לסל
                  </Button>
                </>
              )}
              <Button size="sm" variant="ghost" className="text-gray-400 mr-auto" onClick={() => setPicked(new Set())}>
                ביטול הבחירה
              </Button>
            </div>
          </div>
        </>
      )}

      {phoneSend && <PhoneSendDialog gallery={{ ...phoneSend, kind }} link={coupleLink(slug, phoneSend.id)} onClose={() => setPhoneSend(null)} onSent={phoneSent} />}
      {linking && <EventLinkDialog g={linking.g} then={linking.then} onClose={() => setLinking(null)} onLinked={linked} onPhone={phoneSaved} />}
      {choiceOf && (
        <ChoiceDialog
          galleryId={choiceOf.id}
          coupleName={choiceOf.coupleName}
          onClose={() => setChoiceOf(null)}
          onChanged={(fields) => setList((l) => l?.map((x) => (x.id === choiceOf.id ? { ...x, ...fields } : x)) ?? l)}
        />
      )}
      {extending && (
        <ExtendDialog
          galleries={extending}
          onClose={() => setExtending(null)}
          onExtend={async (days) => {
            // With the closing time this screen showed: the Worker extends only while it still holds, so a
            // second click (or another tab) never extends twice (P70).
            if (extending.length === 1) {
              try {
                const r = await filmsApi("POST", `/api/admin/galleries/${extending[0].id}/extend`, { days, expiresAt: extending[0].expiresAt });
                toast.success("הגלריה הוארכה");
                if (r?.faceSearchOff) setFaceOff([{ id: extending[0].id, coupleName: extending[0].coupleName }]);
              } catch (e) {
                toast.error(e.message);
              }
              load();
            } else await batch("extend", extending, { days, seen: Object.fromEntries(extending.map((g) => [g.id, g.expiresAt])) });
            setExtending(null);
          }}
        />
      )}

      {editTexts && (
        <MessageTextsDialog
          title={'המלל שנשלח לזוג עם הגלריה ("שלח לזוג")'}
          texts={GALLERY_TEXTS}
          vars={GALLERY_TEXT_VARS}
          sample={GALLERY_SAMPLE}
          note="שורה שהמשתנה שלה ריק לא תופיע — למשל בלי אולם, או בגלריה בלי תאריך סגירה."
          onClose={() => setEditTexts(false)}
        />
      )}
      {importing && (
        <BulkImport
          kind={kind}
          onClose={() => setImporting(false)}
          onDone={() => {
            setImporting(false);
            pickFilter("nofilms");
            load();
          }}
        />
      )}
    </div>
  );
}

function TrashState({ g }) {
  const left = Math.max(0, 30 - Math.floor((Date.now() - Date.parse(g.deletedAt)) / 86_400_000));
  return <span className="inline-block rounded-full px-2 py-0.5 text-xs border border-red-500/30 bg-red-500/10 text-red-300">בסל · נמחקת בעוד {left} ימים</span>;
}

/** How many days to add (instead of the browser's prompt). */
function ExtendDialog({ galleries, onClose, onExtend }) {
  const [days, setDays] = useState("30");
  const [busy, setBusy] = useState(false);
  const n = Math.floor(Number(days));
  const valid = Number.isFinite(n) && n >= 1 && n <= 3650;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="bg-gray-900 border-gray-800 text-white max-w-md" dir="rtl" data-testid="extend-dialog">
        <DialogHeader>
          <DialogTitle>{galleries.length === 1 ? `הארכת הגלריה של ${galleries[0].coupleName}` : `הארכת ${galleries.length} גלריות`}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-gray-400">הימים נוספים מהיום, או מסוף התקופה אם הגלריה עוד פתוחה. גלריה שנסגרה נפתחת שוב.</p>
        <div className="flex flex-wrap gap-2">
          {[7, 14, 30, 90].map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setDays(String(d))}
              className={`rounded-full border px-3 py-1 text-sm ${String(d) === days ? "border-brand-400 bg-brand-400/15 text-brand-300" : "border-gray-700 text-gray-300"}`}
            >
              {d} ימים
            </button>
          ))}
        </div>
        <Input type="number" min={1} max={3650} value={days} onChange={(e) => setDays(e.target.value)} className="bg-gray-800 border-gray-700 text-white w-32" data-testid="extend-days" />
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={onClose} className="text-gray-300">
            ביטול
          </Button>
          <Button
            disabled={!valid || busy}
            onClick={async () => {
              setBusy(true);
              await onExtend(n);
              setBusy(false);
            }}
            className="bg-brand-400 hover:bg-brand-500 text-brand-fg font-semibold"
            data-testid="extend-go"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : `הארכה ב-${valid ? n : "…"} ימים`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Which event is this gallery?" — then the send or the album order goes on (Avira, 2026-11-02). */
function EventLinkDialog({ g, then, onClose, onLinked, onPhone }) {
  const [busy, setBusy] = useState(false);
  const [phone, setPhone] = useState("");
  const [problem, setProblem] = useState("");
  const savePhone = async (e) => {
    e.preventDefault();
    const wrong = phoneProblem(phone);
    setProblem(wrong);
    if (wrong) return;
    setBusy(true);
    try {
      onPhone(await filmsApi("PUT", `/api/admin/galleries/${g.id}`, { couplePhone: cleanPhone(phone) }));
    } catch (err) {
      toast.error(err.message);
      setBusy(false);
    }
  };
  const pick = async (id, _label, ev) => {
    if (!id) return;
    setBusy(true);
    try {
      const shooter = mainPhotographer(ev?.team);
      const saved = await filmsApi("PUT", `/api/admin/galleries/${g.id}`, { eventId: id, ...(shooter && !g.photographer ? { photographer: shooter } : {}) });
      onLinked(saved, ev);
    } catch (e) {
      toast.error(e.message);
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="bg-gray-900 border-gray-800 text-white max-w-md" dir="rtl" data-testid="link-event-dialog">
        <DialogHeader>
          <DialogTitle>לאיזה אירוע הגלריה של {g.coupleName} שייכת?</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-gray-400">
          {then === "send" ? "דרך האירוע נשלח לזוג (השם והטלפון שלו), וסטטוס עבודה מתעדכן לבד." : "הזמנת האלבום נפתחת על האירוע."} הגלריה תישאר מקושרת אליו.
        </p>
        {busy ? <Loader2 className="w-5 h-5 animate-spin text-brand-400" /> : <EventPicker eventId="" label="" onPick={pick} />}
        {!busy && then === "send" && (
          <form onSubmit={savePhone} className="border-t border-gray-800 pt-4 space-y-2" data-testid="send-by-phone">
            <label htmlFor="couple-phone" className="block text-sm font-medium text-white">
              האירוע לא רשום במערכת? אפשר לשלוח ישר לטלפון
            </label>
            <div className="flex gap-2">
              <Input id="couple-phone" type="tel" dir="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="050-1234567" className="bg-gray-800 border-gray-700 text-white" data-testid="couple-phone" />
              <Button type="submit" className="bg-brand-400 hover:bg-brand-500 text-brand-fg font-semibold shrink-0" data-testid="send-by-phone-go">
                המשך להודעה
              </Button>
            </div>
            {problem ? <p className="text-xs text-red-400">{problem}</p> : <p className="text-xs text-gray-400">עוד לא נשלח כלום: קודם תראו את ההודעה ותוכלו לערוך. המספר נשמר רק בגלריה הזו.</p>}
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function IconButton({ onClick, title, icon: Icon, danger }) {
  return (
    <Button type="button" size="icon" variant="ghost" onClick={onClick} title={title} className={danger ? "text-red-400 hover:text-red-300" : "text-gray-400 hover:text-white"}>
      <Icon className="w-4 h-4" />
    </Button>
  );
}

function IconLink({ href, to, title, icon: Icon }) {
  return (
    <Button asChild size="icon" variant="ghost" title={title} className="text-gray-400 hover:text-white">
      {to ? (
        <Link to={to}>
          <Icon className="w-4 h-4" />
        </Link>
      ) : (
        <a href={href} target="_blank" rel="noopener noreferrer">
          <Icon className="w-4 h-4" />
        </a>
      )}
    </Button>
  );
}

const EXAMPLE = `הדר ואלירז 6/8/26 הופה
מאיה וקובי 30/6/26 חוות אלבני
נועה ואיתי 28/6/26 גן הפקאן`;

/** Paste a list of events, one per line, and get a gallery for each. */
function BulkImport({ kind, onClose, onDone }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // "X וY" → "X & Y" is a suggestion (P72, D15): shown in the table, and the studio may keep the names as typed.
  const [amp, setAmp] = useState(true);
  const parsed = useMemo(() => parseEventList(text), [text]);
  const suggests = parsed.some((r) => withAmpersand(r.coupleName) !== r.coupleName);
  const rows = useMemo(() => (amp ? parsed.map((r) => ({ ...r, coupleName: withAmpersand(r.coupleName) })) : parsed), [parsed, amp]);
  const bad = rows.filter((r) => !r.coupleName).length;

  const create = async () => {
    setError("");
    setBusy(true);
    try {
      const created = await filmsApi("POST", "/api/admin/galleries/bulk", { items: rows, kind });
      toast.success(`נוצרו ${created.length} גלריות`);
      onDone(created);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="bg-gray-900 border-gray-800 text-white max-w-2xl" dir="rtl">
        <DialogHeader>
          <DialogTitle>{kind === "photos" ? "ייבוא רשימת אירועים (גלריות תמונות)" : "ייבוא רשימת אירועים (גלריות סרטים)"}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-gray-400">
          שורה לכל אירוע: <b>שמות הזוג, תאריך, אולם</b>. התאריך יכול להיות עם / או עם נקודות. האולם לא חובה. לכל שורה תיווצר
          גלריה, ואחר כך מוסיפים לכל אחת את {kind === "photos" ? "התמונות" : "הסרטים"}.
        </p>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={EXAMPLE} autoFocus className="bg-gray-800 border-gray-700 text-white min-h-[140px]" />
        {rows.length > 0 && (
          <div className="rounded-lg border border-gray-800 overflow-x-auto max-h-64">
            <table className="w-full text-sm">
              <thead className="text-gray-400">
                <tr>
                  <th className="p-2 text-right font-medium">זוג</th>
                  <th className="p-2 text-right font-medium">תאריך</th>
                  <th className="p-2 text-right font-medium">אולם</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800">
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className={`p-2 ${r.coupleName ? "" : "text-red-400"}`}>{r.coupleName || "חסרים שמות"}</td>
                    <td className={`p-2 ${r.date ? "" : "text-gray-500"}`}>{r.date ? formatDate(r.date) : "בלי תאריך"}</td>
                    <td className={`p-2 ${r.venue ? "" : "text-gray-500"}`}>{r.venue || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {suggests && (
          <label className="flex items-center gap-2 text-sm text-gray-300">
            <input type="checkbox" className="w-4 h-4" checked={amp} onChange={(e) => setAmp(e.target.checked)} data-testid="bulk-amp" />
            להציג את שמות הזוג עם & (למשל "נועה & איתי" במקום "נועה ואיתי")
          </label>
        )}
        {error && <p className="text-red-400 text-sm">{error}</p>}
        {bad > 0 && <p className="text-amber-400 text-sm">יש {bad} שורות בלי שמות זוג. תקנו או מחקו אותן כדי להמשיך.</p>}
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={onClose} className="text-gray-300">
            ביטול
          </Button>
          <Button disabled={busy || rows.length === 0 || bad > 0} onClick={create} className="bg-brand-400 hover:bg-brand-500 text-brand-fg font-semibold">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : `יצירת ${rows.length} גלריות`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
