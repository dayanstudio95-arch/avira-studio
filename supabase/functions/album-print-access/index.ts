// Public, unauthenticated Edge Function backing the print-shop file-download page.
// No Supabase session — the raw token is the print shop's only credential, hashed and
// looked up directly against print_access_links.token_hash on EVERY request (both
// actions re-validate independently — 'listFiles' never trusts a prior 'validate'
// call). revoked_at / expires_at are checked on every lookup, not just at creation.
//
// This function only ever returns time-limited SIGNED Storage URLs — it never proxies
// file bytes itself (Edge Functions here are capped at ~2s CPU / 400s wall-clock, and
// there can be 30-40+ full-resolution files per order). The actual ZIP assembly happens
// client-side in the print shop's own browser, per CLAUDE.md's iron rules.
//
// Delivers only the order's APPROVED version's spreads (album_orders.approved_version_id)
// — never the couple's current in-review draft — so a print shop can only ever receive
// files the couple has actually signed off on.
// Except a link made for one version (print_access_links.version_id, 0111 — the album editor's
// "קישור להורדה באיכות מלאה", 2026-11-05): it serves that version, approved or not, and only when
// the version belongs to the link's own order and studio.
// Except also a link made for one enlargement photo (print_access_links.file_key, 0131 — the order page's print
// link, 2026-12-29): it serves that photo and nothing else of the order, and only from the order's own add-ons folder.
import { handleOptions, jsonResponse } from '../_shared/cors.ts';
import { createServiceRoleClient } from '../_shared/supabaseClients.ts';
import { checkRateLimit } from '../_shared/rateLimit.ts';
import { hashToken } from '../_shared/albumTokens.ts';

const BUCKET = 'album-files';
const SIGNED_URL_TTL_SECONDS = 60 * 60; // 1 hour — enough time to assemble a large ZIP client-side

function getClientIp(req: Request): string {
  const fwd = req.headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return req.headers.get('cf-connecting-ip')?.trim() || 'unknown';
}

async function resolveLinkByToken(supabase: any, token: string) {
  if (!token || typeof token !== 'string') return { error: 'טוקן חסר', status: 400 };
  const tokenHash = await hashToken(token);
  const { data: link, error } = await supabase
    .from('print_access_links')
    .select('*')
    .eq('token_hash', tokenHash)
    .maybeSingle();
  if (error) return { error: error.message, status: 500 };
  if (!link) return { error: 'קישור לא תקין', status: 404 };
  if (link.revoked_at) return { error: 'הקישור בוטל', status: 403 };
  if (link.expires_at && new Date(link.expires_at).getTime() < Date.now()) {
    return { error: 'הקישור פג תוקף', status: 403 };
  }
  return { link };
}

async function logAccess(supabase: any, link: any, eventType: 'viewed' | 'downloaded', req: Request) {
  try {
    await supabase.from('print_access_events').insert({
      tenant_id: link.tenant_id,
      print_access_link_id: link.id,
      event_type: eventType,
      ip_address: getClientIp(req),
    });
  } catch (e) {
    console.error('[album-print-access] access log insert failed:', e?.message || e);
  }
}

Deno.serve(async (req) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;

  const rateLimit = await checkRateLimit(req, 'album-print-access');
  if (!rateLimit.allowed) {
    return jsonResponse({ error: 'יותר מדי בקשות, נסה שוב בעוד כמה דקות' }, { status: 429 });
  }

  try {
    const body = await req.json();
    const { token, action } = body ?? {};
    const supabase = createServiceRoleClient();

    const resolved = await resolveLinkByToken(supabase, token);
    if (resolved.error) return jsonResponse({ error: resolved.error }, { status: resolved.status });
    const link = resolved.link;

    const { data: order } = await supabase
      .from('album_orders')
      .select('id, tenant_id, couple_names_manual, wedding_date_manual, approved_version_id, event_id')
      .eq('id', link.album_order_id)
      .maybeSingle();
    if (!order) return jsonResponse({ error: 'ההזמנה המקושרת לא נמצאה' }, { status: 404 });

    if (link.file_key) {
      const own = `${order.tenant_id}/${order.id}/addons/`;
      if (link.tenant_id !== order.tenant_id || !link.file_key.startsWith(own) || link.file_key.includes('..')) {
        return jsonResponse({ error: 'קישור לא תקין' }, { status: 404 });
      }
      const fileName = link.file_name || `enlargement${extensionOf(link.file_key)}`;
      if (action === 'validate') {
        let coupleNames = order.couple_names_manual;
        if (!coupleNames && order.event_id) {
          const { data: eventRow } = await supabase.from('events').select('couple_names').eq('id', order.event_id).maybeSingle();
          coupleNames = eventRow?.couple_names || null;
        }
        await logAccess(supabase, link, 'viewed', req);
        return jsonResponse({ kind: 'file', ready: true, coupleNames, fileName });
      }
      if (action === 'getFile') {
        const { data: signed, error: signError } = await supabase.storage.from(BUCKET).createSignedUrl(link.file_key, SIGNED_URL_TTL_SECONDS);
        if (signError || !signed?.signedUrl) return jsonResponse({ error: 'הקובץ לא נמצא' }, { status: 404 });
        await logAccess(supabase, link, 'downloaded', req);
        // The name is added here and not by createSignedUrl's `download`, which encodes Hebrew twice.
        const sep = signed.signedUrl.includes('?') ? '&' : '?';
        return jsonResponse({ fileName, signedUrl: `${signed.signedUrl}${sep}download=${encodeURIComponent(fileName)}` });
      }
      return jsonResponse({ error: 'פעולה לא מוכרת' }, { status: 400 });
    }

    // Which version this link serves: its own (a sketch link), else the order's approved one (the print shop's).
    let versionId: string | null = order.approved_version_id;
    let versionNumber: number | null = null;
    if (link.version_id) {
      const { data: v } = await supabase
        .from('album_versions')
        .select('id, version_number')
        .eq('id', link.version_id)
        .eq('album_order_id', order.id)
        .eq('tenant_id', order.tenant_id)
        .maybeSingle();
      if (!v) return jsonResponse({ error: 'הגרסה של הקישור לא נמצאה' }, { status: 404 });
      versionId = v.id;
      versionNumber = v.version_number;
    }

    let coupleNames = order.couple_names_manual;
    let weddingDate = order.wedding_date_manual;
    if (order.event_id) {
      const { data: eventRow } = await supabase.from('events').select('couple_names, date').eq('id', order.event_id).maybeSingle();
      coupleNames = coupleNames || eventRow?.couple_names || null;
      weddingDate = weddingDate || eventRow?.date || null;
    }

    // Photos marked for enlargement (canvas / glass) whose files the studio prepared
    // (album_designs.enlargements[].file_key, 0081) — a separate download on the same page.
    const enlargementFiles = async () => {
      const { data: design } = await supabase.from('album_designs').select('enlargements').eq('tenant_id', order.tenant_id).eq('album_order_id', order.id).maybeSingle();
      return (design?.enlargements || []).filter((e: any) => typeof e.fileKey === 'string' && e.fileKey.startsWith(`${order.tenant_id}/${order.id}/enlargements/`));
    };

    if (action === 'validate') {
      await logAccess(supabase, link, 'viewed', req);
      return jsonResponse({
        coupleNames,
        weddingDate,
        ready: !!versionId,
        kind: link.version_id ? 'version' : 'print',
        versionNumber,
        enlargementCount: link.version_id ? 0 : (await enlargementFiles()).length,
      });
    }

    if (action === 'listEnlargements') {
      const list = link.version_id ? [] : await enlargementFiles();
      if (!list.length) return jsonResponse({ files: [] });
      const { data: signed, error: signError } = await supabase.storage.from(BUCKET).createSignedUrls(list.map((e: any) => e.fileKey), SIGNED_URL_TTL_SECONDS);
      if (signError) return jsonResponse({ error: signError.message }, { status: 500 });
      await logAccess(supabase, link, 'downloaded', req);
      const kind: Record<string, string> = { canvas: 'canvas', glass: 'glass' };
      return jsonResponse({
        files: list.map((e: any, i: number) => ({
          sequenceNumber: i + 1,
          fileName: `${String(i + 1).padStart(2, '0')}-${kind[e.category] || 'print'}-${e.orientation === 'landscape' ? 'landscape' : 'portrait'}${extensionOf(e.fileKey)}`,
          product: e.addonName || null,
          signedUrl: signed[i]?.signedUrl ?? null,
        })),
      });
    }

    if (action === 'listFiles') {
      if (!versionId) {
        return jsonResponse({ error: 'האלבום עדיין לא אושר על ידי הזוג' }, { status: 400 });
      }
      const { data: spreads, error: spreadsError } = await supabase
        .from('album_spreads')
        .select('sequence_number, file_key')
        .eq('version_id', versionId)
        .order('sequence_number', { ascending: true });
      if (spreadsError) return jsonResponse({ error: spreadsError.message }, { status: 500 });
      if (!spreads?.length) return jsonResponse({ files: [] });

      const paths = spreads.map((s: any) => s.file_key);
      const { data: signed, error: signError } = await supabase.storage.from(BUCKET).createSignedUrls(paths, SIGNED_URL_TTL_SECONDS);
      if (signError) return jsonResponse({ error: signError.message }, { status: 500 });

      await logAccess(supabase, link, 'downloaded', req);

      const files = spreads.map((s: any, i: number) => ({
        sequenceNumber: s.sequence_number,
        fileName: `spread-${String(s.sequence_number).padStart(2, '0')}${extensionOf(s.file_key)}`,
        signedUrl: signed[i]?.signedUrl ?? null,
      }));
      return jsonResponse({ files });
    }

    return jsonResponse({ error: 'פעולה לא מוכרת' }, { status: 400 });
  } catch (error) {
    return jsonResponse({ error: error.message }, { status: 500 });
  }
});

function extensionOf(fileKey: string): string {
  const match = /\.[a-zA-Z0-9]+$/.exec(fileKey);
  return match ? match[0] : '';
}
