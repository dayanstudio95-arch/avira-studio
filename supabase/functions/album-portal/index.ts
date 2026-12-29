// Public, unauthenticated Edge Function backing the couple-facing wedding album
// portal (/album/:token — see App.jsx). No Supabase session ever exists here, exactly
// like get-lead-public / submit-production-questionnaire — the raw token from the URL
// is the couple's only credential. It is hashed (see _shared/albumTokens.ts) and looked
// up directly against album_orders.portal_token_hash on EVERY request (never trusted
// from a prior call), and portal_token_revoked_at is checked every time too, not just
// once at link-creation time. See CLAUDE.md's "Wedding Albums module" section for the
// full set of isolation/security/data-integrity rules this function follows.
//
// Single action-dispatch endpoint (POST { token, action, ...params }), mirroring the
// action-based pattern already used by supabase/functions/coordinator-leads. Every
// action re-resolves the order from the token first — nothing here ever trusts a
// client-supplied albumOrderId/eventId directly.
import { handleOptions, jsonResponse } from '../_shared/cors.ts';
import { createServiceRoleClient } from '../_shared/supabaseClients.ts';
import { checkRateLimit, checkRateLimitForKey } from '../_shared/rateLimit.ts';
import { hashToken } from '../_shared/albumTokens.ts';
import { sanitizeClientDoc, clientAssets, safeUploadName, MAX_PAGES, sanitizeSource, sanitizeEnlargements } from '../_shared/albumDesignSanitize.ts';
import { sendWhatsApp } from '../_shared/whatsapp.ts';
import { hebrewDay } from '../_shared/pixiesetFavorites.ts';
import {
  ALBUM_GROUP_CHAT_KEY, ALBUM_GROUP_ENABLED_KEYS, ALBUM_GROUP_TEMPLATE_KEYS, renderAlbumGroupMessage,
  spreadNumbersText, formatShekels, addonsText, type AlbumGroupKind,
} from '../_shared/albumGroupNotify.ts';
import {
  PURCHASE_STATUSES, CHOICE_LOCKED, canCoupleChangeChoice, canChoosePayment, PAYMENT_CHOICES, engravingProblem, shippingPhoneProblem,
} from '../_shared/albumChoice.ts';
import { normalizeIsraeliPhone } from '../_shared/phone.ts';

const BUCKET = 'album-files';
const SIGNED_URL_TTL_SECONDS = 60 * 30; // 30 min — long enough to browse a full gallery

// Runs `fn` over `items` with at most `limit` calls in flight at once. Firing all
// 30-40 spreads' signed-URL (transform) requests in one Promise.all overwhelmed
// Supabase's image-render pipeline (observed as bulk network failures on the
// admin grid, same root cause) — a small concurrency cap is much gentler.
async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      results[current] = await fn(items[current]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// Authoritative, server-side engraving pricing matrix. Kept in sync manually with the
// identical (display-only) copy in src/pages/AlbumPortal.jsx — this copy is the one that
// actually determines what gets charged and snapshotted, never trust the client's total.
const ENGRAVING_PRICES: Record<string, Record<string, number>> = {
  colored: { main_only: 110, full_set: 220 },
  blind: { main_only: 100, full_set: 130 },
};
function getEngravingPrice(type: string | null, scope: string | null): number {
  if (!type || !scope) return 0;
  return ENGRAVING_PRICES[type]?.[scope] ?? 0;
}
// Blind (colorless) engraving is only allowed on faux-leather base covers — hard
// restriction, enforced here (not just hinted at in the UI).
const BLIND_ENGRAVING_ALLOWED_COVER_TYPE = 'faux_leather';

async function resolveOrderByToken(supabase: any, token: string) {
  if (!token || typeof token !== 'string') return { error: 'טוקן חסר', status: 400 };
  const tokenHash = await hashToken(token);
  const { data: order, error } = await supabase
    .from('album_orders')
    .select('*')
    .eq('portal_token_hash', tokenHash)
    .maybeSingle();
  if (error) return { error: error.message, status: 500 };
  if (!order) return { error: 'קישור לא תקין', status: 404 };
  if (order.portal_token_revoked_at) return { error: 'הקישור בוטל', status: 403 };
  return { order };
}

// The couple's current choice, for "שינוי בחירה" to open the wizard with it pre-selected (2026-12-08,
// _shared/albumChoice.ts). null = nothing chosen yet. Uploaded add-on images come back with a short-lived link
// so the wizard can show them again; the paths themselves are this order's own (checked again on submit).
async function currentChoice(supabase: any, order: any) {
  const { data: sel } = await supabase
    .from('album_order_selections')
    .select('*')
    .eq('tenant_id', order.tenant_id)
    .eq('album_order_id', order.id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  const { data: addonRows } = await supabase
    .from('album_order_addons')
    .select('addon_id, quantity, uploaded_file_keys')
    .eq('tenant_id', order.tenant_id)
    .eq('album_order_id', order.id);
  if (!sel && !(addonRows ?? []).length) return null;
  const keysOf = (a: any) => (Array.isArray(a.uploaded_file_keys) ? a.uploaded_file_keys.filter((k: any) => typeof k === 'string') : []);
  const keys = (addonRows ?? []).flatMap(keysOf);
  const urls = new Map<string, string>();
  if (keys.length) {
    const { data: signed, error } = await supabase.storage.from(BUCKET).createSignedUrls(keys, SIGNED_URL_TTL_SECONDS);
    if (error) console.error('[album-portal] add-on image links failed:', error.message);
    for (const s of signed ?? []) if (s?.path && s?.signedUrl) urls.set(s.path, s.signedUrl);
  }
  return {
    productId: sel?.product_id ?? null,
    coverId: sel?.cover_id ?? null,
    engravingType: sel?.engraving_type ?? null,
    engravingScope: sel?.engraving_scope ?? null,
    engravingText: sel?.engraving_text ?? '',
    engravingTextLine2: sel?.engraving_text_line2 ?? '',
    engravingColorId: sel?.engraving_color_id ?? null,
    engravingFontId: sel?.engraving_font_id ?? null,
    addons: (addonRows ?? []).map((a: any) => ({
      addonId: a.addon_id,
      quantity: Number(a.quantity) || 1,
      images: keysOf(a).map((path: string) => ({ path, url: urls.get(path) ?? null })),
    })),
  };
}

async function signSpreads(supabase: any, spreads: any[]) {
  if (!spreads.length) return [];
  // Prefer each spread's small, dedicated thumb file (album_spreads.thumb_file_key,
  // generated client-side in the admin at upload time -- see src/lib/imageCompress.js
  // and 0043_album_spread_thumbnails.sql) over resize-on-read of the full-resolution
  // original. Confirmed 2026-08-24 that Supabase Storage's Image Transformation
  // service has a hard source-file-size cap this studio's real spread files (25-30MB
  // originals) are all over -- every transform request against the original fails
  // with "The source image file is too large to process". The thumb file is already
  // small, so it's signed directly with no transform needed.
  //
  // Spreads uploaded before 0043 have no thumb_file_key yet -- fall back to the old
  // resize-on-read attempt against the original for those (harmless: it just
  // degrades to previewUrl:null for the same oversized files that always failed
  // before). There's no browser/canvas available here to backfill a thumb
  // server-side (and doing so would reintroduce the server-side preview-pipeline
  // CLAUDE.md's iron rule warns against) -- once the studio opens that spread once
  // in the admin grid (AlbumOrderDetail.jsx's lazy backfill), thumb_file_key is
  // persisted and this path picks it up automatically on the couple's next visit.
  //
  // IMPORTANT: the *batch* `createSignedUrls` (plural) does NOT support the
  // `transform` option at all -- the storage-js SDK silently drops it (its batch
  // sign endpoint only ever accepts `{ expiresIn, paths }`), so signing must be
  // done one spread at a time regardless. Capped concurrency, not one big
  // Promise.all -- see mapWithConcurrency above.
  const results = await mapWithConcurrency(spreads, 6, (s) =>
    s.thumb_file_key
      ? supabase.storage.from(BUCKET).createSignedUrl(s.thumb_file_key, SIGNED_URL_TTL_SECONDS)
      : supabase.storage
          .from(BUCKET)
          .createSignedUrl(s.file_key, SIGNED_URL_TTL_SECONDS, { transform: { width: 1600, quality: 75 } })
  );
  return spreads.map((s, i) => {
    const { data, error } = results[i];
    if (error) console.error('[album-portal] createSignedUrl failed:', error.message);
    return { id: s.id, sequenceNumber: s.sequence_number, previewUrl: data?.signedUrl ?? null };
  });
}

async function insertNotification(supabase: any, order: any, type: string, title: string, body: string) {
  try {
    await supabase.from('notifications').insert({
      tenant_id: order.tenant_id,
      type,
      title,
      body,
      related_album_order_id: order.id,
    });
  } catch (e) {
    // Best-effort — a notification failure must never block the couple's action.
    console.error('[album-portal] notification insert failed:', e?.message || e);
  }
}

// The album group on WhatsApp hears what the couple did (2026-10-30, the owner's request — see
// _shared/albumGroupNotify.ts). Runs after the couple's response, never in its way: the group
// not chosen, the message switched off or a failed send only ends here, with a log line.
function notifyAlbumGroup(supabase: any, order: any, kind: AlbumGroupKind, vars: Record<string, string>) {
  const job = (async () => {
    try {
      const keys = [ALBUM_GROUP_CHAT_KEY, ALBUM_GROUP_ENABLED_KEYS[kind], ALBUM_GROUP_TEMPLATE_KEYS[kind]];
      const { data: rows } = await supabase.from('app_settings').select('key, value').eq('tenant_id', order.tenant_id).in('key', keys);
      const s: Record<string, string> = Object.fromEntries((rows || []).map((r: any) => [r.key, r.value]));
      if (s[ALBUM_GROUP_ENABLED_KEYS[kind]] === 'false') return;
      const chatId = s[ALBUM_GROUP_CHAT_KEY];
      if (!chatId || !/@g\.us$/.test(chatId)) return;
      let names = order.couple_names_manual || '';
      let day = order.wedding_date_manual || '';
      if (order.event_id) {
        const { data: ev } = await supabase.from('events').select('couple_names, date').eq('id', order.event_id).eq('tenant_id', order.tenant_id).maybeSingle();
        if (ev) { names = ev.couple_names || names; day = ev.date || day; }
      }
      const text = renderAlbumGroupMessage(kind, s[ALBUM_GROUP_TEMPLATE_KEYS[kind]], { ...vars, names: names || 'זוג', event_date: hebrewDay(day) });
      const sent = await sendWhatsApp(supabase, chatId, text, order.tenant_id, { linkPreview: false });
      if (!sent.success) console.error(`[album-portal] album group (${kind}) send failed`);
    } catch (e) {
      console.error(`[album-portal] album group (${kind}) failed:`, (e as any)?.message || e);
    }
  })();
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(job);
}

// ---- Couple editing of the album design (stage 4, 2026-10-08) ------------------------------
// The design row of this order — only when the studio switched "הזוג יכול לערוך" on.
async function loadEditableDesign(supabase: any, order: any) {
  const { data } = await supabase
    .from('album_designs')
    .select('id, tenant_id, doc, client_edit_enabled, client_doc, client_doc_version, client_uploads, client_submitted_at, client_note, client_sources, enlargements')
    .eq('tenant_id', order.tenant_id)
    .eq('album_order_id', order.id)
    .maybeSingle();
  return data && data.client_edit_enabled ? data : null;
}

const MAX_CLIENT_UPLOADS = 60;
const EDIT_ACTIONS = new Set(['getDesign', 'saveClientDoc', 'createClientPhotoUploadUrl', 'confirmClientPhotoUpload', 'addClientSource', 'removeClientSource', 'setEnlargements']);

async function enlargementProducts(supabase: any, tenantId: string) {
  const { data } = await supabase.from('album_addons').select('id, name, price, category').eq('tenant_id', tenantId).in('category', ['canvas', 'glass']).eq('active', true).order('sort_order');
  return Object.fromEntries((data || []).map((a: any) => [a.id, a]));
}
const MAX_DOC_BYTES = 1_500_000;

async function signUploads(supabase: any, uploads: any[]) {
  const list = Array.isArray(uploads) ? uploads : [];
  if (!list.length) return {};
  const { data } = await supabase.storage.from(BUCKET).createSignedUrls(list.map((u) => u.fileKey), SIGNED_URL_TTL_SECONDS);
  const urls: Record<string, string> = {};
  list.forEach((u, i) => { if (data?.[i]?.signedUrl) urls[u.id] = data[i].signedUrl; });
  return urls;
}

Deno.serve(async (req) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;

  try {
    const body = await req.json();
    const { token, action } = body ?? {};

    // The couple's album editor (stage 4) autosaves while they work — its own, roomier bucket,
    // so editing never eats into (or gets blocked by) the 30-per-10-minutes of the other actions.
    const editing = EDIT_ACTIONS.has(action);
    const rateLimit = editing
      ? await checkRateLimit(req, 'album-portal-edit', { maxHits: 600, windowSeconds: 600 })
      : await checkRateLimit(req, 'album-portal');
    if (!rateLimit.allowed) {
      return jsonResponse({ error: 'יותר מדי בקשות, נסה שוב בעוד כמה דקות' }, { status: 429 });
    }
    const supabase = createServiceRoleClient();

    const resolved = await resolveOrderByToken(supabase, token);
    if (resolved.error) return jsonResponse({ error: resolved.error }, { status: resolved.status });
    const order = resolved.order;

    if (action === 'getOrder') {
      // "הזוג צפה לאחרונה" in the studio's list (2026-10-29, migration 0094). Best effort —
      // a failure here (or the column not there yet) never blocks the couple's page.
      await supabase.from('album_orders').update({ portal_last_opened_at: new Date().toISOString() }).eq('id', order.id)
        .then(({ error }: any) => { if (error) console.error('[album-portal] last-opened stamp failed:', error.message); });

      let currentVersion: any = null;
      if (order.current_version_id) {
        const { data: versionRow } = await supabase
          .from('album_versions')
          .select('id, version_number')
          .eq('id', order.current_version_id)
          .maybeSingle();
        if (versionRow) {
          const { data: spreads } = await supabase
            .from('album_spreads')
            .select('id, sequence_number, file_key, thumb_file_key')
            .eq('version_id', versionRow.id)
            .order('sequence_number', { ascending: true });
          currentVersion = {
            id: versionRow.id,
            versionNumber: versionRow.version_number,
            spreads: await signSpreads(supabase, spreads ?? []),
          };
        }
      }

      let openRound: any = null;
      if (order.current_version_id) {
        const { data: roundRow } = await supabase
          .from('album_review_rounds')
          .select('id, round_number, status')
          .eq('version_id', order.current_version_id)
          .order('round_number', { ascending: false })
          .limit(1)
          .maybeSingle();
        openRound = roundRow ?? null;
      }

      // Bank transfer details the studio entered once in Settings (StudioDetailsCard.jsx,
      // migration 0044_bank_transfer_details.sql) -- shown as-is on the portal's payment
      // step instead of telling the couple to contact the studio for account details.
      // Scoped explicitly to this order's own tenant_id, never a client-supplied id, same
      // as every other lookup in this function. bankDetails is null (not an object of
      // empty strings) if the studio hasn't filled any of this in yet, so the frontend can
      // cleanly fall back to the old "contact us" copy.
      const { data: tenantRow } = await supabase
        .from('tenants')
        .select('bank_name, bank_branch_number, bank_account_number, bank_account_holder_name, bank_transfer_notes')
        .eq('id', order.tenant_id)
        .maybeSingle();
      // An album the couple designed in their photo gallery (2026-10-30, migration 0096): the portal links back to it,
      // at <gallery site>/<studio address>/<gallery>/album. The address is read on its own, so a database without
      // 0095 (no tenants.slug) answers exactly as before.
      let studioSlug: string | null = null;
      if (order.source === 'couple_designer' && order.films_gallery_id) {
        const { data: slugRow } = await supabase.from('tenants').select('slug').eq('id', order.tenant_id).maybeSingle();
        studioSlug = slugRow?.slug ?? null;
      }
      const hasBankDetails = !!(tenantRow && (tenantRow.bank_name || tenantRow.bank_account_number));
      const bankDetails = hasBankDetails
        ? {
            bankName: tenantRow.bank_name,
            branchNumber: tenantRow.bank_branch_number,
            accountNumber: tenantRow.bank_account_number,
            accountHolderName: tenantRow.bank_account_holder_name,
            notes: tenantRow.bank_transfer_notes,
          }
        : null;

      return jsonResponse({
        id: order.id,
        workflowStatus: order.workflow_status,
        paymentStatus: order.payment_status,
        coupleNamesManual: order.couple_names_manual,
        weddingDateManual: order.wedding_date_manual,
        totalAmount: order.total_amount,
        shippingName: order.shipping_name,
        shippingPhone: order.shipping_phone,
        shippingAddress: order.shipping_address,
        shippingCity: order.shipping_city ?? null,
        shippingStreet: order.shipping_street ?? null,
        shippingNotes: order.shipping_notes,
        // "שינוי בחירה" (2026-12-08): may the couple choose again, and what they chose so far (pre-selected).
        canChangeChoice: canCoupleChangeChoice(order),
        // "רוצים לשלם אחרת?" (0129): undefined = a database without the column, and the page doesn't offer it.
        paymentChoice: order.payment_choice,
        currentChoice: PURCHASE_STATUSES.includes(order.workflow_status) ? await currentChoice(supabase, order) : null,
        currentVersion,
        latestRound: openRound,
        bankDetails,
        source: order.source || 'studio',
        designedSpreadCount: order.designed_spread_count ?? null,
        filmsGalleryId: order.films_gallery_id || null,
        studio: { slug: studioSlug },
      });
    }

    if (action === 'submitReviewRound') {
      if (!order.current_version_id) {
        return jsonResponse({ error: 'אין גרסת סקיצה פעילה' }, { status: 400 });
      }
      const decisions = Array.isArray(body.decisions) ? body.decisions : [];
      if (!decisions.length) {
        return jsonResponse({ error: 'לא התקבלו החלטות על העמודים' }, { status: 400 });
      }

      // Real spreads belonging to this order's current version only — never trust
      // spreadIds the client sent beyond checking they belong here.
      const { data: realSpreads } = await supabase
        .from('album_spreads')
        .select('id, sequence_number')
        .eq('version_id', order.current_version_id);
      const realSpreadIds = new Set((realSpreads ?? []).map((s: any) => s.id));

      const { data: existingRounds } = await supabase
        .from('album_review_rounds')
        .select('id, round_number')
        .eq('version_id', order.current_version_id)
        .order('round_number', { ascending: false })
        .limit(1);
      const nextRoundNumber = (existingRounds?.[0]?.round_number ?? 0) + 1;

      const { data: round, error: roundError } = await supabase
        .from('album_review_rounds')
        .insert({
          tenant_id: order.tenant_id,
          album_order_id: order.id,
          version_id: order.current_version_id,
          round_number: nextRoundNumber,
          status: 'submitted',
          submitted_at: new Date().toISOString(),
        })
        .select()
        .single();
      if (roundError) return jsonResponse({ error: roundError.message }, { status: 500 });

      const rows = decisions
        .filter((d: any) => realSpreadIds.has(d.spreadId))
        .map((d: any) => ({
          tenant_id: order.tenant_id,
          review_round_id: round.id,
          spread_id: d.spreadId,
          decision: d.decision === 'approved' ? 'approved' : 'needs_revision',
          comment: d.comment || null,
          point_x: typeof d.pointX === 'number' ? d.pointX : null,
          point_y: typeof d.pointY === 'number' ? d.pointY : null,
        }));
      if (rows.length) {
        const { error: decisionsError } = await supabase.from('album_spread_decisions').insert(rows);
        if (decisionsError) return jsonResponse({ error: decisionsError.message }, { status: 500 });
      }

      const allApproved = rows.length === realSpreadIds.size && rows.every((r: any) => r.decision === 'approved');
      const newStatus = allApproved ? 'approved' : 'revision_requested';
      const updatePayload: Record<string, unknown> = { workflow_status: newStatus };
      if (allApproved) updatePayload.approved_version_id = order.current_version_id;

      const { error: updateError } = await supabase.from('album_orders').update(updatePayload).eq('id', order.id);
      if (updateError) return jsonResponse({ error: updateError.message }, { status: 500 });

      const displayName = order.couple_names_manual || 'הזמנת אלבום';
      if (allApproved) {
        await insertNotification(supabase, order, 'album_round_approved', `סקיצת אלבום אושרה: ${displayName}`, 'הזוג אישר את כל העמודים בסבב הביקורת.');
      } else {
        await insertNotification(supabase, order, 'album_revision_requested', `נדרש תיקון בסקיצה: ${displayName}`, 'הזוג ביקש תיקונים באחד או יותר מהעמודים (סבב חינם ראשון / מידע בלבד בסבבים הבאים).');
        const numberOf = new Map((realSpreads ?? []).map((s: any) => [s.id, s.sequence_number]));
        const marked = rows.filter((r: any) => r.decision === 'needs_revision').map((r: any) => numberOf.get(r.spread_id));
        notifyAlbumGroup(supabase, order, 'revision', { round: String(nextRoundNumber), count: String(marked.length), spreads: spreadNumbersText(marked) });
      }

      return jsonResponse({ workflowStatus: newStatus });
    }

    if (action === 'getCatalog') {
      const [{ data: products }, { data: covers }, { data: addons }, { data: engravingColors }, { data: engravingFonts }] = await Promise.all([
        supabase.from('album_products').select('*').eq('tenant_id', order.tenant_id).eq('active', true).order('sort_order'),
        supabase.from('album_covers').select('*').eq('tenant_id', order.tenant_id).eq('active', true).order('sort_order'),
        supabase.from('album_addons').select('*').eq('tenant_id', order.tenant_id).eq('active', true).order('sort_order'),
        supabase.from('album_engraving_colors').select('*').eq('tenant_id', order.tenant_id).eq('active', true).order('sort_order'),
        supabase.from('album_engraving_fonts').select('*').eq('tenant_id', order.tenant_id).eq('active', true).order('sort_order'),
      ]);
      return jsonResponse({
        products: (products ?? []).map((p: any) => ({ id: p.id, name: p.name, description: p.description, basePrice: p.base_price, albumCount: p.album_count })),
        covers: (covers ?? []).map((c: any) => ({
          id: c.id,
          name: c.name,
          description: c.description,
          coverType: c.cover_type,
          previewImageUrl: c.preview_image_url,
          priceDelta: c.price_delta,
        })),
        addons: (addons ?? []).map((a: any) => ({
          id: a.id,
          name: a.name,
          description: a.description,
          category: a.category,
          previewImageUrl: a.preview_image_url,
          allowsMultipleImages: a.allows_multiple_images,
          requiresUpload: a.requires_upload,
          price: a.price,
          priceType: a.price_type,
        })),
        engravingColors: (engravingColors ?? []).map((c: any) => ({
          id: c.id,
          name: c.name,
          hexColor: c.hex_color,
          previewImageUrl: c.preview_image_url,
        })),
        engravingFonts: (engravingFonts ?? []).map((f: any) => ({
          id: f.id,
          name: f.name,
          cssFontFamily: f.css_font_family,
          previewImageUrl: f.preview_image_url,
          previewImageDeboss: f.preview_image_deboss,
          previewImageColor: f.preview_image_color,
        })),
      });
    }

    if (action === 'submitPurchase') {
      if (!PURCHASE_STATUSES.includes(order.workflow_status)) {
        return jsonResponse({ error: 'לא ניתן לבצע רכישה במצב הנוכחי של ההזמנה' }, { status: 400 });
      }
      // A choice already made can be changed only until the money side starts (proof / invoice / paid) —
      // after that the studio reopens it ("פתח לזוג בחירה מחדש" → 'approved'). _shared/albumChoice.ts
      if (!canCoupleChangeChoice(order)) return jsonResponse({ error: CHOICE_LOCKED }, { status: 400 });

      const {
        productId,
        coverId,
        engravingText,
        engravingTextLine2,
        engravingType,
        engravingScope,
        engravingColorId,
        engravingFontId,
        addons,
        shipping,
      } = body;
      if (!productId) return jsonResponse({ error: 'נא לבחור מוצר' }, { status: 400 });

      const validEngravingType = engravingType === 'colored' || engravingType === 'blind' ? engravingType : null;
      const validEngravingScope = engravingScope === 'main_only' || engravingScope === 'full_set' ? engravingScope : null;
      // Engraving on with no text went through and was paid for (2026-12-08); so did "טובול" as the phone.
      const choiceError = engravingProblem(!!validEngravingType, engravingText) || shippingPhoneProblem(shipping?.phone);
      if (choiceError) return jsonResponse({ error: choiceError }, { status: 400 });

      const { data: product } = await supabase
        .from('album_products')
        .select('*')
        .eq('id', productId)
        .eq('tenant_id', order.tenant_id)
        .maybeSingle();
      if (!product) return jsonResponse({ error: 'מוצר לא נמצא' }, { status: 404 });

      // A cover selection is now mandatory — "no cover" is not a real-world option.
      if (!coverId) return jsonResponse({ error: 'נא לבחור כריכה' }, { status: 400 });
      const { data: coverRow } = await supabase
        .from('album_covers')
        .select('*')
        .eq('id', coverId)
        .eq('tenant_id', order.tenant_id)
        .maybeSingle();
      if (!coverRow) return jsonResponse({ error: 'כריכה לא נמצאה' }, { status: 404 });
      const cover: any = coverRow;

      // Hard restriction: blind (colorless) engraving is only valid on faux-leather covers.
      if (validEngravingType === 'blind' && cover.cover_type !== BLIND_ENGRAVING_ALLOWED_COVER_TYPE) {
        return jsonResponse({ error: 'הטבעת שמות ללא צבע אפשרית רק על כריכת עור סינטטי' }, { status: 400 });
      }

      let engravingColor: any = null;
      if (engravingColorId) {
        const { data: colorRow } = await supabase
          .from('album_engraving_colors')
          .select('*')
          .eq('id', engravingColorId)
          .eq('tenant_id', order.tenant_id)
          .maybeSingle();
        engravingColor = colorRow ?? null;
      }

      let engravingFont: any = null;
      if (engravingFontId) {
        const { data: fontRow } = await supabase
          .from('album_engraving_fonts')
          .select('*')
          .eq('id', engravingFontId)
          .eq('tenant_id', order.tenant_id)
          .maybeSingle();
        engravingFont = fontRow ?? null;
      }

      // Server-authoritative "extra pages" charge. The couple never manually picks
      // this in the UI (see AlbumPortal.jsx's addons step, which filters the
      // 'extra_pages' catalog category out of the pickable list) -- it's computed
      // purely from the real album_spreads count of the order's current (== approved,
      // by the time a purchase can be submitted) version vs. the 30-page baseline
      // every product's base_price already includes. Never trust a client-supplied
      // quantity for this: recomputed here from the DB, and any addonId the client
      // still sent for this specific catalog row is dropped below (defense in depth).
      const PAGE_BASELINE = 30;
      let spreadCount = 0;
      // An album the couple designed in their gallery has no uploaded spreads: its page count is the design's, as the
      // gallery Worker recorded it on the order (0096) — never a number from the client.
      if (order.source === 'couple_designer') {
        spreadCount = Math.max(0, Number(order.designed_spread_count) || 0);
      } else if (order.current_version_id) {
        const { count } = await supabase
          .from('album_spreads')
          .select('id', { count: 'exact', head: true })
          .eq('version_id', order.current_version_id);
        spreadCount = count || 0;
      }
      const extraPagesCount = Math.max(0, spreadCount - PAGE_BASELINE);
      const { data: extraPagesAddonRow } = await supabase
        .from('album_addons')
        .select('*')
        .eq('tenant_id', order.tenant_id)
        .eq('category', 'extra_pages')
        .eq('active', true)
        .maybeSingle();

      const addonInputs = (Array.isArray(addons) ? addons : []).filter(
        (a: any) => !extraPagesAddonRow || a.addonId !== extraPagesAddonRow.id
      );
      const addonIds = addonInputs.map((a: any) => a.addonId).filter(Boolean);
      let addonRows: any[] = [];
      if (addonIds.length) {
        const { data } = await supabase.from('album_addons').select('*').eq('tenant_id', order.tenant_id).in('id', addonIds);
        addonRows = data ?? [];
      }

      const engravingPrice = getEngravingPrice(validEngravingType, validEngravingScope);

      let total = Number(product.base_price) + Number(cover.price_delta) + engravingPrice;
      const orderAddonRows = addonInputs
        .map((input: any) => {
          const catalogRow = addonRows.find((a) => a.id === input.addonId);
          if (!catalogRow) return null;
          const quantity = Number(input.quantity) > 0 ? Number(input.quantity) : 1;
          total += Number(catalogRow.price) * quantity;

          // Validate any uploaded image keys belong to this order + this addon, so a
          // client can never attach someone else's uploaded file to their order.
          const expectedPrefix = `${order.tenant_id}/${order.id}/addons/${catalogRow.id}/`;
          const rawKeys = Array.isArray(input.imageKeys) ? input.imageKeys : [];
          let imageKeys = rawKeys.filter((k: any) => typeof k === 'string' && k.startsWith(expectedPrefix));
          if (!catalogRow.allows_multiple_images) imageKeys = imageKeys.slice(0, 1);

          return {
            tenant_id: order.tenant_id,
            album_order_id: order.id,
            addon_id: catalogRow.id,
            addon_name_snapshot: catalogRow.name,
            addon_price_snapshot: catalogRow.price,
            quantity,
            uploaded_file_keys: imageKeys,
            _requiresUpload: catalogRow.requires_upload,
            _addonName: catalogRow.name,
          };
        })
        .filter(Boolean);

      if (extraPagesCount > 0 && extraPagesAddonRow) {
        total += Number(extraPagesAddonRow.price) * extraPagesCount;
        orderAddonRows.push({
          tenant_id: order.tenant_id,
          album_order_id: order.id,
          addon_id: extraPagesAddonRow.id,
          addon_name_snapshot: extraPagesAddonRow.name,
          addon_price_snapshot: extraPagesAddonRow.price,
          quantity: extraPagesCount,
          uploaded_file_keys: [],
          _requiresUpload: false,
          _addonName: extraPagesAddonRow.name,
        });
      }

      // Addons flagged requires_upload must have at least one validated image key —
      // enforced server-side, not just as a UI gate.
      const missingUpload = orderAddonRows.find((r: any) => r._requiresUpload && (!r.uploaded_file_keys || r.uploaded_file_keys.length === 0));
      if (missingUpload) {
        return jsonResponse({ error: `יש להעלות תמונה עבור התוספת: ${missingUpload._addonName}` }, { status: 400 });
      }
      const insertableAddonRows = orderAddonRows.map(({ _requiresUpload, _addonName, ...rest }: any) => rest);

      // A new choice replaces the one before it (2026-12-08 — before, a second submit added a second selection and the
      // add-ons twice). The old rows are removed only after the new ones are saved: a failure halfway leaves both, and
      // the next submit clears them all.
      const [{ data: oldSelections }, { data: oldAddons }] = await Promise.all([
        supabase.from('album_order_selections').select('id').eq('tenant_id', order.tenant_id).eq('album_order_id', order.id),
        supabase.from('album_order_addons').select('id').eq('tenant_id', order.tenant_id).eq('album_order_id', order.id),
      ]);

      const { error: selectionError } = await supabase.from('album_order_selections').insert({
        tenant_id: order.tenant_id,
        album_order_id: order.id,
        product_id: product.id,
        product_name_snapshot: product.name,
        product_price_snapshot: product.base_price,
        cover_id: cover.id,
        cover_name_snapshot: cover.name,
        cover_price_delta_snapshot: cover.price_delta,
        engraving_text: engravingText ? String(engravingText).slice(0, 30) : null,
        engraving_text_line2: engravingTextLine2 ? String(engravingTextLine2).slice(0, 30) : null,
        engraving_type: validEngravingType,
        engraving_scope: validEngravingScope,
        engraving_price_snapshot: engravingPrice,
        engraving_color_id: engravingColor?.id ?? null,
        engraving_color_name_snapshot: engravingColor?.name ?? null,
        engraving_font_id: engravingFont?.id ?? null,
        engraving_font_name_snapshot: engravingFont?.name ?? null,
      });
      if (selectionError) return jsonResponse({ error: selectionError.message }, { status: 500 });

      if (insertableAddonRows.length) {
        const { error: addonsError } = await supabase.from('album_order_addons').insert(insertableAddonRows);
        if (addonsError) return jsonResponse({ error: addonsError.message }, { status: 500 });
      }

      // City and street come separately from 2026-10-29 (the print shop's form wants them
      // apart); shipping_address keeps the joined text for everything that reads it.
      const city = String(shipping?.city || '').trim() || null;
      const street = String(shipping?.street || '').trim() || null;
      const joined = [street, city].filter(Boolean).join(', ') || shipping?.address || null;
      const orderUpdate: Record<string, unknown> = {
        workflow_status: 'awaiting_payment',
        total_amount: total,
        shipping_name: shipping?.name || null,
        shipping_phone: normalizeIsraeliPhone(shipping?.phone), // checked above: a real number, kept as 0501234567
        shipping_address: joined,
        shipping_notes: shipping?.notes || null,
        shipping_city: city,
        shipping_street: street,
      };
      let { error: updateError } = await supabase.from('album_orders').update(orderUpdate).eq('id', order.id);
      // Before migration 0094 is applied the two columns don't exist — save without them.
      if (updateError && /shipping_(city|street)/.test(updateError.message || '')) {
        delete orderUpdate.shipping_city;
        delete orderUpdate.shipping_street;
        ({ error: updateError } = await supabase.from('album_orders').update(orderUpdate).eq('id', order.id));
      }
      if (updateError) return jsonResponse({ error: updateError.message }, { status: 500 });

      const oldSelectionIds = (oldSelections ?? []).map((r: any) => r.id);
      const oldAddonIds = (oldAddons ?? []).map((r: any) => r.id);
      if (oldSelectionIds.length) {
        const { error } = await supabase.from('album_order_selections').delete().eq('tenant_id', order.tenant_id).in('id', oldSelectionIds);
        if (error) console.error('[album-portal] old selection not removed:', error.message);
      }
      if (oldAddonIds.length) {
        const { error } = await supabase.from('album_order_addons').delete().eq('tenant_id', order.tenant_id).in('id', oldAddonIds);
        if (error) console.error('[album-portal] old add-ons not removed:', error.message);
      }

      // Once, when the order first reaches "ממתין לתשלום" — not again if the couple changes
      // their choice before paying. A change while waiting for payment rings the studio's bell instead (2026-12-08),
      // with the new total next to the old one.
      if (order.workflow_status === 'awaiting_payment') {
        const was = order.total_amount == null ? NaN : Number(order.total_amount);
        const totalText = `₪${formatShekels(total)}` + (Number.isFinite(was) && was !== total ? ` (במקום ₪${formatShekels(was)})` : '');
        await insertNotification(
          supabase,
          order,
          'album_choice_changed',
          `הזוג שינה את בחירת האלבום: ${order.couple_names_manual || 'הזמנת אלבום'}`,
          `${product.name} · כריכה ${cover.name} · סה"כ ${totalText}. ההזמנה עדיין ממתינה לתשלום.`,
        );
      }
      if (order.workflow_status !== 'awaiting_payment') {
        notifyAlbumGroup(supabase, order, 'payment', {
          product: String(product.name || ''),
          cover: String(cover.name || ''),
          addons: addonsText(insertableAddonRows.map((r: any) => ({ name: r.addon_name_snapshot, quantity: r.quantity })), !!engravingText),
          total: formatShekels(total),
        });
      }

      return jsonResponse({
        workflowStatus: 'awaiting_payment',
        totalAmount: total,
        canChangeChoice: canCoupleChangeChoice({ ...order, workflow_status: 'awaiting_payment' }),
        currentChoice: await currentChoice(supabase, order),
        shippingName: orderUpdate.shipping_name,
        shippingPhone: orderUpdate.shipping_phone,
        shippingAddress: orderUpdate.shipping_address,
        shippingCity: city,
        shippingStreet: street,
        shippingNotes: orderUpdate.shipping_notes,
      });
    }

    if (action === 'createAddonUploadUrl') {
      // Validate addonId against a real album_addons row scoped to this order's tenant,
      // so the storage path can't be built from an arbitrary client-supplied string
      // (prevents path injection / writing into another addon's/order's folder).
      const { data: addonRow } = await supabase
        .from('album_addons')
        .select('id')
        .eq('id', body.addonId)
        .eq('tenant_id', order.tenant_id)
        .maybeSingle();
      if (!addonRow) return jsonResponse({ error: 'תוספת לא נמצאה' }, { status: 404 });

      const fileName = (body.fileName || 'image').replace(/[^a-zA-Z0-9._-]/g, '_');
      const path = `${order.tenant_id}/${order.id}/addons/${addonRow.id}/${Date.now()}-${fileName}`;
      const { data, error } = await supabase.storage.from(BUCKET).createSignedUploadUrl(path);
      if (error) return jsonResponse({ error: error.message }, { status: 500 });
      return jsonResponse({ path: data.path, token: data.token });
    }

    if (action === 'createTransferProofUploadUrl') {
      const fileName = (body.fileName || 'proof').replace(/[^a-zA-Z0-9._-]/g, '_');
      const path = `${order.tenant_id}/${order.id}/transfer-proof/${Date.now()}-${fileName}`;
      const { data, error } = await supabase.storage.from(BUCKET).createSignedUploadUrl(path);
      if (error) return jsonResponse({ error: error.message }, { status: 500 });
      return jsonResponse({ path: data.path, token: data.token });
    }

    if (action === 'confirmTransferProofUploaded') {
      const { path } = body;
      const expectedPrefix = `${order.tenant_id}/${order.id}/transfer-proof/`;
      if (!path || !path.startsWith(expectedPrefix)) {
        return jsonResponse({ error: 'נתיב קובץ לא תקין' }, { status: 400 });
      }
      const { error: updateError } = await supabase
        .from('album_orders')
        .update({ transfer_proof_file_key: path, payment_status: 'transfer_pending_review' })
        .eq('id', order.id);
      if (updateError) return jsonResponse({ error: updateError.message }, { status: 500 });

      const displayName = order.couple_names_manual || 'הזמנת אלבום';
      await insertNotification(supabase, order, 'album_transfer_proof_uploaded', `אישור העברה הועלה: ${displayName}`, 'הזוג העלה אסמכתת העברה בנקאית — ממתין לאישור ידני של הסטודיו.');
      if (order.payment_status !== 'transfer_pending_review') notifyAlbumGroup(supabase, order, 'transfer', {});

      return jsonResponse({ paymentStatus: 'transfer_pending_review' });
    }

    // "רוצים לשלם אחרת?" (2026-12-29, the owner asked; 0129): the couple asks to pay in bit / cash, or goes back to the
    // bank transfer (choice null). A request only — payment_status never changes here; the studio marks it paid.
    if (action === 'setPaymentChoice') {
      const choice = body.choice ?? null;
      if (choice !== null && !Object.hasOwn(PAYMENT_CHOICES, String(choice))) return jsonResponse({ error: 'אפשרות תשלום לא מוכרת' }, { status: 400 });
      if (!canChoosePayment(order)) return jsonResponse({ error: 'ההזמנה כבר לא ממתינה לתשלום' }, { status: 400 });
      const was = order.payment_choice ?? null;
      if (choice === was) return jsonResponse({ paymentChoice: choice });
      const { error: updateError } = await supabase
        .from('album_orders')
        .update({ payment_choice: choice, payment_choice_at: choice ? new Date().toISOString() : null })
        .eq('id', order.id)
        .eq('tenant_id', order.tenant_id);
      if (updateError) return jsonResponse({ error: 'לא הצלחנו לשמור, נסו שוב' }, { status: 500 });

      // Back and forth on the page never floods the studio: 3 messages an hour for an order; the order itself is always right.
      const tell = await checkRateLimitForKey(`album-pay-choice:${order.id}`, { maxHits: 3, windowSeconds: 3600 });
      if (tell.allowed) {
        let names = order.couple_names_manual || '';
        if (order.event_id) {
          const { data: ev } = await supabase.from('events').select('couple_names').eq('id', order.event_id).eq('tenant_id', order.tenant_id).maybeSingle();
          names = ev?.couple_names || names;
        }
        const total = order.total_amount == null ? '' : formatShekels(order.total_amount);
        await insertNotification(
          supabase,
          order,
          'album_payment_choice',
          choice ? `ביקשו לשלם ${PAYMENT_CHOICES[choice]}: ${names || 'הזמנת אלבום'}` : `חזרו להעברה בנקאית: ${names || 'הזמנת אלבום'}`,
          choice ? `${total ? `סכום ₪${total}. ` : ''}צריך ליצור איתם קשר, ולסמן "שולם" כשהכסף מתקבל.` : 'הזוג ישלם בהעברה בנקאית ויעלה אסמכתא.',
        );
        if (choice) notifyAlbumGroup(supabase, order, 'payother', { method: PAYMENT_CHOICES[choice], total, phone: order.shipping_phone || '' });
      }
      return jsonResponse({ paymentChoice: choice });
    }

    // ---- couple editing (stage 4) ----
    if (action === 'getDesign') {
      const design = await loadEditableDesign(supabase, order);
      if (!design) return jsonResponse({ enabled: false });
      const assets = clientAssets(design.doc, design.client_uploads, design.client_sources);
      const base = design.client_doc || design.doc || {};
      const products = await enlargementProducts(supabase, order.tenant_id);
      const { data: addon } = await supabase
        .from('album_addons').select('price').eq('tenant_id', order.tenant_id).eq('category', 'extra_pages').eq('active', true).maybeSingle();
      // the studio's logo / Instagram / phone for the opening spread (Settings → studio details)
      const { data: studio } = await supabase.from('tenants').select('logo_url, instagram_url, phone').eq('id', order.tenant_id).maybeSingle();
      return jsonResponse({
        enabled: true,
        branding: studio ? { logoUrl: studio.logo_url, instagramUrl: studio.instagram_url, phone: studio.phone } : null,
        doc: { ...base, assets },
        docVersion: design.client_doc_version,
        submittedAt: design.client_submitted_at,
        note: design.client_note,
        uploadUrls: await signUploads(supabase, design.client_uploads),
        enlargements: design.enlargements || [],
        enlargementProducts: Object.values(products),
        sources: (design.client_sources || []).map((x: any) => ({ id: x.id, name: x.name, count: (x.assets || []).length })),
        extraPagePrice: Number(addon?.price) || 0,
      });
    }

    if (action === 'saveClientDoc') {
      const design = await loadEditableDesign(supabase, order);
      if (!design) return jsonResponse({ error: 'העריכה לא פתוחה כרגע' }, { status: 403 });
      if (design.client_submitted_at) return jsonResponse({ error: 'השינויים כבר נשלחו לסטודיו' }, { status: 409 });
      if (JSON.stringify(body.doc ?? {}).length > MAX_DOC_BYTES) return jsonResponse({ error: 'המסמך גדול מדי' }, { status: 413 });
      const assets = clientAssets(design.doc, design.client_uploads, design.client_sources);
      const clean = sanitizeClientDoc(body.doc, assets, design.doc);
      const expected = Number(body.version) || 0;
      const { data, error } = await supabase
        .from('album_designs')
        .update({ client_doc: clean, client_doc_version: expected + 1 })
        .eq('id', design.id)
        .eq('client_doc_version', expected)
        .select('client_doc_version');
      if (error) return jsonResponse({ error: error.message }, { status: 500 });
      if (!data?.length) return jsonResponse({ error: 'conflict' }, { status: 409 });
      return jsonResponse({ version: data[0].client_doc_version });
    }

    if (action === 'createClientPhotoUploadUrl') {
      const design = await loadEditableDesign(supabase, order);
      if (!design) return jsonResponse({ error: 'העריכה לא פתוחה כרגע' }, { status: 403 });
      if ((design.client_uploads || []).length >= MAX_CLIENT_UPLOADS) return jsonResponse({ error: `אפשר להעלות עד ${MAX_CLIENT_UPLOADS} תמונות` }, { status: 400 });
      const path = `${order.tenant_id}/${order.id}/client-uploads/${Date.now()}-${safeUploadName(body.fileName)}`;
      const { data, error } = await supabase.storage.from(BUCKET).createSignedUploadUrl(path);
      if (error) return jsonResponse({ error: error.message }, { status: 500 });
      return jsonResponse({ path: data.path, token: data.token });
    }

    if (action === 'confirmClientPhotoUpload') {
      const design = await loadEditableDesign(supabase, order);
      if (!design) return jsonResponse({ error: 'העריכה לא פתוחה כרגע' }, { status: 403 });
      const dir = `${order.tenant_id}/${order.id}/client-uploads/`;
      const path = String(body.path || '');
      if (!path.startsWith(dir) || path.slice(dir.length).includes('/')) return jsonResponse({ error: 'נתיב קובץ לא תקין' }, { status: 400 });
      // the file must really be there (uploaded through the signed URL above)
      const { data: found } = await supabase.storage.from(BUCKET).list(dir.slice(0, -1), { search: path.slice(dir.length), limit: 1 });
      if (!found?.length) return jsonResponse({ error: 'הקובץ לא נמצא' }, { status: 400 });
      const uploads = Array.isArray(design.client_uploads) ? design.client_uploads : [];
      if (uploads.some((u: any) => u.fileKey === path)) return jsonResponse({ error: 'כבר נקלט' }, { status: 409 });
      const upload = {
        id: `up_${crypto.randomUUID().slice(0, 12)}`,
        name: String(body.name || '').slice(0, 120),
        w: Math.max(0, Math.round(Number(body.w) || 0)),
        h: Math.max(0, Math.round(Number(body.h) || 0)),
        size: Number(found[0]?.metadata?.size) || 0,
        fileKey: path,
        uploadedAt: new Date().toISOString(),
        warnings: Array.isArray(body.warnings) ? body.warnings.slice(0, 5).map((w: any) => String(w).slice(0, 40)) : [],
        group: typeof body.group === 'string' && body.group.trim() ? body.group.trim().slice(0, 30) : null,
      };
      const { error } = await supabase.from('album_designs').update({ client_uploads: [...uploads, upload] }).eq('id', design.id);
      if (error) return jsonResponse({ error: error.message }, { status: 500 });
      const urls = await signUploads(supabase, [upload]);
      return jsonResponse({ asset: { ...clientAssets({ assets: [] }, [upload])[0], url: urls[upload.id] || null } });
    }

    if (action === 'submitClientEdits') {
      const design = await loadEditableDesign(supabase, order);
      if (!design) return jsonResponse({ error: 'העריכה לא פתוחה כרגע' }, { status: 403 });
      if (!design.client_doc) return jsonResponse({ error: 'עוד לא נעשו שינויים' }, { status: 400 });
      const note = String(body.note || '').slice(0, 2000);
      const now = new Date().toISOString();
      const { error } = await supabase.from('album_designs').update({ client_submitted_at: now, client_note: note || null }).eq('id', design.id);
      if (error) return jsonResponse({ error: error.message }, { status: 500 });
      await supabase.from('album_design_revisions').insert({ tenant_id: order.tenant_id, design_id: design.id, doc: design.client_doc, label: 'client_edits' });
      const displayName = order.couple_names_manual || 'הזמנת אלבום';
      const pages = Array.isArray(design.client_doc?.pages) ? Math.min(design.client_doc.pages.length, MAX_PAGES) : 0;
      await insertNotification(supabase, order, 'album_design_client_edits', `הזוג שלח שינויים בסקיצה: ${displayName}`, `${pages} כפולות${note ? ` · "${note.slice(0, 140)}"` : ''} — פתחו את עורך הסקיצה כדי לאשר או לדחות.`);
      return jsonResponse({ submittedAt: now });
    }

    if (action === 'addClientSource') {
      const design = await loadEditableDesign(supabase, order);
      if (!design) return jsonResponse({ error: 'העריכה לא פתוחה כרגע' }, { status: 403 });
      const src = sanitizeSource(body.source);
      if (!src) return jsonResponse({ error: 'שם או קישור לא תקינים' }, { status: 400 });
      const list = (design.client_sources || []).filter((x: any) => x.id !== src.id);
      if (list.length >= 6) return jsonResponse({ error: 'אפשר להוסיף עד 6 מקורות' }, { status: 400 });
      const { error } = await supabase.from('album_designs').update({ client_sources: [...list, src] }).eq('id', design.id);
      if (error) return jsonResponse({ error: error.message }, { status: 500 });
      return jsonResponse({ source: { id: src.id, name: src.name, count: src.assets.length }, assets: src.assets.map((a: any) => ({ ...a, group: src.name })) });
    }

    if (action === 'removeClientSource') {
      const design = await loadEditableDesign(supabase, order);
      if (!design) return jsonResponse({ error: 'העריכה לא פתוחה כרגע' }, { status: 403 });
      const list = (design.client_sources || []).filter((x: any) => x.id !== String(body.sourceId || ''));
      const { error } = await supabase.from('album_designs').update({ client_sources: list }).eq('id', design.id);
      if (error) return jsonResponse({ error: error.message }, { status: 500 });
      return jsonResponse({ ok: true });
    }

    if (action === 'setEnlargements') {
      const design = await loadEditableDesign(supabase, order);
      if (!design) return jsonResponse({ error: 'העריכה לא פתוחה כרגע' }, { status: 403 });
      const allowed = new Set(clientAssets(design.doc, design.client_uploads, design.client_sources).map((a: any) => a.id));
      const products = await enlargementProducts(supabase, order.tenant_id);
      // the studio's own marks stay as they are; the couple only replaces theirs
      const studioMarks = (design.enlargements || []).filter((e: any) => e.by === 'studio');
      const theirs = sanitizeEnlargements((body.enlargements || []).filter((e: any) => e?.by !== 'studio'), allowed, products, 'couple');
      const next = [...studioMarks, ...theirs].slice(0, 20);
      const { error } = await supabase.from('album_designs').update({ enlargements: next }).eq('id', design.id);
      if (error) return jsonResponse({ error: error.message }, { status: 500 });
      return jsonResponse({ enlargements: next });
    }

    return jsonResponse({ error: 'פעולה לא מוכרת' }, { status: 400 });
  } catch (error) {
    return jsonResponse({ error: error.message }, { status: 500 });
  }
});
