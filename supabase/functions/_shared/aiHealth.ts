// "ה-AI לא עונה" (Avira, 2026-12-08, the owner approved). On 30.11.2026 Anthropic retired the model the system used;
// every Claude call failed for 8 days, the bot handed every lead off without a price list, and no one knew (§12קנז).
// The WhatsApp webhook reports each Claude call it makes (reading a lead's details, rating a reply) here:
//   - 3 failures in a row, the first at least 10 minutes before the last → one push + bell notification
//     ("ה-AI לא עונה"), and again at most once a day while it stays down;
//   - the first success after an alert → "ה-AI חזר לעבוד", with the time to look back from.
// 10 minutes so a passing overload (one customer's 3 messages in a minute) doesn't wake anyone up.
// The state between calls: app_settings AI_HEALTH_KEY. The pure decision is decideAiHealth (tested in test:whatsapp);
// recordAiOutcome does the reading and writing and never throws — it runs after the webhook has answered.
import type { ClaudeFailure } from './anthropic.ts';
import { whenText } from './whatsappHealth.ts';

export const AI_HEALTH_KEY = 'ai_health';
export const AI_FAIL_THRESHOLD = 3;
export const AI_FAIL_MIN_MINUTES = 10;
export const AI_REALERT_HOURS = 24;
/** Where the alert sends the owner: the chats, to answer the leads by hand. */
export const AI_HEALTH_URL = '/WhatsAppInbox';

/** A failure of the call itself, or a reply that wasn't the JSON asked for. */
export type AiFailure = ClaudeFailure | 'no_json';

export interface AiHealthState {
  /** Failures in a row since the last success. */
  failures?: number;
  first_failed_at?: string | null;
  last_error?: AiFailure | null;
  /** When "ה-AI לא עונה" last went out; set = the studio was told it is down. */
  alerted_at?: string | null;
}

export interface AiHealthAlert {
  kind: 'down' | 'up';
  title: string;
  body: string;
}

const CAUSE: Record<AiFailure, string> = {
  model_gone: 'המודל שהמערכת עובדת איתו כבר לא קיים אצל Anthropic (כנראה הוצא משימוש)',
  bad_key: 'המפתח של Anthropic לא תקין',
  no_credit: 'נגמר הקרדיט בחשבון Anthropic',
  rate_limit: 'יותר מדי פניות — Anthropic חוסמים זמנית',
  overloaded: 'השרתים של Anthropic עמוסים או לא זמינים',
  bad_request: 'Anthropic דוחים את הבקשה של המערכת',
  no_key: 'לא מוגדר מפתח Anthropic',
  no_json: 'ה-AI עונה בצורה שהמערכת לא מצליחה לקרוא',
  other: 'שגיאה לא מוכרת',
};

export const aiCauseText = (e: AiFailure | null | undefined) => CAUSE[e ?? 'other'] ?? CAUSE.other;

export function decideAiHealth(input: {
  ok: boolean;
  error?: AiFailure | null;
  now: Date;
  prev: AiHealthState;
}): { next: AiHealthState; alert: AiHealthAlert | null } {
  const { ok, now, prev } = input;
  if (ok) {
    if (!prev.alerted_at) return { next: {}, alert: null };
    const since = whenText(prev.first_failed_at, now);
    return {
      next: {},
      alert: {
        kind: 'up',
        title: 'ה-AI חזר לעבוד',
        body: `הבוט שוב קורא פרטים ושולח מחירונים.${since ? ` לידים שכתבו מ-${since} עברו לטיפול ידני — כדאי לעבור עליהם.` : ''}`,
      },
    };
  }
  const failures = (prev.failures ?? 0) + 1;
  const firstFailedAt = prev.first_failed_at || now.toISOString();
  const error = input.error ?? 'other';
  const next: AiHealthState = { failures, first_failed_at: firstFailedAt, last_error: error, alerted_at: prev.alerted_at ?? null };
  const longEnough = now.getTime() - Date.parse(firstFailedAt) >= AI_FAIL_MIN_MINUTES * 60_000;
  const quietSinceAlert = !prev.alerted_at || now.getTime() - Date.parse(prev.alerted_at) >= AI_REALERT_HOURS * 3_600_000;
  if (failures < AI_FAIL_THRESHOLD || !longEnough || !quietSinceAlert) return { next, alert: null };
  next.alerted_at = now.toISOString();
  const since = whenText(firstFailedAt, now);
  return {
    next,
    alert: {
      kind: 'down',
      title: 'ה-AI לא עונה',
      body: `${since ? `מ-${since} ` : ''}כל הפניות ל-AI נכשלות (${failures} ברצף): ${aiCauseText(error)}. ` +
        'הבוט לא קורא פרטים ולא שולח מחירונים — לידים חדשים עוברים לטיפול ידני. גם "הצע תשובה" לא יעבוד.',
    },
  };
}

/** The kind of a caught Claude error: ClaudeApiError carries it; anything else is 'other'. */
export function failureOf(e: unknown): AiFailure {
  const kind = (e as { kind?: unknown })?.kind;
  return typeof kind === 'string' && kind in CAUSE ? (kind as AiFailure) : 'other';
}

/** One Claude call's outcome for one studio. Never throws. Returns the alert sent, if any. */
export async function recordAiOutcome(
  supabase: any,
  tenantId: string,
  outcome: { ok: boolean; error?: AiFailure | null },
  push: (p: { title: string; body: string; conversationId: null; url: string; tag: string; requireInteraction: boolean }) => Promise<unknown>,
  now = new Date(),
): Promise<AiHealthAlert['kind'] | null> {
  try {
    const { data: setting } = await supabase.from('app_settings').select('value').eq('tenant_id', tenantId).eq('key', AI_HEALTH_KEY).maybeSingle();
    let prev: AiHealthState = {};
    try {
      prev = JSON.parse(setting?.value || '{}') || {};
    } catch { /* a broken value reads as healthy */ }
    const { next, alert } = decideAiHealth({ ok: outcome.ok, error: outcome.error, now, prev });
    if (JSON.stringify(next) !== JSON.stringify(prev)) {
      await supabase.from('app_settings').upsert({ tenant_id: tenantId, key: AI_HEALTH_KEY, value: JSON.stringify(next) }, { onConflict: 'tenant_id,key' });
    }
    if (!alert) return null;
    const { error: notifError } = await supabase.from('notifications').insert({
      tenant_id: tenantId, type: alert.kind === 'down' ? 'ai_failed' : 'ai_recovered', title: alert.title, body: alert.body,
    });
    if (notifError) console.error('[aiHealth] notification insert failed:', notifError.message);
    await push({ title: alert.title, body: alert.body, conversationId: null, url: AI_HEALTH_URL, tag: 'ai-health', requireInteraction: alert.kind === 'down' }).catch(() => {});
    return alert.kind;
  } catch (e: any) {
    console.error('[aiHealth] record failed:', e?.message || e);
    return null;
  }
}
