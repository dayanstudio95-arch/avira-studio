import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ImageOff, Images, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/api/supabaseClient";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { createFromUploads } from "@/lib/galleryFromUploads";
import { israelToday } from "@/lib/dates";
import { galleryHome } from "@/lib/galleryRoutes";
import { agoText, MISSING_EVENT_FIELDS, MISSING_FROM, missingGalleries, shooterText, shooterUploads } from "@/lib/galleryMissing";
import ShooterDots from "@/components/films/ShooterDots";

// The weddings with no gallery yet (Avira, 2026-11-07; 2026-11-09, the owner's request: "אני רוצה לראות במסך הזה את
// הגלריות שעוד לא יצרתי") — red rows inside the photo galleries list, in their month, up to and including today;
// "יצירת גלריה" opens a new gallery with the event picked (/photos/new?event=<id>). galleryMissing.js decides which.
// 2026-12-24: photos the photographers uploaded from their own page (/photographer) — how many each one, and "יצירת גלריה
// מהתמונות": one click makes the gallery from the event's Drive folder.

const shortDate = (key) => {
  const [y, m, d] = key.split("-");
  return `${Number(d)}.${Number(m)}.${y.slice(2)}`;
};

const createLink = (r) => `${galleryHome("photos")}/new?event=${r.id}`;

/** The rows ({ id, date, names, venue, daysAgo, uploads }) once the galleries and the events are read; [] before. */
export function useMissingGalleries(galleries, enabled) {
  const today = israelToday();
  const [events, setEvents] = useState(null);
  const [uploads, setUploads] = useState([]);
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    supabase
      .from("events")
      .select(MISSING_EVENT_FIELDS)
      .gte("date", MISSING_FROM)
      .lte("date", today)
      .order("date")
      .limit(500)
      .then(({ data, error }) => {
        if (live && !error) setEvents(data || []);
      });
    supabase
      .from("photographer_uploads")
      .select("event_id, photographer_name, role, photo_count, total_bytes, last_upload_at, finished_at, event_folder_id")
      .order("started_at", { ascending: false })
      .limit(500)
      .then(({ data, error }) => {
        if (live && !error) setUploads(data || []);
      });
    return () => {
      live = false;
    };
  }, [enabled, today]);
  if (!enabled || !galleries || !events) return [];
  return missingGalleries(events, galleries, today).map((r) => ({ ...r, shooters: shooterUploads(r.uploads, uploads.filter((u) => u.event_id === r.id)) }));
}

function NoGalleryThumb({ r }) {
  return (
    <Link to={createLink(r)} tabIndex={-1} aria-hidden="true" className="shrink-0 w-24 h-[68px] rounded-md border border-dashed border-rose-500/60 bg-rose-500/5 flex items-center justify-center">
      <ImageOff className="w-5 h-5 text-rose-400" />
    </Link>
  );
}

function CreateButton({ r }) {
  return (
    <Link
      to={createLink(r)}
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-brand-400 px-3 py-1.5 text-sm font-semibold text-brand-fg hover:bg-brand-500"
      data-testid="missing-gallery-create"
    >
      <Plus className="h-4 w-4" />
      יצירת גלריה
    </Link>
  );
}

const STATE_DOT = { done: "bg-emerald-400", elsewhere: "bg-emerald-400", adding: "bg-amber-400", going: "bg-amber-400", none: "bg-rose-500" };

/** The photographers with what each uploaded; as before when none used the upload page. */
function Shooters({ r, inline = false }) {
  if (!r.shooters) return <ShooterDots up={r.uploads} inline={inline} />;
  return (
    <span className={inline ? "inline-flex flex-wrap gap-x-3 gap-y-0.5" : "flex flex-col gap-0.5"} data-testid="shooter-uploads">
      {r.shooters.people.map((p) => (
        <span key={p.label} className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs" data-testid="shooter-upload" data-state={p.state}>
          <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${STATE_DOT[p.state]}`} />
          {p.name}: {shooterText(p)}
        </span>
      ))}
    </span>
  );
}

/** "יצירת גלריה מהתמונות": the gallery, from the event's folder in Drive. */
function FromUploadsButton({ r }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const make = async () => {
    const { missing } = r.shooters;
    if (missing.length) {
      const who = missing.join(" ו");
      const ok = await confirmDialog({
        title: `${who} עוד לא ${missing.length > 1 ? "סיימו" : "סיים"} להעלות`,
        message: `ליצור את הגלריה עכשיו מ-${r.shooters.ready.count.toLocaleString("he-IL")} התמונות שכבר הגיעו? כשיגיעו השאר, פותחים את הגלריה ולוחצים "טעינה מחדש", והן מתווספות.`,
        confirmText: "ליצור עכשיו",
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      navigate(await createFromUploads(r));
    } catch (e) {
      toast.error(e?.message || "הגלריה לא נוצרה, מנסים שוב");
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      onClick={make}
      disabled={busy}
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-brand-400 px-3 py-1.5 text-sm font-semibold text-brand-fg hover:bg-brand-500 disabled:opacity-60"
      data-testid="gallery-from-uploads"
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Images className="h-4 w-4" />}
      יצירת גלריה מהתמונות
    </button>
  );
}

const Action = ({ r }) => (r.shooters?.ready ? <FromUploadsButton r={r} /> : <CreateButton r={r} />);

/** A table row in the galleries list (photos, with the events module: 11 columns). */
export function MissingRow({ r }) {
  return (
    <tr className="border-t border-gray-800 bg-rose-500/[0.07] hover:bg-rose-500/10" data-testid="missing-gallery-row">
      <td className="p-3 border-r-2 border-rose-500" />
      <td className="p-1" />
      <td className="p-3 whitespace-nowrap">
        <div>{shortDate(r.date)}</div>
        <div className="text-xs text-rose-400">{agoText(r.daysAgo)}</div>
      </td>
      <td className="p-2 font-medium">
        <div className="flex items-center gap-3 min-w-[200px]">
          <NoGalleryThumb r={r} />
          <div className="min-w-0">
            <div>{r.names}</div>
            <div className="text-xs text-rose-400" data-testid="row-alert">עוד לא נוצרה גלריה</div>
          </div>
        </div>
      </td>
      <td className="p-3 text-gray-400">{r.venue}</td>
      <td className="p-3 text-gray-300" data-testid="photographer">
        <Shooters r={r} />
      </td>
      <td className="p-3 text-gray-500">—</td>
      <td className="p-3" />
      <td className="p-3" />
      <td className="p-3" />
      <td className="p-3">
        <div className="flex justify-end">
          <Action r={r} />
        </div>
      </td>
    </tr>
  );
}

/** The same wedding in the cards view. */
export function MissingCard({ r }) {
  return (
    <div className="relative rounded-xl border border-rose-500/60 bg-gray-900 overflow-hidden" data-testid="missing-gallery-card">
      <Link to={createLink(r)} className="flex aspect-[3/2] items-center justify-center gap-2 border-b border-dashed border-rose-500/40 bg-rose-500/5 text-sm text-rose-300">
        <ImageOff className="w-5 h-5" />
        עוד לא נוצרה גלריה
      </Link>
      <div className="p-3 space-y-2">
        <div className="font-semibold text-white truncate">{r.names}</div>
        <div className="text-xs text-gray-400 truncate">
          {shortDate(r.date)} · <span className="text-rose-400">{agoText(r.daysAgo)}</span>
          {r.venue && <> · {r.venue}</>}
        </div>
        <div className="text-gray-300">
          <Shooters r={r} inline />
        </div>
        <div className="flex justify-end">
          <Action r={r} />
        </div>
      </div>
    </div>
  );
}
