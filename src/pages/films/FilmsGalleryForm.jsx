import { useEffect, useRef, useState } from "react";
import { PublishTag } from "@/components/events/PublishLimit";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowRight, Copy, ExternalLink, Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { sortByTag } from "@films-shared/dropbox";
import { detectLink, PROVIDER_NAMES } from "@films-shared/providers";
import { parseEventLine } from "@films-shared/event";
import { withAmpersand } from "@films-shared/names";
import { galleryHome, galleryKindOfPath, galleryPath } from "@/lib/galleryRoutes";
import { useAuth } from "@/lib/SupabaseAuthContext";
import { supabase } from "@/api/supabaseClient";
import { coupleLink, copyText, coverUrl, filmsApi, filmsConfigured, studioPreviewLink } from "@/lib/filmsApi";
import { compressImageForThumb } from "@/lib/imageCompress";
import FilmsEditor from "@/components/films/FilmsEditor";
import PhotosEditor from "@/components/films/PhotosEditor";
import DesignEditor from "@/components/films/DesignEditor";
import FilmsNotConfigured from "@/components/films/FilmsNotConfigured";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDateShort, formatDateTime, israelToday } from "@/lib/dates";
import { confirmDialog } from "@/lib/confirmDialog";
import { cleanPhone, phoneProblem } from "@/lib/couplePhone";
import { mainPhotographer, sendGalleryToCouple } from "@/lib/gallerySend";
import PhoneSendDialog from "@/components/films/PhoneSendDialog";
import EventPicker, { EVENT_FIELDS, eventPickLabel } from "@/components/films/EventPicker";
import DriveUploadPanel from "@/components/films/DriveUploadPanel";
import { startUpload } from "@/lib/driveUpload";
import ChoiceDialog from "@/components/films/ChoiceDialog";

// Create / edit one couple's gallery (/films/new, /films/:id): films or photos. Ported from
// the films app's admin: folder loading fills names/date/venue from the folder name,
// film titles lose the couple's name prefix, covers are shrunk in the browser. A photo
// gallery's photos are organized in PhotosEditor, below the form.

const todayIso = () => israelToday(); // fix plan P28: Israel's today, not UTC's

// Israel time, e.g. "26/9/2026 21:40" (one format since fix plan P28).
const formatWhen = (iso) => formatDateTime(iso);

function Section({ title, children }) {
  return (
    <section className="rounded-xl border border-gray-800 bg-gray-900 p-5 space-y-4">
      <h2 className="text-lg font-semibold text-white">{title}</h2>
      {children}
    </section>
  );
}

function Field({ label, hint, children }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-gray-300">{label}</Label>
      {children}
      {hint && <p className="text-xs text-gray-500">{hint}</p>}
    </div>
  );
}

const inputCls = "bg-gray-800 border-gray-700 text-white";

// The date and venue can stay off the couple's and guests' pages (Avira, 0097); the studio still sees them.
function ShowOnPage({ checked, onChange, testId }) {
  return (
    <label className="flex items-center gap-2 text-xs text-gray-400 cursor-pointer">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
      להציג בקישור לזוג
    </label>
  );
}

export default function FilmsGalleryForm() {
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();
  const location = useLocation();
  const { tenant, hasModule, user } = useAuth();
  // Gallery passwords and download codes: the owner and admins only (D12); others see whether they exist.
  const seesSecrets = user?.role === "owner" || user?.role === "admin";
  const slug = tenant?.slug;
  const canFilms = hasModule("films");
  const canPhotos = hasModule("photos");
  // Galleries are linked to the studio's events only where there are events and album orders (the crm module).
  const canEvents = hasModule("crm");
  // The kind comes from the menu the page was opened from: /photos/... or /films/... (an old /films/new?kind=photos too).
  const [kind, setKind] = useState(() => {
    const asked = new URLSearchParams(location.search).get("kind");
    const fromPath = asked === "photos" ? "photos" : galleryKindOfPath(location.pathname);
    if (fromPath === "photos") return canPhotos || !canFilms ? "photos" : "films";
    return canFilms || !canPhotos ? "films" : "photos";
  });
  // A new gallery is shown under its own menu (an old /films/new?kind=photos, or a studio with only the other module).
  useEffect(() => {
    if (isNew && galleryKindOfPath(location.pathname) !== kind) navigate(`${galleryHome(kind)}/new`, { replace: true });
  }, [isNew, kind, location.pathname, navigate]);
  const [photoFolder, setPhotoFolder] = useState("");
  // A new photo gallery's photos: uploaded to Google Drive from here (0109), or a link as before.
  const [photoSource, setPhotoSource] = useState("drive");
  const [drivePick, setDrivePick] = useState(null); // { plan, roles, people, later } — starts once the gallery is made
  const [music, setMusic] = useState("");
  const [password, setPassword] = useState("");
  const [downloadPin, setDownloadPin] = useState("");
  // The couple's "הורדה מגוגל דרייב" button (Avira, 0124): on unless turned off for this gallery.
  const [driveButton, setDriveButton] = useState(true);
  // The album the couple builds chapter by chapter (0126): this gallery's switch, and the studio's for every gallery.
  const [albumGuide, setAlbumGuide] = useState(false);
  const [guideForAll, setGuideForAll] = useState(false);
  const [songs, setSongs] = useState({ list: [], defaultId: "" });
  const [others, setOthers] = useState([]);

  const [coupleName, setCoupleName] = useState("");
  // "X וY" → "X & Y": offered under the field; the studio takes it or keeps the name as typed (P72, D15).
  const [ampDeclined, setAmpDeclined] = useState("");
  const [studioName, setStudioName] = useState("");
  const [venue, setVenue] = useState("");
  // Kept off the couple's page (Avira, 0097); the studio's screens still show them.
  const [hideDate, setHideDate] = useState(false);
  // The wedding's main photographer (Avira, 0100): from the event's "צלם 1", editable.
  const [photographer, setPhotographer] = useState("");
  const [hideVenue, setHideVenue] = useState(false);
  const [dateTouched, setDateTouched] = useState(false);
  const [date, setDate] = useState(todayIso());
  const [days, setDays] = useState(30);
  // The days go to the Worker only when edited (or for a new gallery): a form sent back never reopens a gallery
  // that was closed or extended meanwhile (P71).
  const [daysTouched, setDaysTouched] = useState(false);
  // A new gallery's days came from the studio's settings (2026-11-07): until they did, the field's 30 is not sent and the
  // Worker gives the studio's own (60) — a gallery made in the first second got 30.
  const [daysFromSettings, setDaysFromSettings] = useState(false);
  // The gallery's event (P57); sent only when the studio changed it.
  const [eventId, setEventId] = useState("");
  const [publishLimit, setPublishLimit] = useState(null); // the linked event's (0134)
  const [eventLabel, setEventLabel] = useState("");
  const [eventTouched, setEventTouched] = useState(false);
  // Whether the linked event's couple already got their final link (work status "→ זוג").
  const [eventSent, setEventSent] = useState(false);
  // A gallery with no event in the system (0132): the couple's phone on the gallery itself.
  const [couplePhone, setCouplePhone] = useState("");
  const [phoneSend, setPhoneSend] = useState(false);
  // The couple's choice for the album (Avira, 0099).
  const [choiceOpen, setChoiceOpen] = useState(false);
  const [folderUrl, setFolderUrl] = useState("");
  const [films, setFilms] = useState([]);
  const [cover, setCover] = useState("");
  const [coverFile, setCoverFile] = useState(null);
  const [coverPreview, setCoverPreview] = useState("");
  const [singleUrl, setSingleUrl] = useState("");
  const [gallery, setGallery] = useState(null);
  const [busy, setBusy] = useState("");
  // "שלח לזוג" has its own mark (2026-11-07): a save ending meanwhile freed the button and a second click sent again.
  const [sendingNow, setSendingNow] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(isNew);
  const fileInput = useRef(null);
  // A new gallery made by an earlier click whose cover then failed: "save" again updates it (P71), never a second one.
  const created = useRef(null);
  const folderLink = folderUrl.trim() ? detectLink(folderUrl) : null;
  const singleLink = singleUrl.trim() ? detectLink(singleUrl) : null;
  const defaultStudio = tenant?.display_name_to_clients || tenant?.name || "";
  const ampCandidate = withAmpersand(coupleName);
  const ampSuggestion = ampCandidate !== coupleName.replace(/\s+/g, " ").trim() && coupleName !== ampDeclined ? ampCandidate : "";

  useEffect(() => {
    if (!filmsConfigured()) return;
    filmsApi("GET", "/api/admin/settings")
      .then((s) => {
        if (isNew) {
          setDays(s.defaultDays);
          setDaysFromSettings(true);
        }
        setSongs({ list: s.music || [], defaultId: s.musicDefault || "" });
        setGuideForAll(s.albumGuide?.all === true);
      })
      .catch(() => {});
    if (isNew) return;
    filmsApi("GET", `/api/admin/galleries/${id}`)
      .then((g) => {
        setGallery(g);
        setCoupleName(g.coupleName);
        setStudioName(g.studioName || "");
        setVenue(g.venue || "");
        setHideDate(g.hideDate === true);
        setPhotographer(g.photographer || "");
        setHideVenue(g.hideVenue === true);
        setDateTouched(true);
        setDate(g.date || todayIso());
        setDays(g.days);
        setFolderUrl(g.folderUrl || "");
        setFilms(g.films);
        setCover(g.hasCover ? coverUrl(g.id, Date.now(), g.previewToken) : "");
        setKind(g.kind === "photos" ? "photos" : "films");
        setMusic(g.music || "");
        setDriveButton(g.driveButtonOff !== true);
        setAlbumGuide(g.albumGuide === true);
        setCouplePhone(g.couplePhone || "");
        setEventId(g.eventId || "");
        if (g.eventId) {
          supabase
            .from("events")
            .select("id, couple_names, date, final_done_manual, publish_limit")
            .eq("id", g.eventId)
            .maybeSingle()
            .then(({ data }) => {
              if (!data) return;
              setEventLabel(`${data.couple_names || ""}${data.date ? ` · ${formatDateShort(data.date)}` : ""}`);
              setEventSent(data.final_done_manual === true);
              setPublishLimit(data.publish_limit || null);
            });
        }
        setPassword(g.password || "");
        setDownloadPin(g.downloadPin || "");
        setLoaded(true);
      })
      .catch((e) => setError(e.message));
    // The couple's gallery of the other kind can be linked (films ↔ photos): a few fields of every gallery (P70).
    filmsApi("GET", "/api/admin/galleries/options")
      .then(setOthers)
      .catch(() => {});
  }, [id, isNew]);

  // An old /films/<id> link to a photo gallery (or the other way round): show it under its own menu.
  useEffect(() => {
    if (gallery?.id && galleryKindOfPath(location.pathname) !== (gallery.kind === "photos" ? "photos" : "films")) {
      navigate(galleryPath(gallery), { replace: true });
    }
  }, [gallery, location.pathname, navigate]);

  // "יצירת גלריה" from the galleries page's "אירועים שעברו ועדיין אין להם גלריה" (2026-11-07): /photos/new?event=<id>
  // opens with that event picked — the names, date, venue and photographer filled (pickEvent, below: never read on the
  // "not configured" page, which returns before it is defined).
  const askedEvent = isNew && canEvents && filmsConfigured() ? new URLSearchParams(location.search).get("event") || "" : "";
  useEffect(() => {
    if (!askedEvent) return;
    let live = true;
    supabase
      .from("events")
      .select(EVENT_FIELDS)
      .eq("id", askedEvent)
      .maybeSingle()
      .then(({ data }) => {
        if (live && data) pickEvent(data.id, eventPickLabel(data), data);
      });
    return () => {
      live = false;
    };
  }, [askedEvent]);

  if (!filmsConfigured()) return <FilmsNotConfigured />;

  const loadFolder = async () => {
    setError("");
    setBusy("folder");
    try {
      const r = await filmsApi("POST", "/api/admin/resolve-folder", { url: folderUrl });
      // "רוני ורז - 11.8.26 - אלה" → couple, date, venue. Only empty fields are filled.
      const parsed = parseEventLine(r.folderName);
      // As the folder spells it; the form offers "X & Y" below the field (P72: a suggestion, not automatic).
      const guessedName = parsed.coupleName;
      const name = coupleName || guessedName;
      if (!coupleName && guessedName) setCoupleName(guessedName);
      if (!dateTouched && parsed.date) setDate(parsed.date);
      if (!venue && parsed.venue) setVenue(parsed.venue);
      // "רוני ורז - הייליטס" → "הייליטס": the couple's name is already on the screen.
      const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const variants = [...new Set([name, parsed.coupleName, withAmpersand(name)].filter(Boolean))].map(esc);
      const prefix = new RegExp(`^(?:${variants.join("|") || "(?!)"})\\s*[-–:]\\s*`);
      setFilms(sortByTag(r.films.map((f) => ({ ...f, title: name ? f.title.replace(prefix, "") || f.title : f.title }))));
      toast.success(`נמצאו ${r.films.length} סרטים בתיקייה "${r.folderName}"`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  };

  const addSingle = async () => {
    setError("");
    setBusy("single");
    try {
      const f = await filmsApi("POST", "/api/admin/check-link", { url: singleUrl });
      setFilms((list) => [...list, f]);
      setSingleUrl("");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  };

  // A new guests' link (P73): the old one stops working at once; the couple's link stays.
  const rotateGuest = async () => {
    if (!(await confirmDialog("להחליף את הקישור לאורחים?\n\nהקישור הנוכחי יפסיק לעבוד מיד, גם אצל מי שכבר קיבל אותו. הקישור של הזוג לא משתנה. את הקישור החדש צריך לשלוח שוב למי שצריך."))) return;
    setError("");
    setBusy("guest");
    try {
      const r = await filmsApi("POST", `/api/admin/galleries/${gallery.id}/rotate-guest`);
      setGallery((prev) => ({ ...prev, guestId: r.guestId }));
      toast.success("נוצר קישור חדש לאורחים");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  };

  const pickCover = async (file) => {
    if (!file) return;
    try {
      const blob = await compressImageForThumb(file, { maxDimension: 2000, quality: 0.86 });
      setCoverFile(blob);
      setCoverPreview(URL.createObjectURL(blob));
    } catch (e) {
      setError(e.message);
    }
  };

  const save = async (e) => {
    e.preventDefault();
    setError("");
    const phoneWrong = canEvents && !eventId && cleanPhone(couplePhone) && cleanPhone(couplePhone) !== (gallery?.couplePhone || "") ? phoneProblem(couplePhone) : "";
    if (phoneWrong) return setError(phoneWrong);
    setBusy("save");
    try {
      const details = {
        coupleName,
        studioName,
        date,
        venue,
        hideDate,
        hideVenue,
        photographer,
        ...(daysTouched || (isNew && daysFromSettings) ? { days } : {}),
        ...(seesSecrets ? { password, downloadPin } : {}),
        ...(canEvents && eventTouched ? { eventId } : {}),
        ...(canEvents && !eventId && cleanPhone(couplePhone) !== (gallery?.couplePhone || "") ? { couplePhone: cleanPhone(couplePhone) } : {}),
      };
      // A photo gallery's folder and photos are saved by the photo tools, not here.
      const body = kind === "photos" ? { ...details, music, driveButtonOff: !driveButton, albumGuide } : { ...details, folderUrl, films };
      const madeBefore = created.current;
      const existing = id || madeBefore;
      const g = existing ? await filmsApi("PUT", `/api/admin/galleries/${existing}`, body) : await filmsApi("POST", "/api/admin/galleries", { ...body, kind });
      if (isNew) created.current = g.id;
      // The Drive upload starts in the background as soon as the gallery exists (src/lib/driveUpload.js).
      if (isNew && !madeBefore && kind === "photos" && photoSource === "drive" && drivePick?.plan) {
        try {
          startUpload({ galleryId: g.id, galleryKind: "photos", coupleName: g.coupleName || coupleName, date, eventId: (canEvents && eventId) || null, roles: drivePick.roles, people: drivePick.people || [], later: drivePick.later || [], plan: drivePick.plan });
        } catch (upErr) {
          toast.error(upErr.message);
        }
      }
      if (isNew && !madeBefore && kind === "photos" && photoSource === "link" && photoFolder.trim()) {
        try {
          const d = await filmsApi("POST", `/api/admin/galleries/${g.id}/photos/load`, { url: photoFolder });
          toast.success(`נטענו ${d.items.length.toLocaleString("he-IL")} תמונות`);
        } catch (loadErr) {
          toast.error(loadErr.message);
        }
      }
      if (coverFile) {
        try {
          await filmsApi("POST", `/api/admin/galleries/${g.id}/cover`, undefined, { blob: coverFile, type: "image/jpeg" });
        } catch {
          // The gallery is saved; the cover is kept in the form, so "save" again sends it (and updates this gallery).
          setError(isNew ? "הגלריה נוצרה אבל השער נכשל — לחצו שמירה שוב" : "הפרטים נשמרו אבל השער נכשל — לחצו שמירה שוב");
          if (!isNew) setGallery((prev) => ({ ...g, terms: prev?.terms, previewToken: prev?.previewToken }));
          return;
        }
        setCoverFile(null);
      }
      toast.success(isNew ? "הגלריה נוצרה" : "נשמר");
      if (isNew) navigate(galleryPath({ ...g, kind }), { replace: true });
      else {
        setGallery((prev) => ({ ...g, terms: prev?.terms, previewToken: prev?.previewToken }));
        if (coverFile) setCover(coverUrl(g.id, Date.now(), gallery?.previewToken));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  };

  if (!loaded) {
    return (
      <div className="min-h-screen bg-gray-950 flex items-center justify-center">
        {error ? <p className="text-red-400">{error}</p> : <Loader2 className="w-6 h-6 text-brand-400 animate-spin" />}
      </div>
    );
  }

  // A sample wedding of a photographer's page (0123): only its photos — it has no couple, no link and nothing to send. Its
  // names, venue and date are edited on the page itself ("דפי צלמים").
  if (gallery?.sample) {
    return (
      <div className="min-h-screen bg-gray-950 p-4 md:p-8" dir="rtl" data-testid="sample-gallery">
        <Link to="/photos/photographers" className="inline-flex items-center gap-1.5 text-sm text-gray-400 hover:text-white">
          <ArrowRight className="w-4 h-4" />
          חזרה לדפי צלמים
        </Link>
        <h1 className="mt-3 text-2xl font-bold text-white">{gallery.coupleName}</h1>
        <p className="mb-5 mt-1 text-sm text-gray-400">חתונה לדוגמה בדף של {gallery.photographer}. תמונה שמסתירים כאן יורדת גם מהדף.</p>
        <PhotosEditor galleryId={gallery.id} initialFolder={gallery.folderUrl || ""} coupleName={gallery.coupleName} date={gallery.date} sample={gallery.photographer || "צלם"} />
      </div>
    );
  }

  const link = gallery ? coupleLink(slug, gallery.id) : "";
  // "Open as the couple" skips the password and the download code (a 12-hour studio pass).
  const previewLink = gallery ? studioPreviewLink(slug, gallery.id, gallery.previewToken) : "";
  const guestLink = gallery?.guestId ? coupleLink(slug, gallery.guestId) : "";
  // "שליחה לזוג" (Avira, 2026-10-31): through the event saved with the gallery.
  const sendToCouple = async () => {
    if (eventTouched && eventId !== (gallery?.eventId || "")) {
      toast.error("קודם לשמור את הגלריה עם האירוע שנבחר");
      return;
    }
    if (!gallery?.eventId && cleanPhone(couplePhone) !== (gallery?.couplePhone || "")) {
      toast.error("קודם לשמור את הגלריה עם מספר הטלפון");
      return;
    }
    // No event: the message is read and approved first (PhoneSendDialog).
    if (!gallery?.eventId && gallery?.couplePhone) {
      setPhoneSend(true);
      return;
    }
    if (sendingNow) return;
    setSendingNow(true);
    try {
      const sent = await sendGalleryToCouple(gallery?.eventId, link, { gallery: { ...gallery, kind } });
      if (sent) {
        setEventSent(true);
        if (sent.expiresAt !== gallery?.expiresAt) setGallery((prev) => (prev ? { ...prev, expiresAt: sent.expiresAt } : prev));
      }
    } finally {
      setSendingNow(false);
    }
  };
  const linkSent = gallery?.eventId ? eventSent : Boolean(gallery?.linkSentAt);
  const pickEvent = (idPicked, labelPicked, ev) => {
    setEventId(idPicked);
    setEventLabel(labelPicked);
    setEventTouched(true);
    setEventSent(false);
    if (!ev) return;
    // A new gallery takes the event's names, date and venue; an existing one only fills what is empty.
    if (ev.couple_names && (isNew || !coupleName.trim())) setCoupleName(withAmpersand(ev.couple_names));
    const d = String(ev.date || "").slice(0, 10);
    if (d && (isNew || !date)) {
      setDate(d);
      setDateTouched(true);
    }
    if (ev.venue && (isNew || !venue.trim())) setVenue(ev.venue);
    const shooter = mainPhotographer(ev.team);
    if (shooter && (isNew || !photographer.trim())) setPhotographer(shooter);
  };

  return (
    <div className="min-h-screen bg-gray-950 p-4 md:p-8" dir="rtl">
      {phoneSend && gallery && (
        <PhoneSendDialog
          gallery={{ ...gallery, kind }}
          link={link}
          onClose={() => setPhoneSend(false)}
          onSent={(sent) => {
            setPhoneSend(false);
            setGallery((prev) => (prev ? { ...prev, expiresAt: sent.expiresAt, linkSentAt: sent.linkSentAt } : prev));
          }}
        />
      )}
      {choiceOpen && gallery && (
        <ChoiceDialog
          galleryId={gallery.id}
          coupleName={coupleName}
          onClose={() => setChoiceOpen(false)}
          onChanged={(fields) => setGallery((prev) => ({ ...prev, ...fields }))}
        />
      )}
      {/* As wide as the screen, the sections two by two on a wide one (Avira, 2026-12-10, the owner's request). */}
      <form className="space-y-5" onSubmit={save}>
        <Link to={galleryHome(kind)} className="inline-flex items-center gap-1.5 text-sm text-gray-400 hover:text-white" data-testid="back-to-galleries">
          <ArrowRight className="w-4 h-4" />
          חזרה לגלריות
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-white">{isNew ? (kind === "photos" ? "גלריית תמונות חדשה" : "גלריית סרטים חדשה") : coupleName || "עריכת גלריה"}</h1>
            {gallery?.eventId && <PublishTag limit={publishLimit} />}
          </div>
          {gallery && (
            <div className="flex flex-wrap gap-2">
              {canEvents && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={sendingNow}
                  onClick={sendToCouple}
                  className={linkSent ? "border-green-500/50 bg-green-500/20 text-green-300 hover:bg-green-500/30" : "border-purple-500/40 bg-purple-600/20 text-purple-300 hover:bg-purple-600/30"}
                  title={gallery.eventId ? "הקישור לזוג בוואטסאפ, עם ההודעה של סטטוס עבודה" : gallery.couplePhone ? `הקישור לזוג בוואטסאפ, ל-${gallery.couplePhone}` : "קודם לבחור את האירוע של הזוג, או לכתוב את הטלפון שלהם"}
                  data-testid="send-to-couple"
                >
                  <Send className="w-4 h-4 ml-2" />
                  {sendingNow ? "שולח…" : linkSent ? "✓ נשלח לזוג" : "שלח לזוג"}
                </Button>
              )}
              {kind === "photos" && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setChoiceOpen(true)}
                  className={gallery.choiceDoneAt ? "border-green-500/50 bg-green-500/20 text-green-300 hover:bg-green-500/30" : "border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700"}
                  data-testid="open-choice"
                >
                  {gallery.choiceDoneAt ? `✓ הבחירה לאלבום (${(gallery.choiceDoneCount || 0).toLocaleString("he-IL")})` : "הבחירה לאלבום"}
                </Button>
              )}
              <Button type="button" className="bg-brand-400 hover:bg-brand-500 text-brand-fg" onClick={() => copyText(link).then((ok) => ok && toast.success("הקישור הועתק"))}>
                <Copy className="w-4 h-4 ml-2" />
                העתקת קישור לזוג
              </Button>
              <Button asChild variant="outline" className="border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700">
                <a href={previewLink} target="_blank" rel="noopener noreferrer" data-testid="open-as-couple">
                  <ExternalLink className="w-4 h-4 ml-2" />
                  פתיחה כמו הזוג
                </a>
              </Button>
            </div>
          )}
        </div>

        {gallery && (
          <div className="rounded-lg border border-gray-800 bg-gray-900 px-4 py-2 text-sm text-gray-300" dir="ltr">
            {link}
          </div>
        )}
        {gallery?.terms && (
          <p className="text-sm text-gray-400" data-testid="terms-accepted">
            {gallery.terms.count > 0
              ? `הזוג אישר את התנאים ב-${formatWhen(gallery.terms.first)}${gallery.terms.count > 1 ? ` (${gallery.terms.count} אישורים, האחרון ב-${formatWhen(gallery.terms.last)})` : ""}`
              : "הזוג עוד לא אישר את התנאים."}
            {/* Guests accept through their own link; records from before didn't say who accepted. */}
            {gallery.terms.guests > 0 && ` אורחים אישרו ${gallery.terms.guests} פעמים.`}
            {gallery.terms.unknown > 0 && ` ${gallery.terms.unknown} אישורים ישנים בלי פירוט מי אישר.`}
          </p>
        )}

        <div className="grid gap-5 2xl:grid-cols-2 items-start">
          <Section title="פרטי הזוג">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {canEvents && (
                <div className="md:col-span-2">
                  <Field
                    label="האירוע של הזוג"
                    hint='בחירת האירוע ממלאת את השמות, התאריך והאולם. דרכו "שליחה לזוג" שולח את הקישור בוואטסאפ, כמו בסטטוס עבודה, והשורה שם מתעדכנת. גם אלבום שהזוג מעצב מצטרף להזמנה של האירוע.'
                  >
                    <EventPicker eventId={eventId} label={eventLabel} onPick={pickEvent} />
                  </Field>
                </div>
              )}
              {canEvents && !eventId && (
                <div className="md:col-span-2">
                  <Field label="אין אירוע במערכת? הטלפון של הזוג" hint='לגלריה חד־פעמית: "שלח לזוג" יציג את ההודעה לעריכה ולאישור, וישלח אותה בוואטסאפ למספר הזה. המספר נשמר רק כאן, והזוג והאורחים לא רואים אותו.'>
                    <Input type="tel" dir="ltr" value={couplePhone} onChange={(e) => setCouplePhone(e.target.value)} placeholder="050-1234567" maxLength={30} className={inputCls} data-testid="gallery-couple-phone" />
                  </Field>
                </div>
              )}
              <Field label="שמות הזוג (כפי שיופיע על השער)">
                <Input value={coupleName} onChange={(e) => setCoupleName(e.target.value)} placeholder="נועה & תומר" required className={inputCls} />
                {ampSuggestion && (
                  <p className="text-xs text-gray-400" data-testid="amp-suggestion">
                    להציג כ־<b className="text-gray-200">{ampSuggestion}</b>?{" "}
                    <button type="button" className="text-brand-400 hover:underline" onClick={() => setCoupleName(ampSuggestion)} data-testid="amp-accept">
                      כן
                    </button>
                    {" · "}
                    <button type="button" className="text-gray-400 hover:underline" onClick={() => setAmpDeclined(coupleName)} data-testid="amp-decline">
                      להשאיר כך
                    </button>
                  </p>
                )}
              </Field>
              <Field label="צלם (צלם 1 מהאירוע, אפשר לשנות)" hint="מוצג ברשימת הגלריות, ואפשר לחפש לפיו.">
                <Input value={photographer} onChange={(e) => setPhotographer(e.target.value)} placeholder="יריב" maxLength={80} className={inputCls} data-testid="gallery-photographer" />
              </Field>
              <Field label="אולם / מקום (מוצג מתחת לתאריך)">
                <Input value={venue} onChange={(e) => setVenue(e.target.value)} placeholder="חוות אלבני" className={inputCls} />
                <ShowOnPage checked={!hideVenue} onChange={(on) => setHideVenue(!on)} testId="show-venue" />
              </Field>
              <Field label="תאריך החתונה">
                <Input
                  type="date"
                  value={date}
                  onChange={(e) => {
                    setDate(e.target.value);
                    setDateTouched(true);
                  }}
                  className={inputCls}
                />
                <ShowOnPage checked={!hideDate} onChange={(on) => setHideDate(!on)} testId="show-date" />
              </Field>
              <Field label="ימי גישה" hint={`${gallery ? `נסגרת ב־${formatDateShort(gallery.expiresAt)} · ` : ""}נספרים מחדש מהיום שנשלחת לזוג ב"שלח לזוג"`}>
                <Input
                  type="number"
                  min={1}
                  max={3650}
                  value={days}
                  onChange={(e) => {
                    setDays(Number(e.target.value));
                    setDaysTouched(true);
                  }}
                  className={inputCls}
                  data-testid="gallery-days"
                />
              </Field>
              <Field label="שם סטודיו אחר לזוג הזה (לא חובה)" hint={`ריק = שם הסטודיו מפרטי הסטודיו (${defaultStudio}).`}>
                <Input value={studioName} onChange={(e) => setStudioName(e.target.value)} placeholder={defaultStudio} className={inputCls} />
              </Field>
            </div>
          </Section>

          {kind === "films" && (
            <>
          <Section title="תמונת שער (לא חובה)">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
              <button
                type="button"
                onClick={() => fileInput.current?.click()}
                className="aspect-video rounded-lg border border-dashed border-gray-700 bg-gray-800/50 bg-cover bg-center text-gray-500 text-sm"
                style={{ backgroundImage: coverPreview || cover ? `url(${coverPreview || cover})` : undefined }}
              >
                {!(coverPreview || cover) && "אין תמונה: יוצג ההייליטס רץ"}
              </button>
              <div className="space-y-3">
                <p className="text-sm text-gray-400">
                  בלי תמונה, מסך הפתיחה מציג את ההייליטס רץ מהשנייה הראשונה. תמונה מוצגת רק לרגע עד שהסרטון נטען, ומומלצת לאינטרנט איטי.
                </p>
                <input ref={fileInput} type="file" accept="image/*" className="hidden" onChange={(e) => pickCover(e.target.files?.[0])} />
                <Button type="button" variant="outline" onClick={() => fileInput.current?.click()} className="border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700">
                  בחירת תמונה מהמחשב
                </Button>
              </div>
            </div>
          </Section>

          <Section title="הסרטים">
            <Field
              label="קישור לתיקייה של הזוג: דרופבוקס, גוגל דרייב, pCloud או MyAirBridge"
              hint={
                folderUrl.trim() && !folderLink
                  ? "הקישור לא מזוהה. אפשר להדביק קישור מדרופבוקס, מגוגל דרייב, מ-pCloud או מ-MyAirBridge."
                  : 'הקישור משמש גם לכפתור "הורדת הכל" אצל הזוג. טעינת הסרטים מחליפה את הרשימה למטה.'
              }
            >
              <div className="flex flex-wrap gap-2 items-center">
                <Input
                  className={`${inputCls} flex-1 min-w-[240px]`}
                  value={folderUrl}
                  onChange={(e) => setFolderUrl(e.target.value)}
                  placeholder="https://www.dropbox.com/scl/fo/…"
                  dir="ltr"
                />
                {folderLink && <span className="rounded bg-gray-800 px-2 py-1 text-xs text-gray-300">{PROVIDER_NAMES[folderLink.provider]}</span>}
                <Button type="button" disabled={!folderUrl || busy === "folder"} onClick={loadFolder} className="bg-brand-400 hover:bg-brand-500 text-brand-fg">
                  {busy === "folder" ? <Loader2 className="w-4 h-4 animate-spin" /> : "טעינת סרטים מהתיקייה"}
                </Button>
              </div>
            </Field>
            <p className="text-xs text-gray-500">
              טיפ: אם בתיקייה יש את אותו סרט גם ב-1080p (למשל "היילייטס 4K.mp4" ו"היילייטס 1080p.mp4"), הזוג יוכל לבחור איכות והפתיחה תרוץ חלק יותר.
            </p>
            {folderLink?.provider === "gdrive" && (
              <p className="text-xs text-amber-400">בגוגל דרייב: התיקייה חייבת להיות משותפת ל"כל מי שיש לו את הקישור", אחרת הזוג לא יוכל לצפות.</p>
            )}

            <FilmsEditor films={films} onChange={setFilms} withChapters />

            <Field label="או הוספת סרט בודד לפי קישור לקובץ">
              <div className="flex flex-wrap gap-2 items-center">
                <Input
                  className={`${inputCls} flex-1 min-w-[240px]`}
                  value={singleUrl}
                  onChange={(e) => setSingleUrl(e.target.value)}
                  placeholder="https://www.dropbox.com/scl/fi/…"
                  dir="ltr"
                />
                {singleLink && <span className="rounded bg-gray-800 px-2 py-1 text-xs text-gray-300">{PROVIDER_NAMES[singleLink.provider]}</span>}
                <Button type="button" variant="outline" disabled={!singleUrl || busy === "single"} onClick={addSingle} className="border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700">
                  {busy === "single" ? <Loader2 className="w-4 h-4 animate-spin" /> : "בדיקה והוספה"}
                </Button>
              </div>
            </Field>
          </Section>
            </>
          )}

          {kind === "photos" && isNew && (
            <Section title="התמונות">
              <div className="flex gap-1.5 text-sm">
                {[["drive", "העלאה מהמחשב לגוגל דרייב"], ["link", "יש לי כבר קישור"]].map(([sid, label]) => (
                  <button key={sid} type="button" onClick={() => setPhotoSource(sid)} className={`rounded-md border px-3 py-1 ${photoSource === sid ? "border-brand-400 bg-brand-400/15 text-white" : "border-gray-700 text-gray-300 hover:border-gray-500"}`} data-testid={`new-photo-source-${sid}`}>
                    {label}
                  </button>
                ))}
              </div>
              {photoSource === "drive" ? (
                <DriveUploadPanel coupleName={coupleName} date={date} eventId={(canEvents && eventId) || null} onReady={setDrivePick} />
              ) : (
                <Field label="קישור לתיקייה עם התמונות: דרופבוקס, גוגל דרייב או pCloud (אפשר גם אחרי היצירה)" hint={'תיקיות בשם של סט ("02 התארגנות") ממלאות את הסט הזה. MyAirBridge נתמך רק לסרטים.'}>
                  <Input className={inputCls} value={photoFolder} onChange={(e) => setPhotoFolder(e.target.value)} placeholder="https://www.dropbox.com/scl/fo/…" dir="ltr" data-testid="new-photo-folder" />
                </Field>
              )}
            </Section>
          )}

          <Section title="גישה">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {seesSecrets ? (
                <>
                  <Field label="סיסמה לגלריה (לא חובה)" hint="מי שנכנס צריך להקליד אותה. סיסמה חדשה מנתקת את כל מי שכבר נכנס.">
                    <Input value={password} onChange={(e) => setPassword(e.target.value)} maxLength={40} autoComplete="off" className={inputCls} data-testid="gallery-password-field" />
                  </Field>
                  <Field
                    label="קוד הורדה (לא חובה, לפחות 6 תווים)"
                    hint="צפייה פתוחה, והקוד נדרש להורדה באיכות מלאה. בסרטים הקוד מסתיר את כפתור ההורדה בלבד (סרט בכמה גדלים מתנגן בלי הקוד רק בגודל הקטן). למשל: עד שהזוג משלם."
                  >
                    <Input value={downloadPin} onChange={(e) => setDownloadPin(e.target.value)} maxLength={40} autoComplete="off" className={inputCls} data-testid="download-pin-field" />
                  </Field>
                </>
              ) : (
                <p className="text-sm text-gray-400 md:col-span-2" data-testid="gallery-secrets-hidden">
                  {gallery?.hasPassword ? "לגלריה יש סיסמה." : "לגלריה אין סיסמה."} {gallery?.hasDownloadPin ? "יש קוד הורדה." : "אין קוד הורדה."} רק הבעלים או מנהל מערכת רואים ומשנים סיסמה וקוד הורדה.
                </p>
              )}
            </div>
            {/* A new gallery's photos go to Google Drive unless a link to another cloud is given. */}
            {kind === "photos" && (isNew || !gallery?.folderProvider || gallery.folderProvider === "gdrive") && (
              <div className="space-y-1">
                <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
                  <input type="checkbox" checked={driveButton} onChange={(e) => setDriveButton(e.target.checked)} data-testid="drive-button" />
                  כפתור "הורדה מגוגל דרייב" אצל הזוג
                </label>
                <p className="text-xs text-gray-500">
                  פותח לזוג את התיקייה עצמה בדרייב, והיא נשארת פתוחה למי שיש לו את הקישור גם אחרי שהגלריה נסגרת. לא מופיע בקישור לאורחים, לפני הקלדת קוד ההורדה, או כשיש בגלריה תמונות מוסתרות.
                </p>
              </div>
            )}
            {kind === "photos" && (
              <div className="space-y-1">
                <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
                  <input type="checkbox" checked={albumGuide || guideForAll} disabled={guideForAll} onChange={(e) => setAlbumGuide(e.target.checked)} data-testid="album-guide" />
                  הזוג בונה את האלבום לבד, פרק אחרי פרק
                </label>
                <p className="text-xs text-gray-500">
                  {guideForAll
                    ? "פתוח לכל הזוגות (הגדרות הגלריות)."
                    : 'במקום "סיימנו לבחור": כל תמונה שהזוג מסמן נכנסת מיד לדף שלה, ובסוף הזוג שולח לכם אלבום מוכן. אלבום שכבר התחילו נשאר, והם בוחרים אם להמשיך אותו.'}
                </p>
              </div>
            )}
            {guestLink && (
              <div className="space-y-1.5" data-testid="guest-link">
                <Label className="text-gray-300">הקישור לאורחים (צפייה והורדה בלבד, בלי הלבבות והבחירות של הזוג)</Label>
                <div className="flex flex-wrap gap-2 items-center">
                  <div className="flex-1 min-w-[240px] rounded-lg border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-gray-300" dir="ltr">
                    {guestLink}
                  </div>
                  <Button type="button" variant="outline" className="border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700" onClick={() => copyText(guestLink).then((ok) => ok && toast.success("הקישור לאורחים הועתק"))}>
                    <Copy className="w-4 h-4 ml-2" />
                    העתקה
                  </Button>
                  <Button asChild variant="outline" className="border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700">
                    <a href={`https://wa.me/?text=${encodeURIComponent(`התמונות מהחתונה של ${coupleName}: ${guestLink}`)}`} target="_blank" rel="noopener noreferrer">
                      שליחה בוואטסאפ
                    </a>
                  </Button>
                </div>
                <p className="text-xs text-gray-500">הזוג רואה גם כפתור "שתפו עם האורחים" בגלריה שלו. הסיסמה, אם יש, חלה גם על הקישור הזה.</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" size="sm" variant="outline" className="border-red-900 bg-gray-900 text-red-300 hover:bg-red-950" onClick={rotateGuest} disabled={busy === "guest"} data-testid="rotate-guest">
                    {busy === "guest" ? <Loader2 className="w-4 h-4 animate-spin" /> : "קישור חדש לאורחים"}
                  </Button>
                  <span className="text-xs text-gray-500">אם הקישור לאורחים הגיע למי שלא צריך: הקישור הישן יפסיק לעבוד מיד. אפשר להוסיף גם סיסמה לגלריה.</span>
                </div>
              </div>
            )}
          </Section>

          {kind === "photos" && songs.list.length > 0 && (
            <Section title="שיר למצגת">
              <select value={music} onChange={(e) => setMusic(e.target.value)} className="w-full md:w-96 rounded-md bg-gray-800 border border-gray-700 text-white px-3 py-2" data-testid="gallery-music">
                <option value="">ברירת המחדל של הסטודיו ({songs.list.find((t) => t.id === songs.defaultId)?.name || "ללא"})</option>
                {songs.list.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
                <option value="none">מצגת בלי שיר</option>
              </select>
            </Section>
          )}

          {gallery && (
            <Section title={kind === "photos" ? "הסרטים של הזוג" : "התמונות של הזוג"}>
              <LinkPicker gallery={gallery} others={others} onLinked={(linkedId) => setGallery((g) => ({ ...g, linkedId }))} />
            </Section>
          )}
        </div>

        {error && <p className="text-red-400 text-sm">{error}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={busy === "save"} className="bg-brand-400 hover:bg-brand-500 text-brand-fg font-semibold px-6">
            {busy === "save" ? <Loader2 className="w-4 h-4 animate-spin" /> : isNew ? "יצירת הגלריה" : "שמירת שינויים"}
          </Button>
          {gallery?.expired && <span className="text-amber-400 text-sm">הגלריה סגורה. כדי לפתוח מחדש, הגדילו את ימי הגישה או השתמשו ב"הארכה" ברשימה.</span>}
        </div>
      </form>
      {gallery && kind === "photos" && (
        <div className="mt-5">
          <PhotosEditor galleryId={gallery.id} initialFolder={gallery.folderUrl || ""} coupleName={coupleName} coupleUrl={link} guestUrl={guestLink} guestHiddenSets={gallery.guestHiddenSets || []} eventId={gallery.eventId || null} date={date} publishLimit={gallery.eventId ? publishLimit : null} />
        </div>
      )}
      {gallery && kind === "photos" && (
        <div className="mt-5">
          <DesignEditor galleryId={gallery.id} coupleUrl={link} coupleName={coupleName} />
        </div>
      )}
    </div>
  );
}

/** Links this gallery with the same couple's gallery of the other kind (films ↔ photos). */
function LinkPicker({ gallery, others, onLinked }) {
  const otherKind = gallery.kind === "photos" ? "films" : "photos";
  // Not a gallery in the trash (unless it is the one linked now).
  const choices = others.filter((g) => (g.kind === "photos" ? "photos" : "films") === otherKind && (!g.deletedAt || g.id === gallery.linkedId));
  const [busy, setBusy] = useState(false);
  const change = async (linkedId) => {
    setBusy(true);
    try {
      const r = await filmsApi("PUT", `/api/admin/galleries/${gallery.id}/link`, { linkedId });
      onLinked(r.linkedId || undefined);
      toast.success(r.linkedId ? "הגלריות קושרו" : "הקישור בוטל");
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2">
      <p className="text-sm text-gray-400">
        {otherKind === "films" ? "אם יש לזוג גם גלריית סרטים, קשרו אותה: בגלריית התמונות יופיע כפתור לסרטים." : "אם יש לזוג גם גלריית תמונות, קשרו אותה: בגלריית הסרטים יופיע כפתור לתמונות."}
      </p>
      <select
        value={gallery.linkedId || ""}
        disabled={busy}
        onChange={(e) => change(e.target.value)}
        className="w-full md:w-96 rounded-md bg-gray-800 border border-gray-700 text-white px-3 py-2"
        data-testid="link-picker"
      >
        <option value="">בלי קישור</option>
        {choices.map((g) => (
          <option key={g.id} value={g.id}>
            {g.coupleName}
            {g.date ? ` · ${formatDateShort(g.date)}` : ""}
          </option>
        ))}
      </select>
    </div>
  );
}
