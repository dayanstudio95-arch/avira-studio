import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { ArchiveRestore, FolderDown, ImageIcon, Loader2, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { filmsApi, FILMS_BASE_URL } from "@/lib/filmsApi";
import { connectDrive, driveQuota, driveStatus, isOpen, startUpload } from "@/lib/driveUpload";
import { filesFromDrop, filesFromInput } from "@/lib/droppedFiles";
import { addPicked, photosText, planUpload, sizeText } from "@/lib/driveUploadPlan";
import { formatDateShort } from "@/lib/dates";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { DriveJobButtons, DriveJobProgress } from "@/components/DriveUploadPill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

// "חתונה לדוגמה" on a photographer's page (Avira, 2026-12-26, the owner's request; 0123): his nice photos of an old
// wedding — they were on Pixieset — added straight to the page. It is a gallery with `sample`, so its photos go through
// the same Google Drive upload, but it belongs to no couple: not in the galleries list, no link, nothing to send. The
// whole of it shows on the page (only the photos meant to be seen are uploaded).

const inputCls = "bg-gray-800 border-gray-700 text-white";
const btn = "border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700";

function Details({ value, onChange }) {
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <label className="space-y-1 text-xs text-gray-400">
        שמות הזוג (בדף יופיעו רק שמות פרטיים)
        <Input value={value.coupleName} maxLength={120} onChange={set("coupleName")} placeholder="נועה ואיתי" className={inputCls} data-testid="sample-names" />
      </label>
      <label className="space-y-1 text-xs text-gray-400">
        אולם (לא חובה)
        <Input value={value.venue} maxLength={120} onChange={set("venue")} placeholder="שפיים" className={inputCls} data-testid="sample-venue" />
      </label>
      <label className="space-y-1 text-xs text-gray-400">
        תאריך (לא חובה, בדף: חודש ושנה)
        <Input type="date" value={value.date} onChange={set("date")} className={inputCls} data-testid="sample-date" />
      </label>
    </div>
  );
}

/** The new sample: its details and its photos; the upload then runs in the background, as from a gallery's page. */
export function NewSample({ photographer, onMade, onClose }) {
  const location = useLocation();
  const [d, setD] = useState({ coupleName: "", venue: "", date: "" });
  const [drive, setDrive] = useState(null); // { connected } | { failed }
  const [free, setFree] = useState(null);
  const [picked, setPicked] = useState([]);
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  const [reading, setReading] = useState(false);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const folderInput = useRef(null);
  const filesInput = useRef(null);
  const plan = picked.length ? planUpload(picked) : null;

  useEffect(() => {
    let live = true;
    driveStatus()
      .then((s) => {
        if (!live) return;
        setDrive(s || { failed: true });
        if (s?.connected) driveQuota().then((q) => live && q?.limit && setFree(q.limit - q.used));
      })
      .catch(() => live && setDrive({ failed: true }));
    return () => {
      live = false;
    };
  }, []);

  const choose = async (files) => {
    setReading(true);
    try {
      const added = await files;
      if (!planUpload(added).count) toast.error("לא נמצאו תמונות (JPG, PNG, HEIC…)");
      else setPicked(addPicked(pickedRef.current, added));
    } catch {
      toast.error("לא הצלחנו לקרוא את התיקייה. גוררים אותה שוב, או בוחרים אותה מהמחשב.");
    } finally {
      setReading(false);
    }
  };

  const save = async () => {
    if (!d.coupleName.trim()) return toast.error("כתבו את שמות הזוג");
    if (!plan) return toast.error("גררו את התמונות של החתונה");
    if (free != null && free < plan.bytes) return toast.error(`אין מספיק מקום בדרייב: פנוי ${sizeText(free)}`);
    setBusy(true);
    try {
      const g = await filmsApi("POST", "/api/admin/galleries", { kind: "photos", sample: true, photographer, coupleName: d.coupleName, venue: d.venue, date: d.date });
      startUpload({ galleryId: g.id, coupleName: g.coupleName, date: d.date, plan, sample: photographer });
      onMade(g);
    } catch (e) {
      toast.error(e.message);
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-gray-700 bg-gray-950/50 p-4" data-testid="sample-form">
      <div className="text-sm font-semibold text-white">חתונה לדוגמה חדשה</div>
      <Details value={d} onChange={setD} />
      {!drive ? (
        <p className="flex items-center gap-2 text-sm text-gray-400">
          <Loader2 className="h-4 w-4 animate-spin" /> בודק את החיבור לגוגל דרייב…
        </p>
      ) : !drive.connected ? (
        <div className="space-y-2 text-sm text-amber-200">
          <p>{drive.failed ? "לא הצלחנו לבדוק את החיבור לגוגל דרייב. סוגרים ופותחים שוב." : "כדי להעלות תמונות צריך לחבר את הגוגל דרייב."}</p>
          {!drive.failed && (
            <Button variant="outline" className={btn} onClick={() => connectDrive(location.pathname).catch((e) => toast.error(e.message))}>
              חיבור לגוגל דרייב
            </Button>
          )}
        </div>
      ) : (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            choose(filesFromDrop(e.dataTransfer));
          }}
          className={`rounded-lg border-2 border-dashed p-5 text-center text-sm transition ${over ? "border-brand-400 bg-brand-400/10 text-brand-100" : "border-gray-600 text-gray-300"}`}
          data-testid="sample-drop"
        >
          {reading ? (
            <span className="inline-flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> קורא את התמונות…
            </span>
          ) : (
            <>
              <FolderDown className="mx-auto mb-1 h-5 w-5" />
              גוררים לכאן את התיקייה עם התמונות היפות, או בוחרים{" "}
              <button type="button" onClick={() => folderInput.current?.click()} className="text-brand-300 underline">
                תיקייה
              </button>{" "}
              /{" "}
              <button type="button" onClick={() => filesInput.current?.click()} className="text-brand-300 underline">
                תמונות
              </button>
              <p className="mt-1 text-xs text-gray-500">כל מה שמעלים כאן יוצג לזוגות, אז מעלים רק את מה שרוצים להראות.</p>
              {plan && (
                <p className="mt-2 text-sm font-semibold text-white" data-testid="sample-picked">
                  {photosText(plan.count)} · {sizeText(plan.bytes)}{" "}
                  <button type="button" onClick={() => setPicked([])} className="text-xs font-normal text-gray-400 underline">
                    ניקוי
                  </button>
                </p>
              )}
            </>
          )}
          <input ref={folderInput} type="file" className="hidden" webkitdirectory="" multiple onChange={(e) => { choose(filesFromInput(e.target.files)); e.target.value = ""; }} />
          <input ref={filesInput} type="file" className="hidden" accept="image/*" multiple onChange={(e) => { choose(filesFromInput(e.target.files)); e.target.value = ""; }} data-testid="sample-files" />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button className="bg-brand-400 hover:bg-brand-500 text-brand-fg" disabled={busy || reading || !drive?.connected} onClick={save} data-testid="sample-save">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : `הוספה לדף של ${photographer}`}
        </Button>
        <Button variant="outline" className={btn} onClick={onClose}>
          ביטול
        </Button>
      </div>
    </div>
  );
}

/** A wedding of the list: shown on the page or not, and its photos opened beside the list by a click on its name. */
export function WeddingName({ g, shown, held = false, active, onOpen, onToggle, toggleId, details }) {
  return (
    <div className="flex min-w-0 flex-1 basis-40 items-center gap-2 text-sm text-gray-200">
      <input type="checkbox" checked={shown} disabled={held} onChange={onToggle} aria-label={`${g.coupleName} מוצגת בדף`} title={held ? "לא מוצגת: כך ביקש הזוג. משנים באירוע, ב״פרסום התמונות״" : "מוצגת בדף"} data-testid={toggleId} />
      <button type="button" onClick={onOpen} aria-pressed={active} className="flex min-w-0 flex-1 items-center gap-2 rounded text-right hover:text-white" title="פתיחת התמונות" data-testid="wedding-open">
        {g.thumb ? (
          <img src={FILMS_BASE_URL + g.thumb} alt="" loading="lazy" className="h-9 w-12 shrink-0 rounded object-cover" />
        ) : (
          <span className="grid h-9 w-12 shrink-0 place-items-center rounded bg-gray-800 text-gray-500">
            <ImageIcon className="h-4 w-4" />
          </span>
        )}
        <span className="min-w-0">
          <span className="block break-words">{g.coupleName}</span>
          <span className="block text-xs text-gray-500">{details}</span>
        </span>
      </button>
    </div>
  );
}

/** One sample in the page's list: shown on the page or not, its details, its photos, removing it (30 days to undo). */
export function SampleRow({ g, job, shown, active, onOpen, onToggle, onChanged }) {
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };
  const save = () =>
    run(async () => {
      if (!edit.coupleName.trim()) throw new Error("כתבו את שמות הזוג");
      const saved = await filmsApi("PUT", `/api/admin/galleries/${g.id}`, edit);
      onChanged({ ...g, coupleName: saved.coupleName, venue: saved.venue, date: saved.date });
      setEdit(null);
      toast.success("נשמר");
    });
  const remove = async () => {
    if (!(await confirmDialog({ title: `להוריד את החתונה של ${g.coupleName}?`, message: "היא יורדת מהדף מיד. אפשר לשחזר עד 30 יום, ואחר כך היא נמחקת גם מהדרייב.", confirmText: "להוריד", danger: true }))) return;
    run(async () => {
      await filmsApi("DELETE", `/api/admin/galleries/${g.id}`);
      onChanged({ ...g, deletedAt: new Date().toISOString() });
    });
  };
  const restore = () =>
    run(async () => {
      await filmsApi("POST", `/api/admin/galleries/${g.id}/restore`);
      onChanged({ ...g, deletedAt: undefined });
      toast.success("החתונה חזרה לדף");
    });

  if (g.deletedAt)
    return (
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-sm text-gray-500" data-testid="sample-deleted">
        <span className="line-through">{g.coupleName}</span>
        <button type="button" disabled={busy} onClick={restore} className="inline-flex items-center gap-1 text-xs text-gray-300 hover:text-white" data-testid="sample-restore">
          <ArchiveRestore className="h-3.5 w-3.5" /> שחזור
        </button>
      </div>
    );
  return (
    <div className="space-y-2 px-3 py-2" data-testid="sample-row">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WeddingName
          g={g}
          shown={shown}
          active={active}
          onOpen={onOpen}
          onToggle={onToggle}
          toggleId="sample-shown"
          details={["לדוגמה", g.venue, g.date && formatDateShort(g.date), g.photoCount ? photosText(g.photoCount) : !job && "עוד אין תמונות"].filter(Boolean).join(" · ")}
        />
        <div className="flex items-center gap-2 text-xs">
          <button type="button" onClick={() => setEdit(edit ? null : { coupleName: g.coupleName, venue: g.venue || "", date: g.date || "" })} className="text-gray-400 hover:text-white" aria-label={`עריכת הפרטים של ${g.coupleName}`} title="עריכת הפרטים" data-testid="sample-edit">
            <Pencil className="h-4 w-4" />
          </button>
          <button type="button" disabled={busy || isOpen(job)} onClick={remove} className="text-red-400 hover:text-red-300 disabled:opacity-40" aria-label={`הורדת ${g.coupleName} מהדף`} title="הורדה מהדף" data-testid="sample-remove">
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>
      {job && job.phase !== "done" && (
        <div className="space-y-2 rounded-lg border border-gray-800 p-2">
          <DriveJobProgress job={job} compact />
          <DriveJobButtons job={job} />
        </div>
      )}
      {edit && (
        <div className="space-y-2 rounded-lg border border-gray-800 p-3">
          <Details value={edit} onChange={setEdit} />
          <Button size="sm" className="bg-brand-400 hover:bg-brand-500 text-brand-fg" disabled={busy} onClick={save} data-testid="sample-edit-save">
            שמירה
          </Button>
        </div>
      )}
    </div>
  );
}
