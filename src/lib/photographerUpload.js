// The photographers' upload (Avira, 2026-12-24): one wedding's photos from his computer to the studio's Google Drive.
// The photographer-portal function opens an upload for each photo and gives its address; the browser sends the bytes
// there, three at a time. No Drive token is ever here. Dropping the same folder again goes on from where it stopped
// (placeFiles), a lost internet connection waits and goes on by itself, and the screen is kept awake meanwhile.

import { base44 } from "@/api/base44Client";
import { dirsOf, placeFiles } from "@/lib/photographerPlan";

const PARALLEL = 3;
const BATCH = 9;
// No byte moved for this long: the connection is stuck, the photo is sent again.
const STUCK_MS = 90_000;
const NO_NET = "אין כרגע חיבור לאינטרנט. ההעלאה ממשיכה לבד כשהוא חוזר.";
const BLOCKED = "הדפדפן לא מצליח להעלות לגוגל דרייב. מנסים בדפדפן Chrome, או עם חיבור אינטרנט אחר.";
const UNREADABLE = "אי אפשר לקרוא את התמונות מהמחשב. בודקים שהכונן מחובר, ובוחרים את התיקייה שוב.";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const callPortal = (payload) => base44.functions.invoke("photographerPortal", payload).then((r) => r?.data || {});

const STOP = new Error("stop");
const fatal = (message) => Object.assign(new Error(message), { fatal: true });

/** Starts an upload; `onChange(job)` on every step. → { pause, resume, cancel } */
export function startShooterUpload({ token, event, plan, onChange }) {
  const job = {
    event,
    phase: "preparing", // preparing | uploading | paused | finishing | done | error
    total: plan.count,
    done: 0,
    before: 0, // were there already
    bytesTotal: plan.bytes,
    bytesDone: 0,
    live: 0,
    speed: 0,
    error: "",
    note: "",
    relogin: false,
    result: null,
  };
  let items = [];
  let known = 0; // photos in his folder: those that were there + those sent now
  let sentAny = false;
  let blocked = 0;
  let ctx = { dead: true }; // one per run: dead once it was paused, cancelled or failed for good
  let lock = null;
  const xhrs = new Set();
  const emit = (fields = {}) => {
    Object.assign(job, fields);
    onChange({ ...job });
  };

  const awake = () => navigator.wakeLock?.request("screen").then((l) => (["preparing", "uploading"].includes(job.phase) ? (lock = l) : l.release())).catch(() => {});
  const onVisible = () => document.visibilityState === "visible" && ["preparing", "uploading"].includes(job.phase) && awake();
  document.addEventListener("visibilitychange", onVisible);
  const asleep = () => {
    lock?.release?.().catch(() => {});
    lock = null;
  };

  /** A call to our function: waits out a lost connection; { relogin } and an error stop the upload. */
  const ask = async (me, payload) => {
    let again = payload.action === "prepare" ? 0 : 2; // a hiccup on the server
    for (let wait = 3000; ; wait = Math.min(wait * 1.5, 20_000)) {
      if (me.dead) throw STOP;
      try {
        const d = await callPortal({ ...payload, token, eventId: event.id });
        if (me.dead) throw STOP; // paused or stopped while the answer was on its way
        if (job.note) emit({ note: "" });
        if (d.relogin) throw Object.assign(fatal("צריך להתחבר שוב"), { relogin: true });
        return d;
      } catch (e) {
        if (me.dead) throw STOP;
        if (e instanceof TypeError) emit({ note: NO_NET, speed: 0 }); // how fetch() fails when there is no connection
        else if (e.fatal || again-- <= 0) throw e;
        await sleep(wait);
      }
    }
  };

  /** The bytes of one photo to its own address. */
  const put = (me, it, address, onBytes) =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      let moved = Date.now();
      const watch = setInterval(() => Date.now() - moved > STUCK_MS && xhr.abort(), 5000);
      const end = (fn, v) => {
        clearInterval(watch);
        xhrs.delete(xhr);
        fn(v);
      };
      xhrs.add(xhr);
      xhr.open("PUT", address.url);
      xhr.setRequestHeader("Content-Type", address.type);
      xhr.upload.onprogress = (e) => {
        moved = Date.now();
        onBytes(e.loaded);
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) return end(resolve);
        const full = xhr.status === 403 && /storageQuotaExceeded/.test(xhr.responseText || "");
        end(reject, Object.assign(new Error(`upload ${xhr.status}`), { full }));
      };
      xhr.onerror = () => end(reject, Object.assign(new Error("network"), { network: true }));
      xhr.onabort = () => end(reject, me.dead ? STOP : Object.assign(new Error("stuck"), { network: true }));
      xhr.send(it.file);
    });

  const asked = (it) => ({ name: it.name, dir: it.dir, size: it.size });

  /** One photo until it is up. `first` = its address from the batch. */
  const send = async (me, it, first, onBytes) => {
    let address = first;
    for (let attempt = 0; ; attempt++) {
      if (me.dead) throw STOP;
      if (!address) address = (await ask(me, { action: "open", files: [asked(it)], check: true })).files?.[0] || {};
      if (address.done) return;
      if (address.fatal === "file") throw new Error(address.error); // this one alone; the others go on
      if (address.fatal) throw fatal(address.error);
      try {
        if (!address.url) throw new Error(address.error || "open");
        await put(me, it, address, onBytes);
        sentAny = true;
        blocked = 0;
        return;
      } catch (e) {
        onBytes(0);
        if (e === STOP || me.dead) throw STOP;
        if (e.network) {
          await it.file.slice(0, 1).arrayBuffer().catch(() => {
            throw fatal(UNREADABLE);
          });
          // Our own server answers and Google never took a single photo: waiting will not help.
          if (!sentAny && ++blocked >= PARALLEL * 4) throw fatal(BLOCKED);
        }
        if (e.full) throw fatal((await ask(me, { action: "no_space", need: it.size })).error);
        if (attempt >= 6) throw e;
        await sleep(Math.min(1000 * 2 ** attempt, 15_000));
        address = null; // a new address, after a look whether the photo arrived after all
      }
    }
  };

  const upload = async (me) => {
    const queue = items.filter((it) => !it.state);
    const ready = []; // [{ it, address }]
    const moving = new Map();
    let filling = null;
    let failure = null;
    const fill = async () => {
      const batch = queue.splice(0, BATCH);
      if (!batch.length) return;
      try {
        const d = await ask(me, { action: "open", files: batch.map(asked) });
        batch.forEach((it, i) => ready.push({ it, address: d.files?.[i] || null }));
      } catch (e) {
        queue.unshift(...batch);
        throw e;
      }
    };
    const take = async () => {
      while (!ready.length) {
        if (!queue.length && !filling) return null;
        filling ||= fill().finally(() => (filling = null));
        await filling;
      }
      const next = ready.shift();
      // The next addresses are asked for before they are needed; a failure is met (and told) when they are.
      if (ready.length < PARALLEL && queue.length && !filling) {
        filling = fill().finally(() => (filling = null));
        filling.catch(() => {});
      }
      return next;
    };
    let lastBytes = job.bytesDone;
    let lastAt = Date.now();
    const tick = setInterval(() => {
      if (me.dead) return;
      const live = job.bytesDone + [...moving.values()].reduce((s, v) => s + v, 0);
      const now = Date.now();
      const rate = Math.max(0, ((live - lastBytes) * 1000) / Math.max(1, now - lastAt));
      lastBytes = live;
      lastAt = now;
      emit({ live, speed: job.speed ? job.speed * 0.85 + rate * 0.15 : rate });
    }, 1000);
    const worker = async () => {
      while (!me.dead) {
        let next = null;
        try {
          next = await take();
          if (!next) return;
          await send(me, next.it, next.address, (n) => moving.set(next.it, n));
          next.it.state = "done";
          known++;
          moving.delete(next.it);
          // (counted also when the upload was paused at that very moment: it is in Drive)
          const up = job.bytesDone + next.it.size;
          emit({ done: job.done + 1, bytesDone: up, live: Math.max(job.live, up) });
        } catch (e) {
          if (next) moving.delete(next.it);
          if (e === STOP) return;
          if (e.fatal || !next) {
            failure ||= e;
            me.dead = true;
            xhrs.forEach((x) => x.abort());
            return;
          }
          next.it.state = "failed";
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: PARALLEL }, worker));
    } finally {
      clearInterval(tick);
    }
    if (failure) throw failure;
  };

  const go = async () => {
    const me = { dead: false };
    ctx = me;
    try {
      emit({ phase: "preparing", error: "", note: "", speed: 0 });
      awake();
      const d = await ask(me, { action: "prepare", dirs: dirsOf(plan.files) });
      const have = d.have || [];
      if (!items.length) {
        items = placeFiles(plan.files, have).map((f) => ({ ...f, state: f.there ? "done" : "" }));
        emit({ before: items.filter((it) => it.there).length });
      } else {
        // Going on after a pause: what this page sent is up, also when Google's list does not show it yet.
        const seen = new Set(have.map((h) => `${h.d}/${h.n}|${h.s}`));
        for (const it of items) if (it.state !== "done") it.state = seen.has(`${it.dir.join("/")}/${it.name}|${it.size}`) ? "done" : "";
      }
      known = Math.max(known, have.length);
      const up = items.filter((it) => it.state === "done");
      const bytes = up.reduce((s, f) => s + f.size, 0);
      emit({ done: up.length, bytesDone: bytes, live: bytes });
      const need = plan.bytes - bytes;
      if (typeof d.free === "number" && need > d.free) throw fatal((await ask(me, { action: "no_space", need })).error);
      emit({ phase: "uploading" });
      await upload(me);
      if (me.dead) return;
      const failed = items.filter((it) => it.state === "failed").length;
      if (failed) throw new Error(`${failed === 1 ? "תמונה אחת לא עלתה" : `${failed.toLocaleString("he-IL")} תמונות לא עלו`}. לוחצים "לנסות שוב", ורק מה שחסר יעלה.`);
      emit({ phase: "finishing", speed: 0, live: job.bytesDone });
      const f = await ask(me, { action: "finish", count: known });
      emit({ phase: "done", result: f.event || null });
    } catch (e) {
      if (e === STOP || ctx !== me) return;
      me.dead = true;
      emit({ phase: "error", speed: 0, note: "", relogin: Boolean(e?.relogin), error: e?.message || "ההעלאה נעצרה" });
    } finally {
      if (ctx === me && !["preparing", "uploading"].includes(job.phase)) asleep();
    }
  };
  go();

  const halt = () => {
    ctx.dead = true;
    xhrs.forEach((x) => x.abort());
    asleep();
  };
  return {
    pause: () => {
      if (!["preparing", "uploading"].includes(job.phase)) return;
      halt();
      emit({ phase: "paused", speed: 0, note: "" });
    },
    resume: () => ["paused", "error"].includes(job.phase) && go(),
    cancel: () => {
      halt();
      document.removeEventListener("visibilitychange", onVisible);
    },
  };
}
