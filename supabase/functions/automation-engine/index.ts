// Ports base44/functions/automationEngine/entry.ts (1144 lines) — the largest and most
// business-critical function in the app. Ports the six automation-type handlers,
// the Asia/Jerusalem-aware next_run_at scheduling math, and the three top-level
// dispatch modes (sync_schedule / single automation_id / scheduler), faithfully.
//
// Two substantive deviations from the original, both intentional:
//
// 1. WhatsApp sending: every `sendWhatsApp()` call now goes through Green API
//    (supabase/functions/_shared/whatsapp.ts) instead of MAKE_WEBHOOK_URL — per the
//    explicit user decision to eliminate Make.com entirely.
//
// 2. Multi-tenancy: Base44 was single-tenant, so its scheduler mode (no automation_id
//    in the request) just queried "all automations". This app is multi-tenant, so:
//      - Authenticated calls (dashboard "run now" / dry-run / sync_schedule buttons,
//        which always carry the user's Authorization header) resolve the caller's own
//        tenant_id and operate on that tenant only.
//      - Unauthenticated calls (triggered by the `automation-engine-hourly` pg_cron
//        job, `0 * * * *` — CONFIRMED active against the live DB on 2026-09-09; this
//        comment previously said "not yet configured", which was true when written and
//        misled a later review into believing nothing ran on a schedule at all. The
//        cron.schedule calls are a manual dashboard step per DEPLOYMENT.md §3 and are
//        not in the repo, so `select jobname, schedule, active from cron.job` is the
//        only way to check — do not infer it from source) must present a shared secret via the
//        `x-cron-secret` header (env: AUTOMATION_ENGINE_CRON_SECRET) and then loop
//        over every tenant, running only that tenant's due automations with a
//        service-role client explicitly filtered by tenant_id (RLS is bypassed on
//        purpose here since there's no single logged-in user to scope to).
//
// Also fixed one latent bug found while porting: runQuestionnaireReminder's original
// "already filled" guard checked `lead.questionnaireCompleted || lead.questionnaireFilled`
// and a `lead.questionnaire_reminder_sent_at` throttle — neither field exists anywhere
// in base44/entities/Lead.jsonc, so both checks were permanently no-ops (dead code).
// This port uses the real completion signal (`production_form_filled_at`, the same
// field runQuestionnaireSend already treats as the source of truth) and a real
// `questionnaire_reminder_sent_at` column (added in migration 0004) that
// approve-pending-automation now actually sets after a successful send.
import { handleOptions, jsonResponse } from '../_shared/cors.ts';
import { createServiceRoleClient, getRequestUser } from '../_shared/supabaseClients.ts';
import { sendWhatsApp as sendWhatsAppGreenApi } from '../_shared/whatsapp.ts';
import { EVENT_TEAM_ROLE_LABELS as ROLE_LABELS } from '../_shared/staffRoles.ts';
import { loadQuietHoursSettings, isInQuietHoursNow, wasAlreadySentToday, sentTodayAt, isStaffSelectedForAutomation, isPlaceholderTemplate, type QuietHoursSettings } from '../_shared/automationGuards.ts';
import { runWhatsAppHousekeeping } from '../_shared/whatsappHousekeeping.ts';
import { loadOptOutList, isOptedOut, OPTED_OUT_REASON, type OptOutList } from '../_shared/whatsappOptOut.ts';
import { alertStuckMessages, purgeOldMedia } from '../_shared/whatsappStatus.ts';
import { checkWhatsAppHealth } from '../_shared/whatsappHealth.ts';
import { DAILY_BRIEF_DEFAULT_TEMPLATE, findBriefLead, dailyBriefVars, withPublishLines } from '../_shared/eventBrief.ts';
import { sendPush } from '../_shared/webPush.ts';
import { israelToday, renderStaffSchedule, staffSchedule } from '../_shared/staffSchedule.ts';
import { isAlbumReminderCandidate, pickAlbumReminderTemplate } from '../_shared/albumReminder.ts';
import { runStaffInvoices } from '../_shared/staffInvoicesScan.ts';
import { runExpenses } from '../_shared/expenseIntake.ts';
import { refreshAvatars } from '../_shared/whatsappAvatars.ts';

function getTargetMonth(mode: string) {
  const now = new Date();
  const d = mode === 'current_month' ? now : new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function formatMonthHebrew(yyyyMM: string) {
  const [y, m] = yyyyMM.split('-');
  const months = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
  return `${months[parseInt(m) - 1]} ${y}`;
}

function renderTemplate(template: string, vars: Record<string, unknown>) {
  let result = template;
  for (const [key, value] of Object.entries(vars)) {
    const token = '{' + key + '}';
    result = result.split(token).join(String(value ?? ''));
  }
  return result;
}

// Added (2026-08-18) so outgoing automation messages show each tenant's own studio
// name instead of a hardcoded "Avira Studio" — critical for multi-tenant use, since
// a different studio's clients must never see this studio's brand. Same fallback
// chain as get-lead-public/index.ts and whatsapp-manager/index.ts: an explicitly-set
// client-facing name first, then the tenant's registered `name` (always set at
// tenant creation, so this is never another studio's brand), and "Avira Studio" only
// as a last-resort default if the tenant lookup itself fails. Best-effort — a lookup
// failure must never block an automation run.
async function getStudioName(supabase: any, tenantId: string) {
  try {
    const { data: tenantRow } = await supabase
      .from('tenants')
      .select('name, display_name_to_clients')
      .eq('id', tenantId)
      .maybeSingle();
    return tenantRow?.display_name_to_clients || tenantRow?.name || 'Avira Studio';
  } catch {
    return 'Avira Studio';
  }
}

function getJerusalemOffsetMinutes(utcDate: Date) {
  const toIntlParts = (tz: string) =>
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
      hour12: false,
    }).formatToParts(utcDate).reduce((acc: Record<string, string>, p) => { acc[p.type] = p.value; return acc; }, {});

  const il = toIntlParts('Asia/Jerusalem');
  const utc = toIntlParts('UTC');

  const ilMs = Date.UTC(+il.year, +il.month - 1, +il.day, +il.hour % 24, +il.minute, +il.second);
  const utcMs = Date.UTC(+utc.year, +utc.month - 1, +utc.day, +utc.hour % 24, +utc.minute, +utc.second);
  return Math.round((ilMs - utcMs) / 60000);
}

function israelDateTimeToUTC(targetDateStr: string, h: number, min: number) {
  const [year, month, day] = targetDateStr.split('-').map(Number);
  const roughUTC = new Date(Date.UTC(year, month - 1, day, h, min, 0));
  const offsetMinutes = getJerusalemOffsetMinutes(roughUTC);
  const correctedUTC = new Date(roughUTC.getTime() - offsetMinutes * 60000);
  const offsetMinutes2 = getJerusalemOffsetMinutes(correctedUTC);
  return new Date(roughUTC.getTime() - offsetMinutes2 * 60000);
}

function getNextIsraelDailyDate(nowUTC: Date, h: number, min: number) {
  const ilParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jerusalem',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(nowUTC);

  const todayRunUTC = israelDateTimeToUTC(ilParts, h, min);
  if (todayRunUTC > nowUTC) return ilParts;

  const [y, m, d] = ilParts.split('-').map(Number);
  const tomorrowUTC = new Date(Date.UTC(y, m - 1, d + 1));
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jerusalem',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(tomorrowUTC);
}

function calculateNextRun(automation: any): string | null {
  const now = new Date();
  const [h, min] = (automation.run_time || '09:00').split(':').map(Number);

  if (automation.frequency === 'daily') {
    const targetDateStr = getNextIsraelDailyDate(now, h, min);
    return israelDateTimeToUTC(targetDateStr, h, min).toISOString();
  }

  if (automation.frequency === 'monthly_1st') {
    const runDay = automation.run_day || 1;
    const ilToday = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jerusalem',
      year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(now);
    const [iy, im] = ilToday.split('-').map(Number);
    const nextMonthDate = new Date(Date.UTC(iy, im, 1));
    const nextMonthStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jerusalem',
      year: 'numeric', month: '2-digit',
    }).format(nextMonthDate);
    const targetDateStr = `${nextMonthStr}-${String(runDay).padStart(2, '0')}`;
    return israelDateTimeToUTC(targetDateStr, h, min).toISOString();
  }

  return null;
}

function formatDateIL(isoDate: string | null | undefined) {
  if (!isoDate) return '';
  const d = new Date(isoDate);
  if (isNaN(d.getTime())) return isoDate;
  return `${d.getDate()}/${d.getMonth() + 1}/${String(d.getFullYear()).slice(2)}`;
}

// Throws on failure so callers can keep the original try/catch-per-recipient control flow.
async function sendWhatsApp(supabase: any, tenantId: string, phone: string, message: string) {
  const result = await sendWhatsAppGreenApi(supabase, phone, message, tenantId);
  if (!result.success) throw new Error(result.error || 'שליחת WhatsApp נכשלה');
}

// Checked immediately before every real send in each of the 5 direct-send handlers
// below. Returns a Hebrew skip reason if the send should NOT go out, or null if it's
// clear to send. Order matters: test mode always wins (nothing real ever goes out
// while it's on), then quiet hours, then same-day dedup -- cheapest/most-certain
// checks first, the one DB round-trip (wasAlreadySentToday) last.
//
// `allowResendToday` (2026-10-01) lifts ONLY the same-day dedup, and only on a manual run
// where the owner ticked, in the preview, people the preview showed as already having
// received a message today. Test mode and quiet hours still apply.
//
// `optOut` (AUTO-07): customer sends pass the studio's opt-out list — someone who wrote
// "הסר" is skipped. Not passed for staff sends, nor when a test phone replaces the recipient.
async function checkSendGuards(supabase: any, automation: any, quietHours: QuietHoursSettings, phone: string, opts: { allowResendToday?: boolean; optOut?: OptOutList | null } = {}): Promise<string | null> {
  if (automation.test_mode) return 'מצב בדיקה — לא נשלחה הודעה אמיתית';
  if (opts.optOut && isOptedOut(opts.optOut, phone)) return OPTED_OUT_REASON;
  if (isInQuietHoursNow(quietHours)) return 'שעות שקטות';
  if (!opts.allowResendToday && await wasAlreadySentToday(supabase, automation.id, phone)) return 'כבר נשלח היום';
  return null;
}

// ─────────────────────────────────────────────────────────────────────────
// Automation type handlers
// ─────────────────────────────────────────────────────────────────────────

async function runMonthlyStaffSummary(supabase: any, tenantId: string, automation: any, runId: string, opts: any = {}) {
  const { testPhone, dryRun, selectedStaffIds, quietHours, allowResendToday } = opts;

  const targetMonth = getTargetMonth(automation.target_month_mode || 'next_month');
  const formattedMonth = formatMonthHebrew(targetMonth);

  const [{ data: allStaff }, { data: allEvents }] = await Promise.all([
    supabase.from('staff_members').select('*').eq('tenant_id', tenantId),
    supabase.from('events').select('*').eq('tenant_id', tenantId),
  ]);

  const monthEvents = (allEvents || []).filter((e: any) => e.date?.startsWith(targetMonth));

  const DEFAULT_TEMPLATE = `היי {staff_name} 👋\nהנה סיכום האירועים שלך לחודש {target_month}:\n\n{monthly_events_summary}\n\nבהצלחה! 🎉`;
  const template = automation.message_template || DEFAULT_TEMPLATE;

  let sent = 0, failed = 0, skipped = 0;
  const logs: any[] = [];
  const sentPhones = new Set<string>();

  for (const member of allStaff || []) {
    if (!isStaffSelectedForAutomation(automation, member.id)) {
      skipped++;
      continue;
    }
    // Runtime checkbox selection from the preview modal — only applied when the
    // caller actually passed a selection (e.g. confirming a manual send). The
    // scheduler and the initial dry-run preview never pass this, so nothing changes for them.
    if (Array.isArray(selectedStaffIds) && selectedStaffIds.length > 0 && !selectedStaffIds.includes(member.id)) {
      skipped++;
      continue;
    }

    const memberEvents = monthEvents.filter((e: any) => Array.isArray(e.team) && e.team.some((t: any) => t.staffMemberName === member.name));
    if (memberEvents.length === 0) {
      skipped++;
      continue;
    }

    const eventsSummary = memberEvents
      .sort((a: any, b: any) => (a.date || '').localeCompare(b.date || ''))
      .map((e: any) => {
        const role = e.team.find((t: any) => t.staffMemberName === member.name)?.role || '';
        const roleLabel = ROLE_LABELS[role] || role;
        const venue = e.venue || 'לא צוין';
        const [yyyy, mm, dd] = (e.date || '').split('-');
        const shortDate = e.date ? `${parseInt(dd)}/${parseInt(mm)}/${String(yyyy).slice(2)}` : '';
        return `📅 ${shortDate} | ${e.couple_names} | ${venue} | ${roleLabel}`;
      })
      .join('\n');

    const finalMessage = renderTemplate(template, {
      staff_name: member.name,
      staffName: member.name,
      target_month: formattedMonth,
      month: formattedMonth,
      monthly_events_summary: eventsSummary,
      eventsList: eventsSummary,
      eventCount: String(memberEvents.length),
      totalDays: String(memberEvents.length),
    });

    const phone = testPhone || member.phone_number;
    const contact = phone || member.email || '';

    const logEntry = {
      automation_run_id: runId,
      automation_id: automation.id,
      automation_name: automation.name,
      recipient_name: member.name,
      recipient_contact: contact,
      channel: automation.channel || 'whatsapp',
      message_content: finalMessage,
    };

    if (phone && sentPhones.has(phone)) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'skipped', error: 'כפילות — אותו טלפון כבר קיבל הודעה בריצה זו' });
      skipped++;
      logs.push({ staffId: member.id, name: member.name, status: 'skipped', reason: 'dup_phone' });
      continue;
    }

    if (dryRun) {
      // staffId must be set here — the frontend keys its checkbox selection Set by this
      // field (see AutomationsDashboard.jsx handleManualRun / selectedRecipients). Without
      // it every preview row collapses onto the same undefined key and checkboxes break.
      // sentTodayAt: so the preview can show who already got a message from this
      // automation today, and leave them unticked (see checkSendGuards).
      const alreadyAt = phone ? await sentTodayAt(supabase, automation.id, phone.trim()) : null;
      logs.push({ staffId: member.id, name: member.name, phone, finalMessage, eventsCount: memberEvents.length, status: 'preview', sentTodayAt: alreadyAt });
      continue;
    }

    const isValidPhone = phone && phone.trim().length > 3 && phone.trim() !== '0';
    if (!isValidPhone) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'skipped', error: `טלפון לא תקין: "${phone}"` });
      skipped++;
      logs.push({ staffId: member.id, name: member.name, status: 'skipped', reason: 'invalid_phone', phone });
      continue;
    }

    const guardSkipReason = await checkSendGuards(supabase, automation, quietHours, phone.trim(), { allowResendToday: !!allowResendToday });
    if (guardSkipReason) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'skipped', error: guardSkipReason });
      skipped++;
      logs.push({ staffId: member.id, name: member.name, status: 'skipped', reason: guardSkipReason });
      continue;
    }

    try {
      if ((automation.channel || 'whatsapp') === 'whatsapp') {
        await sendWhatsApp(supabase, tenantId, phone.trim(), finalMessage);
        sentPhones.add(phone);
      }
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'sent', sent_at: new Date().toISOString() });
      sent++;
      logs.push({ staffId: member.id, name: member.name, phone, status: 'sent' });
    } catch (err) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'failed', error: err.message });
      failed++;
      logs.push({ staffId: member.id, name: member.name, phone, status: 'failed', error: err.message });
    }
  }

  return { sent, failed, skipped, logs };
}

async function runDailyEventBrief(supabase: any, tenantId: string, automation: any, runId: string, opts: any = {}) {
  // allowResendToday (2026-10-12): the owner changed the team after the morning's brief and
  // sends tomorrow's reminder again by hand — the preview shows who already got it today,
  // and ticking them is his choice to send again (same as the monthly summary).
  const { testPhone, dryRun, selectedStaffIds, quietHours, allowResendToday } = opts;

  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowStr = tomorrow.toISOString().split('T')[0];

  const [{ data: allStaff }, { data: allEvents }] = await Promise.all([
    supabase.from('staff_members').select('*').eq('tenant_id', tenantId),
    supabase.from('events').select('*').eq('tenant_id', tenantId).order('date', { ascending: false }),
  ]);

  const tomorrowEvents = (allEvents || []).filter((ev: any) => ev.date && ev.date.startsWith(tomorrowStr));

  const template = automation.message_template || DAILY_BRIEF_DEFAULT_TEMPLATE;

  let sent = 0, failed = 0, skipped = 0;
  const logs: any[] = [];
  const sentPhones = new Set<string>();

  for (const member of allStaff || []) {
    if (member.role === 'editor') { skipped++; continue; }

    if (Array.isArray(selectedStaffIds) && selectedStaffIds.length > 0 && !selectedStaffIds.includes(member.id)) {
      skipped++;
      continue;
    }
    if (!isStaffSelectedForAutomation(automation, member.id)) {
      skipped++;
      continue;
    }

    const phone = testPhone || member.phone_number || '';
    if (!phone || phone.trim().length <= 3) { skipped++; continue; }

    const memberEvents = tomorrowEvents.filter((ev: any) => Array.isArray(ev.team) && ev.team.some((t: any) => t.staffMemberName === member.name));
    if (memberEvents.length === 0) { skipped++; continue; }

    // The message itself: _shared/eventBrief.ts (shared with the panel's "שלח לצוות").
    const lead = await findBriefLead(supabase, tenantId, memberEvents[0]);
    const finalMessage = withPublishLines(renderTemplate(template, dailyBriefVars({ member, memberEvents, lead, allStaff: allStaff || [], dateStr: tomorrowStr })), memberEvents);

    const logEntry = {
      automation_run_id: runId,
      automation_id: automation.id,
      automation_name: automation.name,
      recipient_name: member.name,
      recipient_contact: phone,
      channel: automation.channel || 'whatsapp',
      message_content: finalMessage,
    };

    if (sentPhones.has(phone)) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'skipped', error: 'כפילות טלפון' });
      skipped++;
      logs.push({ name: member.name, status: 'skipped', reason: 'dup_phone' });
      continue;
    }

    if (dryRun) {
      const alreadyAt = phone ? await sentTodayAt(supabase, automation.id, phone.trim()) : null;
      logs.push({ staffId: member.id, name: member.name, phone, finalMessage, eventsCount: memberEvents.length, status: 'preview', sentTodayAt: alreadyAt });
      continue;
    }

    const guardSkipReason = await checkSendGuards(supabase, automation, quietHours, phone.trim(), { allowResendToday: !!allowResendToday });
    if (guardSkipReason) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'skipped', error: guardSkipReason });
      skipped++;
      logs.push({ staffId: member.id, name: member.name, status: 'skipped', reason: guardSkipReason });
      continue;
    }

    try {
      await sendWhatsApp(supabase, tenantId, phone.trim(), finalMessage);
      sentPhones.add(phone);
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'sent', sent_at: new Date().toISOString() });
      sent++;
      logs.push({ staffId: member.id, name: member.name, phone, status: 'sent' });
    } catch (err) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'failed', error: err.message });
      failed++;
      logs.push({ staffId: member.id, name: member.name, phone, status: 'failed', error: err.message });
    }
  }

  return { sent, failed, skipped, logs };
}

async function runQuestionnaireReminder(supabase: any, tenantId: string, automation: any, runId: string, opts: any = {}) {
  const { testPhone, dryRun, selectedStaffIds } = opts;
  const optOut = testPhone ? null : await loadOptOutList(supabase, tenantId);

  const now = new Date();
  const targetStart = new Date(now);
  targetStart.setDate(targetStart.getDate() + 1);
  const targetEnd = new Date(now);
  targetEnd.setDate(targetEnd.getDate() + 35);
  const targetStartStr = targetStart.toISOString().split('T')[0];
  const targetEndStr = targetEnd.toISOString().split('T')[0];

  const { data: allLeads } = await supabase.from('leads').select('*').eq('tenant_id', tenantId);

  const eligible = (allLeads || []).filter((lead: any) => {
    const eventDate = lead.event_date || '';
    if (!eventDate || eventDate < targetStartStr || eventDate > targetEndStr) return false;
    if (!lead.phone_number) return false;
    // Real completion signal (see file header note on the original's dead fields).
    if (lead.production_form_filled_at) return false;
    if (lead.questionnaire_reminder_sent_at) {
      const sentAt = new Date(lead.questionnaire_reminder_sent_at);
      const diffDays = (now.getTime() - sentAt.getTime()) / (1000 * 60 * 60 * 24);
      if (diffDays < 3) return false;
    }
    return true;
  });

  const DEFAULT_TEMPLATE = `שלום {coupleNames} 😊\nאנחנו מתרגשים לאירוע שלכם ב-{eventDate}!\nכדי שנוכל להיכנס בצורה הטובה ביקשנו למלא את השאלון המצורף:\n{questionnaireLink}\nתודה! 🙏\n{studioName}`;
  const template = automation.message_template || DEFAULT_TEMPLATE;
  const studioName = await getStudioName(supabase, tenantId);

  const pendingMessages = [];
  for (const lead of eligible) {
    if (isOptedOut(optOut, lead.phone_number)) continue; // AUTO-07: asked to be removed
    const phone = testPhone || lead.phone_number;
    // Was a hardcoded dead domain (avira-studio.com), causing every questionnaire
    // link sent to couples to 404 — fixed 2026-08-18 to use APP_BASE_URL.
    const questionnaireLink = `${Deno.env.get('APP_BASE_URL') ?? ''}/questionnaire/${lead.id}`;

    const finalMessage = renderTemplate(template, {
      coupleNames: lead.couple_names || '',
      eventDate: lead.event_date || '',
      venue: lead.venue_name || '',
      questionnaireLink,
      studioName,
    });

    pendingMessages.push({
      leadId: lead.id,
      coupleNames: lead.couple_names,
      phoneNumber: phone,
      messageText: finalMessage,
      eventDate: lead.event_date,
      venueName: lead.venue_name,
      questionnaireLink,
    });
  }

  if (dryRun) {
    const previews = pendingMessages.map((m) => ({ staffId: m.leadId, name: m.coupleNames, staffPhone: m.phoneNumber, message: m.messageText, eventDate: m.eventDate, eventCount: 1 }));
    return { sent: 0, failed: 0, skipped: 0, pending: 0, logs: pendingMessages, previews };
  }

  // Runtime checkbox selection from the preview modal (keyed by leadId, matching the
  // `staffId: m.leadId` mapping used to build the dry-run previews above). Only applied
  // when the caller actually passed a selection — the scheduler sends none, so it still
  // queues everyone eligible, same as before.
  const toQueue = Array.isArray(selectedStaffIds) && selectedStaffIds.length > 0
    ? pendingMessages.filter((m) => selectedStaffIds.includes(m.leadId))
    : pendingMessages;

  if (toQueue.length > 0) {
    await supabase.from('pending_automations').insert({
      tenant_id: tenantId,
      automation_type: 'questionnaire_reminder',
      automation_name: 'תזכורת שאלון',
      status: 'pending',
      messages: toQueue,
      total_count: toQueue.length,
    });
  }

  return { sent: 0, failed: 0, skipped: 0, pending: toQueue.length, logs: toQueue };
}

async function runPaymentReminder(supabase: any, tenantId: string, automation: any, runId: string, opts: any = {}) {
  const { testPhone, dryRun, selectedStaffIds } = opts;
  const optOut = testPhone ? null : await loadOptOutList(supabase, tenantId);

  // NOTE: the original Base44 `Automation` entity had no `triggerDays` field either
  // (confirmed against base44/entities/Automation.jsonc — only `event_automations`,
  // a separate table for the per-event custom-automation feature, has `trigger_days`).
  // So `automation.trigger_days` was always undefined in the original too; this constant
  // reproduces that behavior explicitly instead of reading a non-existent column.
  const triggerDays = 1;
  const targetDate = new Date();
  targetDate.setDate(targetDate.getDate() - triggerDays);
  const targetDateStr = targetDate.toISOString().split('T')[0];

  const { data: allEvents } = await supabase.from('events').select('*').eq('tenant_id', tenantId);
  const eligible = (allEvents || []).filter((event: any) => {
    if (!event.date || event.date !== targetDateStr) return false;
    if (event.client_payment_status === 'Paid') return false;
    if (!event.phone_number) return false;
    return true;
  });

  const DEFAULT_TEMPLATE = `שלום {coupleNames} 😊\nתודה שבחרתם בנו לצלם את האירוע המיוחד שלכם!\nלפי הרשומות שלנו, נותר לכם לשלם: {remainingBalance}₪\nנשמח לסגור את התשלום בהקדם 🙏\n{studioName}`;
  const template = automation.message_template || DEFAULT_TEMPLATE;
  const studioName = await getStudioName(supabase, tenantId);

  const pendingMessages = [];
  for (const event of eligible) {
    if (isOptedOut(optOut, event.phone_number)) continue; // AUTO-07: asked to be removed
    const phone = (testPhone || event.phone_number).replace(/[^0-9]/g, '');

    // remaining_balance lives on Lead, not Event, in this schema — look it up via the link.
    let remainingBalance: number | string = '';
    const leadRef = event.source_lead_id || event.lead_id;
    if (leadRef) {
      const { data: lead } = await supabase.from('leads').select('remaining_balance').eq('id', leadRef).maybeSingle();
      remainingBalance = lead?.remaining_balance ?? '';
    }

    const finalMessage = renderTemplate(template, {
      coupleNames: event.couple_names || '',
      remainingBalance,
      eventDate: event.date || '',
      venueName: event.venue || '',
      studioName,
    });

    pendingMessages.push({
      eventId: event.id,
      coupleNames: event.couple_names,
      phoneNumber: phone,
      messageText: finalMessage,
      eventDate: event.date,
      venueName: event.venue,
      remainingBalance,
    });
  }

  if (dryRun) {
    const previews = pendingMessages.map((m) => ({ staffId: m.eventId, name: m.coupleNames, staffPhone: m.phoneNumber, message: m.messageText, eventDate: m.eventDate, eventCount: 1 }));
    return { sent: 0, failed: 0, skipped: 0, pending: 0, logs: pendingMessages, previews };
  }

  // Runtime checkbox selection from the preview modal (keyed by eventId, matching the
  // `staffId: m.eventId` mapping used to build the dry-run previews above). Only applied
  // when the caller actually passed a selection — the scheduler sends none, so it still
  // queues everyone eligible, same as before.
  const toQueue = Array.isArray(selectedStaffIds) && selectedStaffIds.length > 0
    ? pendingMessages.filter((m) => selectedStaffIds.includes(m.eventId))
    : pendingMessages;

  if (toQueue.length > 0) {
    await supabase.from('pending_automations').insert({
      tenant_id: tenantId,
      automation_type: 'payment_reminder',
      automation_name: automation.name || 'תזכורת תשלום לאחר אירוע',
      status: 'pending',
      messages: toQueue,
      total_count: toQueue.length,
    });
  }

  return { sent: 0, failed: 0, skipped: 0, pending: toQueue.length, logs: toQueue };
}

async function runAlbumReminder(supabase: any, tenantId: string, automation: any, runId: string, opts: any = {}) {
  const { testPhone, dryRun, selectedEventIds, messageTemplateOverride, quietHours } = opts;
  const optOut = dryRun || testPhone ? null : await loadOptOutList(supabase, tenantId);

  const { data: allEvents } = await supabase.from('events').select('*').eq('tenant_id', tenantId).order('date', { ascending: false });
  // "לא עשו אלבום" (Avira, 2026-12-08, the owner approved): the event passed, its album is not marked "נשלח", and it has
  // no album order at all — a couple in the middle of ordering gets no reminder (_shared/albumReminder.ts).
  const [{ data: orderRows }, { data: galleryRows }] = await Promise.all([
    supabase.from('album_orders').select('event_id').eq('tenant_id', tenantId).not('event_id', 'is', null),
    supabase.from('films_galleries').select('event_id').eq('tenant_id', tenantId).not('event_id', 'is', null).is('deleted_at', null),
  ]);
  const ordered = new Set((orderRows || []).map((r: any) => r.event_id));
  const withGallery = new Set((galleryRows || []).map((r: any) => r.event_id));

  const now = new Date();
  const today = israelToday(now);
  const eligible = (allEvents || []).filter((event: any) => isAlbumReminderCandidate(event, ordered, today));

  // The text the owner sent from the window (AlbumReminderPreviewModal passes it on every send), else the saved one.
  const template = (messageTemplateOverride ?? '').trim() || pickAlbumReminderTemplate(automation.message_template);
  const studioName = await getStudioName(supabase, tenantId);
  // The album guide: the gallery version for a couple with a gallery here, else the Pixieset one (src/lib/albumGuideVariants.js).
  const guideBase = `${Deno.env.get('APP_BASE_URL') ?? ''}/album-guide/${tenantId}`;

  const pendingMessages = [];
  for (const event of eligible) {
    const phone = (testPhone || event.phone_number).replace(/[^0-9]/g, '');
    const daysSinceEvent = Math.floor((now.getTime() - new Date(event.date).getTime()) / (1000 * 60 * 60 * 24));

    const vars = {
      coupleNames: event.couple_names || '',
      eventDate: event.date || '',
      venueName: event.venue || '',
      studioName,
      albumLink: event.album_sketch_link || '',
      albumGuideLink: withGallery.has(event.id) ? `${guideBase}?v=gallery` : guideBase,
    };
    const finalMessage = renderTemplate(template, vars);

    pendingMessages.push({
      eventId: event.id,
      coupleNames: event.couple_names,
      phoneNumber: phone,
      messageText: finalMessage,
      eventDate: event.date,
      venueName: event.venue,
      daysSinceEvent,
      albumStatus: event.album_status,
      album_reminder_sent: event.album_reminder_sent || false,
      album_reminder_sent_at: event.album_reminder_sent_at || null,
      vars,
    });
  }

  if (dryRun) {
    const previews = pendingMessages.map((m) => ({
      eventId: m.eventId, staffId: m.eventId, name: m.coupleNames, staffPhone: m.phoneNumber, message: m.messageText,
      eventDate: m.eventDate, venueName: m.venueName, daysSinceEvent: m.daysSinceEvent, albumStatus: m.albumStatus,
      album_reminder_sent: m.album_reminder_sent, album_reminder_sent_at: m.album_reminder_sent_at,
      // The month window (AlbumReminderPreviewModal) renders the text the owner edits with these.
      vars: m.vars,
    }));
    return { sent: 0, failed: 0, skipped: 0, pending: 0, logs: pendingMessages, previews };
  }

  const toSend = selectedEventIds ? pendingMessages.filter((m) => selectedEventIds.includes(m.eventId)) : [];

  let sent = 0, failed = 0, skipped = 0;
  const logs: any[] = [];
  for (const item of toSend) {
    const logEntry = {
      automation_run_id: runId,
      automation_id: automation.id,
      automation_name: automation.name,
      recipient_name: item.coupleNames,
      recipient_contact: item.phoneNumber,
      channel: automation.channel || 'whatsapp',
      message_content: item.messageText,
    };

    if (!item.phoneNumber) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'failed', error: 'אין מספר טלפון' });
      failed++;
      logs.push({ eventId: item.eventId, name: item.coupleNames, status: 'failed', error: 'no_phone' });
      continue;
    }

    const guardSkipReason = await checkSendGuards(supabase, automation, quietHours, item.phoneNumber.trim(), { optOut });
    if (guardSkipReason) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'skipped', error: guardSkipReason });
      skipped++;
      logs.push({ eventId: item.eventId, name: item.coupleNames, status: 'skipped', reason: guardSkipReason });
      continue;
    }

    try {
      await sendWhatsApp(supabase, tenantId, item.phoneNumber.trim(), item.messageText);
      await supabase.from('events').update({ album_reminder_sent: true, album_reminder_sent_at: new Date().toISOString() }).eq('id', item.eventId);
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'sent', sent_at: new Date().toISOString() });
      sent++;
      logs.push({ eventId: item.eventId, name: item.coupleNames, status: 'sent' });
    } catch (err) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'failed', error: err.message });
      failed++;
      logs.push({ eventId: item.eventId, name: item.coupleNames, status: 'failed', error: err.message });
    }
  }

  return { sent, failed, skipped, logs };
}

async function runQuestionnaireSend(supabase: any, tenantId: string, automation: any, runId: string, opts: any = {}) {
  const { testPhone, dryRun, targetYYYYMM: targetYYYYMMOverride, selectedEventIds, quietHours } = opts;
  const optOut = dryRun || testPhone ? null : await loadOptOutList(supabase, tenantId);

  let targetYYYYMM = targetYYYYMMOverride;
  if (!targetYYYYMM) {
    const monthsAhead = automation.months_ahead || 1;
    const now = new Date();
    const targetDate = new Date(now.getFullYear(), now.getMonth() + monthsAhead, 1);
    targetYYYYMM = `${targetDate.getFullYear()}-${String(targetDate.getMonth() + 1).padStart(2, '0')}`;
  }

  const { data: allEvents } = await supabase.from('events').select('*').eq('tenant_id', tenantId).order('date', { ascending: false });
  const targetEvents = (allEvents || []).filter((ev: any) => ev.date && ev.date.startsWith(targetYYYYMM));

  const { data: allLeads } = await supabase.from('leads').select('*').eq('tenant_id', tenantId);
  const leadsById: Record<string, any> = {};
  for (const lead of allLeads || []) leadsById[lead.id] = lead;

  const DEFAULT_TEMPLATE = `היי {coupleNames}, ההתרגשות בשיאה! 🥂\nלקראת האירוע שלכם, אנחנו רוצים לוודא שכל הפרטים מסונכרנים אצלנו במערכת. 📋\nנשמח אם תוכלו למלא את השאלון הקצר בקישור הבא כדי שנוכל לתת לכם את השירות הטוב ביותר ❤️\n{questionnaireUrl}\nתודה! {studioName} 📸`;
  const rawTemplate = automation.message_template || DEFAULT_TEMPLATE;
  const template = rawTemplate
    .replace(/\$couple_names/g, '{coupleNames}')
    .replace(/\$questionnaire_link/g, '{questionnaireUrl}')
    .replace(/\$questionnaire_url/g, '{questionnaireUrl}')
    .replace(/\$event_date/g, '{date}')
    .replace(/\$venue/g, '{venue}');
  const studioName = await getStudioName(supabase, tenantId);

  const groups: { readyToSend: any[]; sentNoReply: any[]; completed: any[] } = { readyToSend: [], sentNoReply: [], completed: [] };
  let sent = 0, skipped = 0;

  for (const event of targetEvents) {
    const phone = testPhone || event.phone_number || '';

    const validLeadId = event.source_lead_id || event.lead_id;
    if (!validLeadId) continue;

    // Was a hardcoded dead domain (avira-studio.com), causing every questionnaire
    // link sent to couples to 404 — fixed 2026-08-18 to use APP_BASE_URL.
    const questionnaireUrl = `${Deno.env.get('APP_BASE_URL') ?? ''}/questionnaire/${validLeadId}`;
    const formattedDate = formatDateIL(event.date);

    const finalMessage = renderTemplate(template, {
      coupleNames: event.couple_names || '',
      venue: event.venue || '',
      date: formattedDate,
      questionnaireUrl,
      studioName,
    });

    // Resolved through `validLeadId` (built above with the canonical precedence)
    // rather than re-deriving the link. The line this replaces preferred
    // `event.lead_id` -- the LEGACY Base44 field, while
    // `sync-lead-to-event/index.ts:38` states "source_lead_id is the ONLY canonical
    // link field". On 128 of 273 events `lead_id` holds an old Base44 ObjectId that
    // matches no `leads` row, so `||` short-circuited on a non-null-but-garbage
    // value, `leadsById[...]` missed, and the couple looked like they had no lead at
    // all -- making `production_form_filled_at` invisible and putting a couple who
    // HAD already filled the questionnaire into `readyToSend`. Reported as "the
    // dashboard says 7 haven't filled it but the send preview says 15": both counts
    // were right, and 7 + 8 mis-sorted = 15.
    //
    // Reusing `validLeadId` rather than merely flipping the order, on purpose: the
    // two lookups in this function can no longer drift apart, and the
    // `if (!validLeadId) continue` guard above already proves it is set.
    const linkedLead = leadsById[validLeadId] || null;

    const isCompleted = !!linkedLead?.production_form_filled_at;
    const isSent = !!event.questionnaire_sent_at;

    const baseItem = {
      eventId: event.id,
      staffId: event.id,
      name: event.couple_names || '',
      staffPhone: phone,
      message: finalMessage,
      eventDate: event.date,
      venue: event.venue || '',
      questionnaireSentAt: event.questionnaire_sent_at || null,
      productionFormFilledAt: linkedLead?.production_form_filled_at || null,
      hasLinkedLead: !!linkedLead,
    };

    if (isCompleted) groups.completed.push({ ...baseItem, group: 'completed' });
    else if (isSent) groups.sentNoReply.push({ ...baseItem, group: 'sentNoReply' });
    else groups.readyToSend.push({ ...baseItem, group: 'readyToSend' });
  }

  if (dryRun) return { status: 'preview', groups };

  const toSend = selectedEventIds
    ? [...groups.readyToSend, ...groups.sentNoReply].filter((e) => selectedEventIds.includes(e.eventId))
    : groups.readyToSend;

  const logs: any[] = [];
  for (const item of toSend) {
    const logEntry = {
      automation_run_id: runId,
      automation_id: automation.id,
      automation_name: automation.name,
      recipient_name: item.name,
      recipient_contact: item.staffPhone,
      channel: automation.channel || 'whatsapp',
      message_content: item.message,
    };

    if (!item.staffPhone) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'skipped', error: 'אין מספר טלפון' });
      skipped++;
      logs.push({ eventId: item.eventId, name: item.name, status: 'skipped', reason: 'no_phone' });
      continue;
    }

    const guardSkipReason = await checkSendGuards(supabase, automation, quietHours, item.staffPhone.trim(), { optOut });
    if (guardSkipReason) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'skipped', error: guardSkipReason });
      skipped++;
      logs.push({ eventId: item.eventId, name: item.name, status: 'skipped', reason: guardSkipReason });
      continue;
    }

    try {
      await sendWhatsApp(supabase, tenantId, item.staffPhone.trim(), item.message);
      await supabase.from('events').update({ questionnaire_sent_at: new Date().toISOString() }).eq('id', item.eventId);
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'sent', sent_at: new Date().toISOString() });
      sent++;
      logs.push({ eventId: item.eventId, name: item.name, status: 'sent' });
    } catch (err) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'failed', error: err.message });
      logs.push({ eventId: item.eventId, name: item.name, status: 'failed', error: err.message });
      // matches original: no failed counter for this handler, but now logged in DB
    }
  }

  return { sent, skipped, logs };
}

// Free-text WhatsApp broadcast to staff filtered by role. Unlike the other handlers,
// the message content and target role are NOT read from `automation.message_template` /
// `automation.filter_logic` — they're supplied fresh on every call via
// `messageTemplateOverride` / `targetRoleOverride`, because the whole point of this
// automation type is "compose something new right now", not a recurring saved template.
// (Falling back to the persisted columns is still supported for robustness / future reuse.)
async function runCustomStaffMessage(supabase: any, tenantId: string, automation: any, runId: string, opts: any = {}) {
  const { testPhone, dryRun, selectedStaffIds, messageTemplateOverride, targetRoleOverride, quietHours } = opts;

  const template = (messageTemplateOverride ?? automation.message_template ?? '').trim();
  const targetRole = targetRoleOverride || automation.filter_logic || 'all';

  // R1ב: empty or still the "כתבו כאן…" placeholder → nothing is sent, to anyone.
  if (isPlaceholderTemplate(template)) {
    return { sent: 0, failed: 0, skipped: 0, logs: [], previews: [], error: 'נוסח ההודעה עדיין לא נכתב — לא נשלח כלום' };
  }

  const { data: allStaff } = await supabase.from('staff_members').select('*').eq('tenant_id', tenantId);

  const eligible = (allStaff || []).filter((m: any) => {
    if (targetRole && targetRole !== 'all' && m.role !== targetRole) return false;
    return true;
  });

  const rows = eligible.map((member: any) => {
    const finalMessage = renderTemplate(template, {
      staff_name: member.name,
      staffName: member.name,
    });
    const phone = testPhone || member.phone_number || '';
    return { staffId: member.id, name: member.name, role: member.role, phone, finalMessage };
  });

  if (dryRun) {
    const previews = rows.map((r) => ({ staffId: r.staffId, name: r.name, staffPhone: r.phone, message: r.finalMessage, eventCount: 0 }));
    return { sent: 0, failed: 0, skipped: 0, logs: [], previews };
  }

  const toSend = Array.isArray(selectedStaffIds) && selectedStaffIds.length > 0
    ? rows.filter((r) => selectedStaffIds.includes(r.staffId))
    : rows;

  let sent = 0, failed = 0, skipped = 0;
  const logs: any[] = [];
  const sentPhones = new Set<string>();

  for (const item of toSend) {
    if (!item.phone || item.phone.trim().length <= 3) {
      skipped++;
      logs.push({ staffId: item.staffId, name: item.name, status: 'skipped', reason: 'invalid_phone' });
      continue;
    }
    if (sentPhones.has(item.phone)) {
      skipped++;
      logs.push({ staffId: item.staffId, name: item.name, status: 'skipped', reason: 'dup_phone' });
      continue;
    }

    const logEntry = {
      automation_run_id: runId,
      automation_id: automation.id,
      automation_name: automation.name,
      recipient_name: item.name,
      recipient_contact: item.phone,
      channel: automation.channel || 'whatsapp',
      message_content: item.finalMessage,
    };

    const guardSkipReason = await checkSendGuards(supabase, automation, quietHours, item.phone.trim());
    if (guardSkipReason) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'skipped', error: guardSkipReason });
      skipped++;
      logs.push({ staffId: item.staffId, name: item.name, status: 'skipped', reason: guardSkipReason });
      continue;
    }

    try {
      await sendWhatsApp(supabase, tenantId, item.phone.trim(), item.finalMessage);
      sentPhones.add(item.phone);
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'sent', sent_at: new Date().toISOString() });
      sent++;
      logs.push({ staffId: item.staffId, name: item.name, phone: item.phone, status: 'sent' });
    } catch (err) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'failed', error: err.message });
      failed++;
      logs.push({ staffId: item.staffId, name: item.name, phone: item.phone, status: 'failed', error: err.message });
    }
  }

  return { sent, failed, skipped, logs };
}

// Builds the recipient list for a type='custom', audience_type='staff_role' automation.
// Config shape: { role: 'photographer' | 'videographer' | 'editor' | 'graphic_designer' | 'all' | 'custom',
//                  staffIds?: string[] }
// If staffIds is a non-empty array, it takes precedence over role -- this is how the
// hand-pickable checkbox list (CreateCustomAutomationModal.jsx) targets an exact set of
// people rather than an entire role. Falls back to role-based filtering (or "all") when
// staffIds is absent/empty, so automations created before this feature keep working as-is.
// Mirrors runCustomStaffMessage's own staff_members filter exactly (same STAFF_JOB_ROLES
// vocabulary, matched against staff_members.role -- not the per-event team-slot role).
async function buildStaffRoleAudience(supabase: any, tenantId: string, audienceConfig: any, template: string, testPhone?: string) {
  const targetRole = audienceConfig?.role || 'all';
  const staffIds: string[] = Array.isArray(audienceConfig?.staffIds) ? audienceConfig.staffIds : [];
  const { data: allStaff } = await supabase.from('staff_members').select('*').eq('tenant_id', tenantId);

  const eligible = (allStaff || []).filter((m: any) => {
    if (staffIds.length > 0) return staffIds.includes(m.id);
    if (targetRole && targetRole !== 'all' && m.role !== targetRole) return false;
    return true;
  });

  return eligible.map((member: any) => {
    const finalMessage = renderTemplate(template, { staff_name: member.name, staffName: member.name });
    const phone = testPhone || member.phone_number || '';
    // staffId/staffPhone are the generic keys the frontend's shared preview/select-and-send
    // UI reads regardless of what kind of recipient this actually is (staff/lead/event) --
    // see runQuestionnaireReminder/runPaymentReminder/runAlbumReminder, which do the same.
    return { staffId: member.id, name: member.name, staffPhone: phone, message: finalMessage, eventDate: null };
  });
}

// Builds the recipient list for a type='custom', audience_type='leads_events' automation.
// Config shape: { conditions: [ { field: 'client_payment_status'|'album_status'|'event_date_relative'|'event_month_year',
//                                  op: 'eq'|'neq'|'before_today'|'after_today', value?: string } ] }
// event_month_year's value is a 'YYYY-MM' string, compared against event.date's own
// first-7-characters -- this is how CreateCustomAutomationModal.jsx's "specific month+year
// of the event date" picker is expressed, additive to the pre-existing 3 condition fields.
// All conditions are AND-ed together. Only fields that exist on `events` are supported (both
// client_payment_status and album_status live on events, not leads -- confirmed against
// 0001_init.sql -- so this filters `events`, matching album_reminder/payment_reminder's own
// precedent of sourcing recipients from `events`, not `leads`).
async function buildLeadsEventsAudience(supabase: any, tenantId: string, audienceConfig: any, template: string, studioName: string, testPhone?: string) {
  const { data: allEvents } = await supabase.from('events').select('*').eq('tenant_id', tenantId).order('date', { ascending: false });
  const conditions = Array.isArray(audienceConfig?.conditions) ? audienceConfig.conditions : [];
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);

  const eligible = (allEvents || []).filter((event: any) => {
    if (!event.phone_number) return false;
    for (const cond of conditions) {
      if (!cond || !cond.field) continue;
      if (cond.field === 'client_payment_status') {
        if (cond.op === 'eq' && event.client_payment_status !== cond.value) return false;
        if (cond.op === 'neq' && event.client_payment_status === cond.value) return false;
      } else if (cond.field === 'album_status') {
        if (cond.op === 'eq' && event.album_status !== cond.value) return false;
        if (cond.op === 'neq' && event.album_status === cond.value) return false;
      } else if (cond.field === 'event_date_relative') {
        if (!event.date) return false;
        const isPast = event.date < todayStr;
        if (cond.op === 'before_today' && !isPast) return false;
        if (cond.op === 'after_today' && isPast) return false;
      } else if (cond.field === 'event_month_year') {
        if (!event.date) return false;
        const monthYear = String(event.date).slice(0, 7);
        if (cond.op === 'eq' && monthYear !== cond.value) return false;
        if (cond.op === 'neq' && monthYear === cond.value) return false;
      }
    }
    return true;
  });

  return eligible.map((event: any) => {
    const finalMessage = renderTemplate(template, {
      coupleNames: event.couple_names || '',
      eventDate: event.date || '',
      venueName: event.venue || '',
      studioName,
    });
    const phone = testPhone || event.phone_number || '';
    return { staffId: event.id, name: event.couple_names, staffPhone: phone, message: finalMessage, eventDate: event.date };
  });
}

// The handler for type='custom' automations -- generalizes runCustomStaffMessage's exact
// guard sequence (checkSendGuards -> in-run dedup -> sendWhatsApp -> log insert) to whichever
// audience_type the admin picked when creating this automation. No message/target override
// params here (unlike custom_staff_message's free-text compose flow) -- the template and
// audience config are read directly off the already-saved automation row.
async function runCustomAudienceMessage(supabase: any, tenantId: string, automation: any, runId: string, opts: any = {}) {
  const { testPhone, dryRun, selectedStaffIds, quietHours } = opts;

  const template = (automation.message_template || '').trim();
  if (!template) {
    return { sent: 0, failed: 0, skipped: 0, logs: [], previews: [] };
  }

  const audienceType = automation.audience_type;
  const audienceConfig = automation.audience_config || {};
  const optOut = audienceType === 'leads_events' && !dryRun && !testPhone ? await loadOptOutList(supabase, tenantId) : null;

  let rows: any[] = [];
  if (audienceType === 'staff_role') {
    rows = await buildStaffRoleAudience(supabase, tenantId, audienceConfig, template, testPhone);
  } else if (audienceType === 'leads_events') {
    const studioName = await getStudioName(supabase, tenantId);
    rows = await buildLeadsEventsAudience(supabase, tenantId, audienceConfig, template, studioName, testPhone);
  } else {
    return { sent: 0, failed: 0, skipped: 0, logs: [], previews: [] };
  }

  if (dryRun) {
    return { sent: 0, failed: 0, skipped: 0, logs: [], previews: rows };
  }

  const toSend = Array.isArray(selectedStaffIds) && selectedStaffIds.length > 0
    ? rows.filter((r) => selectedStaffIds.includes(r.staffId))
    : rows;

  let sent = 0, failed = 0, skipped = 0;
  const logs: any[] = [];
  const sentPhones = new Set<string>();

  for (const item of toSend) {
    const phone = (item.staffPhone || '').trim();
    if (!phone || phone.length <= 3) {
      skipped++;
      logs.push({ staffId: item.staffId, name: item.name, status: 'skipped', reason: 'invalid_phone' });
      continue;
    }
    if (sentPhones.has(phone)) {
      skipped++;
      logs.push({ staffId: item.staffId, name: item.name, status: 'skipped', reason: 'dup_phone' });
      continue;
    }

    const logEntry = {
      automation_run_id: runId,
      automation_id: automation.id,
      automation_name: automation.name,
      recipient_name: item.name,
      recipient_contact: phone,
      channel: automation.channel || 'whatsapp',
      message_content: item.message,
    };

    const guardSkipReason = await checkSendGuards(supabase, automation, quietHours, phone, { optOut });
    if (guardSkipReason) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'skipped', error: guardSkipReason });
      skipped++;
      logs.push({ staffId: item.staffId, name: item.name, status: 'skipped', reason: guardSkipReason });
      continue;
    }

    try {
      await sendWhatsApp(supabase, tenantId, phone, item.message);
      sentPhones.add(phone);
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'sent', sent_at: new Date().toISOString() });
      sent++;
      logs.push({ staffId: item.staffId, name: item.name, phone, status: 'sent' });
    } catch (err) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, status: 'failed', error: err.message });
      failed++;
      logs.push({ staffId: item.staffId, name: item.name, phone, status: 'failed', error: err.message });
    }
  }

  return { sent, failed, skipped, logs };
}

// "לוח עבודות לאנשי צוות" (2026-11-02, the owner's request; _shared/staffSchedule.ts). Manual only (not in
// SCHEDULER_ELIGIBLE_TYPES). The dry run lists every team member with his working dates from today on in the years
// asked (none too, so the screen shows everyone); a send goes only to the members selected — never to everyone when
// none are — each his own message, in parts when it is long (one log row per part; a part that fails stops his rest).
async function runStaffSchedule(supabase: any, tenantId: string, automation: any, runId: string, opts: any = {}) {
  const { testPhone, dryRun, selectedStaffIds, scheduleYears, quietHours } = opts;
  const today = israelToday();
  const thisYear = Number(today.slice(0, 4));
  const asked = (Array.isArray(scheduleYears) ? scheduleYears : []).map(String).filter((y: string) => /^\d{4}$/.test(y) && Number(y) >= thisYear && Number(y) <= thisYear + 5);
  const years = asked.length ? asked : [String(thisYear), String(thisYear + 1)];

  const [{ data: allStaff }, { data: allEvents }] = await Promise.all([
    supabase.from('staff_members').select('id, name, role, phone_number').eq('tenant_id', tenantId).order('order_index'),
    supabase.from('events').select('date, venue, team').eq('tenant_id', tenantId).gte('date', today),
  ]);
  const rows = (allStaff || []).map((m: any) => {
    const entries = staffSchedule(allEvents || [], m.name, today, years);
    const parts = entries.length ? renderStaffSchedule(automation.message_template, m.name, entries) : [];
    return { staffId: m.id, name: m.name, role: m.role, phone: String(testPhone || m.phone_number || '').trim(), count: entries.length, parts };
  });

  if (dryRun) {
    const previews = rows.map((r: any) => ({ staffId: r.staffId, name: r.name, staffPhone: r.phone, eventCount: r.count, parts: r.parts, message: r.parts.join('\n\n') }));
    return { sent: 0, failed: 0, skipped: 0, logs: [], previews, years };
  }
  if (!Array.isArray(selectedStaffIds) || selectedStaffIds.length === 0) {
    return { sent: 0, failed: 0, skipped: 0, logs: [], error: 'לא נבחרו אנשי צוות — לא נשלח כלום' };
  }

  const optOut = testPhone ? null : await loadOptOutList(supabase, tenantId);
  let sent = 0, failed = 0, skipped = 0;
  const logs: any[] = [];
  const sentPhones = new Set<string>();

  for (const item of rows.filter((r: any) => selectedStaffIds.includes(r.staffId))) {
    if (item.count === 0) {
      skipped++;
      logs.push({ staffId: item.staffId, name: item.name, status: 'skipped', reason: 'אין תאריכים בתקופה' });
      continue;
    }
    if (item.phone.length <= 3) {
      skipped++;
      logs.push({ staffId: item.staffId, name: item.name, status: 'skipped', reason: 'invalid_phone' });
      continue;
    }
    if (sentPhones.has(item.phone)) {
      skipped++;
      logs.push({ staffId: item.staffId, name: item.name, status: 'skipped', reason: 'dup_phone' });
      continue;
    }
    const logEntry = {
      automation_run_id: runId,
      automation_id: automation.id,
      automation_name: automation.name,
      recipient_name: item.name,
      recipient_contact: item.phone,
      channel: automation.channel || 'whatsapp',
    };
    const guardSkipReason = await checkSendGuards(supabase, automation, quietHours, item.phone, { optOut });
    if (guardSkipReason) {
      await supabase.from('automation_message_logs').insert({ ...logEntry, message_content: item.parts.join('\n\n'), status: 'skipped', error: guardSkipReason });
      skipped++;
      logs.push({ staffId: item.staffId, name: item.name, status: 'skipped', reason: guardSkipReason });
      continue;
    }
    let error = '';
    for (const part of item.parts) {
      try {
        await sendWhatsApp(supabase, tenantId, item.phone, part);
        await supabase.from('automation_message_logs').insert({ ...logEntry, message_content: part, status: 'sent', sent_at: new Date().toISOString() });
      } catch (err) {
        error = (err as Error).message;
        await supabase.from('automation_message_logs').insert({ ...logEntry, message_content: part, status: 'failed', error });
        break;
      }
    }
    sentPhones.add(item.phone);
    if (error) {
      failed++;
      logs.push({ staffId: item.staffId, name: item.name, phone: item.phone, status: 'failed', error });
    } else {
      sent++;
      logs.push({ staffId: item.staffId, name: item.name, phone: item.phone, status: 'sent', parts: item.parts.length });
    }
  }

  return { sent, failed, skipped, logs };
}

// ─────────────────────────────────────────────────────────────────────────
// Orchestration
// ─────────────────────────────────────────────────────────────────────────

async function executeAutomation(supabase: any, tenantId: string, automation: any, opts: any = {}) {
  const { triggeredBy, testPhone, dryRun, selectedStaffIds, targetYYYYMM, selectedEventIds, messageTemplateOverride, targetRoleOverride, allowResendToday, scheduleYears } = opts;

  let runId = 'dryrun';
  if (!dryRun) {
    const { data: run } = await supabase
      .from('automation_runs')
      .insert({
        tenant_id: tenantId,
        automation_id: automation.id,
        automation_name: automation.name,
        started_at: new Date().toISOString(),
        status: 'running',
        triggered_by: triggeredBy || 'scheduler',
      })
      .select()
      .single();
    runId = run.id;
  }

  try {
    let result: any = { sent: 0, failed: 0, skipped: 0, logs: [] };

    // Loaded once per run (not once per recipient) and threaded into every direct-send
    // handler below -- runQuestionnaireReminder/runPaymentReminder don't need it since they
    // only ever queue into pending_automations; the actual send for those 2 types happens in
    // approve-pending-automation/index.ts, which loads its own copy at that later send point.
    const quietHours = await loadQuietHoursSettings(supabase, tenantId);

    if (automation.type === 'monthly_staff_summary') result = await runMonthlyStaffSummary(supabase, tenantId, automation, runId, { testPhone, dryRun, selectedStaffIds, quietHours, allowResendToday });
    if (automation.type === 'daily_event_brief') result = await runDailyEventBrief(supabase, tenantId, automation, runId, { testPhone, dryRun, selectedStaffIds, quietHours, allowResendToday });
    if (automation.type === 'questionnaire_reminder') result = await runQuestionnaireReminder(supabase, tenantId, automation, runId, { testPhone, dryRun, selectedStaffIds });
    if (automation.type === 'payment_reminder') result = await runPaymentReminder(supabase, tenantId, automation, runId, { testPhone, dryRun, selectedStaffIds });
    if (automation.type === 'album_reminder') result = await runAlbumReminder(supabase, tenantId, automation, runId, { testPhone, dryRun, selectedEventIds, messageTemplateOverride, quietHours });
    if (automation.type === 'questionnaire_send') result = await runQuestionnaireSend(supabase, tenantId, automation, runId, { testPhone, dryRun, targetYYYYMM, selectedEventIds, quietHours });
    if (automation.type === 'custom_staff_message') result = await runCustomStaffMessage(supabase, tenantId, automation, runId, { testPhone, dryRun, selectedStaffIds, messageTemplateOverride, targetRoleOverride, quietHours });
    if (automation.type === 'custom') result = await runCustomAudienceMessage(supabase, tenantId, automation, runId, { testPhone, dryRun, selectedStaffIds, quietHours });
    if (automation.type === 'staff_schedule') result = await runStaffSchedule(supabase, tenantId, automation, runId, { testPhone, dryRun, selectedStaffIds, scheduleYears, quietHours });

    if (!dryRun) {
      const nextRunAt = calculateNextRun(automation);
      await Promise.all([
        supabase.from('automation_runs').update({
          completed_at: new Date().toISOString(),
          status: 'completed',
          messages_sent: result.sent || 0,
          messages_failed: result.failed || 0,
        }).eq('id', runId),
        supabase.from('automations').update({
          last_run_at: new Date().toISOString(),
          next_run_at: nextRunAt,
          last_run_results: { sent: result.sent || 0, failed: result.failed || 0, skipped: result.skipped || 0 },
        }).eq('id', automation.id),
      ]);
    }

    if (dryRun) {
      if (automation.type === 'questionnaire_send') {
        return { automation_id: automation.id, name: automation.name, status: 'preview_grouped', groups: result.groups };
      }
      let previews;
      if (result.previews) {
        previews = result.previews;
      } else {
        previews = (result.logs || []).map((l: any) => ({
          staffId: l.staffId, name: l.name, staffName: l.name, staffPhone: l.phone, message: l.finalMessage, eventCount: l.eventsCount ?? 0,
          sentTodayAt: l.sentTodayAt ?? null,
        }));
      }
      return { automation_id: automation.id, name: automation.name, status: 'preview', previews };
    }
    return { automation_id: automation.id, name: automation.name, status: 'completed', ...result };
  } catch (error) {
    if (!dryRun && runId !== 'dryrun') {
      await supabase.from('automation_runs').update({
        completed_at: new Date().toISOString(),
        status: 'error',
        error_message: error.message,
      }).eq('id', runId);
    }
    throw error;
  }
}

const SCHEDULER_ELIGIBLE_TYPES = ['monthly_staff_summary', 'daily_event_brief', 'payment_reminder', 'questionnaire_reminder', 'questionnaire_send'];

// Runs the full request body's intent (sync_schedule / automation_id / scheduler-select)
// against a single tenant. Shared by both the authenticated single-tenant path and the
// cron multi-tenant loop.
async function handleForTenant(supabase: any, tenantId: string, body: any) {
  const { automation_id, triggered_by, test_phone, dry_run, sync_schedule } = body;

  if (sync_schedule && automation_id) {
    const { data: automation } = await supabase.from('automations').select('*').eq('id', automation_id).eq('tenant_id', tenantId).maybeSingle();
    if (!automation) return { success: false, error: 'אוטומציה לא נמצאה', status: 404 };
    if (!automation.is_active) return { success: false, error: 'אוטומציה לא פעילה', status: 400 };
    if (automation.frequency === 'manual') return { success: false, error: 'אוטומציה ידנית — אין תזמון', status: 400 };

    const newNextRunAt = calculateNextRun(automation);
    if (!newNextRunAt) return { success: false, error: 'לא ניתן לחשב תזמון', status: 400 };

    await supabase.from('automations').update({ next_run_at: newNextRunAt }).eq('id', automation_id);

    const israelTime = new Date(newNextRunAt).toLocaleString('he-IL', {
      timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hour12: false, day: '2-digit', month: '2-digit', year: '2-digit',
    });
    return { success: true, next_run_at: newNextRunAt, israel_time: israelTime };
  }

  let automationsToRun: any[] = [];

  if (automation_id) {
    const { data } = await supabase.from('automations').select('*').eq('id', automation_id).eq('tenant_id', tenantId);
    automationsToRun = data || [];
  } else {
    const { data: all } = await supabase.from('automations').select('*').eq('tenant_id', tenantId);
    const now = new Date().toISOString();
    automationsToRun = (all || [])
      .filter((a: any) => a.is_active && SCHEDULER_ELIGIBLE_TYPES.includes(a.type))
      .filter((a: any) => !a.next_run_at || a.next_run_at <= now);
  }

  if (automationsToRun.length === 0) {
    return { success: true, ran: 0, results: [], warning: 'לא נמצאו אוטומציות להרצה' };
  }

  const results = [];
  for (const automation of automationsToRun) {
    const result = await executeAutomation(supabase, tenantId, automation, {
      triggeredBy: triggered_by || (automation_id ? 'manual' : 'scheduler'),
      testPhone: test_phone || null,
      dryRun: !!dry_run,
      selectedStaffIds: body.selectedStaffIds || null,
      targetYYYYMM: body.targetYYYYMM || null,
      selectedEventIds: body.selectedEventIds || null,
      messageTemplateOverride: body.message_template_override || null,
      targetRoleOverride: body.target_role_override || null,
      // staff_schedule: the years the screen asked for (["2026","2027"] or one).
      scheduleYears: Array.isArray(body.schedule_years) ? body.schedule_years : null,
      // Only on an explicit manual run of ONE automation, with an explicit recipient
      // selection. The scheduler path (no automation_id) can never lift the dedup.
      allowResendToday: !!body.allow_resend_today && !!automation_id
        && Array.isArray(body.selectedStaffIds) && body.selectedStaffIds.length > 0,
    });
    results.push(result);
  }

  return { success: true, ran: results.length, results };
}

Deno.serve(async (req) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;

  try {
    const body = await req.json().catch(() => ({}));
    const supabase = createServiceRoleClient();

    const user = await getRequestUser(req);

    if (user) {
      // Authenticated dashboard call — single tenant, resolved from the caller's own profile.
      const { data: profile } = await supabase.from('profiles').select('tenant_id').eq('id', user.id).maybeSingle();
      if (!profile) return jsonResponse({ error: 'Profile not found for user' }, { status: 403 });

      const result = await handleForTenant(supabase, profile.tenant_id, body);
      const status = result.status || (result.success === false ? 400 : 200);
      return jsonResponse(result, { status });
    }

    // No user — must be a cron trigger. Require a shared secret; there is no other way
    // to authenticate a request that isn't tied to a logged-in studio user.
    const cronSecret = Deno.env.get('AUTOMATION_ENGINE_CRON_SECRET');
    const providedSecret = req.headers.get('x-cron-secret');
    if (!cronSecret || !providedSecret || providedSecret !== cronSecret) {
      return jsonResponse({ error: 'Unauthorized' }, { status: 401 });
    }

    const { data: tenants } = await supabase.from('tenants').select('id');
    const perTenantResults = [];
    for (const t of tenants || []) {
      const result = await handleForTenant(supabase, t.id, body);
      // WhatsApp bot housekeeping (2026-09-15) rides this tick rather than owning a
      // cron job of its own: deferred quiet-hours sends, the one-time mid-flow nudge,
      // and the daily digest. Cron path only — never on a dashboard "run now" — and
      // isolated, so a failure here cannot take the automations down with it.
      let whatsapp = null;
      try {
        whatsapp = await runWhatsAppHousekeeping(supabase, t.id, (p) => sendPush(supabase, t.id, 'lead', p));
      } catch (e: any) {
        console.error('[automationEngine] whatsapp housekeeping failed for tenant', t.id, e?.message || e);
      }
      // Messages stuck on one grey tick for 24h → a bell notification (2026-10-05). Runs
      // whether or not the bot is on: it is about every message the studio sends.
      let stuckAlerts = 0;
      try {
        stuckAlerts = await alertStuckMessages(supabase, t.id, (a) => sendPush(supabase, t.id, 'delivery', a));
      } catch (e: any) {
        console.error('[automationEngine] stuck-message check failed for tenant', t.id, e?.message || e);
      }
      // "הוואטסאפ לא מחובר למערכת" (2026-12-08, after 29.11 brought nothing in from 19:05 to 08:00): Green API's word on
      // the connection + 3 silent hours on a working day → one push + bell when it falls, one when it is back.
      let whatsappHealth = null;
      try {
        whatsappHealth = await checkWhatsAppHealth(supabase, t.id, (p) => sendPush(supabase, t.id, 'connection', p));
      } catch (e: any) {
        console.error('[automationEngine] WhatsApp connection check failed for tenant', t.id, e?.message || e);
      }
      // Our copy of customer media is deleted after 18 months (owner's decision).
      let mediaPurged = 0;
      try {
        mediaPurged = await purgeOldMedia(supabase, t.id);
      } catch (e: any) {
        console.error('[automationEngine] media purge failed for tenant', t.id, e?.message || e);
      }
      // Profile pictures for אווירה צ'אט — the most recently active chats first.
      let avatars = null;
      try {
        avatars = await refreshAvatars(supabase, t.id);
      } catch (e: any) {
        console.error('[automationEngine] avatar refresh failed for tenant', t.id, e?.message || e);
      }
      // "חשבוניות מהצוות" (2026-11-02): the staff chats read, documents matched, reminders sent (_shared/staffInvoicesScan.ts).
      let staffInvoices = null;
      try {
        staffInvoices = await runStaffInvoices(supabase, t.id, { maxReads: 6, remind: true });
      } catch (e: any) {
        console.error('[automationEngine] staff invoices failed for tenant', t.id, e?.message || e);
      }
      // "מרכז הוצאות" (2026-11-23, 0117): the "קבלות" group caught up, documents read, Morning's expenses copied (read only).
      let expenses = null;
      try {
        expenses = await runExpenses(supabase, t.id, { maxReads: 4 });
      } catch (e: any) {
        console.error('[automationEngine] expenses failed for tenant', t.id, e?.message || e);
      }
      perTenantResults.push({ tenant_id: t.id, ...result, whatsapp, stuckAlerts, whatsappHealth, mediaPurged, avatars, staffInvoices, expenses });
    }

    return jsonResponse({ success: true, tenants: perTenantResults.length, results: perTenantResults });
  } catch (error) {
    console.error(`[automationEngine] שגיאה קריטית: ${error.message}`);
    return jsonResponse({ success: false, error: error.message }, { status: 500 });
  }
});
