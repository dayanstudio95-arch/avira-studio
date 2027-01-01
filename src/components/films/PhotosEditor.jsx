import { useEffect, useMemo, useRef, useState } from "react";
import SketchAnswer from "@/components/albums/SketchAnswer";
import { PublishTag } from "@/components/events/PublishLimit";
import { Link } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { PRESET_SETS, isTopFolder } from "@films-shared/photosets";
import { isByHand, movePhotos } from "@films-shared/photoOrder";
import { copyText, filmsApi, photoUrl } from "@/lib/filmsApi";
import { formatDateShort } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useBottomBar } from "@/lib/bottomBar";
import { confirmDialog, isConfirmOpen } from "@/lib/confirmDialog";
import { isOpen, jobFor, registerEditor, subscribe, uploadFolderOf } from "@/lib/driveUpload";
import { isProcessing, processGallery, processingFor, subscribeProcessing } from "@/lib/photoProcessing";
import { hasWork, isUnmarked, labelSetPatches } from "@/lib/photoProcessingPlan";
import DriveUploadPanel from "@/components/films/DriveUploadPanel";
import LoadedWhoseMaterials from "@/components/films/LoadedWhoseMaterials";
import PhotoViewer from "@/components/films/PhotoViewer";
import { setColor } from "@/components/films/setColors";
import { usePhotoDrag } from "@/components/films/usePhotoDrag";

// The studio organizes a photo gallery: read the folder, sets, cover, hidden photos, and sees the
// couple's hearts and Instagram marks. Ported from the Avira films app's admin (PhotosEditor.tsx,
// 2026-09-26). Not here yet (later phases): face search, the album card.

// Lightroom's order (keys 6–9, then purple). "none" = a photo read with no colour at all (Avira, 2026-10-31: the
// owner's hall has no colour left, so an unmarked photo is the hall).
const LABELS = ["red", "yellow", "green", "blue", "purple", "none"];
const LABEL_NAMES = { yellow: "צהוב", red: "אדום", blue: "כחול", purple: "סגול", green: "ירוק", none: "בלי צבע" };
const LABEL_DOT = { yellow: "bg-yellow-400", red: "bg-red-500", blue: "bg-blue-500", purple: "bg-purple-500", green: "bg-green-500", none: "border border-gray-400" };

const card = "rounded-xl border border-gray-800 bg-gray-900 p-5 space-y-3";
const chip = (on) => `rounded-full border px-3 py-1 text-sm transition-colors ${on ? "border-brand-400 bg-brand-400/15 text-brand-300" : "border-gray-700 text-gray-300 hover:text-white"}`;
// A cloud folder's chip says how far its sorting got (Avira, 2026-10-31, the owner's request): green — every photo is
// in a set (or hidden from the couple), yellow — some, red — none yet. The open folder gets a white ring.
const FOLDER_TONE = {
  done: "border-green-500 bg-green-500/15 text-green-300",
  some: "border-amber-400 bg-amber-400/15 text-amber-300",
  none: "border-red-500 bg-red-500/15 text-red-300",
};
const folderChip = (on, tone) => `rounded-full border px-3 py-1 text-sm transition-colors ${FOLDER_TONE[tone]} ${on ? "ring-2 ring-white/80 ring-offset-1 ring-offset-gray-900" : "hover:brightness-125"}`;
const btn = "border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700";
const SetDot = ({ name }) => <span className="ml-1.5 inline-block h-2.5 w-2.5 rounded-full align-middle" style={{ background: setColor(name).frame }} aria-hidden="true" />;
// Two cards side by side on a wide screen (the gallery page is as wide as the screen, Avira 2026-12-10).
const pair = "grid gap-5 2xl:grid-cols-2 items-start";

function Progress({ done, total, children, testId }) {
  const pct = Math.round((done / Math.max(1, total)) * 100);
  return (
    <div className="relative h-8 rounded-full bg-gray-800 overflow-hidden text-sm text-gray-200 grid place-items-center" data-testid={testId}>
      <div className="absolute inset-y-0 right-0 bg-brand-400/30 transition-all" style={{ width: `${pct}%` }} />
      <span className="relative">
        {children} {done.toLocaleString("he-IL")}/{total.toLocaleString("he-IL")}
      </span>
    </div>
  );
}

export default function PhotosEditor({ galleryId, initialFolder = "", coupleName = "", coupleUrl = "", guestUrl = "", guestHiddenSets = [], eventId = null, date = "", sample = "", publishLimit = null }) {
  const [data, setData] = useState(null);
  // "העלאה מהמחשב לגוגל דרייב" or a link (Avira, 2026-11-03, 0109); with photos, the upload opens on a click.
  const [source, setSource] = useState("drive");
  const [moreToDrive, setMoreToDrive] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [folder, setFolder] = useState(initialFolder);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  // An edit the Worker refused (a key two photos share, from before P64): loading the folder again fixes it.
  const [warning, setWarning] = useState("");
  const [view, setView] = useState("all");
  const [selected, setSelected] = useState(() => new Set());
  // After a load: measuring the photos, then their capture times and colours — in the background (2026-11-09,
  // src/lib/photoProcessing.js); shown here while the page is open, the pill shows it on every page.
  const [work, setWork] = useState(() => processingFor(galleryId));
  // Loaded from a link: whose materials these were, asked once (2026-11-09).
  const [askWhose, setAskWhose] = useState(false);
  const [labelsOn, setLabelsOn] = useState(false);
  const [labelMap, setLabelMap] = useState({});
  const [showLabelMap, setShowLabelMap] = useState(false);
  const [newSet, setNewSet] = useState("");
  // Sets the guests' link doesn't show (Avira, 0098: "the couple asked that the guests won't see the getting ready"),
  // saved on the gallery at once; the couple's link shows every set.
  const [guestOff, setGuestOff] = useState(guestHiddenSets);
  const toggleGuestSet = async (setId) => {
    const before = guestOff;
    const next = before.includes(setId) ? before.filter((x) => x !== setId) : [...before, setId];
    setGuestOff(next);
    try {
      const g = await filmsApi("PUT", `/api/admin/galleries/${galleryId}`, { guestHiddenSets: next });
      setGuestOff(g.guestHiddenSets || []);
    } catch (e) {
      setGuestOff(before);
      toast.error(e.message);
    }
  };
  // A new set typed in the bottom bar: made and filled with the selected photos in one step.
  const [dockSet, setDockSet] = useState(null);
  // The photo open big (a double click on the grid), by key: it stays the same photo while the list changes.
  const [viewKey, setViewKey] = useState(null);
  // "Hide photos already in a set": what's left to sort stays in view (remembered on this computer). On unless
  // turned off (Avira, 2026-10-31, the owner's request: a photo put in a set leaves its folder); a new key, so an
  // old "off" doesn't carry over.
  const [hideSorted, setHideSorted] = useState(() => {
    try {
      return localStorage.getItem("photos:show-sorted") !== "1";
    } catch {
      return true;
    }
  });
  const toggleHideSorted = (on) => {
    setHideSorted(on);
    setSelected(new Set());
    try {
      localStorage.setItem("photos:show-sorted", on ? "0" : "1");
    } catch {
      /* private mode */
    }
  };
  const [hideTopCopies, setHideTopCopies] = useState(true);
  const [topDone, setTopDone] = useState(() => {
    try {
      return localStorage.getItem(`top-asked:${galleryId}`) === "1";
    } catch {
      return false;
    }
  });
  const lastClicked = useRef(null);
  const keyHandler = useRef(/** @type {(e: any) => void} */ (() => {}));
  // The selection dock is fixed at the bottom: the Layout floats its "המשך הקמה" pill above it.
  const selDockRef = useBottomBar();
  // The dock opens under the mouse when the photo is low on the screen: the second click of a double click fell on a
  // set there and moved the photo to it (2026-12-24). For half a second clicks go through it, to the photo.
  const [dockLive, setDockLive] = useState(false);
  const anySelected = selected.size > 0;
  useEffect(() => {
    if (!anySelected) return;
    const t = setTimeout(() => setDockLive(true), 500);
    return () => {
      clearTimeout(t);
      setDockLive(false);
    };
  }, [anySelected]);

  const thumb = (key, size = "m") => photoUrl(galleryId, key, size, data?.previewToken, data?.gen);

  useEffect(() => {
    const onKey = (e) => keyHandler.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    filmsApi("GET", `/api/admin/galleries/${galleryId}/photos`)
      .then((d) => d && setData(d))
      .catch((e) => setError(e.message))
      .finally(() => setLoaded(true));
    filmsApi("GET", "/api/admin/settings")
      .then((st) => {
        setLabelsOn(Boolean(st.labelSetsOn));
        setLabelMap(st.labelMap || {});
      })
      .catch(() => {});
  }, [galleryId]);

  // One save at a time, in the order they were made (the scan, the dates and the studio's clicks all
  // save): the answer of an older save can't replace a newer one on screen, and the server never has
  // two edits of this list racing each other (fix plan P60).
  const saveQueue = useRef(Promise.resolve());
  // Drags shown on screen and still being saved: an answer to an earlier save doesn't take them back.
  const pendingMoves = useRef([]);
  const showSaved = (d) => setData(d && pendingMoves.current.length ? { ...d, items: pendingMoves.current.reduce(movePhotos, d.items) } : d);
  const save = (patch) => {
    const run = saveQueue.current.then(async () => {
      try {
        const next = await filmsApi("PUT", `/api/admin/galleries/${galleryId}/photos`, patch);
        if (patch.move) pendingMoves.current = pendingMoves.current.filter((m) => m !== patch.move);
        showSaved(next);
        if (next?.warning) setWarning(next.warning);
        return next;
      } catch (e) {
        setError(e.message);
        return null;
      }
    });
    saveQueue.current = run;
    return run;
  };

  // The studio's album-choice folder in this gallery, or not (Avira, 2026-11-02: gallery settings ← "בחירת אלבום").
  const toggleStudioAlbum = (on) => {
    const run = saveQueue.current.then(async () => {
      try {
        setData(await filmsApi("PUT", `/api/admin/galleries/${galleryId}/photos/album-set`, { on }));
      } catch (e) {
        setError(e.message);
      }
    });
    saveQueue.current = run;
    return run;
  };

  /** Puts photos that have no set yet into the set their Lightroom colour stands for (no colour: the "none" set). */
  const applyLabels = async (d, map = labelMap) => {
    const items = labelSetPatches(d, map);
    const n = Object.keys(items).length;
    if (n) {
      await save({ items });
      toast.success(`${n.toLocaleString("he-IL")} תמונות שויכו לסטים לפי הצבע מלייטרום`);
    }
    return n;
  };

  // "קריאת זמנים מחדש" and switching the colours on: the same background work (photoProcessing.js).
  const readTimes = (d, { again = false } = {}) => processGallery(galleryId, { coupleName, data: d, force: true, again });

  /**
   * Reads the folder again. When more than 10% of the photos the couple chose (hearts, Instagram,
   * lists, the album) would lose their photo, the Worker saves nothing and asks (fix plan P64, D16).
   */
  const load = async (confirm = false, url = folder, { ask = false } = {}) => {
    setError("");
    setWarning("");
    setBusy("load");
    try {
      const d = await filmsApi("POST", `/api/admin/galleries/${galleryId}/photos/load`, { url, ...(confirm ? { confirm: true } : {}) });
      if (d?.needsConfirm) {
        const go = await confirmDialog(
          `${d.lost.toLocaleString("he-IL")} מתוך ${d.total.toLocaleString("he-IL")} התמונות שהזוג בחר (לבבות, אינסטגרם, רשימות או האלבום) לא נמצאות בתיקייה הזו. לטעון בכל זאת? הבחירות האלה יישארו בלי תמונה.`,
        );
        return go ? await load(true, url, { ask }) : "declined";
      }
      setData(d);
      toast.success(`נטענו ${d.items.length.toLocaleString("he-IL")} תמונות`);
      // Dropbox makes no preview of some files (HEIC, over 20MB): the Worker says which (fix plan P66).
      if (d.warnings?.length) setWarning(d.warnings.join(" "));
      // The rest goes on in the background, here or on any other page.
      processGallery(galleryId, { coupleName, data: d, force: true });
      // A folder the owner put in Drive himself: whose materials were they (an upload of the system asked before).
      if (ask && eventId) setAskWhose(true);
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy("");
    }
  };

  // Opened with photos still to measure or read (an upload loaded while the page was closed): the background work starts
  // — once a session (a photo that can't be read is not asked forever; the next opening tries it again).
  useEffect(() => {
    if (data && hasWork(data) && !processingFor(galleryId)) processGallery(galleryId, { coupleName, data });
  }, [data?.items.length]);
  // The background work's progress; when it ends, the list as it saved it (times, order, sets by colour) — read after
  // this page's own saves, in the same queue.
  useEffect(
    () =>
      subscribeProcessing(() => {
        const job = processingFor(galleryId);
        setWork(job ? { phase: job.phase, done: job.done, total: job.total, error: job.error, version: job.version, finishedAt: job.finishedAt } : null);
      }),
    [galleryId],
  );
  const workEnd = work?.phase === "done" && work.version > 0 ? work.finishedAt : 0;
  useEffect(() => {
    if (!workEnd) return;
    saveQueue.current = saveQueue.current.then(async () => {
      try {
        const d = await filmsApi("GET", `/api/admin/galleries/${galleryId}/photos`);
        if (d) showSaved(d);
      } catch {
        /* the next save brings it */
      }
    });
  }, [workEnd, galleryId]);
  const dating = isProcessing(work) && work.phase === "dates" ? work : null;
  const scan = isProcessing(work) && work.phase === "measure" ? work : null;

  const favs = useMemo(() => new Set(data?.favorites || []), [data?.favorites]);
  const insta = useMemo(() => new Set(data?.insta || []), [data?.insta]);
  const byPerson = useMemo(() => {
    const n = new Map();
    for (const list of Object.values(data?.favBy || {})) for (const w of list) n.set(w, (n.get(w) || 0) + 1);
    return [...n].some(([w]) => w) ? [...n].sort((a, b) => b[1] - a[1]) : [];
  }, [data?.favBy]);
  // The switch applies where photos of every set are mixed: everything, and a cloud folder.
  const mixedView = view === "all" || view.startsWith("folder:");
  const shown = useMemo(() => {
    if (!data) return [];
    const hideSet = hideSorted && (view === "all" || view.startsWith("folder:"));
    return data.items.filter((i) => {
      // A photo hidden from the couple is dealt with too, as in the folder's colour.
      if (hideSet && (i.set || i.hidden)) return false;
      if (view === "all") return !i.hidden;
      if (view === "unsorted") return !i.hidden && !i.set;
      if (view === "fav") return favs.has(i.key);
      if (view === "insta") return insta.has(i.key);
      if (view === "hidden") return i.hidden;
      if (view.startsWith("folder:")) return i.folder === view.slice(7);
      return !i.hidden && i.set === view;
    });
  }, [data, view, favs, insta, hideSorted]);
  // The photo open big left the photos on screen (another view was chosen): the big view closes.
  useEffect(() => {
    if (viewKey && !shown.some((p) => p.key === viewKey)) setViewKey(null);
  }, [viewKey, shown]);

  // The set whose photos can be put in another order by dragging (Avira, 2026-12-24): the set on screen, or the photos in
  // no set (null) — also in "הכל" while it shows only those. undefined = photos of several sets, or of one folder.
  const group = useMemo(() => {
    if (!data || shown.some((i) => i.studio)) return undefined;
    if (data.sets.some((s) => s.id === view)) return view;
    return view === "unsorted" || (view === "all" && shown.every((i) => !i.set)) ? null : undefined;
  }, [data, shown, view]);
  const canArrange = group !== undefined && shown.length > 1;
  const byHandNow = useMemo(() => group !== undefined && isByHand(data?.items || [], group), [data, group]);
  const shownKeys = useMemo(() => shown.map((i) => i.key), [shown]);
  const [savingOrder, setSavingOrder] = useState(0);
  /** Puts photos before another one of the set (null = at the end): shown at once, saved behind. */
  const movePhotosTo = async (keys, before) => {
    const move = { set: group, keys, before };
    const was = data.items;
    const items = movePhotos(was, move);
    if (items === was) return;
    pendingMoves.current.push(move);
    setData({ ...data, items });
    if (keys.some((k) => selected.has(k))) setSelected(new Set());
    setSavingOrder((n) => n + 1);
    const saved = await save({ move });
    setSavingOrder((n) => n - 1);
    // (Saved is said in the line over the photos: a message over them would be in the way of the next drag.)
    if (saved && !saved.warning) return;
    toast.error(saved?.warning || "הסדר לא נשמר. נסו שוב.", { id: "photo-order" });
    if (saved) return;
    pendingMoves.current = pendingMoves.current.filter((m) => m !== move);
    // What is really saved (the save may have failed for good, or a colleague saved in between).
    const real = await filmsApi("GET", `/api/admin/galleries/${galleryId}/photos`).catch(() => null);
    if (real) showSaved(real);
    else setData((d) => ({ ...d, items: was }));
  };
  const drag = usePhotoDrag({ enabled: canArrange, keys: shownKeys, selected, onMove: movePhotosTo, bottom: selected.size ? 150 : 0 });

  // Photos the system uploaded to Drive for this gallery that are not in it (2026-11-07: Google was still catching up
  // when the upload's end loaded the folder, and the gallery stayed empty): that folder, loaded with one click.
  const [uploading, setUploading] = useState(() => isOpen(jobFor(galleryId)));
  useEffect(() => subscribe(() => setUploading(isOpen(jobFor(galleryId)))), [galleryId]);
  const [driveFolder, setDriveFolder] = useState("");
  useEffect(() => {
    if (!loaded || data || uploading) return;
    let live = true;
    uploadFolderOf(galleryId)
      .then((id) => {
        if (!live || !id) return;
        const url = `https://drive.google.com/drive/folders/${id}`;
        setDriveFolder(url);
        // "יש לי כבר קישור" and more photos to Drive (the second photographer) use the same folder.
        setFolder((f) => f || url);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [galleryId, loaded, data, uploading]);
  // A Drive upload of this gallery ending while it is open: the folder is loaded here (its questions, at once on screen).
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(
    () =>
      registerEditor(galleryId, async (url) => {
        setFolder(url);
        setMoreToDrive(false);
        return loadRef.current(false, url);
      }),
    [galleryId],
  );
  if (!loaded) {
    return (
      <div className="p-10 flex justify-center">
        <Loader2 className="w-6 h-6 text-brand-400 animate-spin" />
      </div>
    );
  }

  const drivePanel = <DriveUploadPanel galleryId={galleryId} coupleName={coupleName} date={date} eventId={eventId} existingFolderUrl={folder} sample={sample} />;
  const sourceTabs = (
    <div className="flex gap-1.5 text-sm">
      {[["drive", "העלאה מהמחשב לגוגל דרייב"], ["link", "יש לי כבר קישור"]].map(([id, label]) => (
        <button key={id} type="button" onClick={() => setSource(id)} className={`rounded-md border px-3 py-1 ${source === id ? "border-brand-400 bg-brand-400/15 text-white" : "border-gray-700 text-gray-300 hover:border-gray-500"}`} data-testid={`photo-source-${id}`}>
          {label}
        </button>
      ))}
    </div>
  );

  const folderRow = (label) => (
    <div className="flex flex-wrap gap-2">
      <Input className="bg-gray-800 border-gray-700 text-white flex-1 min-w-[240px]" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="https://www.dropbox.com/scl/fo/…" dir="ltr" data-testid="photo-folder" />
      <Button type="button" disabled={!folder || busy === "load"} onClick={() => load(false, folder, { ask: true })} className="bg-brand-400 hover:bg-brand-500 text-brand-fg" data-testid="photos-load">
        {busy === "load" ? <Loader2 className="w-4 h-4 animate-spin" /> : label}
      </Button>
    </div>
  );

  if (!data) {
    return (
      <section className={card}>
        <h2 className="text-lg font-semibold text-white">התמונות</h2>
        {driveFolder && !uploading && (
          <div className="rounded-lg border border-amber-400/40 bg-amber-400/10 p-3" data-testid="drive-folder-pending">
            <p className="text-sm text-amber-100">התמונות של הגלריה כבר עלו לגוגל דרייב, אבל עוד לא נטענו לכאן.</p>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <Button type="button" disabled={busy === "load"} onClick={() => load(false, driveFolder)} className="bg-brand-400 hover:bg-brand-500 text-brand-fg" data-testid="drive-folder-load">
                {busy === "load" ? <Loader2 className="w-4 h-4 animate-spin" /> : "לטעון את התמונות מהדרייב"}
              </Button>
              <a href={driveFolder} target="_blank" rel="noopener noreferrer" className="text-xs text-gray-300 underline hover:text-white">
                פתיחה בדרייב
              </a>
            </div>
          </div>
        )}
        {sourceTabs}
        {source === "drive" ? (
          drivePanel
        ) : (
          <>
            <p className="text-sm text-gray-400">קישור לתיקייה עם התמונות: דרופבוקס, גוגל דרייב או pCloud. תיקיות בשם של סט ("02 התארגנות") ממלאות את הסט הזה.</p>
            {folderRow("טעינת תמונות")}
          </>
        )}
        {error && <p className="text-red-400 text-sm">{error}</p>}
      </section>
    );
  }

  const count = (v) =>
    v === "all"
      ? data.items.filter((i) => !i.hidden).length
      : v === "unsorted"
        ? data.items.filter((i) => !i.hidden && !i.set).length
        : v === "fav"
          ? favs.size
          : v === "insta"
            ? insta.size
          : v === "hidden"
            ? data.items.filter((i) => i.hidden).length
            : v.startsWith("folder:")
              ? data.items.filter((i) => i.folder === v.slice(7)).length
              : data.items.filter((i) => !i.hidden && i.set === v).length;
  // By name: in the photos' order the folders would change places with every drag.
  const folders = [...new Set(data.items.map((i) => i.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b, "he", { numeric: true }));
  const folderState = (f) => {
    const inFolder = data.items.filter((i) => i.folder === f);
    const done = inFolder.filter((i) => i.set || i.hidden).length;
    const tone = done === 0 ? "none" : done === inFolder.length ? "done" : "some";
    const title = tone === "done" ? "כל התמונות שויכו לסטים" : tone === "none" ? "עוד לא שויכה אף תמונה" : `שויכו ${done.toLocaleString("he-IL")} מתוך ${inFolder.length.toLocaleString("he-IL")}`;
    return { tone, title, total: inFolder.length };
  };
  const setName = (id) => data.sets.find((s) => s.id === id)?.name || "";

  const click = (key, e) => {
    const next = new Set(selected);
    if (e.shiftKey && lastClicked.current) {
      const keys = shown.map((i) => i.key);
      const a = keys.indexOf(lastClicked.current);
      const b = keys.indexOf(key);
      if (a >= 0 && b >= 0) for (const k of keys.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(k);
    } else if (next.has(key)) next.delete(key);
    else next.add(key);
    lastClicked.current = key;
    setSelected(next);
  };
  const patchSelected = async (patch) => {
    const items = {};
    selected.forEach((k) => (items[k] = patch));
    await save({ items });
    setSelected(new Set());
  };

  const addSet = async (name) => {
    const n = name.trim();
    if (!n) return;
    if (data.sets.some((s) => s.name === n)) {
      toast.error(`כבר יש סט בשם "${n}"`);
      return;
    }
    await save({ sets: [...data.sets, { id: `s${Date.now()}`, name: n }] });
    setNewSet("");
    toast.success(`נוסף הסט "${n}"`);
  };
  /** New set from the selected photos (or, if the name exists, those photos join that set). */
  const setFromSelected = async (name) => {
    const n = name.trim().slice(0, 40);
    if (!n || selected.size === 0) return;
    const existing = data.sets.find((s) => s.name === n);
    const id = existing?.id ?? `s${Date.now()}`;
    const items = {};
    selected.forEach((k) => (items[k] = { set: id }));
    const count = selected.size;
    await save({ sets: existing ? data.sets : [...data.sets, { id, name: n }], items });
    setSelected(new Set());
    setDockSet(null);
    toast.success(existing ? `${count.toLocaleString("he-IL")} תמונות נוספו לסט "${n}"` : `נוצר הסט "${n}" עם ${count.toLocaleString("he-IL")} תמונות`);
  };
  const renameSet = async (s) => {
    const name = window.prompt("שם חדש לסט:", s.name);
    if (name && name.trim()) await save({ sets: data.sets.map((x) => (x.id === s.id ? { ...x, name: name.trim() } : x)) });
  };
  const moveSet = async (i, dir) => {
    const j = i + dir;
    if (j < 0 || j >= data.sets.length) return;
    const next = [...data.sets];
    [next[i], next[j]] = [next[j], next[i]];
    await save({ sets: next });
  };
  const deleteSet = async (s) => {
    if (!(await confirmDialog(`למחוק את הסט "${s.name}"? התמונות שלו לא נמחקות, הן רק יוצאות מהסט.`))) return;
    await save({ sets: data.sets.filter((x) => x.id !== s.id) });
    if (view === s.id) setView("all");
  };
  const backToAuto = async () => {
    const how = data.timeOrder !== false ? "לפי שעת הצילום" : "לפי תיקייה ושם קובץ";
    if (!(await confirmDialog(`להחזיר את התמונות כאן לסדר הרגיל (${how})? הסדר שקבעתם בגרירה יימחק.`))) return;
    if (await save({ autoOrder: { set: group } })) toast.success("התמונות חזרו לסדר הרגיל");
  };
  /** The selected photos to the start of the set (or its end): a long way to drag in a set of hundreds. */
  const moveSelected = (toStart) => {
    const inGroup = data.items.filter((i) => (i.set || null) === group);
    const moved = inGroup.filter((i) => selected.has(i.key)).map((i) => i.key);
    movePhotosTo(moved, toStart ? (inGroup.find((i) => !selected.has(i.key))?.key ?? null) : null);
  };
  const copyNames = (keys) => {
    const names = data.items.filter((i) => keys.has(i.key)).map((i) => i.name.replace(/\.[^.]+$/, ""));
    copyText(names.join(", ")).then((ok) => ok && toast.success(`הועתקו ${names.length} שמות קבצים`));
  };

  keyHandler.current = (e) => {
    // The big view has its own keys (arrows, Esc): no set is assigned behind it.
    if (viewKey) return;
    if (selected.size === 0 || e.metaKey || e.ctrlKey || e.altKey || isConfirmOpen(e)) return;
    const el = e.target;
    if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
    if (e.key === "Escape") {
      setSelected(new Set());
      return;
    }
    if (/^[0-9]$/.test(e.key)) {
      const n = Number(e.key);
      // null, not undefined: JSON drops an undefined field, so the Worker never cleared the set (Studio Plan bug B1).
      if (n === 0) patchSelected({ set: null });
      else if (data.sets[n - 1]) patchSelected({ set: data.sets[n - 1].id });
      e.preventDefault();
    }
  };

  // "top" folders (טופ1, top2…) are the teaser.
  const topFolders = [...new Set(data.items.map((i) => i.folder).filter((f) => f && isTopFolder(f)))].sort();
  const topCopies = (() => {
    const seen = new Set();
    const copies = [];
    for (const f of topFolders)
      for (const it of data.items.filter((i) => i.folder === f)) {
        const n = it.name.toLowerCase();
        if (seen.has(n)) copies.push(it.key);
        else seen.add(n);
      }
    return copies;
  })();
  const markTopDone = () => {
    setTopDone(true);
    try {
      localStorage.setItem(`top-asked:${galleryId}`, "1");
    } catch {
      /* private mode */
    }
  };
  const assignTop = async () => {
    let sets = data.sets;
    let teaser = sets.find((x) => x.name === "טיזר");
    if (!teaser) {
      teaser = { id: `s${Date.now()}`, name: "טיזר" };
      sets = [teaser, ...sets];
      await save({ sets });
    }
    const items = {};
    const hide = new Set(hideTopCopies ? topCopies : []);
    for (const it of data.items) if (it.folder && topFolders.includes(it.folder)) items[it.key] = hide.has(it.key) ? { set: teaser.id, hidden: true } : { set: teaser.id };
    await save({ items });
    toast.success(`${Object.keys(items).length - hide.size} תמונות שויכו לטיזר${hide.size ? `, ${hide.size} עותקים הוסתרו` : ""}`);
    markTopDone();
  };

  // Lightroom colours.
  const labelCounts = {};
  for (const it of data.items) {
    const c = it.label || (isUnmarked(it) ? "none" : "");
    if (c) labelCounts[c] = (labelCounts[c] || 0) + 1;
  }
  const labeled = data.items.filter((it) => it.label).length;
  const saveLabelMap = async (map) => {
    setLabelMap(map);
    await filmsApi("PUT", "/api/admin/settings", { labelMap: map }).catch((e) => setError(e.message));
  };
  const toggleLabels = async (on) => {
    setLabelsOn(on);
    await filmsApi("PUT", "/api/admin/settings", { labelSetsOn: on }).catch((e) => setError(e.message));
    if (on) {
      if (data.items.some((i) => i.label === undefined)) readTimes(data);
      else await applyLabels(data);
    }
  };

  // Photos whose capture time is unknown (none in the file, or not read yet).
  const noTime = data.items.filter((i) => typeof i.t !== "number").length;
  const coverItem = data.items.find((i) => i.key === data.cover) || data.items.find((i) => !i.hidden);
  const oneSelected = selected.size === 1 ? [...selected][0] : "";

  return (
    <div className="space-y-5">
      <div className={pair}>
        <section className={card}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-white">התמונות ({count("all").toLocaleString("he-IL")})</h2>
            {!sample && (
              <span className={favs.size ? "text-green-300 text-sm" : "text-gray-400 text-sm"} data-testid="fav-summary">
                ♥ הזוג סימן {favs.size}
                {byPerson.length > 0 && <span className="text-gray-500"> ({byPerson.map(([w, n]) => `${w || "ללא שם"} ${n}`).join(" · ")})</span>}
              </span>
            )}
          </div>
          {folderRow("טעינה מחדש")}
          <p className="text-xs text-gray-500">
            טעינה מחדש מוסיפה תמונות חדשות ושומרת את הסטים, תמונת השער והתמונות המוסתרות.{" "}
            <button type="button" onClick={() => setMoreToDrive((v) => !v)} className="text-brand-300 hover:underline" data-testid="drive-more">
              {moreToDrive ? "סגירת ההעלאה" : "העלאת תמונות נוספות לדרייב (למשל של הצלם השני)"}
            </button>
          </p>
          {moreToDrive && drivePanel}
          {error && (
            <p className="text-red-400 text-sm" data-testid="photos-error">
              {error}
            </p>
          )}
          {warning && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-amber-300" data-testid="photos-warning">
              <span>{warning}</span>
              <Button type="button" size="sm" variant="outline" className={btn} disabled={!folder || busy === "load"} onClick={() => load()}>
                טען מחדש
              </Button>
            </div>
          )}
          {!dating && (noTime > 0 || (data.timesV !== 2 && data.items.every((i) => i.label !== undefined))) && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-gray-400" data-testid="no-time">
              {noTime > 0 && <span>{noTime.toLocaleString("he-IL")} תמונות בלי שעת צילום (מוצגות אחרי התמונה שלפניהן לפי שם)</span>}
              <Button type="button" size="sm" variant="outline" className={btn} onClick={() => readTimes(data, { again: true })} data-testid="reread-times">
                קריאת זמנים מחדש
              </Button>
            </div>
          )}
          {dating && (
            <Progress done={dating.done} total={dating.total} testId="dating">
              מסדר את התמונות לפי שעת הצילום
            </Progress>
          )}
          {scan && (
            <Progress done={scan.done} total={scan.total} testId="scan">
              סורק תמונות
            </Progress>
          )}
          {(scan || dating) && <p className="text-[11px] text-gray-500">ממשיך ברקע גם כשעוברים לדף אחר (פס למטה במסך).</p>}
          {work?.phase === "error" && <p className="text-sm text-red-400">העיבוד נעצר: {work.error}</p>}
          {askWhose && <LoadedWhoseMaterials eventId={eventId} count={data.items.length} onClose={() => setAskWhose(false)} />}
        </section>
        <section className={card} data-testid="photo-options">
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              className="mt-1 w-4 h-4 accent-current"
              checked={data.timeOrder !== false}
              onChange={(e) => {
                const on = e.target.checked;
                setData({ ...data, timeOrder: on });
                save({ timeOrder: on });
              }}
              data-testid="time-order"
            />
            <span className="text-sm text-gray-300">
              <b className="text-white">סידור לפי שעת צילום</b> · התמונות של כל הצלמים על ציר זמן אחד. כבוי: לפי תיקייה ושם קובץ. סט שסידרתם בגרירה נשאר בסדר שלכם.
            </span>
          </label>
          <label className="flex items-start gap-3 cursor-pointer">
            <input type="checkbox" className="mt-1 w-4 h-4" checked={labelsOn} onChange={(e) => toggleLabels(e.target.checked)} data-testid="labels-on" />
            <span className="text-sm text-gray-300">
              <b className="text-white">שיוך לסטים לפי צבע מלייטרום</b> · תמונה שסומנה בצבע בלייטרום נכנסת לסט של הצבע, ותמונה בלי צבע לסט של "בלי צבע" (רק תמונות שעוד אין להן סט, ולא תיקיות הטופ).
            </span>
          </label>
          {/* Which colour goes to which set, shown always (Avira, 2026-11-02, the owner's request); changed under "שינוי הצבעים". */}
          <div className="flex flex-wrap gap-2 pr-7" data-testid="label-legend">
            {LABELS.map((c) => (
              <span key={c} className="inline-flex items-center gap-1.5 rounded-full border border-gray-700 px-2.5 py-0.5 text-xs text-gray-300">
                <span className={`w-2.5 h-2.5 rounded-full ${LABEL_DOT[c]}`} />
                {LABEL_NAMES[c]} ← {labelMap[c] || "בלי סט"}
              </span>
            ))}
          </div>
          {labelsOn && (
            <div className="space-y-2" data-testid="label-map">
              <div className="flex flex-wrap items-center gap-2">
                {LABELS.map((c) => (
                  <span key={c} className="inline-flex items-center gap-1.5 rounded-full border border-gray-700 px-3 py-1 text-xs text-gray-300">
                    <span className={`w-2.5 h-2.5 rounded-full ${LABEL_DOT[c]}`} />
                    {LABEL_NAMES[c]}: {labelMap[c] || "בלי סט"} <span className="text-gray-500">{labelCounts[c] || 0}</span>
                  </span>
                ))}
                <Button type="button" size="sm" variant="outline" className={btn} onClick={() => setShowLabelMap((v) => !v)}>
                  {showLabelMap ? "סגירה" : "שינוי הצבעים"}
                </Button>
                <Button type="button" size="sm" className="bg-brand-400 hover:bg-brand-500 text-brand-fg" onClick={() => applyLabels(data)} data-testid="labels-apply">
                  החלה עכשיו
                </Button>
              </div>
              {labeled === 0 && data.items.every((i) => i.label !== undefined) && (
                <p className="text-xs text-gray-500">לא נמצאו צבעים בקבצים. בייצוא מלייטרום, תחת Metadata, בחרו "All Metadata" (או "All Except Camera Raw Info") כדי שהצבע יישמר בקובץ.</p>
              )}
              {showLabelMap && (
                <div className="flex flex-wrap gap-3">
                  {LABELS.map((c) => (
                    <label key={c} className="flex flex-col gap-1 text-xs text-gray-400 min-w-[140px]">
                      <span className="inline-flex items-center gap-1.5">
                        <span className={`w-2.5 h-2.5 rounded-full ${LABEL_DOT[c]}`} />
                        {LABEL_NAMES[c]}
                      </span>
                      <select value={labelMap[c] || ""} onChange={(e) => saveLabelMap({ ...labelMap, [c]: e.target.value })} className="rounded-md bg-gray-800 border border-gray-700 text-white px-2 py-1.5" data-testid={`label-${c}`}>
                        <option value="">בלי סט</option>
                        {data.sets.map((x) => (
                          <option key={x.id} value={x.name}>
                            {x.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {!topDone && topFolders.length > 0 && (
        <section className={`${card} border-brand-400/50`} data-testid="top-ask">
          <b className="text-white">
            מצאתי {topFolders.length === 1 ? "תיקיית טופ" : "תיקיות טופ"}: {topFolders.map((f) => `${f} (${data.items.filter((i) => i.folder === f).length})`).join(", ")}. לשייך אותן לסט "טיזר"?
          </b>
          {topCopies.length > 0 && (
            <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
              <input type="checkbox" checked={hideTopCopies} onChange={(e) => setHideTopCopies(e.target.checked)} /> להסתיר מהזוג {topCopies.length} עותקים כפולים (אותה תמונה ביותר מתיקיית טופ אחת)
            </label>
          )}
          <div className="flex gap-2">
            <Button type="button" onClick={assignTop} className="bg-brand-400 hover:bg-brand-500 text-brand-fg" data-testid="top-yes">
              כן, לשייך לטיזר
            </Button>
            <Button type="button" variant="outline" onClick={markTopDone} className={btn} data-testid="top-no">
              לא
            </Button>
          </div>
        </section>
      )}

      <div className={pair}>
        {coverItem && <CoverPreview src={thumb(coverItem.key, "l")} pos={data.coverPos || { x: 50, y: 50 }} coupleName={coupleName} onChange={(p) => save({ coverPos: p })} />}

        <section className={card}>
          <h2 className="text-lg font-semibold text-white">סטים</h2>
          <div className="flex flex-wrap gap-2" data-testid="sets">
            {data.sets.map((s, i) => (
              <span key={s.id} className="inline-flex items-center gap-1 rounded-full border border-brand-400/40 bg-brand-400/5 py-1 pr-3 pl-1 text-sm text-white">
                <b className="font-medium">{s.name}</b>
                <span className="text-xs text-gray-500 font-mono">{count(s.id)}</span>
                <SetButton title="הזזה ימינה" onClick={() => moveSet(i, -1)}>›</SetButton>
                <SetButton title="הזזה שמאלה" onClick={() => moveSet(i, 1)}>‹</SetButton>
                <SetButton title="שינוי שם" onClick={() => renameSet(s)}>✎</SetButton>
                <SetButton title="מחיקה" onClick={() => deleteSet(s)}>×</SetButton>
              </span>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {PRESET_SETS.filter((p) => !data.sets.some((s) => s.name === p)).map((p) => (
              <button key={p} type="button" className={chip(false)} onClick={() => addSet(p)} data-testid={`preset-${p}`}>
                + {p}
              </button>
            ))}
            <Input value={newSet} onChange={(e) => setNewSet(e.target.value)} placeholder="שם לסט חדש" maxLength={40} className="bg-gray-800 border-gray-700 text-white w-44" onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addSet(newSet))} data-testid="new-set-name" />
            <Button type="button" size="sm" className="bg-brand-400 hover:bg-brand-500 text-brand-fg" disabled={!newSet.trim()} onClick={() => addSet(newSet)} data-testid="new-set-add">
              + הוספת סט
            </Button>
          </div>
          <p className="text-xs text-gray-500">טיפ: אפשר גם לבחור תמונות וללחוץ "+ סט חדש" בפס שלמטה, והן ייכנסו לסט החדש מיד.</p>
          {guestUrl && data.sets.length > 0 && (
            <div className="space-y-2 border-t border-gray-800 pt-3" data-testid="guest-sets">
              <p className="text-sm text-gray-200">
                סטים שהאורחים לא רואים <span className="text-xs text-gray-500">— הזוג רואה הכל; בקישור לאורחים הסטים המסומנים לא מופיעים בכלל.</span>
              </p>
              <div className="flex flex-wrap gap-2">
                {data.sets.map((s) => {
                  const off = guestOff.includes(s.id);
                  return (
                    <label key={s.id} className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm cursor-pointer ${off ? "border-amber-400 bg-amber-400/15 text-amber-300" : "border-gray-700 text-gray-300 hover:text-white"}`}>
                      <input type="checkbox" checked={off} onChange={() => toggleGuestSet(s.id)} data-testid="guest-set" data-set={s.id} />
                      {s.name}
                    </label>
                  );
                })}
              </div>
            </div>
          )}
          {data.studioAlbum?.configured && (
            <div className="space-y-1 border-t border-gray-800 pt-3" data-testid="studio-album">
              {data.studioAlbum.own ? (
                <p className="text-sm text-gray-300">בגלריה הזו יש תיקיית מחירון משלה, ולכן "בחירת אלבום" מציג אותה ולא את התיקייה הקבועה מההגדרות.</p>
              ) : (
                <label className="flex items-center gap-2 text-sm text-gray-200 cursor-pointer">
                  <input type="checkbox" checked={!data.studioSetOff} onChange={(e) => toggleStudioAlbum(e.target.checked)} data-testid="studio-album-on" />
                  להציג את המחירון הקבוע מההגדרות בסט "בחירת אלבום"
                  <span className="text-xs text-gray-500">
                    ({data.items.filter((i) => i.studio).length || "אין"} תמונות, בהגדרות גלריות ← "בחירת אלבום — תיקייה אחת לכל הגלריות")
                  </span>
                </label>
              )}
            </div>
          )}
        </section>
      </div>

      <section className={card}>
        <div className="flex flex-wrap gap-1.5" data-testid="photo-views">
          {[["all", "הכל"], ["unsorted", "ללא סט"], ...data.sets.map((s) => [s.id, s.name]), ["fav", "♥ מועדפי הזוג"], ["insta", "📷 לאינסטגרם"], ["hidden", "מוסתרות"]].map(([v, label]) => (
            <button
              key={v}
              type="button"
              className={chip(view === v)}
              onClick={() => {
                setView(v);
                setSelected(new Set());
              }}
              data-testid={`view-${v}`}
            >
              {data.sets.some((s) => s.id === v) && <SetDot name={label} />}
              {label} <span className="opacity-70">{count(v)}</span>
            </button>
          ))}
        </div>
        {folders.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5" data-testid="folder-views">
            <span className="text-xs text-gray-500">תיקיות מהקישור:</span>
            {folders.map((f) => {
              const st = folderState(f);
              return (
                <button
                  key={f}
                  type="button"
                  className={folderChip(view === `folder:${f}`, st.tone)}
                  onClick={() => {
                    setView(`folder:${f}`);
                    setSelected(new Set());
                  }}
                  title={st.title}
                  data-testid="folder-view"
                  data-state={st.tone}
                >
                  📁 {f} <span className="opacity-70">{st.total}</span>
                </button>
              );
            })}
          </div>
        )}
        {view === "fav" && favs.size > 0 && (
          <Button type="button" size="sm" className="bg-brand-400 hover:bg-brand-500 text-brand-fg" onClick={() => copyNames(favs)} data-testid="copy-fav-names">
            העתקת שמות הקבצים (לסינון בלייטרום)
          </Button>
        )}
        {view === "insta" && insta.size > 0 && (
          <Button type="button" size="sm" className="bg-brand-400 hover:bg-brand-500 text-brand-fg" onClick={() => copyNames(insta)} data-testid="copy-insta-names">
            העתקת שמות הקבצים (לאינסטגרם)
          </Button>
        )}
        {view === "insta" && <PublishTag limit={publishLimit} className="mr-2" />}
        <div className="flex flex-wrap items-center gap-3 rounded-lg bg-gray-800/40 px-3 py-2 text-sm" data-testid="select-bar">
          <label className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 whitespace-nowrap ${mixedView ? "border-brand-400 text-brand-300 cursor-pointer" : "border-gray-700 text-gray-500 opacity-60"}`} title={mixedView ? "" : 'עובד בתצוגת "הכל" ובתיקיות מהקישור'}>
            <input type="checkbox" checked={hideSorted} disabled={!mixedView} onChange={(e) => toggleHideSorted(e.target.checked)} data-testid="hide-sorted" />
            <span>
              הסתרת תמונות שכבר שויכו לסט
              {hideSorted && mixedView && <b data-testid="left-to-sort"> · נשארו {shown.length.toLocaleString("he-IL")}</b>}
            </span>
          </label>
          {/* Both lines keep their place, one of them unseen: a bar that got shorter with the first selected photo moved
              all the photos up, and the second click of a double click fell beside the photo (2026-12-24). */}
          <div className="grid items-center">
            <div className={`col-start-1 row-start-1 flex flex-wrap items-center gap-3 ${anySelected ? "invisible" : ""}`}>
              <span className="text-gray-400">לחיצה בוחרת תמונה. Shift+לחיצה בוחרת טווח, למשל כל ההתארגנות מהתמונה הראשונה עד האחרונה. לחיצה כפולה פותחת את התמונה בגדול.{canArrange && " גרירה מזיזה תמונה למקום אחר בסדר, ואם בחרתם כמה, כולן זזות יחד."}</span>
              {shown.length > 0 && (
                <Button type="button" size="sm" variant="outline" className={btn} onClick={() => setSelected(new Set(shown.map((i) => i.key)))} data-testid="select-all">
                  בחירת כל {shown.length.toLocaleString("he-IL")}
                </Button>
              )}
            </div>
            <div className={`col-start-1 row-start-1 flex flex-wrap items-center gap-3 ${anySelected ? "" : "invisible"}`}>
              <b className="text-white">נבחרו {selected.size.toLocaleString("he-IL")}</b>
              <span className="text-gray-400">השיוך בפס שבתחתית המסך. אפשר להמשיך לגלול ולבחור.{canArrange && " גרירה של אחת מהן מזיזה את כולן יחד."}</span>
            </div>
          </div>
          {byHandNow && (
            <span className="inline-flex flex-wrap items-center gap-2" data-testid="by-hand">
              <span className="text-brand-300">{group === null ? "התמונות האלה מסודרות בסדר שלכם" : "הסט מסודר בסדר שלכם"} · {savingOrder > 0 ? "שומר…" : "נשמר ✓"}</span>
              <Button type="button" size="sm" variant="outline" className={btn} onClick={backToAuto} data-testid="auto-order">
                חזרה לסדר הרגיל
              </Button>
            </span>
          )}
          {group === undefined && mixedView && shown.length > 1 && <span className="text-gray-500">כדי לסדר תמונות בגרירה, פותחים סט מהשורה למעלה.</span>}
        </div>
        {hideSorted && mixedView && shown.length === 0 && count(view) > 0 && (
          <p className="py-6 text-center text-sm text-gray-400" data-testid="all-sorted">
            כל התמונות כאן כבר שויכו לסטים (או הוסתרו מהזוג). כדי לראות אותן: לחיצה על סט למעלה, או ביטול הסימון "הסתרת תמונות שכבר שויכו לסט".
          </p>
        )}
        <div ref={drag.gridRef} className="relative grid gap-1.5" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(118px, 1fr))" }} data-testid="admin-photos">
          {shown.map((p) => (
            <button
              type="button"
              key={p.key}
              // Already in a set, among photos of other sets: a frame in the set's colour (Avira, 2026-12-24; it was grey
              // before). A selected photo has a white line around it, which no set has.
              className={`relative aspect-square overflow-hidden rounded-md bg-black ${p.set && mixedView ? "border-[5px]" : "border-2 border-transparent"} ${selected.has(p.key) ? "outline outline-[3px] outline-white" : ""} ${drag.moving?.has(p.key) ? "opacity-40" : ""}`}
              style={p.set && mixedView ? { borderColor: setColor(setName(p.set)).frame } : undefined}
              {...drag.cell(p.key)}
              onClick={(e) => click(p.key, e)}
              // Two clicks select and unselect: the selection stays as it was, and the photo opens big.
              onDoubleClick={() => setViewKey(p.key)}
              title={p.name}
              data-testid="admin-photo"
              data-key={p.key}
            >
              <img src={thumb(p.key)} alt="" loading="lazy" draggable={false} className={`w-full h-full object-cover ${p.hidden ? "opacity-30" : ""}`} />
              {selected.has(p.key) && <span className="absolute top-1 right-1 w-5 h-5 rounded-full bg-brand-400 text-brand-fg text-xs grid place-items-center font-bold">✓</span>}
              {data.cover === p.key && <span className="absolute top-1 left-1 text-brand-300 drop-shadow">★</span>}
              {favs.has(p.key) && <span className="absolute bottom-1 left-1.5 text-pink-400 drop-shadow">♥</span>}
              {insta.has(p.key) && (
                <span className="absolute top-1 left-6 text-sm drop-shadow" title="הזוג סימן לאינסטגרם">
                  📷
                </span>
              )}
              {p.set && mixedView && (
                <span className="absolute bottom-0 right-0 max-w-[calc(100%-1.6rem)] truncate rounded-tl-md px-1.5 text-[10px] font-semibold" style={{ background: setColor(setName(p.set)).frame, color: setColor(setName(p.set)).text }}>
                  {setName(p.set)}
                </span>
              )}
            </button>
          ))}
          {/* Where the dragged photos go in (placed by usePhotoDrag). */}
          <div ref={drag.lineRef} className="pointer-events-none absolute z-10 w-1 rounded-full bg-brand-400 shadow-[0_0_0_2px_rgba(0,0,0,0.6)]" style={{ display: "none" }} data-testid="drop-line" />
        </div>
      </section>

      {/* A sample wedding (0123) has no couple: no album and no face search. */}
      {!sample && <div className={pair}>
        <AlbumCard
          galleryId={galleryId}
          sketchUrl={coupleUrl ? `${coupleUrl}/sketch` : ""}
          albumUrl={coupleUrl && data.previewToken ? `${coupleUrl}/album?pt=${encodeURIComponent(data.previewToken)}` : ""}
          printUrl={coupleUrl && data.previewToken ? `${coupleUrl}/print?pt=${encodeURIComponent(data.previewToken)}` : ""}
        />

        <FaceCard
          galleryId={galleryId}
          on={data.faceSearch === true}
          total={data.items.filter((i) => !i.hidden).length}
          scanUrl={coupleUrl && data.previewToken ? `${coupleUrl}/faces?pt=${encodeURIComponent(data.previewToken)}` : ""}
          guestUrl={guestUrl}
          coupleName={coupleName}
          onToggle={async (on) => {
            setData({ ...data, faceSearch: on });
            return save({ faceSearch: on });
          }}
        />
      </div>}

      {viewKey && (
        <PhotoViewer
          items={shown}
          index={shown.findIndex((p) => p.key === viewKey)}
          bigUrl={(key) => thumb(key, "l")}
          smallUrl={(key) => thumb(key)}
          cover={data.cover}
          describe={(p) =>
            [p.name, p.folder && `תיקייה: ${p.folder}`, p.set && `סט: ${setName(p.set)}`, p.hidden && "מוסתרת מהזוג", favs.has(p.key) && "♥ הזוג סימן"]
              .filter(Boolean)
              .join(" · ")
          }
          onMove={(i) => setViewKey(shown[i].key)}
          onClose={() => setViewKey(null)}
          onCover={async (key) => {
            const d = await save({ cover: key });
            if (d?.cover === key) toast.success("נקבעה תמונת שער");
            else toast.error("תמונת השער לא נשמרה. נסו שוב.");
          }}
        />
      )}

      {selected.size > 0 && (
        <>
          <div style={{ height: 150 }} aria-hidden="true" />
          <div ref={selDockRef} className={`fixed bottom-0 inset-x-0 z-40 border-t border-gray-700 bg-gray-950/95 backdrop-blur p-3 ${dockLive ? "" : "pointer-events-none"}`} data-testid="sel-dock">
            <div className="max-w-5xl mx-auto space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-white">נבחרו {selected.size.toLocaleString("he-IL")} תמונות · שיוך לסט:</b>
                <div className="flex flex-wrap gap-1.5">
                  {canArrange && selected.size < shown.length && (
                    <>
                      <Button type="button" size="sm" variant="outline" className={btn} onClick={() => moveSelected(true)} data-testid="move-start">
                        העברה להתחלה
                      </Button>
                      <Button type="button" size="sm" variant="outline" className={btn} onClick={() => moveSelected(false)} data-testid="move-end">
                        העברה לסוף
                      </Button>
                    </>
                  )}
                  {view === "hidden" ? (
                    <Button type="button" size="sm" variant="outline" className={btn} onClick={() => patchSelected({ hidden: false })} data-testid="show-selected">
                      הצגה לזוג
                    </Button>
                  ) : (
                    <Button type="button" size="sm" variant="outline" className={btn} onClick={() => patchSelected({ hidden: true })} data-testid="hide-selected">
                      הסתרה מהזוג
                    </Button>
                  )}
                  {oneSelected && (
                    <Button type="button" size="sm" className="bg-brand-400 hover:bg-brand-500 text-brand-fg" onClick={() => save({ cover: oneSelected }).then(() => setSelected(new Set()))} data-testid="set-cover">
                      ★ תמונת שער
                    </Button>
                  )}
                  <Button type="button" size="sm" variant="outline" className={btn} onClick={() => setSelected(new Set())} title="Esc">
                    ניקוי הבחירה
                  </Button>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {data.sets.map((st, i) => (
                  <button key={st.id} type="button" className={chip(false)} onClick={() => patchSelected({ set: st.id })} data-testid="assign-chip" data-set={st.id}>
                    {i < 9 && <kbd className="ml-1 rounded bg-gray-800 px-1 text-xs">{i + 1}</kbd>}
                    <SetDot name={st.name} />
                    {st.name} <span className="opacity-60">{count(st.id)}</span>
                  </button>
                ))}
                <button type="button" className={chip(false)} onClick={() => patchSelected({ set: null })} data-testid="assign-none">
                  <kbd className="ml-1 rounded bg-gray-800 px-1 text-xs">0</kbd>בלי סט
                </button>
                {dockSet === null ? (
                  <button type="button" className={`${chip(false)} border-dashed`} onClick={() => setDockSet(view.startsWith("folder:") ? view.slice(7) : "")} data-testid="dock-new-set">
                    + סט חדש
                  </button>
                ) : (
                  // Not a <form>: the editor may sit inside the gallery's own form.
                  <span className="inline-flex items-center gap-2" role="group" aria-label="סט חדש">
                    <Input
                      autoFocus
                      value={dockSet}
                      onChange={(e) => setDockSet(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          setFromSelected(dockSet);
                        }
                        if (e.key === "Escape") {
                          e.stopPropagation();
                          setDockSet(null);
                        }
                      }}
                      placeholder="שם הסט"
                      maxLength={40}
                      className="bg-gray-800 border-brand-400 text-white w-48 h-8"
                      data-testid="dock-new-set-name"
                    />
                    <Button type="button" size="sm" className="bg-brand-400 hover:bg-brand-500 text-brand-fg" disabled={!dockSet.trim()} onClick={() => setFromSelected(dockSet)} data-testid="dock-new-set-save">
                      יצירה ושיוך
                    </Button>
                    <Button type="button" size="sm" variant="outline" className={btn} onClick={() => setDockSet(null)}>
                      ביטול
                    </Button>
                  </span>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// Why the print shop's link gives no files now (the films Worker's `paused`, fix plan P55).
const PRINT_PAUSED = {
  album_open: "הקישור מושהה: האלבום פתוח לעריכה אצל הזוג. הוא יחזור לעבוד כשהזוג ישלח את האלבום שוב.",
  pages_changed: "הקישור מושהה: הזוג שלח מספר דפים שונה מההזמנה ששולמה. אשרו את מספר הדפים החדש בהזמנת האלבום.",
};

/** The couple's album: how far they got, and (once sent) reopening it for changes. */
function AlbumCard({ galleryId, albumUrl, sketchUrl, printUrl }) {
  const [info, setInfo] = useState(undefined);
  const [order, setOrder] = useState(null);
  // A sent album whose order was not made (fix plan P57: the send failed half way; the couple's "להמשך ההזמנה" makes it).
  const [orderMissing, setOrderMissing] = useState(false);
  // The couple's answer to the sketch (§12קצח).
  const [sketch, setSketch] = useState(null);
  // Built chapter by chapter (0126): the studio may start it over.
  const [guided, setGuided] = useState(false);
  const [shopLink, setShopLink] = useState("");
  // The link's dates and state (fix plan P55): made, ends 30 days on (renewable), passed, paused.
  const [shop, setShop] = useState(null);
  // Album photos the studio hid since: the print shop still gets them (D15), so the studio is told.
  const [hiddenInAlbum, setHiddenInAlbum] = useState(0);
  const load = () => {
    filmsApi("GET", `/api/admin/galleries/${galleryId}/album`)
      .then((r) => {
        setInfo(r.summary);
        setGuided(r.album?.guided === true);
        setOrder(r.order || null);
        setOrderMissing(Boolean(r.orderMissing));
        setSketch(r.sketch || null);
      })
      .catch(() => setInfo(null));
    filmsApi("GET", `/api/admin/galleries/${galleryId}/print-link`)
      .then((r) => {
        setShopLink(r.url || "");
        setShop(r);
        setHiddenInAlbum(r.hiddenInAlbum || 0);
      })
      .catch(() => {});
  };
  const makeShopLink = async () => {
    try {
      const r = await filmsApi("POST", `/api/admin/galleries/${galleryId}/print-link`);
      setShopLink(r.url);
      setShop(r);
      setHiddenInAlbum(r.hiddenInAlbum || 0);
      copyText(r.url).then((ok) => ok && toast.success("הקישור הועתק. אפשר לשלוח אותו לבית הדפוס."));
    } catch (e) {
      toast.error(e.message);
    }
  };
  // The same link for 30 more days from today (D12(1)).
  const renewShopLink = async () => {
    try {
      const r = await filmsApi("POST", `/api/admin/galleries/${galleryId}/print-link`, { renew: true });
      setShopLink(r.url);
      setShop(r);
      toast.success(`הקישור חודש עד ${formatDateShort(r.expiresAt)}`);
    } catch (e) {
      toast.error(e.message);
    }
  };
  const revokeShopLink = async () => {
    if (!(await confirmDialog("לבטל את הקישור? מי שקיבל אותו לא יוכל להוריד יותר."))) return;
    try {
      await filmsApi("DELETE", `/api/admin/galleries/${galleryId}/print-link`);
      setShopLink("");
      setShop(null);
      toast.success("הקישור בוטל");
    } catch (e) {
      toast.error(e.message);
    }
  };
  useEffect(() => {
    load();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- loads once per key; the loader is a plain function recreated every render (listing it would refetch every render)
  }, [galleryId]);
  const unlock = async () => {
    if (!(await confirmDialog("לפתוח את האלבום לעריכה מחדש? הזוג יוכל לשנות אותו ולשלוח שוב. קישור בית הדפוס יושהה עד שישלחו שוב."))) return;
    try {
      const r = await filmsApi("POST", `/api/admin/galleries/${galleryId}/album/unlock`);
      setInfo(r.summary);
      if (r.printPaused) setShop((x) => (x ? { ...x, paused: "album_open" } : x));
      toast.success(r.warning ? `האלבום נפתח לעריכה. ${r.warning}` : "האלבום נפתח לעריכה");
    } catch (e) {
      toast.error(e.message);
    }
  };
  // The couple's album back to empty pages (docs/FEATURES.md §12קעו): only while it is not sent.
  const startOver = async () => {
    const ok = await confirmDialog({
      title: "להתחיל את האלבום של הזוג מחדש?",
      message: `${info.photos === 1 ? "התמונה שבאלבום תצא" : `${info.photos} התמונות שבאלבום ייצאו`} מהדפים, והלב שלהן יירד (אם הזוג כבר לחץ "סיימנו לבחור", הלבבות נשארים). אי אפשר לשחזר. התמונות עצמן נשארות בגלריה.`,
      confirmText: "להתחיל מחדש",
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await filmsApi("POST", `/api/admin/galleries/${galleryId}/album/reset`);
      setInfo(r.summary);
      toast.success("האלבום ריק. הזוג יכול להתחיל מחדש.");
    } catch (e) {
      toast.error(e.message);
    }
  };
  return (
    <section className={card} data-testid="album-card">
      <h2 className="text-lg font-semibold text-white">האלבום של הזוג</h2>
      {info === undefined ? (
        <p className="text-sm text-gray-400">טוען…</p>
      ) : info === null ? (
        <p className="text-sm text-gray-400">הזוג עוד לא התחיל לעצב. הכפתור "עיצוב האלבום" מופיע להם בגלריה.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-4 text-sm text-gray-300">
            {info.status === "submitted" ? (
              <span className="rounded-full border border-green-500/30 bg-green-500/10 px-2 py-0.5 text-green-300">נשלח ב-{new Date(info.submittedAt).toLocaleDateString("he-IL")}</span>
            ) : (
              <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-amber-300">בעבודה אצל הזוג</span>
            )}
            <span>{info.spreads === 1 ? "דף אחד" : `${info.spreads} דפים`}</span>
            <span>{info.photos} תמונות</span>
            {info.extraSpreads > 0 && (
              <b className="text-amber-300">
                {info.extraSpreads} דפים נוספים
                {/* No price when the studio set none (fix plan P53: never a number from the code). */}
                {info.extraCost !== null && info.extraCost !== undefined ? ` · +${info.extraCost} ₪` : " · לא הוגדר מחיר לדף נוסף"}
              </b>
            )}
            {info.empty > 0 && <span className="text-gray-500">{info.empty} משבצות ריקות</span>}
          </div>
          {info.status === "submitted" && <SketchAnswer sketch={sketch} />}
          {order && (
            <p className="text-sm text-gray-300" data-testid="album-order-line">
              כשהזוג שלח את האלבום נפתחה הזמנת אלבום, והם ממשיכים בה לבחירת מוצר, כריכה ותשלום.{" "}
              <Link to={`/AlbumOrders/${order.id}`} className="text-brand-400 hover:underline">
                להזמנה
              </Link>
            </p>
          )}
          {orderMissing && (
            <p className="text-sm text-amber-300" data-testid="album-order-missing">
              הזוג שלח את האלבום אבל הזמנת האלבום עוד לא נפתחה. היא תיפתח כשהזוג ילחץ "להמשך ההזמנה" בעמוד האלבום.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {/* A page with the sent pages only, to show the couple (§12קצז). */}
            {sketchUrl && info.status === "submitted" && (
              <Button
                type="button"
                size="sm"
                className="bg-brand-400 hover:bg-brand-500 text-brand-fg"
                onClick={async () => {
                  if (await copyText(sketchUrl)) toast.success("הקישור לסקיצה הועתק. אפשר לשלוח אותו לזוג.");
                }}
                data-testid="sketch-link"
              >
                קישור לסקיצה לזוג
              </Button>
            )}
            {albumUrl && (
              <Button asChild size="sm" variant="outline" className={btn}>
                <a href={albumUrl} target="_blank" rel="noopener noreferrer" data-testid="open-album">
                  צפייה באלבום
                </a>
              </Button>
            )}
            {/* The album as the couple sent it, changed by the studio (§12קעז): the order and its pages stay. */}
            {albumUrl && info.status === "submitted" && (
              <Button asChild size="sm" variant="outline" className={btn}>
                <a href={`${albumUrl}&edit=1`} target="_blank" rel="noopener noreferrer" data-testid="edit-album">
                  עריכת הסקיצה
                </a>
              </Button>
            )}
            {printUrl && (
              <Button asChild size="sm" variant="outline" className={btn}>
                <a href={printUrl} target="_blank" rel="noopener noreferrer" data-testid="open-print">
                  הורדה לדפוס (300DPI)
                </a>
              </Button>
            )}
            {info.status === "submitted" && (
              <Button type="button" size="sm" variant="outline" className={btn} onClick={unlock} data-testid="unlock-album">
                פתיחה לעריכה מחדש
              </Button>
            )}
            {guided && info.status !== "submitted" && info.photos > 0 && (
              <Button type="button" size="sm" variant="outline" className="border-red-500/40 bg-gray-800 text-red-300 hover:bg-gray-700" onClick={startOver} data-testid="reset-album">
                להתחיל מחדש
              </Button>
            )}
          </div>
          <div className="space-y-2 border-t border-gray-800 pt-3" data-testid="print-link-card">
            <b className="text-sm text-white">קישור לבית הדפוס</b>
            <p className="text-xs text-gray-500">
              קישור פרטי לבית הדפוס: מוריד את דפי האלבום כפי שהזוג שלח אותו, באיכות מלאה, בלי סיסמה ובלי לראות שום דבר אחר מהגלריה. עובד 30 יום מיצירתו (אפשר לחדש), גם אחרי שהגלריה נסגרת לזוג.
            </p>
            {shopLink && shop?.expiresAt && (
              <p className={`text-xs ${shop.expired ? "text-red-300" : "text-gray-400"}`} data-testid="print-link-dates">
                {shop.createdAt ? `נוצר ${formatDateShort(shop.createdAt)} · ` : ""}
                {shop.expired ? `פג ב-${formatDateShort(shop.expiresAt)}` : `בתוקף עד ${formatDateShort(shop.expiresAt)}`}
              </p>
            )}
            {shopLink && PRINT_PAUSED[shop?.paused] && (
              <p className="text-xs text-amber-300" data-testid="print-link-paused">
                {PRINT_PAUSED[shop.paused]}
              </p>
            )}
            {hiddenInAlbum > 0 && (
              <p className="text-xs text-amber-300" data-testid="print-hidden-warning">
                {hiddenInAlbum === 1 ? "תמונה אחת באלבום מוסתרת" : `${hiddenInAlbum} תמונות באלבום מוסתרות`} בגלריה. בית הדפוס עדיין יקבל אותן כחלק מהאלבום. כדי להוציא אותן, פתחו את האלבום לעריכה והחליפו אותן.
              </p>
            )}
            {shopLink ? (
              <div className="flex flex-wrap gap-2 items-center">
                <div className="flex-1 min-w-[240px] truncate rounded-lg border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-gray-300" dir="ltr" data-testid="print-link">
                  {shopLink}
                </div>
                <Button type="button" size="sm" className="bg-brand-400 hover:bg-brand-500 text-brand-fg" onClick={() => copyText(shopLink).then((ok) => ok && toast.success("הקישור הועתק"))}>
                  העתקה
                </Button>
                <Button type="button" size="sm" variant="outline" className={btn} onClick={renewShopLink} data-testid="print-link-renew">
                  חידוש ל-30 יום
                </Button>
                <Button type="button" size="sm" variant="outline" className="border-red-500/40 bg-gray-800 text-red-300 hover:bg-gray-700" onClick={revokeShopLink} data-testid="print-link-revoke">
                  ביטול הקישור
                </Button>
              </div>
            ) : info.status === "submitted" ? (
              <Button type="button" size="sm" variant="outline" className={btn} onClick={makeShopLink} data-testid="print-link-create">
                יצירת קישור לבית הדפוס
              </Button>
            ) : (
              <p className="text-xs text-gray-500" data-testid="print-link-not-sent">
                אפשר ליצור קישור לבית הדפוס אחרי שהזוג שולח את האלבום.
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/**
 * Guest face search: guests take a selfie and get only the photos they are in. The scan runs in the
 * studio's browser on the films site (a new tab, as the studio); only numbers are stored, and the
 * server deletes them when this is switched off, when the gallery is deleted, and nightly once the
 * gallery closes.
 */
function FaceCard({ galleryId, on, total, scanUrl, guestUrl, coupleName, onToggle }) {
  const [meta, setMeta] = useState(null);
  const load = () =>
    filmsApi("GET", `/api/admin/galleries/${galleryId}/faces`)
      .then(setMeta)
      .catch(() => setMeta(null));
  useEffect(() => {
    load();
    // Coming back from the scanning tab shows the new count.
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- loads once per key; the loader is a plain function recreated every render (listing it would refetch every render)
  }, [galleryId]);
  const toggle = async (next) => {
    if (!next && !(await confirmDialog("לכבות את החיפוש לפי פנים? נתוני הפנים של הגלריה יימחקו, והדף לאורחים יפסיק לעבוד."))) return;
    await onToggle(next);
    load();
  };
  // The server counts by photo keys (fix plan P68): photos shown and scanned, and what is left. A server without
  // those numbers: the old estimate from the totals.
  const keyed = typeof meta?.left === "number";
  const scanned = keyed ? meta.scanned : (meta?.photos ?? 0);
  const shown = keyed ? meta.visible : total;
  const left = keyed ? meta.left : Math.max(0, total - scanned);
  const link = guestUrl ? `${guestUrl}/me` : "";
  return (
    <section className={card} data-testid="face-card">
      <label className="flex items-start gap-3 cursor-pointer">
        <input type="checkbox" className="mt-1 w-4 h-4" checked={on} onChange={(e) => toggle(e.target.checked)} data-testid="face-on" />
        <span className="text-sm text-gray-300">
          <b className="text-white">זיהוי פנים לאורחים</b> · כל אורח מצלם סלפי ומקבל רק את התמונות שבהן הוא מופיע. הסריקה רצה במחשב שלכם והסלפי נבדק בטלפון של האורח: התמונות והסלפי לא נשלחים לשום חברה חיצונית, ונשמרים רק מספרים (לא תמונות של פנים).
        </span>
      </label>
      {!on && meta?.offBecauseDeleted && (
        <p className="text-sm text-amber-300" data-testid="face-off-deleted">
          זיהוי הפנים כובה כי הנתונים נמחקו — הדליקו וסרקו מחדש.
        </p>
      )}
      {on && (
        <>
          {meta === null ? (
            <p className="text-sm text-gray-400">טוען…</p>
          ) : left > 0 ? (
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm text-amber-300" data-testid="face-status">
                נסרקו {scanned.toLocaleString("he-IL")} מתוך {shown.toLocaleString("he-IL")} תמונות.
                {scanned === 0 && " עד הסריקה, אורחים יראו שהחיפוש עוד לא מוכן."}
              </span>
              {scanUrl && (
                <Button asChild size="sm" className="bg-brand-400 hover:bg-brand-500 text-brand-fg">
                  <a href={scanUrl} target="_blank" rel="noopener noreferrer" data-testid="face-scan">
                    {scanned ? "המשך סריקה" : "סריקת פנים"}
                  </a>
                </Button>
              )}
              <span className="text-xs text-gray-500">נפתחת לשונית חדשה; השאירו אותה פתוחה עד הסוף. אם נעצר, זה ממשיך מאותו מקום.</span>
            </div>
          ) : (
            <p className="text-sm text-green-300" data-testid="face-ready">
              ✓ כל התמונות נסרקו · נמצאו {(meta.faces ?? 0).toLocaleString("he-IL")} פנים
            </p>
          )}
          {link && (
            <div className="space-y-2 border-t border-gray-800 pt-3">
              <b className="text-sm text-white">הקישור לאורחים</b>
              <div className="flex flex-wrap gap-2 items-center">
                <div className="flex-1 min-w-[240px] truncate rounded-lg border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-gray-300" dir="ltr" data-testid="face-guest-link">
                  {link}
                </div>
                <Button type="button" size="sm" variant="outline" className={btn} onClick={() => copyText(link).then((ok) => ok && toast.success("הקישור לאורחים הועתק"))}>
                  העתקה
                </Button>
                <Button asChild size="sm" variant="outline" className={btn}>
                  <a href={`https://wa.me/?text=${encodeURIComponent(`מצאו את התמונות שלכם מהחתונה של ${coupleName}: ${link}`)}`} target="_blank" rel="noopener noreferrer">
                    שליחה בוואטסאפ
                  </a>
                </Button>
              </div>
              <p className="text-xs text-gray-500">שלחו לזוג כדי שיעבירו לאורחים, או הדפיסו כ-QR לשולחנות. כל אורח מאשר לפני הסלפי, ונתוני הפנים נמחקים כשהגלריה נסגרת.</p>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function SetButton({ title, onClick, children }) {
  return (
    <button type="button" title={title} onClick={onClick} className="px-1 text-gray-400 hover:text-white">
      {children}
    </button>
  );
}

/**
 * How the cover sits on a computer screen and on a phone. Click or drag on the photo to choose
 * the point that stays in view (the couple's names sit over it).
 */
function CoverPreview({ src, pos, coupleName, onChange }) {
  const [p, setP] = useState(pos);
  const dragging = useRef(false);
  useEffect(() => setP(pos), [pos.x, pos.y]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    setP({ x: Math.round(Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100))), y: Math.round(Math.max(0, Math.min(100, ((e.clientY - r.top) / r.height) * 100))) });
  };
  const frame = (cls, label) => (
    <div className="flex flex-col items-center gap-1 text-xs text-gray-500">
      <div className={`relative overflow-hidden bg-cover bg-no-repeat grid place-items-center border border-gray-700 ${cls}`} style={{ backgroundImage: `url(${src})`, backgroundPosition: `${p.x}% ${p.y}%` }}>
        <div className="absolute inset-0 bg-gradient-to-b from-black/10 to-black/45" />
        <b className="relative text-white font-light drop-shadow">{coupleName}</b>
      </div>
      {label}
    </div>
  );
  return (
    <section className={card} data-testid="cover-preview">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-white">תמונת השער</h2>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={btn}
          onClick={() => {
            setP({ x: 50, y: 50 });
            onChange({ x: 50, y: 50 });
          }}
        >
          איפוס למרכז
        </Button>
      </div>
      <p className="text-xs text-gray-500">לחצו או גררו על התמונה כדי לבחור איזה חלק שלה יישאר במרכז. בצד: איך זה ייראה במחשב ובטלפון. את התמונה עצמה בוחרים עם ★ בתמונות למטה.</p>
      <div className="grid gap-4 md:grid-cols-[1fr_1.4fr] items-start [&>*]:min-w-0">
        <div
          className="relative cursor-crosshair touch-none rounded-lg overflow-hidden bg-black"
          onPointerDown={(e) => {
            dragging.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            pick(e);
          }}
          onPointerMove={(e) => dragging.current && pick(e)}
          onPointerUp={() => {
            dragging.current = false;
            onChange(p);
          }}
          data-testid="cover-pick"
        >
          <img src={src} alt="" draggable={false} className="block w-full max-h-[360px] object-contain select-none" />
          <span className="absolute w-5 h-5 -ml-2.5 -mt-2.5 rounded-full border-[3px] border-white shadow" style={{ left: `${p.x}%`, top: `${p.y}%` }} />
        </div>
        {/* Wraps on a phone (2026-11-09): side by side the two previews were 426px, and the whole gallery page moved
            sideways with its text cut. */}
        <div className="flex flex-wrap items-end gap-4 min-w-0">
          {frame("w-[300px] max-w-full aspect-[16/10] rounded-lg text-xl", "מחשב")}
          {frame("w-[110px] aspect-[9/19.5] rounded-2xl text-sm", "טלפון")}
        </div>
      </div>
    </section>
  );
}
