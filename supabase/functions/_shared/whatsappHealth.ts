// "הוואטסאפ לא מחובר למערכת" (Avira, 2026-12-08, the owner approved the mockup). On 29.11.2026 nothing came in from
// WhatsApp from 19:05 to 08:00 the next morning — customers, leads, staff (a staff member's invoice among them) — and no
// one knew. Green API resends a failed webhook for 24 hours, so a gap that never filled means the connection itself was
// down. Every hour (automation-engine) this asks Green API whether the instance is connected and looks at when the last
// message came in:
//   - down: Green API says it is not connected, or — Sunday to Thursday, 10:00–23:00 — no message came in for 3 hours
//     (checked back over Sep–Dec 2026: 3 hours would have fired 3 times, twice on Yom Kippur and once at 23:00 on
//     29.11, the real fall);
//   - one push + bell notification when it falls, one more when messages flow again (with the hours to look at on the
//     phone). The state between ticks: app_settings HEALTH_KEY.
// The pure decision is decideHealth (tested in test:whatsapp); checkWhatsAppHealth does the reading and writing.
import { greenApiState } from './whatsapp.ts';

export const HEALTH_KEY = 'whatsapp_health';
export const SILENT_HOURS = 3;
/** Where the alert sends the owner: Settings → אינטגרציות (the WhatsApp panel: status, QR). */
export const HEALTH_URL = '/Settings?tab=integrations';

export interface HealthState {
  /** When the fall was noticed (ISO); absent = connected. */
  down_since?: string | null;
  /** The last message that came in before it (ISO): from when to look on the phone. */
  last_in?: string | null;
  reason?: 'state' | 'silence' | null;
}

export interface HealthAlert {
  kind: 'down' | 'up';
  title: string;
  body: string;
}

/** Green API's states that mean it is not receiving ("starting" passes in a moment; null = could not ask). */
export const isDownState = (state: string | null | undefined) => !!state && !['authorized', 'starting'].includes(state);

function israelParts(d: Date) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(d);
  return { day: parts.find((p) => p.type === 'weekday')?.value ?? '', hour: Number(parts.find((p) => p.type === 'hour')?.value ?? -1) % 24 };
}

/** A 3-hour silence counts Sunday to Thursday when it lies inside 10:00–23:00: checked from 13:00 to 23:59. */
export function silenceWatched(now: Date): boolean {
  const { day, hour } = israelParts(now);
  return !['Fri', 'Sat'].includes(day) && hour >= 10 + SILENT_HOURS && hour <= 23;
}

const israelDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(d);

/** "19:05" today, "29.11 19:05" another day. */
export function whenText(iso: string | null | undefined, now: Date): string {
  const d = new Date(String(iso ?? ''));
  if (Number.isNaN(d.getTime())) return '';
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  if (israelDay(d) === israelDay(now)) return time;
  const [, m, day] = israelDay(d).split('-');
  return `${Number(day)}.${Number(m)} ${time}`;
}

/**
 * What this hour's check means. `lastIn` = the latest message that came in; `firstInAfter` = the first one after the
 * fall's last_in (only asked while down). Back up = a message came in after the fall and Green API doesn't say it is
 * down — not merely the end of the watched hours.
 */
export function decideHealth(input: {
  state: string | null;
  lastIn: string | null;
  firstInAfter?: string | null;
  now: Date;
  prev: HealthState;
}): { next: HealthState; alert: HealthAlert | null } {
  const { state, lastIn, now, prev } = input;
  const stateDown = isDownState(state);
  if (prev.down_since) {
    const flowing = !!input.firstInAfter && (!prev.last_in || input.firstInAfter > prev.last_in);
    if (stateDown || !flowing) return { next: prev, alert: null };
    const from = whenText(prev.last_in, now);
    const to = whenText(input.firstInAfter, now);
    return {
      next: {},
      alert: {
        kind: 'up',
        title: 'הוואטסאפ חזר לעבוד',
        body: from
          ? `בין ${from} ל-${to} הודעות לא נכנסו למערכת. כדאי לעבור בטלפון על מה שנכתב בזמן הזה.`
          : `ההודעות נכנסות שוב מ-${to}. כדאי לעבור בטלפון על מה שנכתב לפני כן.`,
      },
    };
  }
  const silent = !!lastIn && now.getTime() - Date.parse(lastIn) >= SILENT_HOURS * 3_600_000 && silenceWatched(now);
  if (!stateDown && !silent) return { next: {}, alert: null };
  const since = whenText(lastIn, now);
  return {
    next: { down_since: now.toISOString(), last_in: lastIn, reason: stateDown ? 'state' : 'silence' },
    alert: {
      kind: 'down',
      title: 'הוואטסאפ לא מחובר למערכת',
      body: `${since ? `מ-${since} לא נכנסות הודעות` : 'לא נכנסות הודעות'}${stateDown ? ' (Green API: החיבור לא פעיל)' : ''}. ` +
        'מה שלקוחות וצוות כותבים לא מגיע למערכת. כדאי לבדוק בהגדרות ← אינטגרציות ← וואטסאפ.',
    },
  };
}

/** The hourly check for one studio. Only where WhatsApp is set up. Returns the alert sent, if any. */
export async function checkWhatsAppHealth(
  supabase: any,
  tenantId: string,
  push: (p: { title: string; body: string; conversationId: null; url: string; tag: string; requireInteraction: boolean }) => Promise<unknown>,
  now = new Date(),
): Promise<HealthAlert['kind'] | null> {
  const conn = await greenApiState(supabase, tenantId);
  if (!conn.configured) return null;
  const { data: setting } = await supabase.from('app_settings').select('value').eq('tenant_id', tenantId).eq('key', HEALTH_KEY).maybeSingle();
  let prev: HealthState = {};
  try {
    prev = JSON.parse(setting?.value || '{}') || {};
  } catch { /* a broken value reads as connected */ }
  const inbound = () => supabase.from('whatsapp_messages').select('created_at').eq('tenant_id', tenantId).eq('direction', 'inbound');
  const { data: last } = await inbound().order('created_at', { ascending: false }).limit(1);
  let firstInAfter: string | null = null;
  if (prev.down_since) {
    let q = inbound();
    if (prev.last_in) q = q.gt('created_at', prev.last_in);
    const { data: first } = await q.order('created_at', { ascending: true }).limit(1);
    firstInAfter = first?.[0]?.created_at ?? null;
  }
  const { next, alert } = decideHealth({ state: conn.state, lastIn: last?.[0]?.created_at ?? null, firstInAfter, now, prev });
  if (JSON.stringify(next) !== JSON.stringify(prev)) {
    await supabase.from('app_settings').upsert({ tenant_id: tenantId, key: HEALTH_KEY, value: JSON.stringify(next) }, { onConflict: 'tenant_id,key' });
  }
  if (!alert) return null;
  const type = alert.kind === 'down' ? 'whatsapp_disconnected' : 'whatsapp_reconnected';
  try {
    await supabase.from('notifications').insert({ tenant_id: tenantId, type, title: alert.title, body: alert.body });
  } catch (e: any) {
    console.error('[whatsappHealth] notification insert failed:', e?.message || e);
  }
  await push({ title: alert.title, body: alert.body, conversationId: null, url: HEALTH_URL, tag: 'whatsapp-health', requireInteraction: alert.kind === 'down' }).catch(() => {});
  return alert.kind;
}
