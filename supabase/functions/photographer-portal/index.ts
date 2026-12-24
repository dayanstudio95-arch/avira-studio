// The photographers' upload page (Avira, 2026-12-24, the owner's request) — its only door. A photographer signs in at
// /photographer with his phone and the password the owner set (staff_portal_access, 0112: editor-portal's login /
// logout / admin_*, the same for every team member), sees only the weddings he photographed, and uploads the photos to
// the studio's own Google Drive.
//
// He never gets the Drive's token (drive.file reaches every gallery folder the system made): this function opens one
// resumable upload per photo and hands out that upload's address alone — it can put the bytes of that one photo and
// nothing else. The address is opened with the page's Origin, so Google lets a browser there use it. The bytes go
// straight from his computer to Google.
//
//   list     { token }                         → { name, events }
//   prepare  { token, eventId, dirs }          → { have: [{ d, n, s }], free }   (folders made; what is already there)
//   open     { token, eventId, files, check? } → { files: [{ url, type } | { done } | { error, fatal? }] }  (up to 12)
//   finish   { token, eventId, count }         → { event }   (marks work status, tells the studio)
//   no_space { token, eventId, need }          → { error }   (the Drive is too full: tells the studio)
//
// Nothing here deletes or changes a file. Every call checks that the event is his; folders come from our own row
// (photographer_uploads, 0122), never from the browser.
import { handleOptions, jsonResponse } from '../_shared/cors.ts';
import { createServiceRoleClient } from '../_shared/supabaseClients.ts';
import { checkRateLimit } from '../_shared/rateLimit.ts';
import { hashToken } from '../_shared/albumTokens.ts';
import { appOrigin, getDriveAccess } from '../_shared/googleDriveAuth.ts';
import { eventFolderName } from '../_shared/eventFolder.ts';
import { sendPush } from '../_shared/webPush.ts';
import {
  DONE_FIELD, MAX_BATCH, MAX_FOLDERS, cleanDir, cleanPhoto, finishAlert, galleryState, imageType, portalEvent, shooterRole, type PhotoAsk,
} from '../_shared/photographerPortal.ts';

const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const DAY = 24 * 60 * 60 * 1000;
const LIST_DAYS = 120;
const EVENT_COLUMNS = 'id, tenant_id, date, couple_names, venue, team, photographer1_done, photographer2_done';
const RELOGIN = { relogin: true, error: 'צריך להתחבר שוב' };
const FULL = 'אין מספיק מקום בגוגל דרייב של הסטודיו. הסטודיו קיבל על זה התראה. אחרי שיתפנה מקום לוחצים "לנסות שוב", וממשיכים מאותו מקום.';
const NO_DRIVE = 'הגוגל דרייב של הסטודיו לא מחובר כרגע. הסטודיו קיבל על זה התראה. נסו שוב מאוחר יותר.';
const FOLDER_GONE = 'התיקייה של האירוע בדרייב הוזזה או נמחקה. לוחצים "לנסות שוב".';

/** An error whose Hebrew words go to the page. */
class Told extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

// ── who ──────────────────────────────────────────────────────────────────
// The same check as editor-portal's sessionFrom: a signed-in device of a team member who still has access.
async function sessionFrom(db: any, token: unknown) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const { data: s } = await db
    .from('staff_portal_sessions')
    .select('id, tenant_id, staff_member_id, expires_at, revoked_at, last_seen_at')
    .eq('token_hash', await hashToken(token))
    .maybeSingle();
  if (!s || s.revoked_at || new Date(s.expires_at).getTime() < Date.now()) return null;
  const [{ data: staff }, { data: access }] = await Promise.all([
    db.from('staff_members').select('id, tenant_id, name').eq('id', s.staff_member_id).maybeSingle(),
    db.from('staff_portal_access').select('id').eq('staff_member_id', s.staff_member_id).maybeSingle(),
  ]);
  if (!staff || !access || staff.tenant_id !== s.tenant_id) return null;
  if (!s.last_seen_at || Date.now() - new Date(s.last_seen_at).getTime() > 60 * 60 * 1000) {
    await db.from('staff_portal_sessions').update({ last_seen_at: new Date().toISOString() }).eq('id', s.id);
  }
  return { ...staff, name: String(staff.name || '').trim() } as { id: string; tenant_id: string; name: string };
}

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });

/** The event, when `me` is one of its photographers and it already happened; throws otherwise. */
async function myEvent(db: any, me: any, eventId: unknown) {
  const id = typeof eventId === 'string' && /^[0-9a-f-]{36}$/i.test(eventId) ? eventId : '';
  const { data: ev } = id ? await db.from('events').select(EVENT_COLUMNS).eq('id', id).eq('tenant_id', me.tenant_id).maybeSingle() : { data: null };
  const role = ev ? shooterRole(ev.team, me.name) : null;
  if (!ev || !role || String(ev.date || '').slice(0, 10) > today()) throw new Told('האירוע לא נמצא', 404);
  return { ev, role };
}

const myRow = async (db: any, me: any, ev: any) =>
  (await db.from('photographer_uploads').select('*').eq('tenant_id', me.tenant_id).eq('event_id', ev.id).eq('staff_member_id', me.id).maybeSingle()).data;

// ── the studio's alerts ──────────────────────────────────────────────────
async function tell(db: any, tenantId: string, type: string, title: string, body: string, tag: string) {
  try {
    await db.from('notifications').insert({ tenant_id: tenantId, type, title, body });
  } catch (e) {
    console.error('[photographer-portal] notification insert failed:', (e as Error)?.message || e);
  }
  await sendPush(db, tenantId, 'staff', { title, body, url: '/photos', tag });
}

/** Something only the studio can fix (a full Drive, a lost connection) — at most once in 12 hours for each. */
async function tellProblem(db: any, me: any, title: string, body: string) {
  const { data } = await db.from('notifications').select('id').eq('tenant_id', me.tenant_id).eq('type', 'staff_photos_problem').eq('title', title)
    .gte('created_at', new Date(Date.now() - DAY / 2).toISOString()).limit(1);
  if (!data?.length) await tell(db, me.tenant_id, 'staff_photos_problem', title, body, 'photos-problem');
}

// ── the studio's Drive ───────────────────────────────────────────────────
const q = (s: string) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function driveToken(db: any, me: any): Promise<{ token: string; root: string }> {
  let access = null;
  try {
    access = await getDriveAccess(db, me.tenant_id);
  } catch (e) {
    console.error('[photographer-portal] drive access:', (e as Error)?.message || e);
  }
  if (!access) {
    await tellProblem(db, me, `⚠️ ${me.name} לא מצליח להעלות תמונות`, 'הגוגל דרייב לא מחובר. מחברים אותו שוב בעמוד של גלריה חדשה.');
    throw new Told(NO_DRIVE, 503);
  }
  return { token: access.accessToken, root: access.rootFolderId };
}

/** Drive's answer as JSON; null for a 404; tried again when Google is busy. */
async function drive(token: string, path: string, method = 'GET', body?: unknown): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(path.startsWith('https://') ? path : `${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.ok) return await res.json();
    if (res.status === 404) return null;
    const text = await res.text().catch(() => '');
    const busy = res.status === 429 || res.status >= 500 || (res.status === 403 && /rateLimitExceeded/i.test(text));
    if (!busy || attempt >= 3) {
      if (/storageQuotaExceeded/.test(text)) throw new Told(FULL, 507);
      throw new Error(`drive ${method} ${res.status}`);
    }
    await sleep(500 * 2 ** attempt);
  }
}

const search = (token: string, query: string, fields: string, page = '') =>
  drive(token, `?q=${encodeURIComponent(query)}&fields=${encodeURIComponent(`nextPageToken,files(${fields})`)}&pageSize=1000${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`);
const makeFolder = async (token: string, name: string, parent: string): Promise<string> =>
  (await drive(token, '?fields=id', 'POST', { name, mimeType: FOLDER_MIME, parents: [parent] })).id;
/** A folder still there (not in the trash). */
const alive = async (token: string, id: string | null | undefined) => {
  const f = id ? await drive(token, `/${encodeURIComponent(id)}?fields=id,trashed`) : null;
  return Boolean(f?.id && !f.trashed);
};
const folderIn = async (token: string, parent: string, name: string): Promise<string> =>
  (await search(token, `name = '${q(name)}' and '${q(parent)}' in parents and mimeType = '${FOLDER_MIME}' and trashed = false`, 'id'))?.files?.[0]?.id || makeFolder(token, name, parent);

/**
 * The event's folder: the one its photos already go to (the other photographer's upload, or the event's gallery that was
 * uploaded from the system), else the system's own folder of this name (as the gallery page looks for it), else a new one.
 */
async function eventFolder(db: any, me: any, ev: any, token: string, root: string): Promise<string> {
  const { data: rows } = await db.from('photographer_uploads').select('event_folder_id, started_at').eq('tenant_id', me.tenant_id).eq('event_id', ev.id).order('started_at');
  const known: string[] = (rows || []).map((r: any) => r.event_folder_id);
  const { data: galleries } = await db.from('films_galleries').select('id').eq('tenant_id', me.tenant_id).eq('event_id', ev.id).eq('kind', 'photos').is('deleted_at', null);
  if (galleries?.length) {
    const { data: tasks } = await db.from('drive_tasks').select('folder_id').eq('tenant_id', me.tenant_id).eq('kind', 'file')
      .in('gallery_id', galleries.map((g: any) => g.id)).order('created_at', { ascending: false }).limit(1);
    if (tasks?.[0]?.folder_id) known.push(tasks[0].folder_id);
  }
  for (const id of [...new Set(known)]) if (await alive(token, id)) return id;
  const name = eventFolderName(ev.couple_names, ev.date);
  const found = await search(token, `name = '${q(name)}' and mimeType = '${FOLDER_MIME}' and trashed = false`, 'id');
  return (found?.files || []).find((f: any) => f.id !== root)?.id || makeFolder(token, name, root);
}

/**
 * Everything in the photographer's folder: { folders: { "חופה": id }, photos: [{ d, n, s }] }. `known` = the folders
 * saved on his row: one that Google's list does not show yet (made a moment ago) is still used, not made again.
 */
async function tree(token: string, folderId: string, known: Record<string, string> = {}) {
  const folders: Record<string, string> = { '': folderId };
  const photos: { d: string; n: string; s: number }[] = [];
  let level = [''];
  for (let depth = 0; level.length && depth <= 2; depth++) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 8) {
      await Promise.all(level.slice(i, i + 8).map(async (key) => {
        let page = '';
        do {
          const r = await search(token, `'${q(folders[key])}' in parents and trashed = false`, 'id,name,size,mimeType', page);
          for (const f of r?.files || []) {
            if (f.mimeType === FOLDER_MIME) {
              const k = key ? `${key}/${f.name}` : f.name;
              if (!folders[k]) {
                folders[k] = f.id;
                next.push(k);
              }
            } else if (imageType(f.name)) photos.push({ d: key, n: f.name, s: Number(f.size) || 0 });
          }
          page = r?.nextPageToken || '';
        } while (page);
      }));
    }
    for (const [k, id] of Object.entries(known)) {
      if (!k || folders[k] || k.split('/').length !== depth + 1 || !(await alive(token, id))) continue;
      folders[k] = id;
      next.push(k);
    }
    level = next;
  }
  return { folders, photos };
}

// ── actions ──────────────────────────────────────────────────────────────
async function list(db: any, me: any) {
  const { data, error } = await db.from('events').select(EVENT_COLUMNS).eq('tenant_id', me.tenant_id)
    .gte('date', new Date(Date.now() - LIST_DAYS * DAY).toISOString().slice(0, 10)).lte('date', today())
    .order('date', { ascending: false }).limit(500);
  if (error) throw new Told('שגיאה בטעינת האירועים', 500);
  const mine = (data || []).map((ev: any) => ({ ev, role: shooterRole(ev.team, me.name) })).filter((x: any) => x.role);
  const { data: rows } = mine.length
    ? await db.from('photographer_uploads').select('event_id, photo_count, last_upload_at, finished_at').eq('staff_member_id', me.id).in('event_id', mine.map((x: any) => x.ev.id))
    : { data: [] };
  const of = new Map((rows || []).map((r: any) => [r.event_id, r]));
  return jsonResponse({ name: me.name, events: mine.map((x: any) => portalEvent(x.ev, x.role, of.get(x.ev.id) as any)) });
}

/**
 * Both photographers started at the same second and each made the event's folder: this one's folder moves into the
 * other's (a gallery reads one folder — his photos would have been left out of it).
 */
async function oneEventFolder(db: any, me: any, ev: any, token: string, mine: string, folderId: string) {
  const { data } = await db.from('photographer_uploads').select('event_folder_id').eq('tenant_id', me.tenant_id).eq('event_id', ev.id).order('started_at').limit(1);
  const lead = data?.[0]?.event_folder_id;
  if (!lead || lead === mine || !(await alive(token, lead))) return;
  await drive(token, `/${encodeURIComponent(folderId)}?addParents=${encodeURIComponent(lead)}&removeParents=${encodeURIComponent(mine)}&fields=id`, 'PATCH', {});
  await db.from('photographer_uploads').update({ event_folder_id: lead }).eq('event_id', ev.id).eq('staff_member_id', me.id);
}

async function prepare(db: any, me: any, body: any) {
  const { ev, role } = await myEvent(db, me, body?.eventId);
  const asked = (Array.isArray(body?.dirs) ? body.dirs : []).map(cleanDir);
  if (asked.length > MAX_FOLDERS || asked.some((d: any) => !d)) throw new Told('שם של אחת התיקיות לא תקין, או שיש יותר מדי תיקיות');
  const { token, root } = await driveToken(db, me);
  const row = await myRow(db, me, ev);
  const eventFolderId = await eventFolder(db, me, ev, token, root);
  const kept = row && row.event_folder_id === eventFolderId && (await alive(token, row.folder_id));
  const folderId = kept ? row.folder_id : await folderIn(token, eventFolderId, me.name);
  const { folders, photos } = await tree(token, folderId, kept ? row.folders : {});
  // The folders he dropped, by their names; a parent before its child.
  for (const dir of asked as string[][]) {
    for (let i = 1; i <= dir.length; i++) {
      const key = dir.slice(0, i).join('/');
      if (!folders[key]) folders[key] = await makeFolder(token, dir[i - 1], folders[dir.slice(0, i - 1).join('/')]);
    }
  }
  const fields = { event_folder_id: eventFolderId, folder_id: folderId, folders, photographer_name: me.name, role, last_upload_at: new Date().toISOString() };
  const { error } = row
    ? await db.from('photographer_uploads').update(fields).eq('id', row.id)
    : await db.from('photographer_uploads').insert({ tenant_id: me.tenant_id, event_id: ev.id, staff_member_id: me.id, ...fields });
  if (error) {
    console.error('[photographer-portal] row:', error.message);
    throw new Told('שגיאה, נסו שוב', 500);
  }
  await oneEventFolder(db, me, ev, token, eventFolderId, folderId);
  const quota = (await drive(token, 'https://www.googleapis.com/drive/v3/about?fields=storageQuota').catch(() => null))?.storageQuota;
  const free = quota?.limit ? Math.max(0, Number(quota.limit) - Number(quota.usage || 0)) : null;
  return jsonResponse({ have: photos, free });
}

async function openOne(token: string, origin: string, folderId: string, f: PhotoAsk, check: boolean): Promise<Record<string, unknown>> {
  // A photo sent again after the connection dropped: it may have arrived after all.
  if (check) {
    const there = await search(token, `name = '${q(f.name)}' and '${q(folderId)}' in parents and trashed = false`, 'id,size').catch(() => null);
    if ((there?.files || []).some((x: any) => Number(x.size) === f.size)) return { done: true };
  }
  const res = await fetch(`${UPLOAD}?uploadType=resumable&fields=id`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': f.type,
      'X-Upload-Content-Length': String(f.size),
      Origin: origin,
    },
    body: JSON.stringify({ name: f.name, parents: [folderId] }),
  });
  const url = res.headers.get('Location');
  const text = res.ok ? '' : await res.text().catch(() => '');
  if (res.ok && url) return { url, type: f.type };
  if (/storageQuotaExceeded/.test(text)) return { error: FULL, fatal: 'full' };
  if (res.status === 404) return { error: FOLDER_GONE, fatal: 'folder' };
  return { error: `google ${res.status}` };
}

async function open(db: any, req: Request, me: any, body: any) {
  const { ev } = await myEvent(db, me, body?.eventId);
  const files = (Array.isArray(body?.files) ? body.files : []).map(cleanPhoto);
  if (!files.length || files.length > MAX_BATCH) throw new Told('בקשה לא תקינה');
  const row = await myRow(db, me, ev);
  if (!row) throw new Told('בקשה לא תקינה', 409);
  const { token } = await driveToken(db, me);
  const origin = appOrigin(req.headers.get('origin'));
  const out = await Promise.all(files.map((f: PhotoAsk | null) => {
    const folderId = f ? row.folders?.[f.dir.join('/')] : null;
    if (!f || typeof folderId !== 'string') return { error: 'קובץ לא תקין', fatal: 'file' };
    return openOne(token, origin, folderId, f, body?.check === true);
  }));
  if (out.some((r: any) => r.fatal === 'full')) await tellFull(db, me, ev);
  await db.from('photographer_uploads').update({ last_upload_at: new Date().toISOString() }).eq('id', row.id);
  return jsonResponse({ files: out });
}

const tellFull = (db: any, me: any, ev: any) =>
  tellProblem(db, me, '⚠️ הגוגל דרייב מלא', `${me.name} לא מצליח להעלות את התמונות של ${ev.couple_names || 'הזוג'}. מפנים מקום או מגדילים את האחסון, והוא ממשיך מאותו מקום.`);

async function noSpace(db: any, me: any, body: any) {
  const { ev } = await myEvent(db, me, body?.eventId);
  const { token } = await driveToken(db, me);
  const quota = (await drive(token, 'https://www.googleapis.com/drive/v3/about?fields=storageQuota').catch(() => null))?.storageQuota;
  const free = quota?.limit ? Number(quota.limit) - Number(quota.usage || 0) : Infinity;
  if (free < Number(body?.need)) await tellFull(db, me, ev);
  return jsonResponse({ error: FULL });
}

/** The event's photo gallery: linked to it, or of the same couple on that day (as the galleries page matches them). */
async function galleryOf(db: any, me: any, ev: any) {
  const found = () => db.from('films_galleries').select('id, couple_name, folder_url, photo_count').eq('tenant_id', me.tenant_id).eq('kind', 'photos').is('deleted_at', null);
  const { data: linked } = await found().eq('event_id', ev.id).order('created_at', { ascending: false }).limit(1);
  if (linked?.length) return linked[0];
  const { data: sameDay } = await found().is('event_id', null).eq('event_date', ev.date);
  return (sameDay || []).find((g: any) => eventFolderName(g.couple_name, '') === eventFolderName(ev.couple_names, '')) || null;
}

async function finish(db: any, me: any, body: any) {
  const { ev, role } = await myEvent(db, me, body?.eventId);
  const row = await myRow(db, me, ev);
  if (!row) throw new Told('בקשה לא תקינה', 409);
  const { token } = await driveToken(db, me);
  const { photos } = await tree(token, row.folder_id, row.folders);
  // Google's list may lag a moment behind the last photos; the page knows how many it sent.
  const said = Number.isInteger(body?.count) && body.count > 0 && body.count <= 20000 ? body.count : 0;
  const count = photos.length ? Math.max(photos.length, Math.min(said, photos.length + 50)) : 0;
  if (!count) throw new Told('עוד לא רואים את התמונות בדרייב. נסו שוב בעוד דקה.', 409);
  const first = !row.finished_at;
  const added = count - (first ? 0 : Number(row.photo_count) || 0);
  const now = new Date().toISOString();
  const saved = { photo_count: count, total_bytes: photos.reduce((s, p) => s + p.s, 0), finished_at: now, last_upload_at: now };
  const { error } = await db.from('photographer_uploads').update(saved).eq('id', row.id);
  if (error) throw new Told('השמירה נכשלה, נסו שוב', 500);
  const field = DONE_FIELD[role];
  if (ev[field] !== true) {
    const { error: markErr } = await db.from('events').update({ [field]: true }).eq('id', ev.id).eq('tenant_id', me.tenant_id);
    if (markErr) console.error('[photographer-portal] mark:', markErr.message);
  }
  if (first || added > 0) {
    const other = role === 'photographer1' ? 'photographer2' : 'photographer1';
    const { title, body: text } = finishAlert({
      name: me.name, couple: ev.couple_names || '', date: ev.date, count, added, first,
      waitingFor: ev[DONE_FIELD[other]] === true ? '' : String((ev.team || []).find((m: any) => m?.role === other)?.staffMemberName || '').trim(),
      gallery: galleryState(await galleryOf(db, me, ev), row.event_folder_id),
    });
    await tell(db, me.tenant_id, 'staff_photos_uploaded', title, text, `photos-${ev.id}`);
  }
  return jsonResponse({ event: portalEvent(ev, role, { ...row, ...saved }) });
}

Deno.serve(async (req) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;
  try {
    const body = await req.json().catch(() => ({}));
    const db = createServiceRoleClient();
    const limit = await checkRateLimit(req, 'photographer-portal', { maxHits: 1500, windowSeconds: 600 });
    if (!limit.allowed) return jsonResponse({ error: 'יותר מדי בקשות, נסו שוב בעוד כמה דקות' }, { status: 429 });
    const me = await sessionFrom(db, body?.token);
    if (!me) return jsonResponse(RELOGIN);
    if (body.action === 'list') return await list(db, me);
    if (body.action === 'prepare') return await prepare(db, me, body);
    if (body.action === 'open') return await open(db, req, me, body);
    if (body.action === 'finish') return await finish(db, me, body);
    if (body.action === 'no_space') return await noSpace(db, me, body);
    return jsonResponse({ error: 'פעולה לא מוכרת' }, { status: 400 });
  } catch (e) {
    if (e instanceof Told) return jsonResponse({ error: e.message }, { status: e.status });
    console.error('[photographer-portal]', (e as Error)?.message || e);
    return jsonResponse({ error: 'שגיאה, נסו שוב' }, { status: 500 });
  }
});
