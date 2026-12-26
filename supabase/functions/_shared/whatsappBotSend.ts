// The WhatsApp lead bot's send path. This is the file where the bot stops being a
// notebook and starts talking to strangers, so every guard in it fails closed.
//
// Everything about WHO gets a reply lives in whatsappIntent.ts and is unchanged by
// this file — decideBotReply() already ran, and was measured against a week of the
// studio's real traffic before anything here was written. What lives here is the
// second half of the question: given that the gate opened, is the studio currently
// willing to send at all, and what happens to the record afterwards.
//
// ⚠️ The master switch (`whatsapp_bot_enabled`) defaults to FALSE and is absent from
// app_settings until someone sets it in the Settings screen. A missing value therefore
// means silence, not "unset, so go ahead".

import { sendWhatsApp, sendWhatsAppFileByUrl, WHATSAPP_CAPTION_MAX } from './whatsapp.ts';
import { MAX_BOT_MESSAGES, type TermOverrides } from './whatsappIntent.ts';
import { ALL_FIELDS, type LeadFieldKey } from './whatsappLeadExtract.ts';

// Every knob the bot has, all of them per-tenant rows in app_settings.
export interface BotSettings {
  enabled: boolean;
  greetingText: string;
  replyDelaySeconds: number;
  maxBotMessagesPerHour: number;
  // Stage 3. The URL is optional — with it the price list goes out as an image with a
  // caption, without it as plain text. The text itself is not optional: a conversation
  // that collected every detail and then had nothing to send would be the worst
  // outcome of the whole flow.
  pricelistUrl: string;
  pricelistText: string;
  // 2026-12-17. The price list may be a PDF (the owner designed one). The name the couple
  // sees on the file in WhatsApp ("מחירון אווירה סטודיו") — without ".pdf"; empty = "מחירון".
  // An image keeps going out as pricelist.jpg, as before.
  pricelistFileName: string;
  // 2026-09-15. Optional greeting for people who arrive through a Facebook/Instagram
  // ad (whatsapp_conversations.source = 'facebook_ad'); empty means "use the regular
  // greeting". Lets the opener acknowledge the promotion they tapped.
  greetingTextAd: string;
  // The one-time "still here?" for a conversation that went quiet mid-flow. Has a
  // default because, unlike the greeting, nobody is asked to write it before switching
  // the bot on — and a nudge that fails to send for want of text would be a silent hole.
  flowNudgeText: string;
  // Jerusalem hour (0-23) at which the daily digest goes to the studio's alert number.
  digestHour: number;
  // ---- The control centre's knobs (2026-09-24). Each one was a constant until the
  // owner asked to run the bot "no-code". Every default reproduces the old constant.
  // The studio's word additions / switched-off built-ins for the intent gate.
  terms: TermOverrides;
  // Which of the four details must be known before the price list goes out.
  requiredFields: LeadFieldKey[];
  // The follow-up question, one missing detail / several. {{missing}} / {{missing_list}}.
  questionTextOne: string;
  questionTextMany: string;
  // Greeting + questions, per conversation, before the bot hands off (was MAX_BOT_MESSAGES).
  maxBotMessages: number;
  // Hours of silence mid-flow before the one-time nudge (was 24).
  nudgeAfterHours: number;
  // "שיחה שלא נענתה" (2026-10-13): a WhatsApp call nobody answered from an unknown number
  // or a lead gets this text once. Its own switch, independent of the bot's; off by default.
  missedCallEnabled: boolean;
  missedCallText: string;
}

export const BOT_SETTING_KEYS = [
  'whatsapp_bot_enabled',
  'whatsapp_greeting_text',
  'whatsapp_reply_delay_seconds',
  'whatsapp_max_bot_messages_per_hour',
  'whatsapp_pricelist_url',
  'whatsapp_pricelist_text',
  'whatsapp_pricelist_file_name',
  'whatsapp_greeting_text_ad',
  'whatsapp_flow_nudge_text',
  'whatsapp_digest_hour',
  'whatsapp_terms_service_extra',
  'whatsapp_terms_inquiry_extra',
  'whatsapp_terms_self_event_extra',
  'whatsapp_terms_vendor_extra',
  'whatsapp_terms_disabled',
  'whatsapp_required_fields',
  'whatsapp_question_text_one',
  'whatsapp_question_text_many',
  'whatsapp_max_bot_messages',
  'whatsapp_nudge_after_hours',
  'whatsapp_missed_call_enabled',
  'whatsapp_missed_call_text',
] as const;

// The question texts the webhook used to hard-code. Still the defaults; an empty or
// placeholder-less template falls back to these so a question is never sent without
// the question in it.
export const DEFAULT_QUESTION_TEXT_ONE = 'תודה! רק עוד פרט אחד ונוכל לחזור אליכם עם הצעת מחיר — {{missing}}?';
export const DEFAULT_QUESTION_TEXT_MANY = 'תודה! רק עוד כמה פרטים ונוכל לחזור אליכם עם הצעת מחיר:\n{{missing_list}}';
export const DEFAULT_NUDGE_AFTER_HOURS = 24;

export const DEFAULT_MISSED_CALL_TEXT =
  'היי 🙏 ראינו שהתקשרתם ולא הספקנו לענות. נחזור אליכם בהקדם — ואפשר גם לכתוב לנו כאן 😊';

export const DEFAULT_FLOW_NUDGE_TEXT =
  'היי, עדיין כאן 🙂 אם תשלחו לנו את הפרטים החסרים נחזור אליכם עם הצעת מחיר';

// Deliberately conservative. These apply when a tenant has never opened the settings
// screen, which is also the state in which nobody has agreed to anything.
const DEFAULTS = {
  replyDelaySeconds: 45,
  maxBotMessagesPerHour: 10,
  digestHour: 8,
  maxBotMessages: MAX_BOT_MESSAGES,
  nudgeAfterHours: DEFAULT_NUDGE_AFTER_HOURS,
};

// app_settings holds JSON arrays as text. Lenient on purpose — a broken value must
// degrade to "no additions", never to a crash that silences the webhook.
export function parseJsonStringArray(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  let parsed: unknown = value;
  if (typeof value === 'string') {
    const t = value.trim();
    if (!t) return [];
    try {
      parsed = JSON.parse(t);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of parsed) {
    const s = String(item ?? '').trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

// Unknown names are ignored; an empty result means the default (all four). The safe
// misreading of "which details are required" is "all of them", never "none".
export function parseRequiredFields(value: unknown): LeadFieldKey[] {
  const wanted = parseJsonStringArray(value).filter((k): k is LeadFieldKey => (ALL_FIELDS as readonly string[]).includes(k));
  return wanted.length > 0 ? ALL_FIELDS.filter((k) => wanted.includes(k)) : [...ALL_FIELDS];
}

// The follow-up question from the studio's template. A template without its
// placeholder would send "תודה!" with no question, so it falls back to the default.
export function renderQuestion(missingLabels: string[], settings: Pick<BotSettings, 'questionTextOne' | 'questionTextMany'>): string {
  if (missingLabels.length === 1) {
    const tpl = settings.questionTextOne.includes('{{missing}}') ? settings.questionTextOne : DEFAULT_QUESTION_TEXT_ONE;
    return tpl.replace(/\{\{missing\}\}/g, missingLabels[0]);
  }
  const tpl = settings.questionTextMany.includes('{{missing_list}}') ? settings.questionTextMany : DEFAULT_QUESTION_TEXT_MANY;
  return tpl.replace(/\{\{missing_list\}\}/g, missingLabels.map((f) => `• ${f}`).join('\n'));
}

// app_settings stores everything as text, so "false", "0" and "" all have to mean off.
// Anything not explicitly affirmative is off — an unrecognised value is a
// misconfiguration, and the safe reading of a misconfigured send switch is "don't".
function parseBool(value: unknown): boolean {
  const v = String(value ?? '').trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'yes';
}

function parseIntInRange(value: unknown, fallback: number, min: number, max: number): number {
  const n = parseInt(String(value ?? '').trim(), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// Returns null when the settings can't be read at all. Callers must treat null as
// "do not send" rather than as "use defaults": the defaults are for missing individual
// knobs, not for a failed lookup.
export async function loadBotSettings(supabase: any, tenantId: string): Promise<BotSettings | null> {
  const { data, error } = await supabase
    .from('app_settings')
    .select('key, value')
    .eq('tenant_id', tenantId)
    .in('key', BOT_SETTING_KEYS as unknown as string[]);

  if (error) {
    console.error('[whatsappBotSend] settings lookup failed, staying silent:', error.message);
    return null;
  }

  const get = (key: string) => data?.find((r: any) => r.key === key)?.value;

  return {
    enabled: parseBool(get('whatsapp_bot_enabled')),
    greetingText: String(get('whatsapp_greeting_text') ?? '').trim(),
    // Upper bounds are not paranoia: replyDelaySeconds runs inside EdgeRuntime.waitUntil,
    // which the platform will kill at ~400s wall clock, so a typo'd "600" would silently
    // mean "never sent" rather than "sent late".
    replyDelaySeconds: parseIntInRange(get('whatsapp_reply_delay_seconds'), DEFAULTS.replyDelaySeconds, 0, 300),
    maxBotMessagesPerHour: parseIntInRange(
      get('whatsapp_max_bot_messages_per_hour'), DEFAULTS.maxBotMessagesPerHour, 1, 60
    ),
    pricelistUrl: String(get('whatsapp_pricelist_url') ?? '').trim(),
    pricelistText: String(get('whatsapp_pricelist_text') ?? '').trim(),
    pricelistFileName: String(get('whatsapp_pricelist_file_name') ?? '').trim(),
    greetingTextAd: String(get('whatsapp_greeting_text_ad') ?? '').trim(),
    flowNudgeText: String(get('whatsapp_flow_nudge_text') ?? '').trim() || DEFAULT_FLOW_NUDGE_TEXT,
    digestHour: parseIntInRange(get('whatsapp_digest_hour'), DEFAULTS.digestHour, 0, 23),
    terms: {
      serviceExtra: parseJsonStringArray(get('whatsapp_terms_service_extra')),
      inquiryExtra: parseJsonStringArray(get('whatsapp_terms_inquiry_extra')),
      selfEventExtra: parseJsonStringArray(get('whatsapp_terms_self_event_extra')),
      vendorExtra: parseJsonStringArray(get('whatsapp_terms_vendor_extra')),
      disabled: parseJsonStringArray(get('whatsapp_terms_disabled')),
    },
    requiredFields: parseRequiredFields(get('whatsapp_required_fields')),
    questionTextOne: String(get('whatsapp_question_text_one') ?? '').trim() || DEFAULT_QUESTION_TEXT_ONE,
    questionTextMany: String(get('whatsapp_question_text_many') ?? '').trim() || DEFAULT_QUESTION_TEXT_MANY,
    // 2..6: at least the greeting + one question; past six the bot is nagging.
    maxBotMessages: parseIntInRange(get('whatsapp_max_bot_messages'), DEFAULTS.maxBotMessages, 2, 6),
    // 1 hour .. a week.
    nudgeAfterHours: parseIntInRange(get('whatsapp_nudge_after_hours'), DEFAULTS.nudgeAfterHours, 1, 168),
    // Off until the studio switches it on in the control centre — a message to people who
    // called is a send, and every send starts with the owner's yes.
    missedCallEnabled: parseBool(get('whatsapp_missed_call_enabled')),
    missedCallText: String(get('whatsapp_missed_call_text') ?? '').trim() || DEFAULT_MISSED_CALL_TEXT,
  };
}

// The studio-wide hourly ceiling: a blast radius limit, not a politeness setting. If the
// gate ever misfires on a burst of traffic, this is what caps the damage at N strangers
// instead of everyone who wrote in that hour.
//
// Counts rows actually written to whatsapp_messages rather than using
// _shared/rateLimit.ts, for two reasons: that helper counts attempts and fails OPEN by
// design (correct for a couple signing their own contract, wrong for a bot messaging
// strangers), and whatsapp_messages is the honest record of what was really sent.
export async function isUnderHourlyQuota(
  supabase: any,
  tenantId: string,
  maxPerHour: number
): Promise<boolean> {
  const sinceIso = new Date(Date.now() - 3600 * 1000).toISOString();
  const { count, error } = await supabase
    .from('whatsapp_messages')
    .select('id', { count: 'exact', head: true })
    .eq('tenant_id', tenantId)
    .eq('direction', 'outbound_bot')
    .gte('created_at', sinceIso);

  if (error) {
    // Fail CLOSED, unlike the generic rate limiter. If we cannot tell how much the bot
    // has already said this hour, the claim we are least entitled to make is "a bit more
    // is fine".
    console.error('[whatsappBotSend] quota lookup failed, assuming exhausted:', error.message);
    return false;
  }
  return (count ?? 0) < maxPerHour;
}

export interface BotSendOutcome {
  sent: boolean;
  error?: string;
}

// Surfaces a failed send where a human will actually look. A bot that fails quietly is
// worse than one that never ran: the conversation sits mid-flow having said nothing,
// and the customer is waiting for a reply that is never coming.
//
// Schema per 0026_notifications_trigger.sql: the text column is `body` (not `message`),
// and `type` is a free-text not-null tag — no check constraint, so the convention is a
// snake_case event name like respond-staff-availability-public's
// 'staff_availability_response'.
export async function notifyFailure(
  supabase: any, tenantId: string, phone: string, what: string,
  type = 'whatsapp_bot_send_failed'
) {
  try {
    await supabase.from('notifications').insert({
      tenant_id: tenantId,
      type,
      title: 'שליחת הודעת בוט נכשלה',
      body: phone && phone !== '—'
        ? `${what} (${phone}). כדאי לענות ידנית מתוך מסך השיחות.`
        : `${what}. כדאי לבדוק את חיבור הוואטסאפ בהגדרות ← אינטגרציות.`,
    });
  } catch (e: any) {
    console.error('[whatsappBotSend] notification insert failed:', e?.message || e);
  }
}

// Records a message the bot sent, so it appears in the inbox next to everything a human
// said, tagged `outbound_bot` and never mistakable for Daniel's own words.
//
// Green API's returned idMessage matters more than it looks: the outgoing*MessageReceived
// webhook echoes this same message back to us moments later, and storing the real id
// means that echo lands on the existing (tenant_id, id_message) unique constraint and is
// deduped. Without it the bot's own message would be re-inserted as `outbound_human` and
// would look like Daniel had replied — which would also permanently mute the bot in that
// conversation, since an outbound human message sets bot_enabled = false.
// What a bot message IS, recorded as `bot:<kind>` in whatsapp_messages.type_webhook
// (2026-09-15; earlier rows carry the constant 'botSend' and are left as they are).
// Two readers depend on the tag: the daily digest counts greetings and price lists by
// it, and the flow budget excludes 'bot:nudge' (see BOT_BUDGET_EXCLUDED_KINDS).
export type BotSendKind = 'greeting' | 'question' | 'pricelist' | 'nudge' | 'missed_call';

async function recordBotMessage(
  supabase: any,
  { tenantId, conversationId, idMessage, text, typeMessage, mediaUrl, kind }: {
    tenantId: string; conversationId: string; idMessage?: string;
    text: string; typeMessage: string; mediaUrl?: string; kind: BotSendKind;
  }
) {
  const { error } = await supabase.from('whatsapp_messages').insert({
    tenant_id: tenantId,
    conversation_id: conversationId,
    id_message: idMessage || `bot-${conversationId}-${Date.now()}`,
    direction: 'outbound_bot',
    type_webhook: `bot:${kind}`,
    type_message: typeMessage,
    body_text: text,
    media_url: mediaUrl ?? null,
    // Left null on purpose: bot_would_reply records a decision made ABOUT an inbound
    // message. An outbound row was never a question the gate was asked.
    bot_would_reply: null,
    bot_skip_reason: null,
  });
  if (error) {
    // The customer has the message; only our copy of it failed. Never report this as a
    // failed send — that would trigger a retry and message them twice.
    console.error('[whatsappBotSend] message row insert failed (message WAS sent):', error.message);
  }
}

// Sends one bot message and records it. Returns rather than throws: the caller is
// running inside EdgeRuntime.waitUntil, after the 200 has already gone back to Green
// API, so there is nobody left to throw to.
//
// The recorded row is what makes the message visible in the inbox next to everything a
// human said, tagged `outbound_bot` so it can never be mistaken for Daniel's own words.
export async function sendBotMessage(
  supabase: any,
  {
    tenantId,
    conversationId,
    phone,
    text,
    kind,
  }: { tenantId: string; conversationId: string; phone: string; text: string; kind: BotSendKind }
): Promise<BotSendOutcome> {
  const result = await sendWhatsApp(supabase, phone, text, tenantId);

  if (!result.success) {
    console.error('[whatsappBotSend] send failed:', result.error);
    await notifyFailure(supabase, tenantId, phone, 'לא הצלחנו לשלוח הודעה אוטומטית');
    return { sent: false, error: result.error };
  }

  await recordBotMessage(supabase, {
    tenantId,
    conversationId,
    idMessage: (result.raw as any)?.idMessage,
    text,
    typeMessage: 'textMessage',
    kind,
  });

  return { sent: true };
}

// The price list text goes without WhatsApp's link card (2026-12-26, the owner's request): the card is built from the
// text's first link, Instagram, which answers with its login page ("Login • Instagram"). The links still work.
export const linkCardFor = (kind: BotSendKind) => ({ linkPreview: kind !== 'pricelist' });

// Sends the price list: image-with-caption, plain text, or image plus a follow-up
// message, whichever planPricelistSend decided.
//
// Returns sent:true if the CUSTOMER GOT THE PRICE LIST, which is what the caller uses
// to decide whether to move the conversation to PRICELIST_SENT. When a long list is
// split, the image failing means they got nothing — but the follow-up text failing
// after the image succeeded still counts as sent, because re-running would send the
// image a second time. That residual case is reported to Daniel as a notification
// instead, so a human closes the gap rather than the bot repeating itself.
export async function sendPricelist(
  supabase: any,
  {
    tenantId,
    conversationId,
    phone,
    pricelistUrl,
    pricelistText,
    pricelistFileName: fileNameSetting = '',
  }: {
    tenantId: string; conversationId: string; phone: string;
    pricelistUrl: string; pricelistText: string; pricelistFileName?: string;
  }
): Promise<BotSendOutcome> {
  const plan = planPricelistSend(pricelistUrl, pricelistText);

  if (!plan.imageUrl && !plan.followUpText) {
    return { sent: false, error: 'no price list configured' };
  }

  if (plan.imageUrl) {
    const fileResult = await sendWhatsAppFileByUrl(
      supabase, phone, plan.imageUrl, pricelistFileName(plan.imageUrl, fileNameSetting), plan.caption ?? undefined, tenantId
    );
    if (!fileResult.success) {
      console.error('[whatsappBotSend] price list image failed:', fileResult.error);
      await notifyFailure(supabase, tenantId, phone, 'שליחת המחירון נכשלה');
      return { sent: false, error: fileResult.error };
    }
    await recordBotMessage(supabase, {
      tenantId, conversationId,
      idMessage: (fileResult.raw as any)?.idMessage,
      text: plan.caption || pricelistPlaceholder(plan.imageUrl),
      typeMessage: isPdfUrl(plan.imageUrl) ? 'documentMessage' : 'imageMessage',
      mediaUrl: plan.imageUrl,
      kind: 'pricelist',
    });
  }

  if (plan.followUpText) {
    const textResult = await sendWhatsApp(supabase, phone, plan.followUpText, tenantId, linkCardFor('pricelist'));
    if (!textResult.success) {
      console.error('[whatsappBotSend] price list text failed:', textResult.error);
      await notifyFailure(
        supabase, tenantId, phone,
        plan.imageUrl ? textAfterFileFailed(plan.imageUrl) : 'שליחת המחירון נכשלה'
      );
      // Image already delivered: report success so the state advances and the customer
      // is not sent the image again.
      return plan.imageUrl ? { sent: true } : { sent: false, error: textResult.error };
    }
    await recordBotMessage(supabase, {
      tenantId, conversationId,
      idMessage: (textResult.raw as any)?.idMessage,
      text: plan.followUpText,
      typeMessage: 'textMessage',
      kind: 'pricelist',
    });
  }

  return { sent: true };
}

// Waits before replying so the bot doesn't answer within the same second the customer
// pressed send, which reads as a machine and is exactly the tell Daniel disliked about
// the previous vendor's bot.
//
// ⚠️ Only ever call this from inside EdgeRuntime.waitUntil, never in the request body:
// Green API pauses the whole webhook for 60s and retries for 24h if a notification is
// not answered promptly, so a delay taken before the 200 would stall every other
// message the studio receives.
export function sleep(seconds: number): Promise<void> {
  if (seconds <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, seconds * 1000));
}

// How the price list has to be split to survive Green API's 1024-character caption cap.
//
// The studio's real price list is well over that — it carries package prices plus
// Instagram, YouTube, a reviews link and a sample gallery. Truncating it would cut the
// links off the end, so a long one goes out as the image with a short caption first,
// immediately followed by the full text as its own message.
//
// A PDF (2026-12-17) goes out as a file, and the text always as its own message right
// after it: Green API's docs contradict themselves on whether a document keeps its caption
// ("Caption added to video, images, documents" vs "Description is only added to images and
// video"), and a caption that silently disappears would lose the links. `imageUrl` is the
// file's address, an image or a PDF.
//
// Pure and exported so the decision is testable without sending anything.
export function planPricelistSend(
  pricelistUrl: string,
  pricelistText: string,
  shortCaption = '🧾 המחירון שלנו'
): { imageUrl: string | null; caption: string | null; followUpText: string | null } {
  const url = (pricelistUrl || '').trim();
  const text = (pricelistText || '').trim();

  // No image configured: the text is the whole message. WhatsApp's own limit for a
  // plain text message is far above anything a price list will reach, so no split.
  if (!url) return { imageUrl: null, caption: null, followUpText: text || null };

  if (isPdfUrl(url)) return { imageUrl: url, caption: null, followUpText: text || null };

  // Short enough to ride along with the image as one clean message.
  if (text.length <= WHATSAPP_CAPTION_MAX) {
    return { imageUrl: url, caption: text || null, followUpText: null };
  }

  // Too long: image + placeholder caption, then the real text. Never truncated — the
  // links live at the end, which is exactly what a naive slice() would remove.
  return { imageUrl: url, caption: shortCaption, followUpText: text };
}

// A PDF price list: by the file's address (uploads keep their extension, src/api/uploadFile.js).
export function isPdfUrl(url: string | null | undefined): boolean {
  return /\.pdf$/i.test(String(url || '').split('#')[0].split('?')[0]);
}

// The name the file goes out under. Green API decides image vs document by this name's
// extension ("Outgoing file type and send method is determined by the file extension"), so a
// PDF must end in .pdf — the old fixed 'pricelist.jpg' would have sent it as a broken image.
// The couple sees it on the file in WhatsApp. Characters a file name may not hold are removed.
export function pricelistFileName(url: string, name?: string | null): string {
  if (!isPdfUrl(url)) return 'pricelist.jpg';
  const clean = String(name || '')
    .trim()
    .replace(/\.pdf$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .trim();
  return `${clean || 'מחירון'}.pdf`;
}

// What the chat shows for the bot's file message when it has no caption.
export function pricelistPlaceholder(url: string): string {
  return isPdfUrl(url) ? '[מחירון — PDF]' : '[מחירון — תמונה]';
}

function textAfterFileFailed(url: string): string {
  return isPdfUrl(url)
    ? 'קובץ המחירון נשלח אבל הטקסט עם הקישורים לא — כדאי לשלוח אותו ידנית'
    : 'תמונת המחירון נשלחה אבל הטקסט עם הקישורים לא — כדאי לשלוח אותו ידנית';
}

// ---------------------------------------------------------------------------------
// Deferred sends (2026-09-15) — what the bot would have said during quiet hours.
//
// The webhook composes the exact messages at decision time and stores them in
// whatsapp_deferred_sends (migration 0061); the hourly tick (whatsappHousekeeping.ts)
// sends them once the window ends. Composition is pure so the shape is testable; the
// executor mirrors sendBotMessage / sendPricelist exactly, including the rule that an
// image already delivered counts as sent even when its follow-up text fails.
// ---------------------------------------------------------------------------------

export type DeferredSendItem =
  | { type: 'text'; text: string }
  | { type: 'file'; url: string; caption: string | null; fileName?: string };

export function composeSends(
  kind: BotSendKind,
  opts: { text?: string; pricelistUrl?: string; pricelistText?: string; pricelistFileName?: string }
): DeferredSendItem[] {
  if (kind === 'pricelist') {
    const plan = planPricelistSend(opts.pricelistUrl || '', opts.pricelistText || '');
    const items: DeferredSendItem[] = [];
    if (plan.imageUrl) {
      items.push({ type: 'file', url: plan.imageUrl, caption: plan.caption, fileName: pricelistFileName(plan.imageUrl, opts.pricelistFileName) });
    }
    if (plan.followUpText) items.push({ type: 'text', text: plan.followUpText });
    return items;
  }
  const text = (opts.text || '').trim();
  return text ? [{ type: 'text', text }] : [];
}

export async function executeSends(
  supabase: any,
  { tenantId, conversationId, phone, sends, kind, manual = false }: {
    tenantId: string; conversationId: string; phone: string;
    sends: DeferredSendItem[]; kind: BotSendKind;
    // Sent from the chat's "🤖" buttons (2026-10-09) — only changes the failure wording.
    manual?: boolean;
  }
): Promise<BotSendOutcome> {
  const tag = manual ? '' : ' (דחויה)';
  let delivered = false;
  for (const item of sends) {
    if (item.type === 'file') {
      // Items queued before 2026-12-17 have no fileName: named by their address.
      const r = await sendWhatsAppFileByUrl(supabase, phone, item.url, item.fileName || pricelistFileName(item.url), item.caption ?? undefined, tenantId);
      if (!r.success) {
        await notifyFailure(supabase, tenantId, phone, `שליחת המחירון${tag} נכשלה`);
        return { sent: delivered, error: r.error };
      }
      await recordBotMessage(supabase, {
        tenantId, conversationId, idMessage: (r.raw as any)?.idMessage,
        text: item.caption || pricelistPlaceholder(item.url), typeMessage: isPdfUrl(item.url) ? 'documentMessage' : 'imageMessage', mediaUrl: item.url, kind,
      });
      delivered = true;
    } else {
      const r = await sendWhatsApp(supabase, phone, item.text, tenantId, linkCardFor(kind));
      if (!r.success) {
        await notifyFailure(
          supabase, tenantId, phone,
          delivered
            ? textAfterFileFailed(sends.find((x) => x.type === 'file')?.url || '')
            : `לא הצלחנו לשלוח הודעה אוטומטית${tag}`
        );
        return { sent: delivered, error: r.error };
      }
      await recordBotMessage(supabase, {
        tenantId, conversationId, idMessage: (r.raw as any)?.idMessage,
        text: item.text, typeMessage: 'textMessage', kind,
      });
      delivered = true;
    }
  }
  return { sent: delivered };
}

// One pending row per conversation. A newer decision supersedes an older one — the
// customer who tapped an ad at 23:00 and sent their details at 23:40 should get the
// price list at 08:00, not the greeting that asks for the details they already sent.
export async function enqueueDeferredSend(
  supabase: any,
  { tenantId, conversationId, kind, expectedState, payload, sendAfter }: {
    tenantId: string; conversationId: string; kind: 'greeting' | 'flow';
    expectedState: string; payload: DeferredSendItem[]; sendAfter: Date;
  }
): Promise<{ ok: boolean; error?: string }> {
  if (payload.length === 0) return { ok: false, error: 'nothing to send' };
  const { error: cancelErr } = await supabase
    .from('whatsapp_deferred_sends')
    .update({ cancelled_reason: 'superseded' })
    .eq('conversation_id', conversationId)
    .is('sent_at', null)
    .is('cancelled_reason', null);
  if (cancelErr) console.error('[whatsappBotSend] deferred supersede failed:', cancelErr.message);

  const { error } = await supabase.from('whatsapp_deferred_sends').insert({
    tenant_id: tenantId,
    conversation_id: conversationId,
    kind,
    expected_state: expectedState,
    payload,
    send_after: sendAfter.toISOString(),
  });
  if (error) {
    console.error('[whatsappBotSend] deferred enqueue failed:', error.message);
    return { ok: false, error: error.message };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------------
// The chat's "🤖" buttons (2026-10-09, the owner's request): send the bot's first message
// (the one that asks for the event details) or the price list (image + text) by hand —
// exactly what the bot would send, recorded as the bot's message so the flow goes on from
// there. Pure: what to send and where the conversation moves. whatsapp-send-bot-message
// does the sending.
export type ManualBotKind = 'greeting' | 'pricelist';
export function planManualBotSend(
  kind: ManualBotKind,
  settings: Pick<BotSettings, 'greetingText' | 'greetingTextAd' | 'pricelistUrl' | 'pricelistText'> & { pricelistFileName?: string },
  conversation: { state?: string | null; source?: string | null },
): { sends: DeferredSendItem[]; nextState: string | null; error: string | null } {
  if (kind === 'greeting') {
    const text = (conversation.source === 'facebook_ad' && settings.greetingTextAd?.trim()) ? settings.greetingTextAd : settings.greetingText;
    const sends = composeSends('greeting', { text });
    if (!sends.length) return { sends, nextState: null, error: 'אין הודעת פתיחה בהגדרות הבוט' };
    // From here the bot collects the details as usual. A conversation already past the
    // greeting keeps its state.
    return { sends, nextState: !conversation.state || conversation.state === 'NEW' ? 'AWAITING_DETAILS' : null, error: null };
  }
  const sends = composeSends('pricelist', {
    pricelistUrl: settings.pricelistUrl, pricelistText: settings.pricelistText, pricelistFileName: settings.pricelistFileName,
  });
  if (!sends.length) return { sends, nextState: null, error: 'אין מחירון בהגדרות הבוט' };
  return { sends, nextState: 'PRICELIST_SENT', error: null };
}
