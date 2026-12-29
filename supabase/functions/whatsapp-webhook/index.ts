// Green API incoming-webhook receiver — STAGE 2: the bot may now send a greeting.
//
// ⚠️ It sends ONLY when the tenant's `whatsapp_bot_enabled` setting is explicitly true.
// That key does not exist until someone sets it in the Settings screen, and anything
// other than an affirmative value reads as off (_shared/whatsappBotSend.ts), so the
// default state of this function is still total silence. Authorised by the user on
// 2026-09-08, replacing a paid third-party bot they had switched off for replying to
// couples with things that didn't apply to them.
//
// The bot sends a greeting to a stranger whose first message the gate recognised as a
// photography inquiry, then asks for the details the studio marked as required, then
// sends the price list (live since 2026-09-09). Every knob is in app_settings, edited
// from the control centre (src/pages/BotControlCenter.jsx).
//
// How the decision is made, and why it is trusted enough to act on:
//   - WHO gets a reply is decided entirely by _shared/whatsappIntent.ts, unchanged by
//     Stage 2. It was built as a dry run (migration 0056) that recorded "I would have
//     replied to this" without sending, precisely so it could be judged against real
//     traffic instead of on faith. That measurement found and fixed five real defects
//     before a single message was ever sent — including a Hebrew final-letter bug that
//     silently broke matching, and a competing lab's out-of-office auto-reply that
//     scored as a customer asking about availability.
//   - WHETHER the studio is currently willing to send at all — master switch, hourly
//     ceiling, quiet hours — is decided in _shared/whatsappBotSend.ts. Every one of
//     those guards fails closed.
//   - The verdict is still recorded on every inbound row exactly as it was during the
//     dry run, so the inbox remains an audit trail of what the gate decided and why.
//
// Why that caution: the studio runs ONE Green API instance, already used by 11+ Edge
// Functions to send contracts, payment reminders, questionnaires, staff schedules and
// album sketches. Turning on `incomingWebhook` routes every reply from everyone here —
// couples mid-production, photographers, editors, group chats. See contact_type below.
//
// Green API contract (verified against green-api.com's official webhook docs,
// 2026-09-08):
//   - Delivery is an HTTP POST with `Authorization: Bearer <webhookUrlToken>`
//     (Bearer is the default when the token is configured without a type prefix).
//   - We MUST answer 200. On a non-200 or a timeout (180s), Green API pauses 60
//     seconds and resends the SAME notification, retrying for up to 24 hours.
//     => the handler has to be idempotent, which is what
//        whatsapp_messages' `unique (tenant_id, id_message)` provides.
//   - Payload shape:
//       { typeWebhook, instanceData: { idInstance, wid, typeInstance }, timestamp,
//         idMessage, senderData: { chatId, sender, chatName, senderName,
//         senderContactName }, messageData: { typeMessage, ... } }
//
// Auth: `verify_jwt = false` in config.toml (Green API cannot supply a Supabase user
// JWT), so the webhookUrlToken checked in this file IS the authentication. It is
// REQUIRED — if no token is configured for the tenant we reject rather than accept
// anonymous writes, because an unauthenticated writer could otherwise inject fake
// conversations into the inbox today, and (once Stage 2 lands) trick the studio's own
// WhatsApp number into messaging arbitrary people.
//
// Never log a raw message body or token at info level — these are real customer
// conversations.

import { handleOptions, jsonResponse } from '../_shared/cors.ts';
import { createServiceRoleClient } from '../_shared/supabaseClients.ts';
import { checkRateLimit } from '../_shared/rateLimit.ts';
import { normalizeIsraeliPhone, chatIdToLocalPhone, isGroupChatId } from '../_shared/phone.ts';
import { takeGroupMessage } from '../_shared/expenseIntake.ts';
import {
  loadQuietHoursSettings, isInQuietHoursNow, nextQuietHoursEnd, type QuietHoursSettings,
} from '../_shared/automationGuards.ts';
import { decideBotReply, decideBotFollowUp, shouldRateReply, shouldTagReply, BOT_BUDGET_EXCLUDED_KINDS } from '../_shared/whatsappIntent.ts';
import { returnUpdateForTag, costIls } from '../_shared/aiSalesRules.ts';
import {
  loadBotSettings, isUnderHourlyQuota, sendBotMessage, sendPricelist, sleep,
  composeSends, enqueueDeferredSend, renderQuestion, type DeferredSendItem, type BotSettings,
} from '../_shared/whatsappBotSend.ts';
import {
  extractLeadDetails, mergeDetails, missingFields, missingFieldKeys, readGuestCountAnswer,
  guestsAskedEnough, saysNotInterested, GUESTS_UNKNOWN, EMPTY_DETAILS, type ExtractResult,
} from '../_shared/whatsappLeadExtract.ts';
import { classifyReply } from '../_shared/whatsappLeadTemperature.ts';
import { recordAiOutcome, type AiFailure } from '../_shared/aiHealth.ts';
import { classifyContact, type ContactMatch } from '../_shared/whatsappContact.ts';
import { sendHotLeadAlert } from '../_shared/whatsappStudioAlerts.ts';
import {
  recordDeliveryStatus, copyMediaToStorage, pickDisplayName, groupSender, extractQuotedId,
} from '../_shared/whatsappStatus.ts';
import { detectOptOut } from '../_shared/whatsappOptOut.ts';
import { sendPush, categoryForContactType } from '../_shared/webPush.ts';
import { handleIncomingCall } from '../_shared/whatsappMissedCall.ts';

const PG_UNIQUE_VIOLATION = '23505';


// Green API webhook types that carry an actual chat message we want to record.
// `outgoingMessageStatus` (delivery receipts) is handled separately, before these, since
// 2026-10-05. Everything else (stateInstanceChanged / incomingCall / quotaExceeded / ...)
// is acknowledged with 200 and ignored.
const INBOUND_TYPES = ['incomingMessageReceived'];
const OUTBOUND_TYPES = ['outgoingMessageReceived', 'outgoingAPIMessageReceived'];

// Click-to-WhatsApp ad attribution, present on the FIRST message a person sends after
// tapping one of the studio's Facebook/Instagram ads. Verified against a real stored
// payload on 2026-09-15 (chat 972544251272): extendedTextMessageData carried
// sourceType "ad", conversionSource "FB_Ads", sourceId (the ad id), sourceUrl (fb.me),
// title and description (the ad copy), plus ctwaClid. Only the first message has it.
interface AdContext {
  sourceId: string | null;
  sourceUrl: string | null;
  title: string | null;
  description: string | null;
}

interface ExtractedMessage {
  typeMessage: string | null;
  bodyText: string | null;
  mediaUrl: string | null;
  mediaMime: string | null;
  mediaFileName: string | null;
  quotedId: string | null;
  adContext: AdContext | null;
}

function extractAdContext(messageData: any): AdContext | null {
  const ext = messageData?.extendedTextMessageData;
  if (!ext || typeof ext !== 'object') return null;
  // Either marker is enough; both were present on the real payload. `ctwaClid` is the
  // Click-To-WhatsApp click id and only Meta sets it.
  const isAd = ext.sourceType === 'ad' || (typeof ext.ctwaClid === 'string' && ext.ctwaClid.length > 0);
  if (!isAd) return null;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return {
    sourceId: str(ext.sourceId),
    sourceUrl: str(ext.sourceUrl),
    title: str(ext.title),
    description: str(ext.description),
  };
}

// Defensive extractor: Green API has ~15 message shapes and adds more over time. We
// pull text/media where we recognize the shape and otherwise fall back to the type
// name — the complete payload is stored in `raw` either way, so nothing is ever lost.
function extractMessage(messageData: any): ExtractedMessage {
  if (!messageData || typeof messageData !== 'object') {
    return { typeMessage: null, bodyText: null, mediaUrl: null, mediaMime: null, mediaFileName: null, quotedId: null, adContext: null };
  }
  const typeMessage: string | null = messageData.typeMessage ?? null;

  const text =
    messageData.textMessageData?.textMessage ??
    messageData.extendedTextMessageData?.text ??
    messageData.fileMessageData?.caption ??
    messageData.templateMessageData?.contentText ??
    null;

  const mediaUrl = messageData.fileMessageData?.downloadUrl ?? null;

  // Shapes with no text at all get a short human-readable placeholder so the inbox
  // thread doesn't render an empty bubble.
  let bodyText: string | null = typeof text === 'string' && text.trim() ? text : null;
  if (!bodyText) {
    if (messageData.locationMessageData) {
      const loc = messageData.locationMessageData;
      bodyText = `📍 ${[loc.nameLocation, loc.address].filter(Boolean).join(' — ') || 'מיקום'}`;
    } else if (messageData.contactMessageData) {
      bodyText = `👤 ${messageData.contactMessageData.displayName || 'איש קשר'}`;
    } else if (messageData.fileMessageData?.fileName) {
      bodyText = `📎 ${messageData.fileMessageData.fileName}`;
    }
  }

  return {
    typeMessage, bodyText, mediaUrl,
    mediaMime: messageData.fileMessageData?.mimeType ?? null,
    mediaFileName: messageData.fileMessageData?.fileName ?? null,
    quotedId: extractQuotedId(messageData),
    adContext: extractAdContext(messageData),
  };
}

// Resolves which tenant this instance belongs to. There is no tenant_id anywhere in a
// Green API payload, so the instance id is the only link — matched against the
// whatsapp_instance_id each tenant already configures in Settings → Integrations.
// Deliberately does NOT fall back to "the only tenant" when unmatched: this codebase
// is multi-tenant and a wrong-tenant write would leak one studio's conversations into
// another's inbox.
async function resolveTenantId(supabase: any, idInstance: unknown): Promise<string | null> {
  if (idInstance === null || idInstance === undefined) return null;
  const { data, error } = await supabase
    .from('app_settings')
    .select('tenant_id, value')
    .eq('key', 'whatsapp_instance_id')
    .eq('value', String(idInstance))
    .limit(1);
  if (error) {
    console.error('[whatsapp-webhook] tenant lookup failed:', error.message);
    return null;
  }
  return data?.[0]?.tenant_id ?? null;
}

// Per-tenant Anthropic key override (Settings → אינטגרציות), same tenant_secrets
// pattern as the WhatsApp and Morning credentials. Returns null when the tenant has no
// key of their own, and callClaude() then falls back to the platform-wide secret.
//
// Unlike ai-assistant/index.ts, this must filter by tenant_id explicitly: that function
// runs on a user-scoped client already limited by RLS, whereas the webhook uses a
// service-role client that bypasses RLS entirely and would otherwise pick an arbitrary
// tenant's key.
async function loadAnthropicKey(supabase: any, tenantId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('tenant_secrets')
    .select('value')
    .eq('tenant_id', tenantId)
    .eq('key', 'anthropic_api_key')
    .limit(1);
  if (error) {
    console.error('[whatsapp-webhook] anthropic key lookup failed:', error.message);
    return null;
  }
  return data?.[0]?.value || null;
}

async function loadWebhookToken(supabase: any, tenantId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('tenant_secrets')
    .select('value')
    .eq('tenant_id', tenantId)
    .eq('key', 'whatsapp_webhook_token')
    .limit(1);
  if (error) {
    console.error('[whatsapp-webhook] token lookup failed:', error.message);
    return null;
  }
  const value = data?.[0]?.value;
  // Trimmed on purpose, and this is not cosmetic. The presented header is trimmed
  // below, so without the same treatment here a token pasted into Settings with a
  // trailing space or newline — the single easiest mistake to make when copying a
  // secret between two browser tabs — can never match, and the only symptom is a
  // silent "token mismatch" for every message forever.
  const token = value ? String(value).trim() : '';
  return token || null;
}

// Constant-time-ish comparison. The token is short and this endpoint is rate-limited,
// so this is belt-and-braces rather than load-bearing.
function tokensMatch(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// classifyContact moved to _shared/whatsappContact.ts (2026-09-15) so the simulator
// runs the exact same classification as this webhook.

Deno.serve(async (req: Request) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, { status: 405 });
  }

  // Generous limit: this is a machine caller, and Green API legitimately bursts when
  // it flushes a backlog. Fails open (see rateLimit.ts), so a limiter hiccup can never
  // cost us a real message.
  const limit = await checkRateLimit(req, 'whatsapp-webhook', { maxHits: 600, windowSeconds: 600 });
  if (!limit.allowed) {
    return jsonResponse({ error: 'Too many requests' }, { status: 429 });
  }

  let payload: any;
  try {
    payload = await req.json();
  } catch {
    // Unparseable body is permanent — answer 200 so Green API stops retrying it for
    // the next 24 hours.
    console.warn('[whatsapp-webhook] unparseable body, acknowledging');
    return jsonResponse({ ok: true, ignored: 'unparseable' });
  }

  const typeWebhook: string = payload?.typeWebhook || '';
  const supabase = createServiceRoleClient();

  const tenantId = await resolveTenantId(supabase, payload?.instanceData?.idInstance);
  if (!tenantId) {
    console.warn(`[whatsapp-webhook] no tenant for idInstance=${payload?.instanceData?.idInstance}`);
    return jsonResponse({ ok: true, ignored: 'unknown_instance' });
  }

  // ---- Authentication -------------------------------------------------------
  const expectedToken = await loadWebhookToken(supabase, tenantId);
  if (!expectedToken) {
    // Refusing (rather than accepting) when unconfigured is intentional — see header.
    console.error('[whatsapp-webhook] no whatsapp_webhook_token configured for tenant; rejecting');
    return jsonResponse({ error: 'Unauthorized' }, { status: 401 });
  }
  const authHeader = req.headers.get('Authorization') || '';
  const presented = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!presented || !tokensMatch(presented, expectedToken)) {
    // Lengths only — never the values themselves, and never the raw header. Which of
    // the two sides is wrong is otherwise unknowable from outside, and a bare
    // "mismatch" sends you round-tripping through the Green API console guessing.
    // Equal lengths point at a typo or a case difference; different lengths usually
    // mean one side got stray whitespace or an outright different string.
    console.warn(
      `[whatsapp-webhook] token mismatch; rejecting ` +
        `(header ${presented.length} chars, configured ${expectedToken.length} chars` +
        `${authHeader ? '' : ', no Authorization header sent'})`
    );
    return jsonResponse({ error: 'Unauthorized' }, { status: 401 });
  }

  // Delivery receipt (✓ / ✓✓ / read / failed) — 2026-10-05. Recorded and answered at
  // once; nothing else in this function applies to a receipt. Arrives only after the
  // studio turns on `outgoingWebhook` in the Green API console.
  if (typeWebhook === 'outgoingMessageStatus') {
    const result = await recordDeliveryStatus(supabase, tenantId, payload, (a) =>
      sendPush(supabase, tenantId, 'delivery', a)
    );
    return jsonResponse({ ok: true, status: result });
  }

  // A WhatsApp call (2026-10-13): an unanswered one becomes "📞 שיחה שלא נענתה" in the chat,
  // and an unknown number or a lead gets "ראינו שהתקשרתם" once (_shared/whatsappMissedCall.ts).
  // Arrives only after the studio turns on incomingCallWebhook in the Green API console.
  if (typeWebhook === 'incomingCall') {
    try {
      const result = await handleIncomingCall(supabase, tenantId, payload, {
        later: (p) => EdgeRuntime.waitUntil(p),
        push: (contactType, a) => sendPush(supabase, tenantId, categoryForContactType(contactType), a),
      });
      return jsonResponse({ ok: true, call: result });
    } catch (e: any) {
      // Logged and answered: a retry storm from Green API would not fix a database error.
      console.error('[whatsapp-webhook] incomingCall failed:', e?.message || e);
      return jsonResponse({ ok: true, call: 'error' });
    }
  }

  const isInbound = INBOUND_TYPES.includes(typeWebhook);
  const isOutbound = OUTBOUND_TYPES.includes(typeWebhook);
  if (!isInbound && !isOutbound) {
    // Status receipts, instance-state changes, calls, quota warnings — nothing to
    // record in Stage 1.
    return jsonResponse({ ok: true, ignored: typeWebhook || 'unknown_type' });
  }

  const idMessage: string | null = payload?.idMessage ? String(payload.idMessage) : null;
  const chatId: string | null = payload?.senderData?.chatId ? String(payload.senderData.chatId) : null;
  if (!idMessage || !chatId) {
    console.warn(`[whatsapp-webhook] ${typeWebhook} without idMessage/chatId, acknowledging`);
    return jsonResponse({ ok: true, ignored: 'missing_ids' });
  }

  try {
    const isGroup = isGroupChatId(chatId);
    const phone = chatIdToLocalPhone(chatId);
    // Whose name this is depends entirely on the direction, and getting it wrong names
    // the conversation after ourselves. Verified against Green API's documented
    // payloads (notifications-format/{incoming,outgoing}-message):
    //
    //   inbound  — sender* describe the person who wrote to us. senderContactName is
    //              their entry in our own phonebook, so it is the best of the three.
    //   outbound — `sender` is the studio's own number, so senderName /
    //              senderContactName are the STUDIO ("AVIRA אווירה צלמים אווירה"), not
    //              the person we wrote to. Only `chatName` names the other side, since
    //              the chat is keyed by `chatId` = the recipient.
    //
    // Reading sender* on an outbound webhook is what titled five separate chats — five
    // different phone numbers — "AVIRA אווירה צלמים אווירה" on the first morning:
    // every conversation whose first-ever webhook happened to be one of ours going out
    // (a contract, a reminder, or Daniel replying from his phone) was named after us.
    //
    // Groups (2026-10-05): the title is always the group's own name (chatName). The
    // member who wrote is kept on the message instead (sender_name) — before this, every
    // message renamed the group after whoever wrote last.
    const senderData = payload?.senderData || {};
    const displayName = pickDisplayName({ isInbound, isGroup, senderData });
    const sender = groupSender({ isInbound, isGroup, senderData });

    // ---- Conversation (create or fetch) -------------------------------------
    const { data: existingRows, error: convSelectError } = await supabase
      .from('whatsapp_conversations')
      .select('id, contact_type, bot_enabled, display_name, state, bot_would_reply_at, couple_names, event_date, venue, guest_count, guest_count_text, lead_temperature, source, hot_alert_sent_at, matched_lead_id, contact_type_manual_at, archived_at, opted_out_at, return_at, return_notified_at')
      .eq('tenant_id', tenantId)
      .eq('chat_id', chatId)
      .limit(1);
    if (convSelectError) throw new Error(`conversation lookup: ${convSelectError.message}`);

    let conversation = existingRows?.[0] ?? null;

    if (!conversation) {
      const match = isGroup
        ? { contactType: 'group' as const, leadId: null, eventId: null }
        : await classifyContact(supabase, tenantId, phone);

      const { data: inserted, error: insertConvError } = await supabase
        .from('whatsapp_conversations')
        .insert({
          tenant_id: tenantId,
          chat_id: chatId,
          phone,
          contact_type: match.contactType,
          matched_lead_id: match.leadId,
          matched_event_id: match.eventId,
          display_name: displayName,
        })
        .select('id, contact_type, bot_enabled, display_name, state, bot_would_reply_at, couple_names, event_date, venue, guest_count, guest_count_text, lead_temperature, source, hot_alert_sent_at, matched_lead_id, contact_type_manual_at, archived_at, opted_out_at, return_at, return_notified_at')
        .single();

      if (insertConvError) {
        if (insertConvError.code === PG_UNIQUE_VIOLATION) {
          // Two webhooks for a brand-new chat arrived concurrently; re-read the row
          // the other one created.
          const { data: raced } = await supabase
            .from('whatsapp_conversations')
            .select('id, contact_type, bot_enabled, display_name, state, bot_would_reply_at, couple_names, event_date, venue, guest_count, guest_count_text, lead_temperature, source, hot_alert_sent_at, matched_lead_id, contact_type_manual_at, archived_at, opted_out_at, return_at, return_notified_at')
            .eq('tenant_id', tenantId)
            .eq('chat_id', chatId)
            .limit(1);
          conversation = raced?.[0] ?? null;
        }
        if (!conversation) throw new Error(`conversation insert: ${insertConvError.message}`);
      } else {
        conversation = inserted;
      }
    }

    const { typeMessage, bodyText, mediaUrl, mediaMime, mediaFileName, quotedId, adContext } = extractMessage(payload?.messageData);
    // Only inbound messages can come from an ad; on an outbound webhook the same fields
    // would describe a link preview the studio itself sent.
    const inboundAd = isInbound ? adContext : null;
    const direction = isInbound ? 'inbound' : 'outbound_human';
    // A reaction (👍 / ❤️ on one of our messages, 2026-10-13) is shown on that message in
    // the chat. It is not a new message: it does not wake the bot, does not make the chat
    // "waiting for an answer" and does not move it to the top.
    const isInboundReaction = isInbound && typeMessage === 'reactionMessage';

    // ---- Re-classification (must happen BEFORE the verdict) -----------------
    //
    // A stranger can become a lead later (Daniel presses "צור ליד", or adds them by
    // hand, or fills in the couple's second phone number). Re-classify while the label
    // still says 'unknown' so it — and the bot-eligibility decision below — stays
    // truthful. Settled labels are left alone.
    //
    // The order is load-bearing: this used to run after the message insert, but the
    // dry-run verdict reads contact_type, and a verdict computed from a stale 'unknown'
    // would report "would reply" for someone we had just learned is a client. Running
    // it first costs one extra classification pass on the rare redelivery, which is a
    // trade worth making for a decision that Stage 2 will act on.
    let effectiveContactType = conversation.contact_type;
    let reclassified: ContactMatch | null = null;
    // A type the owner set by hand (migration 0062) is never re-derived from the phone
    // tables — that click is the more informed answer.
    if (conversation.contact_type === 'unknown' && !conversation.contact_type_manual_at && !isGroup && phone) {
      const match = await classifyContact(supabase, tenantId, phone);
      if (match.contactType !== 'unknown') {
        reclassified = match;
        effectiveContactType = match.contactType;
      }
    }

    // ---- Dry-run verdict ----------------------------------------------------
    //
    // The gate verdict for this message (Stage 2 acts on it further down).
    //
    // Only inbound messages get a verdict. Outbound rows are left null so that "the bot
    // chose silence" is never confused with "nothing was ever asked of the bot".
    // Ad attribution on this message, or stamped on the conversation by an earlier one
    // (only the first message after the ad tap carries it).
    const fromAd = !!inboundAd || conversation.source === 'facebook_ad';
    // Kept from the gate for the deferral path: the end of the quiet window is when a
    // held message goes out. null when the lookup failed (then nothing is deferred).
    let quietSettings: QuietHoursSettings | null = null;
    let deferredSendAfter: Date | null = null;

    // AUTO-07 (audit 2026-10-05): the bot may answer only if it is switched on AND the person
    // never asked to be removed AND this very message is not the removal request. Before,
    // the gates read the stored bot_enabled, so "הסר" sent mid-flow was still answered (the
    // opt-out below switches the bot off only for the NEXT message), and a bot switched
    // back on by hand would message an opted-out person again.
    const botMayAnswer =
      !!conversation.bot_enabled &&
      !conversation.opted_out_at &&
      !(isInbound && !isGroup && detectOptOut(bodyText));

    let decision: ReturnType<typeof decideBotReply> | null = null;
    // Loaded before the gate when the cheap checks pass (2026-09-24): the studio's own
    // words for the intent gate live in the settings. Reused by Stage 2 below.
    let earlyBotSettings: BotSettings | null | undefined;
    if (isInbound && !isInboundReaction) {
      // Quiet hours costs a DB read, so it's only fetched when the cheap gates have
      // already passed — otherwise the chain would have stopped before reaching it and
      // the value would be thrown away. Passing `false` when unreachable is safe for
      // exactly that reason.
      const cheapGatesPass =
        !isGroup &&
        effectiveContactType === 'unknown' &&
        botMayAnswer &&
        conversation.state === 'NEW' &&
        !conversation.bot_would_reply_at;

      let inQuietHours = false;
      if (cheapGatesPass) {
        earlyBotSettings = await loadBotSettings(supabase, tenantId);
        try {
          quietSettings = await loadQuietHoursSettings(supabase, tenantId);
          inQuietHours = isInQuietHoursNow(quietSettings);
        } catch (quietErr: any) {
          // Fail CLOSED, like classifyContact. If we can't tell what time it is for
          // this tenant, "the bot would have messaged a stranger" is the claim we are
          // least entitled to make.
          console.error('[whatsapp-webhook] quiet-hours lookup failed, assuming quiet:', quietErr?.message || quietErr);
          inQuietHours = true;
          quietSettings = null;
        }
      }

      decision = decideBotReply({
        contactType: effectiveContactType,
        botEnabled: botMayAnswer,
        state: conversation.state || 'NEW',
        isGroup,
        typeMessage,
        bodyText,
        inQuietHours,
        alreadyDecidedToReply: !!conversation.bot_would_reply_at,
        fromAd,
        terms: earlyBotSettings?.terms ?? null,
      });
    }

    // ---- Message (this insert IS the dedupe) --------------------------------
    const { error: msgError } = await supabase.from('whatsapp_messages').insert({
      tenant_id: tenantId,
      conversation_id: conversation.id,
      id_message: idMessage,
      direction,
      type_webhook: typeWebhook,
      type_message: typeMessage,
      body_text: bodyText,
      media_url: mediaUrl,
      sender_chat_id: sender.senderChatId,
      sender_name: sender.senderName,
      quoted_id_message: quotedId,
      raw: payload,
      bot_would_reply: decision ? decision.wouldReply : null,
      bot_skip_reason: decision ? decision.reason : null,
    });

    if (msgError) {
      if (msgError.code === PG_UNIQUE_VIOLATION) {
        // Green API redelivered a notification we already handled. Exit without
        // touching anything else — this is the retry path, and it must be a no-op.
        return jsonResponse({ ok: true, duplicate: true });
      }
      throw new Error(`message insert: ${msgError.message}`);
    }

    // Our own copy of the media, after the response (Green API's link is temporary).
    const mediaCopy = mediaUrl
      ? copyMediaToStorage(supabase, {
        tenantId, conversationId: conversation.id, idMessage, downloadUrl: mediaUrl,
        mimeType: mediaMime, fileName: mediaFileName,
      })
      : null;
    if (mediaCopy) EdgeRuntime.waitUntil(mediaCopy);

    // "מרכז הוצאות" (2026-11-23, 0117): a receipt / invoice posted to the studio's "קבלות" group is taken in, read and
    // answered, after its media copy (only that group — takeGroupMessage checks). Our own answers there are sent by the
    // API and are never documents.
    if (isGroup && typeWebhook !== 'outgoingAPIMessageReceived') {
      EdgeRuntime.waitUntil(takeGroupMessage(supabase, tenantId, chatId, idMessage, mediaCopy));
    }

    // ---- Conversation aggregates --------------------------------------------
    const nowIso = new Date().toISOString();
    let optedOutNow = false;
    const updates: Record<string, unknown> = isInboundReaction ? {} : {
      last_message_at: nowIso,
      last_message_preview: bodyText ? bodyText.slice(0, 200) : typeMessage,
    };
    if (isInbound && !isInboundReaction) {
      updates.last_inbound_at = nowIso;
      // Ad attribution is written once and never overwritten: the first message is the
      // only one that carries it, and "where did this person come from" does not change.
      if (inboundAd && !conversation.source) {
        updates.source = 'facebook_ad';
        updates.source_ad_id = inboundAd.sourceId;
        updates.source_ad_title = inboundAd.title;
      }
      // Overwrite rather than fill-if-empty. An inbound name is authoritative — it is
      // the contact naming themselves, or our own phonebook naming them — so the newest
      // one always wins. This is also what repairs the rows already mislabelled with the
      // studio's own name by the outbound bug above: they heal by themselves the next
      // time that contact writes in, with no backfill migration needed.
      if (displayName && displayName !== conversation.display_name) {
        updates.display_name = displayName;
      }
      // Archived conversations come back when the person writes again (2026-10-05) —
      // the archive is for "done for now", never for "stop seeing this person".
      if (conversation.archived_at) {
        updates.archived_at = null;
      }
      // "הסר" / "תסירו אותי" → never again in a bulk send, and the bot stops here too.
      if (!isGroup && !conversation.opted_out_at && detectOptOut(bodyText)) {
        updates.opted_out_at = nowIso;
        updates.opted_out_reason = (bodyText || '').slice(0, 200);
        updates.bot_enabled = false;
        optedOutNow = true;
      }
    }

    if (isOutbound) {
      // Self-repair for chats that may never receive another inbound message. On an
      // outbound webhook the sender* fields are the studio's own name, so a stored
      // display_name equal to one of them cannot be a real contact name — it can only
      // be residue of the direction bug fixed above. `chatName` is the correct value.
      const ourOwnName = senderData.senderContactName || senderData.senderName || null;
      const storedIsUs = ourOwnName && conversation.display_name === ourOwnName;
      if (displayName && (storedIsUs || !conversation.display_name)) {
        updates.display_name = displayName;
      }

      // ⚠️ THE most important line in this module. Green API reports a message the
      // studio sent from its own phone (or from any of our other Edge Functions) as
      // outgoing*MessageReceived. The moment a human is in the conversation the bot
      // must fall silent in it permanently — otherwise, once Stage 2 is live, it would
      // talk over Daniel mid-sentence in front of a client.
      updates.bot_enabled = false;
    }

    // Persist the re-classification computed above the message insert.
    if (reclassified) {
      updates.contact_type = reclassified.contactType;
      updates.matched_lead_id = reclassified.leadId;
      updates.matched_event_id = reclassified.eventId;
    }

    // "הסר" → "לא רלוונטי" (2026-10-13, the owner's request). Set as a manual type so the
    // phone tables never turn it back; the team stays the team (they are scheduled into
    // shifts) and a group is a group. Logged like any type change, so "בטל" works.
    let optOutTypeChange: { from: string; manualAt: string | null } | null = null;
    if (optedOutNow) {
      const currentType = (updates.contact_type as string) || effectiveContactType || 'unknown';
      if (!['staff', 'group', 'irrelevant'].includes(currentType)) {
        optOutTypeChange = { from: currentType, manualAt: conversation.contact_type_manual_at ?? null };
        updates.contact_type = 'irrelevant';
        updates.contact_type_manual_at = nowIso;
      }
    }

    // Conversation-level mirror of the verdict, so the inbox list can flag the chats
    // worth reviewing without loading every message. `bot_would_reply_at` is set once
    // and never cleared: it marks "the gate opened here at least once", which is the
    // exact population a human should read through before Stage 2 is switched on. It
    // also stands in for the state transition the dry run can't perform — see
    // `alreadyDecidedToReply` in _shared/whatsappIntent.ts.
    if (decision) {
      updates.bot_last_decision = decision.reason;
      if (decision.wouldReply && !conversation.bot_would_reply_at) {
        updates.bot_would_reply_at = nowIso;
      }
    }

    // ---- Stage 2: should the bot actually greet this person? ------------------
    //
    // `decision.wouldReply` answered "does this person qualify". The remaining checks
    // ask "is the studio willing to send right now" — a separate question with its own
    // switches, all of which fail closed. Quiet hours is NOT rechecked here: it is
    // already a gate inside decideBotReply, so a message arriving at 02:00 never reaches
    // this branch at all.
    let greeting: string | null = null;
    let replyDelaySeconds = 0;
    // What to hold for the end of quiet hours (2026-09-15). Written after the
    // conversation update succeeds, never before.
    let deferredEnqueue: { kind: 'greeting' | 'flow'; expectedState: string; payload: DeferredSendItem[] } | null = null;
    // Told to the studio after the row is updated — the first time a lead is rated hot.
    let hotAlert: { reason: string | null; replyText: string | null } | null = null;
    // Each Claude call this message makes, for the "ה-AI לא עונה" alert (recorded after the 200, below).
    const aiOutcomes: { ok: boolean; error?: AiFailure }[] = [];

    if (decision?.wouldReply || decision?.reason === 'quiet_hours_deferred') {
      const botSettings = earlyBotSettings !== undefined ? earlyBotSettings : await loadBotSettings(supabase, tenantId);
      // Someone who tapped the studio's ad gets the ad-specific opener when one is
      // configured, so the message can acknowledge the promotion they came for.
      const greetingText = botSettings
        ? (fromAd && botSettings.greetingTextAd ? botSettings.greetingTextAd : botSettings.greetingText)
        : '';
      if (!botSettings) {
        console.warn('[whatsapp-webhook] bot settings unreadable — not sending');
      } else if (!botSettings.enabled) {
        // The normal state until the studio flips the master switch. Not an error: the
        // verdict above is still recorded, so the dry run keeps working unchanged.
      } else if (!botSettings.greetingText) {
        console.warn('[whatsapp-webhook] bot enabled but no greeting text configured — not sending');
      } else if (decision?.reason === 'quiet_hours_deferred') {
        // Quiet hours: hold the greeting until the window ends instead of dropping the
        // person. State advances NOW, for the same reason as the live path below and one
        // more: a second message tonight then goes through Stage 3 as a real answer, and
        // its send supersedes this greeting — at 08:00 they get the right question or
        // the price list, not an opener asking for details they already sent.
        const sendAfter = quietSettings ? nextQuietHoursEnd(quietSettings) : null;
        if (!sendAfter) {
          console.warn('[whatsapp-webhook] quiet hours but no window end — not deferring');
        } else {
          deferredEnqueue = {
            kind: 'greeting',
            expectedState: 'AWAITING_DETAILS',
            payload: composeSends('greeting', { text: greetingText }),
          };
          updates.state = 'AWAITING_DETAILS';
          if (!conversation.bot_would_reply_at) updates.bot_would_reply_at = nowIso;
          deferredSendAfter = sendAfter;
        }
      } else if (!(await isUnderHourlyQuota(supabase, tenantId, botSettings.maxBotMessagesPerHour))) {
        console.warn('[whatsapp-webhook] hourly bot quota reached — not sending');
      } else {
        greeting = greetingText;
        replyDelaySeconds = botSettings.replyDelaySeconds;
        // ⚠️ Advance the state BEFORE sending, not after. The customer may well send
        // three messages in a row ("היי" / "מתחתן ביוני" / "כמה זה עולה") while the
        // reply delay is still counting down; each one is a separate webhook that would
        // otherwise re-run this branch and greet them again. `state !== 'NEW'` is a gate
        // inside decideBotReply, so writing it here closes that window. The cost of
        // being wrong in this direction is a greeting that never arrives — visible in
        // the inbox, and recoverable by hand. The cost of the other direction is
        // greeting a stranger three times.
        updates.state = 'AWAITING_DETAILS';
        updates.last_bot_message_at = nowIso;
      }

      // The first message often already carries details ("מתעניינת בצילום ביום החתונה
      // שלי 9/6/2027"). Keep them, so the bot's next question asks only for what is
      // missing (2026-10-09: it asked Ofek for the date she had just written). Same
      // extraction as Stage 3; a failure only means nothing is pre-filled.
      if (updates.state === 'AWAITING_DETAILS' && bodyText) {
        try {
          const firstKey = await loadAnthropicKey(supabase, tenantId);
          const first = await extractLeadDetails(bodyText, firstKey);
          aiOutcomes.push({ ok: !first.failed, error: first.error });
          if (!first.failed) {
            const merged = mergeDetails(
              { coupleNames: conversation.couple_names, eventDate: conversation.event_date, venue: conversation.venue, guestCount: conversation.guest_count, guestText: conversation.guest_count_text },
              first.details
            );
            updates.couple_names = merged.coupleNames;
            updates.event_date = merged.eventDate;
            updates.venue = merged.venue;
            updates.guest_count = merged.guestCount;
            updates.guest_count_text = merged.guestText;
          }
        } catch (e: any) {
          console.error('[whatsapp-webhook] first-message extraction failed:', e?.message || e);
        }
      }
    }

    // ---- Lead temperature — independent of the bot gate ---------------------
    //
    // The customer has the price list and is answering it: the single most commercially
    // useful message in the conversation. All that happens here is a label on the row and
    // a note to the studio — nothing is ever sent to the customer, which is why this does
    // NOT depend on the bot being on in the conversation (it used to, and the bot is muted
    // the moment the owner touches a chat, so almost nothing was ever rated; see
    // shouldRateReply). Re-rated on each reply until it reaches 'hot', then left alone.
    const rateIt = shouldRateReply({
      isInbound,
      isGroup,
      state: conversation.state,
      contactType: effectiveContactType,
      typeMessage,
      currentTemperature: conversation.lead_temperature,
    });
    // The same call also tags what the reply is about (AI sales help, 2026-10-09) — on a
    // wider set of replies than the rating: a hot lead still asks for a discount.
    const tagIt = shouldTagReply({
      isInbound,
      isGroup,
      state: conversation.state,
      contactType: effectiveContactType,
      typeMessage,
    });
    if (rateIt || tagIt) {
      const ratingKey = await loadAnthropicKey(supabase, tenantId);
      const rating = await classifyReply(bodyText, ratingKey);
      if ((bodyText || '').trim()) aiOutcomes.push({ ok: !rating.error, error: rating.error });
      // Already hot = the rating has done its job; only the tag is new information.
      if (rateIt && rating.temperature) {
        updates.lead_temperature = rating.temperature;
        updates.lead_temperature_reason = rating.reason;
        updates.lead_temperature_at = nowIso;
        // First time hot → tell the studio. Once per conversation: hot_alert_sent_at is
        // set here and re-checked on every later message.
        if (rating.temperature === 'hot' && !conversation.hot_alert_sent_at) {
          updates.hot_alert_sent_at = nowIso;
          hotAlert = { reason: rating.reason, replyText: bodyText };
        }
      }
      if (rating.tag) {
        updates.ai_tag = rating.tag;
        updates.ai_tag_at = nowIso;
        const ret = returnUpdateForTag(rating.tag, conversation);
        if (ret) Object.assign(updates, ret);
      }
      // Counted in the monthly AI meter (Settings). Best-effort: a failed insert must not
      // cost the conversation its update.
      if (rating.usage) {
        const { error: usageError } = await supabase.from('ai_usage').insert({
          tenant_id: tenantId,
          kind: 'tag',
          input_tokens: rating.usage.input_tokens || 0,
          output_tokens: rating.usage.output_tokens || 0,
          cost_ils: costIls(rating.usage.input_tokens || 0, rating.usage.output_tokens || 0),
        });
        if (usageError) console.error('[whatsapp-webhook] ai_usage insert failed:', usageError.message);
      }
      // A failed or unparseable rating leaves the columns untouched rather than writing
      // null over a previous good one — classifyReply already swallowed the error.
    }

    // ---- Stage 3: the customer answered — read it, then ask or send ----------
    //
    // A separate gate from the greeting's (decideBotFollowUp): intent is no longer the
    // question here. "300 מוזמנים" contains no service word and never will, so
    // re-requiring intent would silence every real answer the bot ever gets. Who we are
    // talking to, and whether we should be talking at all, is unchanged.
    let pricelistFor: { url: string; text: string; fileName: string } | null = null;
    let followUpQuestion: string | null = null;

    if (isInbound && !isInboundReaction && !decision?.wouldReply) {
      const flowSettings = await loadBotSettings(supabase, tenantId);
      if (flowSettings?.enabled) {
        // Counts the bot's own messages in this thread. Used instead of a counter
        // column because whatsapp_messages is already the honest record of what was
        // said, and a counter would be a second source of truth to keep in sync.
        // The one-time nudge is excluded: it is housekeeping, not a question, and must
        // not eat the budget the price list needs (BOT_BUDGET_EXCLUDED_KINDS).
        const { count: botMessagesSoFar } = await supabase
          .from('whatsapp_messages')
          .select('id', { count: 'exact', head: true })
          .eq('conversation_id', conversation.id)
          .eq('direction', 'outbound_bot')
          .not('type_webhook', 'in', `(${BOT_BUDGET_EXCLUDED_KINDS.map((k) => `"${k}"`).join(',')})`);

        let flowQuiet = false;
        let flowQuietSettings: QuietHoursSettings | null = null;
        try {
          flowQuietSettings = await loadQuietHoursSettings(supabase, tenantId);
          flowQuiet = isInQuietHoursNow(flowQuietSettings);
        } catch {
          flowQuiet = true; // fail closed, same as the greeting path
          flowQuietSettings = null;
        }
        // 'quiet_hours' now means "everything else passed": the answer is processed
        // exactly as by day, and only the reply is held (2026-09-15 — before this, the
        // answer was dropped and the conversation stuck).
        const holdForQuiet = (followUp: { reason: string }) => followUp.reason === 'quiet_hours';

        const followUp = decideBotFollowUp({
          contactType: effectiveContactType,
          botEnabled: botMayAnswer,
          state: conversation.state || 'NEW',
          isGroup,
          typeMessage,
          inQuietHours: flowQuiet,
          botMessagesSoFar: botMessagesSoFar ?? 0,
          maxBotMessages: flowSettings.maxBotMessages,
        });

        if (followUp.reason === 'not_text') {
          // They answered with a voice note or a photo. We cannot read it, and leaving
          // them waiting is worse than admitting it — hand the thread to a human.
          updates.state = 'HANDED_OFF';
        } else if (followUp.shouldReply || holdForQuiet(followUp) || followUp.reason === 'too_many_questions') {
          // 'too_many_questions' (2026-12-08, the owner approved): the bot asks nothing more, but it still reads this
          // answer — if it completes the details, the price list goes out; if not, the conversation is handed off as
          // before. Liraz answered "600 מוזמנים" to the second question and was handed off unread.
          const lastAnswer = followUp.reason === 'too_many_questions';
          // The 'too_many_questions' check comes before the clock in decideBotFollowUp, so the quiet hours are
          // applied here too: a price list earned at night waits for the morning like any other.
          const quietHold = holdForQuiet(followUp) || (lastAnswer && flowQuiet);
          const stored = {
            coupleNames: conversation.couple_names,
            eventDate: conversation.event_date,
            venue: conversation.venue,
            guestCount: conversation.guest_count,
            guestText: conversation.guest_count_text,
          };
          const missingNow = missingFieldKeys(stored, flowSettings.requiredFields);
          // Only the guest count missing and a number or a range for an answer ("680", "220-250") → read it directly,
          // no AI (2026-12-08). Otherwise the model reads it, told what the bot's last question asked about.
          const directGuests = missingNow.length === 1 && missingNow[0] === 'guestCount' ? readGuestCountAnswer(bodyText) : null;
          let extracted: ExtractResult;
          if (directGuests !== null) {
            extracted = { details: { ...EMPTY_DETAILS, guestCount: directGuests.count, guestText: directGuests.text }, dateWarnings: [], failed: false };
          } else {
            const apiKey = await loadAnthropicKey(supabase, tenantId);
            // In flow, the bot's last message (the greeting or a follow-up question) asked for exactly what is missing.
            extracted = await extractLeadDetails(bodyText || '', apiKey, new Date(), { askedFor: missingNow });
            if ((bodyText || '').trim()) aiOutcomes.push({ ok: !extracted.failed, error: extracted.error });
          }

          // Asked for the guests once already and nothing else is missing: whatever they answered, not again.
          const guestsOnly = guestsAskedEnough(missingNow, conversation.state);
          if (extracted.failed && !guestsOnly) {
            // Per the plan: no second attempt. A retry at temperature 0 on the same
            // input is unlikely to differ, and a human beats a retry loop.
            updates.state = 'HANDED_OFF';
          } else {
            const merged = mergeDetails(stored, extracted.details);

            // Persist what we learned. mergeDetails already guarantees a null never
            // overwrites a stored value.
            updates.couple_names = merged.coupleNames;
            updates.event_date = merged.eventDate;
            updates.venue = merged.venue;
            updates.guest_count = merged.guestCount;
            updates.guest_count_text = merged.guestText;

            // Only the details the studio marked as required (control centre).
            const guestsUnknown = guestsAskedEnough(missingFieldKeys(merged, flowSettings.requiredFields), conversation.state);
            if (guestsUnknown) updates.guest_count_text = GUESTS_UNKNOWN;
            const stillMissing = guestsUnknown ? [] : missingFields(merged, flowSettings.requiredFields);
            const quietEnd = quietHold && flowQuietSettings ? nextQuietHoursEnd(flowQuietSettings) : null;
            const hold = quietHold && !!quietEnd;
            if (guestsUnknown && saysNotInterested(bodyText)) {
              updates.state = 'HANDED_OFF';
            } else if (lastAnswer && stillMissing.length > 0) {
              // Still not complete after the last question the studio allows: a human takes it from here.
              updates.state = 'HANDED_OFF';
            } else if (quietHold && !quietEnd) {
              // Quiet hours, but we cannot say when they end (the settings read failed
              // and the check failed closed). Never send now; the details are saved and
              // the conversation stays in flow, so the next message picks up from here.
              console.warn('[whatsapp-webhook] quiet hours with unknown window end — holding without a deferred row');
            } else if (stillMissing.length === 0) {
              if (flowSettings.pricelistText || flowSettings.pricelistUrl) {
                // Advance BEFORE sending, for the same reason as the greeting: a second
                // message arriving mid-send must not trigger a second price list.
                updates.state = 'PRICELIST_SENT';
                if (hold) {
                  deferredEnqueue = {
                    kind: 'flow',
                    expectedState: 'PRICELIST_SENT',
                    payload: composeSends('pricelist', {
                      pricelistUrl: flowSettings.pricelistUrl, pricelistText: flowSettings.pricelistText,
                      pricelistFileName: flowSettings.pricelistFileName,
                    }),
                  };
                  deferredSendAfter = quietEnd;
                } else {
                  pricelistFor = { url: flowSettings.pricelistUrl, text: flowSettings.pricelistText, fileName: flowSettings.pricelistFileName };
                  updates.last_bot_message_at = nowIso;
                }
              } else {
                // Every detail collected and nothing configured to send. The worst
                // possible ending, so it goes to a human loudly rather than silently.
                console.error('[whatsapp-webhook] details complete but no price list configured');
                updates.state = 'HANDED_OFF';
              }
            } else {
              // Ask only about what is actually missing — never re-ask the whole list.
              // Wording from the studio's template (whatsapp_question_text_one/_many).
              const question = renderQuestion(stillMissing, flowSettings);
              updates.state = 'PARTIAL_DETAILS';
              if (hold) {
                deferredEnqueue = {
                  kind: 'flow',
                  expectedState: 'PARTIAL_DETAILS',
                  payload: composeSends('question', { text: question }),
                };
                deferredSendAfter = quietEnd;
              } else {
                followUpQuestion = question;
                updates.last_bot_message_at = nowIso;
              }
            }
          }
        }
      }
    }

    // "ה-AI לא עונה" (aiHealth.ts): every Claude call above, in order, after the 200 — one at a time, since they
    // read and write the same counter.
    if (aiOutcomes.length) {
      const outcomes = aiOutcomes.slice();
      EdgeRuntime.waitUntil((async () => {
        for (const o of outcomes) {
          await recordAiOutcome(supabase, tenantId, o, (p) => sendPush(supabase, tenantId, 'connection', p));
        }
      })());
    }

    // An inbound reaction changes nothing on the conversation (see isInboundReaction).
    const { error: updateError } = Object.keys(updates).length === 0
      ? { error: null }
      : await supabase
        .from('whatsapp_conversations')
        .update(updates)
        .eq('id', conversation.id);
    if (updateError) {
      // The message is already safely stored; a failed aggregate update is cosmetic,
      // and returning non-200 here would make Green API redeliver a message we have.
      console.error('[whatsapp-webhook] conversation update failed:', updateError.message);
      // ...but it is NOT cosmetic when a send is pending: the row still says state='NEW',
      // so the next inbound message would greet this person a second time. Stand down.
      greeting = null;
      pricelistFor = null;
      followUpQuestion = null;
      deferredEnqueue = null;
      hotAlert = null;
    }

    // Recorded after the conversation update, so a failed update never logs an opt-out
    // that did not happen. Best-effort: the flag on the conversation is what matters.
    if (optedOutNow && !updateError) {
      EdgeRuntime.waitUntil((async () => {
        try {
          await supabase.from('whatsapp_activity').insert({
            tenant_id: tenantId, conversation_id: conversation.id, action: 'opted_out',
            before: { opted_out_at: null }, after: { opted_out_at: nowIso, by: 'customer' },
          });
          if (optOutTypeChange) {
            // Same shape as the chat's own "set_type" rows, so the history shows it and
            // "בטל" can put the old type back.
            await supabase.from('whatsapp_activity').insert({
              tenant_id: tenantId, conversation_id: conversation.id, action: 'set_type',
              before: { contactType: optOutTypeChange.from, contactTypeManualAt: optOutTypeChange.manualAt },
              after: { contactType: 'irrelevant', reason: 'opt_out' },
            });
          }
          await supabase.from('notifications').insert({
            tenant_id: tenantId,
            type: 'whatsapp_opt_out',
            title: `ביקש/ה לא לקבל הודעות: ${conversation.couple_names || displayName || phone || ''}`.trim(),
            body: `"${(bodyText || '').slice(0, 80)}" — לא יקבל/תקבל יותר הודעות מרוכזות. אפשר לבטל בכרטיס השיחה.`,
            related_lead_id: conversation.matched_lead_id ?? null,
          });
        } catch (e: any) {
          console.error('[whatsapp-webhook] opt-out record failed:', e?.message || e);
        }
      })());
    }

    // A notification on the studio's phones for every message someone sends us
    // (stage 1ב). Each device decides by its own switches — category, mute, night.
    if (isInbound) {
      const who = conversation.couple_names || displayName || conversation.display_name || phone || 'וואטסאפ';
      const what = isInboundReaction ? `הגיב/ה ${bodyText || ''} על הודעה`.replace('  ', ' ')
        : bodyText || (typeMessage === 'audioMessage' ? '🎤 הודעה קולית'
        : typeMessage === 'imageMessage' ? '📷 תמונה'
        : typeMessage === 'videoMessage' ? '🎬 סרטון'
        : typeMessage === 'documentMessage' ? '📎 קובץ' : 'הודעה חדשה');
      EdgeRuntime.waitUntil(sendPush(
        supabase, tenantId, categoryForContactType(isGroup ? 'group' : effectiveContactType),
        {
          title: isGroup ? (conversation.display_name || displayName || 'קבוצה') : who,
          body: isGroup && sender.senderName ? `${sender.senderName}: ${what}` : what,
          conversationId: conversation.id,
        },
      ));
    }

    // A held message is only queued once the state that justifies it is on the row.
    if (deferredEnqueue && deferredSendAfter) {
      await enqueueDeferredSend(supabase, {
        tenantId,
        conversationId: conversation.id,
        kind: deferredEnqueue.kind,
        expectedState: deferredEnqueue.expectedState,
        payload: deferredEnqueue.payload,
        sendAfter: deferredSendAfter,
      });
    }

    // The hot-lead alert runs after the 200, in its own waitUntil: the send block below
    // only runs when a bot message is pending, and a PRICELIST_SENT conversation never
    // has one. Never throws — sendHotLeadAlert swallows everything.
    if (hotAlert) {
      const alert = hotAlert;
      EdgeRuntime.waitUntil(sendPush(supabase, tenantId, 'hot', {
        title: `🔥 ליד חם: ${conversation.couple_names || conversation.display_name || phone || ''}`.trim(),
        body: alert.reason || alert.replyText || 'מבקשים להתקדם',
        conversationId: conversation.id,
      }));
      EdgeRuntime.waitUntil(
        sendHotLeadAlert(supabase, {
          tenantId,
          conversation: {
            couple_names: updates.couple_names ?? conversation.couple_names,
            display_name: conversation.display_name,
            event_date: updates.event_date ?? conversation.event_date,
            venue: updates.venue ?? conversation.venue,
            matched_lead_id: conversation.matched_lead_id,
          },
          phone,
          reason: alert.reason,
          replyText: alert.replyText,
        })
      );
    }

    // ---- The send, after the 200 ---------------------------------------------
    //
    // Green API pauses the entire webhook for 60s and retries for up to 24h if a
    // notification is not answered promptly, so the reply delay must never be taken
    // inside the request body. EdgeRuntime.waitUntil keeps the work alive after the
    // response has gone back.
    const deferredText = greeting || followUpQuestion;
    if (phone && (deferredText || pricelistFor)) {
      const text = deferredText;
      const pricelist = pricelistFor;
      // The greeting waits so it doesn't land in the same second the customer pressed
      // send. A follow-up or the price list does not: by then the customer is in an
      // active exchange and is waiting for an answer.
      const delaySeconds = greeting ? replyDelaySeconds : 0;
      EdgeRuntime.waitUntil(
        (async () => {
          try {
            await sleep(delaySeconds);
            // The greeting waited (reply delay). If the conversation moved on meanwhile —
            // the customer kept writing and the bot already asked its questions or sent
            // the price list, or someone answered by hand — the opener is no longer the
            // right message. 2026-10-09: Ofek got the greeting after the price list.
            if (greeting) {
              const { count: since } = await supabase
                .from('whatsapp_messages')
                .select('id', { count: 'exact', head: true })
                .eq('conversation_id', conversation.id)
                .in('direction', ['outbound_bot', 'outbound_human'])
                // A "ראינו שהתקשרתם" reply (2026-10-13) is not the conversation moving on.
                .neq('type_webhook', 'bot:missed_call')
                .gt('created_at', nowIso);
              if ((since ?? 0) > 0) {
                console.log('[whatsapp-webhook] greeting skipped — the conversation moved on during the delay');
                return;
              }
            }
            if (text) {
              await sendBotMessage(supabase, {
                tenantId, conversationId: conversation.id, phone, text,
                kind: greeting ? 'greeting' : 'question',
              });
            }
            if (pricelist) {
              await sendPricelist(supabase, {
                tenantId,
                conversationId: conversation.id,
                phone,
                pricelistUrl: pricelist.url,
                pricelistText: pricelist.text,
                pricelistFileName: pricelist.fileName,
              });
            }
          } catch (sendErr: any) {
            // Nothing above us can catch this — the response is long gone.
            console.error('[whatsapp-webhook] deferred send failed:', sendErr?.message || sendErr);
          }
        })()
      );
    }

    return jsonResponse({ ok: true });
  } catch (e: any) {
    // Return 500 so Green API retries in 60s — a transient DB error should not lose a
    // customer's message. The unique constraint makes that retry safe.
    console.error('[whatsapp-webhook] failed:', e?.message || e);
    return jsonResponse({ error: 'Internal error' }, { status: 500 });
  }
});
