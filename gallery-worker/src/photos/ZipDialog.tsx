import { useEffect, useRef, useState } from 'react';
import { useDialog } from '../lib/dialog';
import { countPhotoDownload } from '../lib/events';
import { usePin } from '../watch/Locked';
import { CloseIcon, CloudIcon, DownloadIcon } from '../watch/icons';
import type { PublicPhoto } from '../watch/types';
import { keepAwake } from './fetchPhoto';
import { canSaveToFolder, DiskError, downloadToFolder, folderName, pickFolder, type FolderHandle } from './folder';
import { canStreamToDisk, downloadPhotosZip, type ZipProgress } from './zip';

export interface ZipGroup {
  id: string;
  label: string;
  items: PublicPhoto[];
  /** The files together, when known. */
  bytes?: number;
}

/** From this many photos, a folder on the computer is offered first (it goes on from where it stopped); fewer: the ZIP. */
export const FOLDER_FROM = 100;

const mb = (n: number) => (n / 1024 / 1024 >= 1024 ? `${(n / 1024 / 1024 / 1024).toFixed(1)}GB` : `${Math.round(n / 1024 / 1024)}MB`);
const num = (n: number) => n.toLocaleString('he-IL');

interface Result {
  got: number;
  total: number;
  missing: string[];
  way: 'zip' | 'folder';
  /** They pressed stop. */
  stopped?: boolean;
  group: string;
  quality: 'full' | 'small';
}

/**
 * "Download several photos": which ones (the whole gallery, a set, the favourites…), which quality, then straight into
 * a folder on the computer, one ZIP (or parts of one) made in the browser, or the studio's Google Drive folder (`cloud`).
 * At the end it says how many are missing and downloads only those (Avira, §12קעג).
 */
export function ZipDialog({ base, groups, name, cloud, onClose, query }: { base: string; groups: ZipGroup[]; name: string; cloud?: { url: string }; onClose: () => void; query?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const usable = groups.filter((g) => g.items.length > 0);
  const [group, setGroup] = useState(usable[0]?.id ?? '');
  const [quality, setQuality] = useState<'full' | 'small'>('full');
  const [prog, setProg] = useState<ZipProgress | null>(null);
  const [way, setWay] = useState<'zip' | 'folder'>('zip');
  const [done, setDone] = useState<Result | null>(null);
  const [drive, setDrive] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const ctrl = useRef<AbortController | null>(null);
  /** The folder chosen for each group: completing it doesn't ask again. */
  const folder = useRef<{ of: string; at: FolderHandle } | null>(null);
  const stop = () => {
    ctrl.current?.abort();
    ctrl.current = null;
    setProg(null);
  };
  useDialog(box, () => {
    stop();
    onClose();
  });
  // Leaving the gallery's page inside the site stops the download too.
  useEffect(() => () => ctrl.current?.abort(), []);
  const chosen = usable.find((g) => g.id === group);
  const ensurePin = usePin();

  const run = async (how: 'zip' | 'folder', only?: string[]) => {
    if (!chosen) return;
    setError('');
    // Full quality may need the studio's download code (asked once per device).
    if (quality === 'full' && !(await ensurePin())) return;
    const what = `${name} - ${chosen.label}`;
    const keys = only && new Set(only);
    // The folder takes the whole group again (what is in it is skipped, and the names stay the same); a ZIP only the missing.
    const byKey = new Map(chosen.items.map((p) => [p.key, p]));
    const items = how === 'zip' && only ? only.flatMap((k) => byKey.get(k) ?? []) : chosen.items;
    let into: FolderHandle | null = null;
    if (how === 'folder') {
      try {
        into = only && folder.current?.of === group ? folder.current.at : await pickFolder();
      } catch (e) {
        // The browser opens the window only right after a click (typing the code came in between).
        setError((e as Error).name === 'SecurityError' ? 'לחצו שוב על הכפתור כדי לבחור תיקייה.' : 'לא הצלחנו לפתוח את התיקייה. אפשר להוריד כקובץ ZIP.');
        return;
      }
      if (!into) return;
      folder.current = { of: group, at: into };
    }
    setDone(null);
    setWay(how);
    const c = new AbortController();
    ctrl.current = c;
    const awake = keepAwake();
    const finish = (r: ZipProgress, stopped: boolean) => {
      const missing = r.missing ?? [];
      // Completing a ZIP: together with what came before.
      const before = how === 'zip' && keys ? chosen.items.length - items.length : 0;
      setDone({ got: before + items.length - missing.length, total: chosen.items.length, missing, way: how, stopped, group, quality });
    };
    try {
      const opts = { items, base, quality, signal: c.signal, onProgress: (p: ZipProgress) => !c.signal.aborted && setProg(p), query };
      const r = into ? await downloadToFolder({ ...opts, name: what, into }) : await downloadPhotosZip({ ...opts, name: only ? `${what} - השלמה` : what });
      if (!c.signal.aborted) {
        finish(r, false);
        if (r.total > r.failed) countPhotoDownload(base);
      } else if (into) finish(r, true);
    } catch (e) {
      if (e instanceof DiskError) setError(e.full ? 'אין מספיק מקום פנוי במחשב. פנו מקום ובחרו שוב את אותה תיקייה: ההורדה תמשיך מאותו מקום.' : 'לא הצלחנו לשמור בתיקייה הזו. בחרו תיקייה אחרת, או את אותה תיקייה שוב.');
      // Closing the "save as" window is not an error.
      else if ((e as Error).name !== 'AbortError' && !c.signal.aborted) setError('ההורדה לא הצליחה. בדקו את החיבור ונסו שוב.');
    } finally {
      awake();
      if (ctrl.current === c) ctrl.current = null;
      setProg(null);
    }
  };

  const result = done && done.group === group && done.quality === quality ? done : null;
  const folders = canSaveToFolder() && (chosen?.items.length ?? 0) >= FOLDER_FROM;
  const driveButton = cloud && (
    <button type="button" className="zip-btn ghost wide" onClick={() => setDrive(true)} data-testid="zip-cloud">
      <CloudIcon /> {result ? 'או מגוגל דרייב' : 'הורדה מגוגל דרייב'}
    </button>
  );
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(cloud!.url);
      setCopied(true);
    } catch {
      setError('ההעתקה לא הצליחה. אפשר לפתוח את גוגל דרייב ולהעתיק משם.');
    }
  };
  const title = drive ? 'איך מורידים מגוגל דרייב' : !result ? 'הורדת תמונות' : result.stopped ? 'ההורדה נעצרה' : result.missing.length ? 'כמעט סיימנו' : 'הכול ירד';

  return (
    <div className="modal-backdrop" onClick={() => !prog && onClose()}>
      <div ref={box} className="modal zip-dialog" role="dialog" aria-modal="true" aria-labelledby="zip-title" onClick={(e) => e.stopPropagation()} data-testid="zip-dialog">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 id="zip-title" style={{ margin: 0 }}>
            {title}
          </h2>
          <button type="button" className="pg-icon" onClick={() => (stop(), onClose())} aria-label="סגירה">
            <CloseIcon />
          </button>
        </div>
        {prog ? (
          <div className="zip-progress" role="status" data-testid="zip-progress">
            <progress max={prog.total} value={prog.done} />
            <span>
              {num(prog.done)} מתוך {num(prog.total)} תמונות · {mb(prog.bytes)}
              {way === 'zip' && !canStreamToDisk() && prog.part > 1 ? ` · חלק ${prog.part}` : ''}
            </span>
            {Boolean(prog.already) && <span className="zip-hint">{num(prog.already!)} תמונות כבר היו בתיקייה, ממשיכים משם.</span>}
            <span className="zip-hint">אפשר להמשיך לגלול בגלריה. אל תסגרו את הדף ואת המחשב עד שההורדה מסתיימת.</span>
            <button type="button" className="zip-btn ghost" onClick={() => (way === 'folder' ? ctrl.current?.abort() : stop())} data-testid="zip-stop">
              עצירה
            </button>
          </div>
        ) : drive && cloud ? (
          <div className="zip-progress" data-testid="drive-steps">
            <ol className="zip-steps">
              <li>פותחים מהמחשב, לא מהטלפון.</li>
              <li>לוחצים למעלה על "הורדת הכול". אם אתם מחוברים לחשבון גוגל: לוחצים על שם התיקייה, ואז "הורדה".</li>
              <li>גוגל מכין כמה קבצי ZIP. מחכים שכולם יירדו.</li>
            </ol>
            <a className="zip-btn wide" href={cloud.url} target="_blank" rel="noopener noreferrer" onClick={() => countPhotoDownload(base)} data-testid="drive-open">
              <CloudIcon /> מעבר לגוגל דרייב
            </a>
            <button type="button" className="zip-btn ghost wide" onClick={copy} data-testid="drive-copy">
              {copied ? '✓ הקישור הועתק' : 'העתקת הקישור למחשב'}
            </button>
            {error && <p className="zip-error">{error}</p>}
            <button type="button" className="zip-link" onClick={() => setDrive(false)}>
              חזרה
            </button>
          </div>
        ) : result && result.missing.length > 0 ? (
          <div className="zip-progress" data-testid="zip-missing">
            <progress max={result.total} value={result.got} />
            <span role="status">
              ירדו {num(result.got)} מתוך {num(result.total)} תמונות
              <br />
              <b className="zip-warn">{result.missing.length === 1 ? 'תמונה אחת עדיין חסרה' : `${num(result.missing.length)} תמונות עדיין חסרות`}</b>
            </span>
            {error && <p className="zip-error">{error}</p>}
            <button type="button" className="zip-btn wide" onClick={() => run(result.way, result.missing)} data-testid="zip-complete">
              <DownloadIcon /> {result.stopped ? 'להמשיך מאותו מקום' : result.missing.length === 1 ? 'השלמת התמונה החסרה' : `השלמת ${num(result.missing.length)} התמונות החסרות`}
            </button>
            {driveButton}
            <button type="button" className="zip-link" onClick={() => setDone(null)}>
              חזרה
            </button>
          </div>
        ) : (
          <>
            {result && (
              <p className="zip-done" role="status" data-testid="zip-done">
                ✓ {result.total === 1 ? 'ירדה תמונה אחת' : `ירדו ${num(result.total)} תמונות`}{result.way === 'folder' ? `. הן בתיקייה "${folderName(`${name} - ${chosen?.label}`)}"` : ''}.
              </p>
            )}
            <fieldset className="zip-choices">
              <legend>מה להוריד</legend>
              {usable.map((g) => (
                <label key={g.id}>
                  <input type="radio" name="zip-group" checked={group === g.id} onChange={() => setGroup(g.id)} />
                  <span>
                    {g.label} <span className="zip-n">({num(g.items.length)}{g.bytes && quality === 'full' ? ` · ${mb(g.bytes)}` : ''})</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <fieldset className="zip-choices">
              <legend>איכות</legend>
              <label>
                <input type="radio" name="zip-q" checked={quality === 'full'} onChange={() => setQuality('full')} data-testid="zip-full" />
                <span>
                  איכות מלאה <span className="zip-n">· הקבצים המקוריים, להדפסה ולשמירה</span>
                </span>
              </label>
              <label>
                <input type="radio" name="zip-q" checked={quality === 'small'} onChange={() => setQuality('small')} data-testid="zip-small" />
                <span>
                  איכות רגילה <span className="zip-n">· קבצים קטנים ומהירים, לטלפון ולרשתות</span>
                </span>
              </label>
            </fieldset>
            {error && <p className="zip-error">{error}</p>}
            {folders ? (
              <div className="zip-way" data-testid="zip-folder-way">
                <span className="zip-tag">מומלץ</span>
                <b>שמירה לתיקייה במחשב</b>
                <p className="zip-hint">התמונות נשמרות ישר לתיקייה, בלי ZIP. בחלון שייפתח יוצרים תיקייה חדשה ובוחרים אותה. אם זה נעצר באמצע, בוחרים שוב את אותה תיקייה וזה ממשיך מאותו מקום.</p>
                <button type="button" className="zip-btn wide" onClick={() => run('folder')} data-testid="zip-folder">
                  <DownloadIcon /> בחירת תיקייה והתחלה
                </button>
              </div>
            ) : (
              <>
                {!canStreamToDisk() && chosen && chosen.items.length > 150 && quality === 'full' && <p className="zip-hint">ההורדה תגיע בכמה קבצים (עד 500MB כל אחד). כדאי להוריד מהמחשב, בכרום.</p>}
                <button type="button" className="zip-btn wide" onClick={() => run('zip')} disabled={!chosen} data-testid="zip-start">
                  <DownloadIcon /> הורדה כקובץ ZIP
                </button>
              </>
            )}
            {cloud && (
              <div className="zip-way">
                <b>הורדה מגוגל דרייב</b>
                <p className="zip-hint">כל הגלריה באיכות מלאה, ישירות מהתיקייה של הסטודיו.</p>
                {driveButton}
              </div>
            )}
            {folders && (
              <button type="button" className="zip-link" onClick={() => run('zip')} data-testid="zip-start">
                או: הורדה כקובץ ZIP
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
