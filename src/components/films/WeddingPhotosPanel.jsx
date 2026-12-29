import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, ChevronUp, ExternalLink, Loader2, Maximize2, X } from "lucide-react";
import { toast } from "sonner";
import { filmsApi, FILMS_BASE_URL, photoUrl } from "@/lib/filmsApi";
import { galleryPath } from "@/lib/galleryRoutes";
import PhotoViewer from "@/components/films/PhotoViewer";

// The photos of one wedding, beside the list on "דפי צלמים" (2026-12-29, the owner's request; docs/FEATURES.md §12קפב):
// a click makes a photo the wedding's main one, without leaving for the gallery's own page. It is the gallery's cover,
// so for a couple's real gallery (★) it changes there too — the note above the photos says so.

const PAGE = 120; // a real wedding has ~2,500 photos: this many at a time
const isTeaser = (name) => String(name || "").replace(/\s+/g, " ").trim() === "טיזר";

export default function WeddingPhotosPanel({ g, reloadKey, position, total, onPrev, onNext, onClose, onCover }) {
  const [data, setData] = useState(undefined); // undefined = loading, null = no photos yet
  const [error, setError] = useState("");
  const [again, setAgain] = useState(0);
  const [set, setSet] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [viewKey, setViewKey] = useState(null);
  const top = useRef(null);
  const queue = useRef(Promise.resolve()); // one save after another: the last photo clicked is the one that stays

  useEffect(() => {
    let live = true;
    setError("");
    filmsApi("GET", `/api/admin/galleries/${g.id}/photos`)
      .then((d) => {
        if (!live) return;
        setData(d || null);
        // A couple's gallery shows its teaser on the page: it opens on the teaser.
        const teaser = !g.sample && d?.sets.find((s) => isTeaser(s.name) && d.items.some((i) => i.set === s.id && !i.hidden));
        setSet((now) => now || (teaser ? teaser.id : ""));
      })
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [g.id, g.sample, reloadKey, again]);

  const usable = useMemo(() => (data?.items || []).filter((i) => !i.hidden && !i.studio), [data]);
  const sets = useMemo(() => (data?.sets || []).map((s) => ({ ...s, count: usable.filter((i) => i.set === s.id).length })).filter((s) => s.count), [data, usable]);
  const shown = useMemo(() => (set ? usable.filter((i) => i.set === set) : usable), [usable, set]);
  const cover = data ? (usable.some((i) => i.key === data.cover) ? data.cover : usable[0]?.key) : "";

  const pickSet = (id) => {
    setSet(id);
    setLimit(PAGE);
    top.current?.scrollTo({ top: 0 });
  };
  const thumb = (key, size = "m") => photoUrl(g.id, key, size, data?.previewToken, data?.gen);

  // Marked at once; a save that failed goes back to what the gallery has.
  const setCover = (key, { undo = false } = {}) => {
    if (key === cover) return Promise.resolve();
    const before = cover;
    const show = (k) => setData((d) => d && { ...d, cover: k });
    show(key);
    const run = queue.current.then(async () => {
      try {
        const d = await filmsApi("PUT", `/api/admin/galleries/${g.id}/photos`, { cover: key });
        if (d?.cover !== key) throw new Error("התמונה הראשית לא נשמרה. נסו שוב.");
        onCover({ ...g, thumb: thumb(key).slice(FILMS_BASE_URL.length) }, undo);
        toast.success(undo ? "חזרה התמונה הראשית הקודמת" : `נקבעה תמונה ראשית ל${g.coupleName}`, {
          id: `cover-${g.id}`,
          action: undo || !before ? undefined : { label: "ביטול", onClick: () => latest.current(before, { undo: true }) },
        });
      } catch (e) {
        setData((d) => (d && d.cover === key ? { ...d, cover: before } : d));
        toast.error(e.message);
      }
    });
    queue.current = run;
    return run;
  };
  const latest = useRef(setCover);
  latest.current = setCover;

  const nav = "grid h-9 w-9 place-items-center rounded-md border border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700 disabled:opacity-30";
  const chip = (on) => `rounded-full border px-3 py-1 text-xs ${on ? "border-brand-400 bg-brand-400/15 text-brand-300" : "border-gray-700 text-gray-300 hover:bg-gray-800"}`;
  return (
    <section className="flex h-full min-h-0 flex-col bg-gray-900 lg:rounded-xl lg:border lg:border-gray-800" aria-label={`התמונות של ${g.coupleName}`} data-testid="photos-panel">
      <div className="flex items-center gap-2 border-b border-gray-800 p-3">
        <button type="button" onClick={onClose} className={`${nav} lg:hidden`} aria-label="חזרה לרשימה" data-testid="panel-close">
          <X className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-semibold text-white" data-testid="panel-title">
            {g.coupleName}
          </h3>
          <p className="text-xs text-gray-400">
            {position} מתוך {total}
            {usable.length > 0 && ` · ${usable.length.toLocaleString("he-IL")} תמונות`}
          </p>
        </div>
        <Link to={galleryPath({ ...g, kind: "photos" })} className="inline-flex items-center gap-1.5 rounded-md border border-gray-700 bg-gray-800 px-2.5 py-2 text-xs text-gray-200 hover:bg-gray-700" title="הוספה, הסרה וסידור של התמונות" data-testid="panel-gallery">
          <ExternalLink className="h-3.5 w-3.5" /> לעמוד הגלריה
        </Link>
        <button type="button" onClick={onPrev} disabled={!onPrev} className={nav} aria-label="החתונה הקודמת" title="החתונה הקודמת" data-testid="panel-prev">
          <ChevronUp className="h-4 w-4" />
        </button>
        <button type="button" onClick={onNext} disabled={!onNext} className={nav} aria-label="החתונה הבאה" title="החתונה הבאה" data-testid="panel-next">
          <ChevronDown className="h-4 w-4" />
        </button>
      </div>

      {error ? (
        <div className="space-y-3 p-8 text-center text-sm text-gray-300">
          <p>לא הצלחנו לטעון את התמונות: {error}</p>
          <button type="button" onClick={() => setAgain((n) => n + 1)} className="rounded-md border border-gray-700 bg-gray-800 px-3 py-2 hover:bg-gray-700">
            לנסות שוב
          </button>
        </div>
      ) : data === undefined ? (
        <div className="flex justify-center p-10">
          <Loader2 className="h-6 w-6 animate-spin text-brand-400" />
        </div>
      ) : usable.length === 0 ? (
        <p className="p-8 text-center text-sm text-gray-400">עוד אין תמונות בחתונה הזאת. מוסיפים אותן בעמוד הגלריה.</p>
      ) : (
        <>
          <div className="space-y-2 px-3 pt-3">
            <p className="text-sm text-gray-300">לחיצה על תמונה הופכת אותה לראשית. נשמר לבד.</p>
            {!g.sample && (
              <p className="rounded-md bg-amber-400/10 px-2.5 py-1.5 text-xs text-amber-200" data-testid="panel-real">
                זו גלריה אמיתית של זוג: התמונה הראשית תשתנה גם בגלריה שהם רואים.
              </p>
            )}
            {sets.length > 1 && (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="סט">
                <button type="button" onClick={() => pickSet("")} aria-pressed={!set} className={chip(!set)} data-testid="panel-set">
                  הכול
                </button>
                {sets.map((s) => (
                  <button key={s.id} type="button" onClick={() => pickSet(s.id)} aria-pressed={set === s.id} className={chip(set === s.id)} data-testid="panel-set">
                    {s.name} <span className="text-gray-500">{s.count}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div ref={top} className="min-h-0 flex-1 overflow-y-auto p-3" data-testid="panel-photos">
            <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(150px, 30%), 1fr))" }}>
              {shown.slice(0, limit).map((i) => {
                const main = i.key === cover;
                return (
                  <div key={i.key} className="group relative">
                    <button
                      type="button"
                      onClick={() => setCover(i.key)}
                      aria-pressed={main}
                      aria-label={main ? `${i.name}, התמונה הראשית` : `${i.name}, קביעה כתמונה ראשית`}
                      className={`block w-full overflow-hidden rounded-lg border-[3px] ${main ? "border-brand-400" : "border-transparent hover:border-gray-500"}`}
                      data-testid="panel-photo"
                    >
                      <img src={thumb(i.key)} alt="" loading="lazy" className="aspect-square w-full bg-gray-800 object-cover" style={{ objectPosition: "50% 30%" }} />
                    </button>
                    {main && <span className="pointer-events-none absolute bottom-2 right-2 rounded bg-brand-400 px-2 py-0.5 text-xs font-semibold text-brand-fg">ראשית</span>}
                    <button
                      type="button"
                      onClick={() => setViewKey(i.key)}
                      className="absolute left-2 top-2 grid h-8 w-8 place-items-center rounded-md bg-black/60 text-white hover:bg-black/90 focus-visible:opacity-100 lg:opacity-0 lg:group-hover:opacity-100"
                      aria-label={`${i.name} בגדול`}
                      title="לראות בגדול"
                      data-testid="panel-zoom"
                    >
                      <Maximize2 className="h-4 w-4" />
                    </button>
                  </div>
                );
              })}
            </div>
            {shown.length > limit && (
              <button type="button" onClick={() => setLimit((n) => n + PAGE)} className="mt-3 w-full rounded-md border border-gray-700 bg-gray-800 py-2.5 text-sm text-gray-200 hover:bg-gray-700" data-testid="panel-more">
                עוד תמונות ({(shown.length - limit).toLocaleString("he-IL")})
              </button>
            )}
          </div>
        </>
      )}
      {viewKey && shown.some((i) => i.key === viewKey) && (
        <PhotoViewer
          items={shown}
          index={shown.findIndex((i) => i.key === viewKey)}
          bigUrl={(key) => thumb(key, "l")}
          smallUrl={(key) => thumb(key)}
          cover={cover}
          describe={(i) => i.name}
          onMove={(n) => setViewKey(shown[n].key)}
          onClose={() => setViewKey(null)}
          onCover={(key) => setCover(key)}
        />
      )}
    </section>
  );
}
