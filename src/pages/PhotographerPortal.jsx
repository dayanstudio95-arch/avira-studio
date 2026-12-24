import React, { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Check, CloudUpload, FolderOpen, Images, Loader2, LogOut, Pause, Play, X } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { addPicked, etaText, photosText, sizeText, withoutFolder } from "@/lib/driveUploadPlan";
import { filesFromDrop, filesFromInput } from "@/lib/droppedFiles";
import { leftOutText, planShooter, splitEvents } from "@/lib/photographerPlan";
import { callPortal, startShooterUpload } from "@/lib/photographerUpload";

// The photographers' upload page (Avira, 2026-12-24, the owner's request: he is away in January and does not want to
// wait for the photos) — public, /photographer. A photographer signs in with his phone and the password the owner set
// (Settings ← אנשי צוות), sees only the weddings he photographed, and drops the photos: they go to the studio's Google
// Drive, and the studio gets an alert when all of them are up. No prices, no couples' phones, nothing can be deleted here.
// Every request goes through the photographer-portal Edge Function (sign-in and out: editor-portal, the same access).

const TOKEN_KEY = "avira_photographer_portal_token";
const readToken = () => {
  try {
    return localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
};
const writeToken = (t) => {
  try {
    if (t) localStorage.setItem(TOKEN_KEY, t);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private window — he signs in again next time */
  }
};
const signInCall = (payload) => base44.functions.invoke("editorPortal", payload).then((r) => r?.data || {});
const dayText = (date) => {
  const [y, m, d] = String(date || "").split("-");
  return d ? `${Number(d)}.${Number(m)}.${y.slice(2)}` : "";
};
const BUSY = ["preparing", "uploading", "paused", "finishing"];
const canPickFolder = typeof document !== "undefined" && "webkitdirectory" in document.createElement("input");

export default function PhotographerPortal() {
  const [token, setToken] = useState(readToken);
  const [name, setName] = useState("");
  const [events, setEvents] = useState(null);
  const [error, setError] = useState("");
  const [job, setJob] = useState(null); // the one upload of this page (photographerUpload.js)
  const control = useRef(null);

  const signOut = useCallback((msg = "") => {
    control.current?.cancel();
    control.current = null;
    writeToken("");
    setToken("");
    setEvents(null);
    setJob(null);
    setError(msg);
  }, []);

  useEffect(() => {
    if (!token) return undefined;
    let alive = true;
    callPortal({ action: "list", token })
      .then((d) => {
        if (!alive) return;
        if (d.relogin) return signOut("צריך להתחבר שוב");
        setName(d.name || "");
        setEvents(d.events || []);
      })
      .catch((e) => {
        if (!alive) return;
        setEvents([]);
        setError(e instanceof TypeError ? "אין חיבור לאינטרנט. מרעננים את הדף ומנסים שוב." : e?.message || "שגיאה בטעינה");
      });
    return () => {
      alive = false;
    };
  }, [token, signOut]);

  // Closing or reloading the page stops the upload: ask first.
  const busy = Boolean(job && (BUSY.includes(job.phase) || job.phase === "error"));
  useEffect(() => {
    if (!busy) return undefined;
    const ask = (e) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [busy]);
  useEffect(() => () => control.current?.cancel(), []);
  // A folder dropped beside the drop area: nothing happens (the browser would leave the page and open the file).
  useEffect(() => {
    const stay = (e) => e.preventDefault();
    window.addEventListener("dragover", stay);
    window.addEventListener("drop", stay);
    return () => {
      window.removeEventListener("dragover", stay);
      window.removeEventListener("drop", stay);
    };
  }, []);

  const start = (event, plan) => {
    control.current?.cancel();
    control.current = startShooterUpload({
      token,
      event,
      plan,
      onChange: (j) => {
        setJob(j);
        if (j.phase === "done" && j.result) setEvents((prev) => (prev || []).map((e) => (e.id === j.result.id ? j.result : e)));
      },
    });
  };
  const closeJob = () => {
    control.current?.cancel();
    control.current = null;
    setJob(null);
  };

  if (!token) {
    return (
      <Shell>
        <LoginForm
          initialError={error}
          onIn={(t, n) => {
            writeToken(t);
            setName(n);
            setError("");
            setToken(t);
          }}
        />
      </Shell>
    );
  }

  const { waiting, here } = splitEvents(events);
  const card = (ev) => (
    <EventCard
      key={ev.id}
      ev={ev}
      job={job?.event.id === ev.id ? job : null}
      otherBusy={busy && job.event.id !== ev.id ? job.event.coupleNames : ""}
      control={control}
      onStart={(plan) => start(ev, plan)}
      onClose={closeJob}
      onRelogin={() => signOut("צריך להתחבר שוב")}
    />
  );

  return (
    <Shell>
      <div className="mb-5 flex items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-white">
            <Camera className="h-5 w-5 text-amber-400" />
            {name ? `שלום ${name}` : "העלאת תמונות"}
          </h1>
          <p className="mt-0.5 text-xs text-slate-400">גוררים את התמונות המוכנות לאירוע שלהן, והן מגיעות ישר לסטודיו.</p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            signInCall({ action: "logout", token }).catch(() => {});
            signOut();
          }}
          className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-white/5 disabled:opacity-40"
          data-testid="pp-logout"
        >
          <LogOut className="h-3.5 w-3.5" />
          התנתקות
        </button>
      </div>

      {error && <p className="mb-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">{error}</p>}
      {events === null ? (
        <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-slate-500" /></div>
      ) : (
        <div className="space-y-6">
          <section className="space-y-3" data-testid="pp-waiting">
            <h2 className="text-sm font-semibold text-slate-300">מחכים לתמונות שלך ({waiting.length})</h2>
            {waiting.length ? waiting.map(card) : <p className="rounded-xl border border-white/[0.08] py-8 text-center text-sm text-slate-400">אין כרגע אירועים שמחכים לתמונות. אירוע חדש מופיע כאן ביום האירוע.</p>}
          </section>
          {here.length > 0 && (
            <section className="space-y-2" data-testid="pp-here">
              <h2 className="text-sm font-semibold text-slate-300">התמונות כבר בסטודיו</h2>
              {here.map(card)}
            </section>
          )}
        </div>
      )}
    </Shell>
  );
}

function Shell({ children }) {
  return (
    <div className="min-h-screen bg-[#070F1F] text-slate-100" dir="rtl">
      <div className="mx-auto max-w-3xl px-4 py-6 md:py-10">{children}</div>
    </div>
  );
}

function LoginForm({ onIn, initialError }) {
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError || "");

  const submit = async (e) => {
    e.preventDefault();
    if (!phone.trim() || !password) return setError("ממלאים מספר טלפון וסיסמה");
    setBusy(true);
    setError("");
    try {
      const d = await signInCall({ action: "login", phone, password });
      if (d.token) return onIn(d.token, d.name);
      setError(d.error || "הכניסה נכשלה");
    } catch (err) {
      setError(err instanceof TypeError ? "אין חיבור לאינטרנט" : err?.message || "הכניסה נכשלה");
    }
    setBusy(false);
  };

  const field = "h-10 w-full rounded-lg border border-white/15 bg-[#070F1F] px-3 text-white";
  return (
    <form onSubmit={submit} className="mx-auto mt-10 max-w-sm space-y-4 rounded-2xl border border-white/10 bg-[#0B1529] p-6" data-testid="pp-login">
      <div className="text-center">
        <Camera className="mx-auto h-8 w-8 text-amber-400" />
        <h1 className="mt-2 text-lg font-bold text-white">כניסת צלמים</h1>
        <p className="text-xs text-slate-400">אווירה סטודיו</p>
      </div>
      <label className="block space-y-1">
        <span className="text-sm text-slate-300">מספר טלפון</span>
        <input type="tel" inputMode="tel" autoComplete="username" value={phone} onChange={(e) => setPhone(e.target.value)} dir="ltr" placeholder="05X-XXXXXXX" className={field} />
      </label>
      <label className="block space-y-1">
        <span className="text-sm text-slate-300">סיסמה</span>
        <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr" className={field} />
      </label>
      {error && <p className="text-sm text-rose-300">{error}</p>}
      <button type="submit" disabled={busy} className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-amber-400 font-semibold text-gray-900 hover:bg-amber-300 disabled:opacity-60">
        {busy && <Loader2 className="h-4 w-4 animate-spin" />}
        כניסה
      </button>
    </form>
  );
}

const CHIP = {
  waiting: ["מחכה לתמונות שלך", "bg-amber-400/15 text-amber-200"],
  started: ["ההעלאה לא הסתיימה", "bg-orange-500/15 text-orange-200"],
  received: ["התמונות אצל הסטודיו", "bg-green-500/15 text-green-300"],
};

function EventCard({ ev, job, otherBusy, control, onStart, onClose, onRelogin }) {
  const here = ev.state === "uploaded" || ev.state === "received";
  const [adding, setAdding] = useState(false);
  const [chip, tone] = ev.state === "uploaded" ? [`הועלו ${photosText(ev.count)}`, CHIP.received[1]] : CHIP[ev.state] || CHIP.waiting;
  return (
    <div className={`rounded-xl border bg-[#0B1529] p-4 ${job && job.phase !== "done" ? "border-amber-400/50" : "border-white/[0.08]"}`} data-testid="pp-event" data-state={ev.state}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="font-semibold text-white">{ev.coupleNames || "—"}</span>
        <span className="text-xs text-slate-400">{[dayText(ev.date), ev.venue].filter(Boolean).join(" · ")}</span>
        <span className={`ms-auto rounded-full px-2 py-0.5 text-[11px] ${tone}`} data-testid="pp-chip">{chip}</span>
      </div>
      {job ? (
        <Progress job={job} control={control} onClose={() => (setAdding(false), onClose())} onRelogin={onRelogin} />
      ) : here && !adding ? (
        <button type="button" onClick={() => setAdding(true)} className="mt-2 text-xs text-sky-300 hover:underline" data-testid="pp-add-more">
          הוספת תמונות
        </button>
      ) : otherBusy ? (
        <p className="mt-3 rounded-lg border border-dashed border-white/15 px-3 py-4 text-center text-xs text-slate-400">אפשר להעלות לכאן אחרי שתסתיים ההעלאה של {otherBusy}</p>
      ) : (
        <Picker ev={ev} onStart={onStart} onCancel={here ? () => setAdding(false) : null} />
      )}
    </div>
  );
}

/** The drop area, then what was chosen and "התחלת ההעלאה". */
function Picker({ ev, onStart, onCancel }) {
  const [files, setFiles] = useState([]);
  const [over, setOver] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const folderInput = useRef(null);
  const filesInput = useRef(null);
  const plan = files.length ? planShooter(files) : null;

  const add = async (getting) => {
    setError("");
    setReading(true);
    try {
      const got = await getting;
      const next = addPicked(files, got);
      if (!planShooter(next).count) {
        setError(planShooter(got).raw ? "בתיקייה יש רק קובצי RAW. מעלים את התמונות המוכנות, בקובצי JPG." : "לא נמצאו תמונות בתיקייה. מעלים קובצי JPG.");
      } else setFiles(next);
    } catch {
      setError("לא הצלחנו לקרוא את התיקייה. מנסים שוב, או בוחרים אותה בכפתור.");
    }
    setReading(false);
  };
  const picked = (e) => {
    const list = filesFromInput(e.target.files);
    e.target.value = "";
    if (list.length) add(Promise.resolve(list));
  };

  const left = leftOutText(plan);
  return (
    <div className="mt-3 space-y-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          add(filesFromDrop(e.dataTransfer));
        }}
        className={`rounded-lg border-2 border-dashed px-3 text-center text-sm transition ${plan ? "py-3" : "py-7"} ${over ? "border-amber-400 bg-amber-400/10 text-amber-100" : "border-white/20 text-slate-300"}`}
        data-testid="pp-drop"
      >
        {reading ? (
          <span className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> קורא את התיקייה…</span>
        ) : (
          <>
            {!plan && <Images className="mx-auto mb-1.5 h-6 w-6 text-slate-400" />}
            <p className="hidden sm:block">{plan ? "אפשר לגרור עוד תיקייה" : "גוררים לכאן תיקייה עם קובצי JPG"}</p>
            <p className="sm:hidden">{plan ? "אפשר להוסיף עוד" : "הכי נוח להעלות מהמחשב"}</p>
            <div className="mt-1 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs">
              {canPickFolder && (
                <button type="button" onClick={() => folderInput.current?.click()} className="text-sky-300 hover:underline">
                  בחירת תיקייה מהמחשב
                </button>
              )}
              <button type="button" onClick={() => filesInput.current?.click()} className="text-sky-300 hover:underline">
                בחירת תמונות
              </button>
            </div>
          </>
        )}
        <input ref={folderInput} type="file" webkitdirectory="" multiple className="hidden" onChange={picked} data-testid="pp-folder-input" />
        <input ref={filesInput} type="file" accept="image/*" multiple className="hidden" onChange={picked} data-testid="pp-files-input" />
      </div>
      {error && <p className="text-sm text-rose-300" data-testid="pp-pick-error">{error}</p>}
      {plan && (
        <div className="space-y-2" data-testid="pp-plan">
          <ul className="space-y-1 text-xs text-slate-300">
            {plan.groups.map((g) => (
              <li key={g.name} className="flex items-center gap-2">
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                <span className="min-w-0 truncate">{g.name || "תמונות בלי תיקייה"}</span>
                <span className="shrink-0 text-slate-400">{photosText(g.count)}</span>
                <button type="button" onClick={() => setFiles(withoutFolder(files, g.name))} className="rounded p-0.5 text-slate-400 hover:text-white" aria-label={`להוריד את ${g.name || "התמונות"}`}>
                  <X className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
          {left && <p className="text-xs text-amber-200" data-testid="pp-left-out">{left}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => onStart(plan)} className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-4 py-2 text-sm font-semibold text-gray-900 hover:bg-amber-300" data-testid="pp-start">
              <CloudUpload className="h-4 w-4" />
              להעלות {photosText(plan.count)} של {ev.coupleNames || "האירוע"}
            </button>
            <span className="text-xs text-slate-400">{sizeText(plan.bytes)}</span>
            <button type="button" onClick={() => (onCancel ? onCancel() : setFiles([]))} className="text-xs text-slate-400 hover:text-white">
              ביטול
            </button>
          </div>
        </div>
      )}
      {!plan && onCancel && (
        <button type="button" onClick={onCancel} className="text-xs text-slate-400 hover:text-white">
          ביטול
        </button>
      )}
    </div>
  );
}

const PHASE = { preparing: "מכין את התיקייה…", uploading: "מעלה", paused: "בהשהיה", finishing: "מסיים…", error: "ההעלאה נעצרה" };

function Progress({ job, control, onClose, onRelogin }) {
  const pct = job.bytesTotal ? Math.min(100, Math.floor((job.live / job.bytesTotal) * 100)) : 0;
  const eta = job.phase === "uploading" ? etaText(job.bytesTotal - job.live, job.speed) : "";
  if (job.phase === "done") {
    return (
      <div className="mt-3 rounded-lg border border-green-500/30 bg-green-500/10 px-3 py-3 text-sm text-green-100" data-testid="pp-done">
        <p className="flex items-center gap-1.5 font-semibold"><Check className="h-4 w-4" /> כל התמונות הגיעו לסטודיו</p>
        <p className="mt-1 text-xs text-green-200/90">
          {photosText(job.total)} עלו{job.before ? ` (${photosText(job.before)} כבר היו שם)` : ""}. הסטודיו קיבל התראה, ואפשר לסגור את הדף. כדאי לשמור עותק אצלך.
        </p>
        <button type="button" onClick={onClose} className="mt-2 text-xs text-sky-300 hover:underline" data-testid="pp-done-close">סגירה</button>
      </div>
    );
  }
  const btn = "inline-flex items-center gap-1 rounded-lg border border-white/15 px-3 py-1.5 text-xs text-slate-200 hover:bg-white/5";
  return (
    <div className="mt-3 space-y-2" data-testid="pp-progress" data-phase={job.phase}>
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span className="font-semibold text-white">
          {PHASE[job.phase]}
          {job.phase === "uploading" || job.phase === "paused" ? ` ${job.done.toLocaleString("he-IL")} מתוך ${photosText(job.total)}` : ""}
        </span>
        {job.phase !== "preparing" && <span className="text-xs text-slate-400">{pct}% · {sizeText(job.live)} מתוך {sizeText(job.bytesTotal)}</span>}
      </div>
      <div className="h-2 overflow-hidden rounded bg-white/10" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className={`h-full transition-[width] ${job.phase === "error" ? "bg-rose-500" : "bg-amber-400"}`} style={{ width: `${pct}%` }} />
      </div>
      <p className="min-h-4 text-xs text-slate-400">{eta}</p>
      {job.note && <p className="text-xs text-amber-200" data-testid="pp-note">{job.note}</p>}
      {job.error && <p className="text-sm text-rose-300" data-testid="pp-error">{job.error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {(job.phase === "uploading" || job.phase === "preparing") && (
          <button type="button" onClick={() => control.current?.pause()} className={btn} data-testid="pp-pause"><Pause className="h-3.5 w-3.5" /> השהיה</button>
        )}
        {(job.phase === "paused" || job.phase === "error") && !job.relogin && (
          <button type="button" onClick={() => control.current?.resume()} className={`${btn} border-amber-400/60 text-amber-100`} data-testid="pp-resume"><Play className="h-3.5 w-3.5" /> {job.phase === "error" ? "לנסות שוב" : "להמשיך"}</button>
        )}
        {job.relogin && <button type="button" onClick={onRelogin} className={btn}>כניסה מחדש</button>}
        {(job.phase === "paused" || job.phase === "error") && <button type="button" onClick={onClose} className="text-xs text-slate-400 hover:text-white" data-testid="pp-cancel">הפסקת ההעלאה</button>}
      </div>
      {["preparing", "uploading", "finishing"].includes(job.phase) && (
        <p className="rounded-lg bg-white/5 px-3 py-2 text-xs text-slate-300">משאירים את הדף פתוח ואת המחשב דלוק עד הסוף. אם הדף נסגר, גוררים שוב את אותה תיקייה וזה ממשיך מאותו מקום.</p>
      )}
    </div>
  );
}
