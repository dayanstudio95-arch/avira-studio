// Shared Green API WhatsApp sender.
// Replaces the old Base44 Make.com webhook layer (MAKE_WEBHOOK_URL) per explicit
// user decision: every function that used to POST to Make now calls sendWhatsApp()
// directly instead. Gateway URL / instance ID are per-tenant, stored in app_settings
// (keys: whatsapp_gateway_url, whatsapp_instance_id) -- same settings whatsappManager
// already reads/tests, so the "Test connection" flow and real sends share one source
// of truth.
//
// CHANGED (2026-08-17 security audit, Step 4): the API token itself
// (whatsapp_api_key) moved out of app_settings into the dedicated tenant_secrets
// table (migration 0019_tenant_secrets.sql) -- app_settings' RLS is tenant-only with
// no role check, so any tenant member could previously read the raw token directly;
// tenant_secrets is admin-only at the RLS layer, covering select too.
//
// FIXED (2026-08-13): this used to build URLs like `${gatewayUrl}/sendMessage?apiKey=...`
// with `{ phone, message }` as the body -- a made-up contract that doesn't match the
// real green-api.com REST API at all, so every send silently 404'd in production.
// Green-API's actual contract (verified against https://green-api.com/en/docs/api/):
//   POST {{apiUrl}}/waInstance{{idInstance}}/sendMessage/{{apiTokenInstance}}
//   body: { "chatId": "<digits>@c.us", "message": "..." }
// idInstance and apiTokenInstance are two separate values (shown separately on the
// Green-API dashboard) -- apiUrl alone is not enough, hence the new whatsapp_instance_id
// setting.

import { fetchWithRetry } from './retry.ts';

interface WhatsAppSettings {
  apiUrl: string;
  instanceId: string;
  apiToken: string;
}

// `supabase` should already be scoped to the right tenant:
//  - a user-scoped client (RLS handles tenant scoping automatically), or
//  - a service-role client + explicit tenantId (e.g. automationEngine's scheduler runs).
async function loadWhatsAppSettings(supabase: any, tenantId?: string): Promise<WhatsAppSettings | null> {
  let settingsQuery = supabase
    .from('app_settings')
    .select('key, value')
    .in('key', ['whatsapp_gateway_url', 'whatsapp_instance_id']);
  let secretsQuery = supabase
    .from('tenant_secrets')
    .select('key, value')
    .eq('key', 'whatsapp_api_key');

  if (tenantId) {
    settingsQuery = settingsQuery.eq('tenant_id', tenantId);
    secretsQuery = secretsQuery.eq('tenant_id', tenantId);
  }

  const [{ data: settingsData, error: settingsError }, { data: secretsData, error: secretsError }] =
    await Promise.all([settingsQuery, secretsQuery]);
  if (settingsError || !settingsData || secretsError || !secretsData) return null;

  const get = (key: string) => settingsData.find((s: any) => s.key === key)?.value || '';
  let apiUrl = get('whatsapp_gateway_url');
  const instanceId = get('whatsapp_instance_id');
  const apiToken = secretsData.find((s: any) => s.key === 'whatsapp_api_key')?.value || '';
  if (!apiUrl || !instanceId || !apiToken) return null;

  // Normalize: strip trailing slash and any accidental /waInstance... suffix the user
  // might have pasted in (old UI asked for the full instance URL; new UI asks for just
  // the base apiUrl and a separate instance ID field).
  apiUrl = apiUrl.replace(/\/$/, '').replace(/\/waInstance\d+.*$/i, '');
  if (!apiUrl.startsWith('http://') && !apiUrl.startsWith('https://')) {
    apiUrl = 'https://' + apiUrl;
  }

  return { apiUrl, instanceId, apiToken };
}

function buildUrl(settings: WhatsAppSettings, method: string): string {
  return `${settings.apiUrl}/waInstance${settings.instanceId}/${method}/${settings.apiToken}`;
}

/**
 * Whether the studio's WhatsApp is set up, and Green API's word on the connection (2026-12-08, whatsappHealth.ts):
 * GET getWaSettings → stateInstance ("authorized" / "notAuthorized" / "blocked" / "sleepMode" / "starting" /
 * "yellowCard") — the same call the Settings panel's "בדיקת חיבור" makes (whatsapp-manager check_status). state null =
 * could not ask (network, HTTP error, no answer). Never throws.
 */
export async function greenApiState(supabase: any, tenantId?: string): Promise<{ configured: boolean; state: string | null }> {
  let settings: WhatsAppSettings | null = null;
  try {
    settings = await loadWhatsAppSettings(supabase, tenantId);
  } catch {
    return { configured: false, state: null };
  }
  if (!settings) return { configured: false, state: null };
  try {
    const res = await fetchWithRetry(buildUrl(settings, 'getWaSettings'), { method: 'GET' });
    if (!res.ok) return { configured: true, state: null };
    const data = await res.json();
    return { configured: true, state: typeof data?.stateInstance === 'string' ? data.stateInstance : null };
  } catch {
    return { configured: true, state: null };
  }
}

// A READ call to Green API (getAvatar and the like) — safe to retry, unlike a send.
// Returns the parsed JSON, or null on any failure. Never throws.
export async function greenApiRead(supabase: any, method: string, body: unknown, tenantId?: string): Promise<any | null> {
  try {
    const settings = await loadWhatsAppSettings(supabase, tenantId);
    if (!settings) return null;
    const res = await fetchWithRetry(buildUrl(settings, method), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export interface SendWhatsAppResult {
  success: boolean;
  error?: string;
  raw?: unknown;
}

// Leads/staff records store Israeli phone numbers in local format (e.g. "050-1234567"),
// but Green-API chat IDs need the full international number (972501234567@c.us). This
// was previously left to each caller to handle -- UnifiedSidePanel.jsx even had a
// correct formatPhoneForWhatsApp() helper for it, but it was dead code, never actually
// called, so contract/payment/questionnaire sends from the lead panel sent a chatId
// like "0501234567@c.us" (invalid) and Green-API rejected it. Centralized here so every
// caller (test-send, contract, payment, questionnaire, staff schedule, automation
// engine, ...) gets correct normalization for free.
export function toInternationalIsraeliChatId(phone: string): string | null {
  const digits = (phone || '').replace(/\D/g, '');
  if (!digits) return null;
  let intl = digits;
  if (digits.startsWith('0')) {
    intl = '972' + digits.substring(1);
  } else if (!digits.startsWith('972')) {
    // Already has some other country code, or a bare local number missing the
    // leading 0 -- assume Israeli local number either way if it's not already
    // prefixed with 972.
    intl = '972' + digits;
  }
  return `${intl}@c.us`;
}

// A send target that is already a WhatsApp chat id — a private chat (972...@c.us), a
// group (...@g.us) or a privacy id (...@lid) — is used exactly as given. Everything else
// is a phone number and goes through the Israeli normalisation above, as before.
// (2026-10-05: the inbox replied by turning chat ids into phone numbers and prefixing 972,
// so a reply to a number from abroad, to a group or to an @lid chat went to the wrong
// place or failed.)
const CHAT_ID_RE = /^[0-9]{5,20}(-[0-9]+)?@(c\.us|g\.us|lid)$/;
export function resolveChatIdForSend(target: string): string | null {
  const t = String(target || '').trim();
  if (CHAT_ID_RE.test(t)) return t;
  return toInternationalIsraeliChatId(t);
}

// ── Pacing (AUTO-12, audit 2026-10-05) ────────────────────────────────────────────────
// A loop that fires messages back-to-back (monthly summary to the whole crew, reminders,
// a queue approval) looks like a spam burst to WhatsApp and risks the studio's ONE number
// — the bot, contracts and the crew all depend on it. Every send through this module now
// waits until at least SEND_GAP_MIN_MS (+ up to SEND_GAP_JITTER_MS random) has passed
// since the previous send IN THIS FUNCTION INVOCATION. A single message never waits; only
// the 2nd, 3rd… of a loop do. Kept short on purpose: an Edge Function request must answer
// within ~150s: the largest loop here (a message to the whole crew, ~45 people) takes
// ~45 × (1.2–2.0s + the send itself) ≈ 90s.
export const SEND_GAP_MIN_MS = 1200;
export const SEND_GAP_JITTER_MS = 800;
let lastSendAt = 0;

export function msToWaitBeforeSend(now: number, last: number, jitter: number): number {
  if (!last) return 0;
  const gap = SEND_GAP_MIN_MS + Math.max(0, Math.min(jitter, SEND_GAP_JITTER_MS));
  return Math.max(0, last + gap - now);
}

async function paceSend(): Promise<void> {
  const wait = msToWaitBeforeSend(Date.now(), lastSendAt, Math.random() * SEND_GAP_JITTER_MS);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastSendAt = Date.now();
}

export interface SendWhatsAppOptions {
  // Whether WhatsApp builds a preview card (image + title) for a URL in the message.
  // Default TRUE — the owner likes the card and it looks professional. Pass false only
  // where the card itself is the problem; see the note in the send below.
  linkPreview?: boolean;
}

export async function sendWhatsApp(
  supabase: any,
  phone: string,
  message: string,
  tenantId?: string,
  options: SendWhatsAppOptions = {}
): Promise<SendWhatsAppResult> {
  const settings = await loadWhatsAppSettings(supabase, tenantId);
  if (!settings) {
    return { success: false, error: 'WhatsApp gateway URL, instance ID and API token are required (set them in Settings)' };
  }

  const chatId = resolveChatIdForSend(phone);
  if (!chatId) {
    return { success: false, error: 'Invalid phone number' };
  }

  const sendUrl = buildUrl(settings, 'sendMessage');
  await paceSend();

  try {
    // linkPreview — 2026-09-22. Two couples never received the gallery message sent from
    // "סטטוס עבודה": on the studio's phone it sat on a single grey tick for weeks
    // (accepted by WhatsApp's server, never delivered) while every other message to the
    // same couple got two ticks. Proven the same night: the identical text resent
    // without the preview card was delivered within minutes. The card WhatsApp builds
    // for the pixieset URL when a linked device sends it is what fails to deliver.
    //
    // The default stays TRUE: every other send keeps its card (the owner's explicit
    // choice — only this one message was ever the problem). send-to-couple passes true only for
    // the studio's own gallery (2026-12-26, hasGalleryCard), false for Pixieset and any other link.
    const res = await fetchWithRetry(sendUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId, message, linkPreview: options.linkPreview !== false }),
    }, { retryUnsafe: false });

    const text = await res.text();
    let data: any = {};
    try { data = JSON.parse(text); } catch { /* non-JSON */ }

    if (!res.ok) {
      return { success: false, error: `Green-API Error (${res.status}): ${text}` };
    }

    return { success: true, raw: data };
  } catch (e) {
    return { success: false, error: `Network error: ${e.message}` };
  }
}

// Forwards one message that already exists in a chat to another chat, the way WhatsApp's
// "העבר" does — media included, shown to the recipient as "Forwarded" (2026-10-13).
//
// Contract verified against https://green-api.com/en/docs/api/sending/ForwardMessages/
// on 2026-10-13 — NOT written from memory:
//   POST {{apiUrl}}/waInstance{{idInstance}}/forwardMessages/{{apiTokenInstance}}
//   body: { chatId, chatIdFrom, messages: [idMessage, ...] }
// An unknown idMessage still returns 200 and simply never arrives, so the caller only
// forwards ids it has on record. Never retried after a server error (a retry could
// forward twice), and paced like every other send.
export async function forwardWhatsAppMessage(
  supabase: any,
  { chatId, chatIdFrom, idMessage }: { chatId: string; chatIdFrom: string; idMessage: string },
  tenantId?: string
): Promise<SendWhatsAppResult> {
  const settings = await loadWhatsAppSettings(supabase, tenantId);
  if (!settings) {
    return { success: false, error: 'WhatsApp gateway URL, instance ID and API token are required (set them in Settings)' };
  }
  const to = resolveChatIdForSend(chatId);
  const from = resolveChatIdForSend(chatIdFrom);
  if (!to || !from) return { success: false, error: 'Invalid chat id' };

  await paceSend();
  try {
    const res = await fetchWithRetry(buildUrl(settings, 'forwardMessages'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId: to, chatIdFrom: from, messages: [idMessage] }),
    }, { retryUnsafe: false });
    const text = await res.text();
    let data: any = {};
    try { data = JSON.parse(text); } catch { /* non-JSON */ }
    if (!res.ok) return { success: false, error: `Green-API Error (${res.status}): ${text}` };
    return { success: true, raw: data };
  } catch (e) {
    return { success: false, error: `Network error: ${e.message}` };
  }
}

// Green-API caps a file's caption at 1024 characters. Exported because the caller has
// to decide what to do when the studio's price-list text is longer than that -- the
// WhatsApp bot sends the image with a short caption and the full text as a separate
// follow-up message rather than silently truncating a price list.
export const WHATSAPP_CAPTION_MAX = 1024;

// Sends an image/PDF/etc. that is already hosted at a public URL.
//
// Contract verified against https://green-api.com/en/docs/api/sending/SendFileByUrl/
// on 2026-09-08 -- NOT written from memory. This file's own history is the reason for
// that rule: sendMessage was once implemented from a plausible-looking guess and
// silently 404'd in production for weeks (see the FIXED note at the top).
//   POST {{apiUrl}}/waInstance{{idInstance}}/sendFileByUrl/{{apiTokenInstance}}
//   body: { chatId, urlFile, fileName, caption? }
// chatId, urlFile and fileName are all REQUIRED -- an omitted fileName is rejected,
// which is why it has a fallback below rather than being passed through as undefined.
//
// Green-API also caps outgoing files at 100 MB and skips thumbnail generation above
// 3000x3000px; neither is enforced here, since the file lives on someone else's URL
// and its size is not knowable without fetching it.
export async function sendWhatsAppFileByUrl(
  supabase: any,
  phone: string,
  urlFile: string,
  fileName?: string,
  caption?: string,
  tenantId?: string
): Promise<SendWhatsAppResult> {
  const settings = await loadWhatsAppSettings(supabase, tenantId);
  if (!settings) {
    return { success: false, error: 'WhatsApp gateway URL, instance ID and API token are required (set them in Settings)' };
  }

  const chatId = resolveChatIdForSend(phone);
  if (!chatId) {
    return { success: false, error: 'Invalid phone number' };
  }
  if (!urlFile) {
    return { success: false, error: 'File URL is required' };
  }

  // Derive a name from the URL when the caller has none. Query string stripped first
  // (Supabase Storage and most CDNs append one), and a generic fallback if what's left
  // has no usable last segment -- Green-API rejects the request outright without it.
  const resolvedFileName =
    fileName || urlFile.split('?')[0].split('/').filter(Boolean).pop() || 'file';

  const body: Record<string, string> = { chatId, urlFile, fileName: resolvedFileName };
  // Only send `caption` when there is one: Green-API treats an empty string as a
  // present-but-blank caption rather than as absent.
  if (caption) body.caption = caption.slice(0, WHATSAPP_CAPTION_MAX);

  try {
    await paceSend();
    const res = await fetchWithRetry(buildUrl(settings, 'sendFileByUrl'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }, { retryUnsafe: false });

    const text = await res.text();
    let data: any = {};
    try { data = JSON.parse(text); } catch { /* non-JSON */ }

    if (!res.ok) {
      return { success: false, error: `Green-API Error (${res.status}): ${text}` };
    }

    return { success: true, raw: data };
  } catch (e) {
    return { success: false, error: `Network error: ${e.message}` };
  }
}
