// Regression suite for the WhatsApp lead bot's two decision layers.
//
// Run with:  npm run test:whatsapp
//
// Why this file exists at all
// ---------------------------------------------------------------------------------
// This is the only code in the repo that decides, without a human in the loop, whether
// to send a message to a stranger from the studio's own WhatsApp number. Every case
// below is either a real message from the studio's inbox or a trap that a real message
// walked into, and five genuine defects were caught this way before the bot ever sent
// anything — a Hebrew final-letter bug that broke matching invisibly, a competing lab's
// out-of-office read as a customer asking about availability, a producer whose
// self-description slipped the vendor veto, a colleague photographer asking our prices,
// and a date form ("16 ליוני") the parser could not see.
//
// It lived in /tmp for three days and was silently deleted mid-task, which is how it
// ended up here. Do not move it back out of the repo.
//
// There is no test framework in this project (see package.json — lint, build,
// typecheck only), so this is deliberately dependency-free: esbuild is already present
// via vite, and it is used here only to turn the Edge Functions' TypeScript into
// something node can import. `deno` is not installed on the studio's machine, so
// running the real Deno runtime is not an option.

import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = await mkdtemp(join(tmpdir(), 'avira-wa-test-'));

// _shared/anthropic.ts reads Deno.env at module load, so importing anything that
// reaches it from node throws before a single test runs. Every key resolves to
// undefined on purpose: these tests exercise pure logic and must never be one
// stray environment variable away from making a real, billable API call.
globalThis.Deno = { env: { get: () => undefined } };

async function loadModule(relPath, name) {
  const outfile = join(outDir, `${name}.mjs`);
  await build({
    entryPoints: [join(repoRoot, relPath)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    logLevel: 'error',
  });
  return import(pathToFileURL(outfile).href);
}

let failures = 0;
const section = (title) => console.log(`\n--- ${title} ---`);
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(
    `  ${ok ? 'ok  ' : 'FAIL'} ${name}` +
    (ok ? '' : `\n         got ${JSON.stringify(actual)} — want ${JSON.stringify(expected)}`)
  );
}

const { decideBotReply } = await loadModule('supabase/functions/_shared/whatsappIntent.ts', 'intent');
const { loadBotSettings, isUnderHourlyQuota } =
  await loadModule('supabase/functions/_shared/whatsappBotSend.ts', 'botsend');

// =================================================================================
// PART 1 — who the bot answers (_shared/whatsappIntent.ts)
// =================================================================================

// A message from a stranger, at a sane hour, first in the thread. Every case below
// varies only the text, so a failure is always about the words.
const inquiryBase = {
  contactType: 'unknown',
  botEnabled: true,
  state: 'NEW',
  isGroup: false,
  typeMessage: 'textMessage',
  inQuietHours: false,
  alreadyDecidedToReply: false,
};

section('real inquiries — must be answered');
for (const text of [
  'היי, כמה עולה צילום חתונה?',
  'שלום! מתחתנים ב-12/7/27, אשמח לשמוע מחירים לצילום',
  'אפשר לקבל מחירון לצילום ומגנטים?',
  'היי, אתם פנויים לחתונה ב 3.11.2027?',
  'מעוניינת בצילום בר מצווה, כמה זה עולה?',
  'שלום, אנחנו מתחתנים ב-16 בספטמבר 2027 ומחפשים צלם',
  'היי אשמח להצעת מחיר לצילום וידאו לחתונה',
  'מחפשים צלמת לברית, מה החבילות שלכם?',
]) check(text, decideBotReply({ ...inquiryBase, bodyText: text }).wouldReply, true);

section('came through a Facebook ad — the words no longer matter (2026-09-15)');
// The real one: Meta's pre-filled text for the studio's own wedding-photography ad.
// English, no service word, no date. Silent without the ad context, answered with it.
const adPrefill = 'Hello! Can I get more info on this?';
check('ad prefill, no ad context → silent', decideBotReply({ ...inquiryBase, bodyText: adPrefill }).wouldReply, false);
check('ad prefill, from ad → replies', decideBotReply({ ...inquiryBase, bodyText: adPrefill, fromAd: true }).wouldReply, true);
check('from ad, reason is ok', decideBotReply({ ...inquiryBase, bodyText: adPrefill, fromAd: true }).reason, 'ok');
check('from ad, intent records it', decideBotReply({ ...inquiryBase, bodyText: adPrefill, fromAd: true }).intent.matchedAd, true);
check('from ad, prefill deleted → still replies', decideBotReply({ ...inquiryBase, bodyText: '', fromAd: true }).wouldReply, true);
check('from ad, just "היי" → replies', decideBotReply({ ...inquiryBase, bodyText: 'היי', fromAd: true }).wouldReply, true);
// The ad does not switch off the rest of the chain.
check('from ad, but a colleague → silent', decideBotReply({ ...inquiryBase, bodyText: 'היי אני צלם, מה המחירים שלכם?', fromAd: true }).wouldReply, false);
check('from ad, but known contact → silent', decideBotReply({ ...inquiryBase, bodyText: adPrefill, fromAd: true, contactType: 'lead' }).reason, 'known_contact');
check('from ad, but quiet hours → held for later', decideBotReply({ ...inquiryBase, bodyText: adPrefill, fromAd: true, inQuietHours: true }).reason, 'quiet_hours_deferred');
check('from ad, but bot muted → silent', decideBotReply({ ...inquiryBase, bodyText: adPrefill, fromAd: true, botEnabled: false }).reason, 'bot_muted');
check('from ad, but not first message → silent', decideBotReply({ ...inquiryBase, bodyText: adPrefill, fromAd: true, state: 'HANDED_OFF' }).reason, 'not_first_message');

section('not an inquiry — must stay silent');
for (const text of [
  'היי',
  'תודה רבה!',
  '👍',
  'מה קורה אחי, מתי אתה חוזר?',
  'כמה אנשים יש היום?',
  'החתונה של שני ועדי הייתה מדהימה',
]) check(text, decideBotReply({ ...inquiryBase, bodyText: text }).wouldReply, false);

section('vendors selling TO the studio — the expensive mistake');
for (const text of [
  // Each of these mentions a wedding and a price in the same breath, which is exactly
  // why contact_type alone was never a sufficient gate.
  'היי, אני מפיק אירועים ואשמח לשיתוף פעולה, יש לי הרבה חתונות',
  'שלום, אני נגן סקסופון לאירועים, אשמח לשלוח מחירון לחתונות',
  'אנחנו מכינים עוגות חתונה, נשמח להצעת מחיר משותפת',
  'שלום, אני צלם ורציתי לשאול על שיתוף פעולה',
  'קידום אתרים לצלמי חתונות - מעוניינים?',
  // שון אביטן, a real producer: 'אני מפיק' missed him because of the definite ה, and
  // he was saved only by having no price word and no date.
  'קוראים לי שון אביטן אני המפיק של האירוע חתונה ביום חמישי',
  // A colleague photographer. Never in the database, so only the text can catch him.
  'היי, אני צלם, כמה אתם לוקחים על חתונה?',
  'שלום, אני צלם חתונות ורציתי לשאול מה המחירים שלכם',
  'היי אני עורך וידאו, יש לכם עבודה?',
  // A competing album lab's out-of-office: scored service='אלבום' + inquiry='זמין',
  // i.e. a business declaring itself UNavailable read as a customer asking if we are.
  'תודה על פנייתך. איננו זמינים כעת אך נשיב לך ברגע שנוכל. שעות הפעילות בימים א-ה. לייזר לינק אלבומים',
]) check(text.slice(0, 45) + '…', decideBotReply({ ...inquiryBase, bodyText: text }).wouldReply, false);

section('"אני מתחתן" stands alone — and the traps around it');
for (const [text, expected] of [
  // לירון, a real groom the two-signal rule dropped: no service word in any message.
  ['בעזרת השם מתחתן ב16 ליוני', true],
  ['אנחנו מתחתנים ורוצים צילום', true],
  ['מזל טוב, אנחנו מתחתנים!', true],
  // Someone saying it about a stranger is a producer, not a customer.
  ['היי, יש לי זוג שמתחתן ב12/7, מה המחיר שלכם?', false],
  ['אני מפיק אירועים, יש לי זוג שמתחתן', false],
  ['יש לי לקוחה שמתחתנת באוגוסט, כמה אתם לוקחים?', false],
  // Must stay OPEN: these are how real customers talk. 'יש לי אירוע' is deliberately
  // not vetoed, and 'אני עורך' is deliberately not vetoed because of "עורך דין".
  ['יש לי אירוע ב12/7 ואני מחפש צלם, מה המחיר?', true],
  ['היי, אני עורך דין ומתחתן ב12/7, כמה עולה צילום חתונה?', true],
  // His third message alone is not enough — the gate needs the event, not just a price
  // word. This is the case that keeps "מחירים" from being a signal by itself.
  ['והייתי שמח לשמוע מחירים עלויות', false],
]) check(text, decideBotReply({ ...inquiryBase, bodyText: text }).wouldReply, expected);

section('the gate chain — all with a perfect inquiry body');
{
  const perfect = 'היי, כמה עולה צילום חתונה ב-12/7/27?';
  const chain = [
    ['group chat', { isGroup: true }, 'group'],
    ['existing client', { contactType: 'client' }, 'known_contact'],
    ['existing lead', { contactType: 'lead' }, 'known_contact'],
    ['staff member', { contactType: 'staff' }, 'known_contact'],
    ['muted in this chat', { botEnabled: false }, 'bot_muted'],
    ['mid-conversation', { state: 'AWAITING_DETAILS' }, 'not_first_message'],
    ['already greeted once', { alreadyDecidedToReply: true }, 'not_first_message'],
    ['voice note', { typeMessage: 'audioMessage' }, 'not_text'],
    ['quiet hours', { inQuietHours: true }, 'quiet_hours_deferred'],
  ];
  for (const [name, override, expectedReason] of chain) {
    const d = decideBotReply({ ...inquiryBase, bodyText: perfect, ...override });
    check(name, [d.wouldReply, d.reason], [false, expectedReason]);
  }
  check('nothing blocking → replies', decideBotReply({ ...inquiryBase, bodyText: perfect }).reason, 'ok');
}

// =================================================================================
// PART 2 — whether the studio is willing to send at all
// (_shared/whatsappBotSend.ts)
// =================================================================================

// Minimal stand-in for the supabase client surface these functions touch.
function fakeDb({ settingsRows = [], settingsError = null, count = 0, countError = null } = {}) {
  return {
    from(table) {
      if (table === 'app_settings') {
        const q = { select: () => q, eq: () => q, in: () => Promise.resolve({ data: settingsRows, error: settingsError }) };
        return q;
      }
      if (table === 'whatsapp_messages') {
        const q = { select: () => q, eq: () => q, gte: () => Promise.resolve({ count, error: countError }) };
        return q;
      }
      throw new Error(`unexpected table: ${table}`);
    },
  };
}
const settingRows = (o) => Object.entries(o).map(([key, value]) => ({ key, value }));

section('master switch — only an explicit yes means send');
for (const [value, expected] of [
  ['true', true], ['1', true], ['yes', true], ['TRUE', true],
  ['false', false], ['0', false], ['', false], ['maybe', false], [null, false],
]) {
  const s = await loadBotSettings(fakeDb({ settingsRows: settingRows({ whatsapp_bot_enabled: value }) }), 't1');
  check(`whatsapp_bot_enabled=${JSON.stringify(value)}`, s.enabled, expected);
}

section('a tenant who never opened the settings screen');
{
  const s = await loadBotSettings(fakeDb({ settingsRows: [] }), 't1');
  check('enabled defaults OFF', s.enabled, false);
  check('greeting defaults empty', s.greetingText, '');
  check('delay falls back', s.replyDelaySeconds, 45);
  check('quota falls back', s.maxBotMessagesPerHour, 10);
}

section('a failed settings read must not degrade into "use defaults"');
check(
  'returns null so the caller stays silent',
  await loadBotSettings(fakeDb({ settingsError: { message: 'boom' } }), 't1'),
  null
);

section('reply delay is clamped — EdgeRuntime.waitUntil dies at ~400s');
for (const [value, expected] of [['0', 0], ['30', 30], ['600', 300], ['-5', 0], ['abc', 45]]) {
  const s = await loadBotSettings(fakeDb({ settingsRows: settingRows({ whatsapp_reply_delay_seconds: value }) }), 't1');
  check(`delay ${JSON.stringify(value)}`, s.replyDelaySeconds, expected);
}

section('hourly ceiling — the blast-radius limit');
check('under quota sends', await isUnderHourlyQuota(fakeDb({ count: 3 }), 't1', 10), true);
check('at quota blocks', await isUnderHourlyQuota(fakeDb({ count: 10 }), 't1', 10), false);
check('over quota blocks', await isUnderHourlyQuota(fakeDb({ count: 99 }), 't1', 10), false);
check(
  'a failed count fails CLOSED (unlike _shared/rateLimit.ts, which fails open by design)',
  await isUnderHourlyQuota(fakeDb({ countError: { message: 'boom' } }), 't1', 10),
  false
);

// =================================================================================
// PART 3 — turning the customer's answer into lead details
// (_shared/whatsappLeadExtract.ts)
// =================================================================================

const { parseIsraeliDate, mergeDetails, missingFields, EMPTY_DETAILS } =
  await loadModule('supabase/functions/_shared/whatsappLeadExtract.ts', 'extract');

// Frozen "today" so the year-completion cases don't rot.
const TODAY = new Date(2026, 8, 9); // 2026-09-09

section('the date authority — parseIsraeliDate has the final word, not the model');
for (const [raw, expected] of [
  ['12.7.27', '2027-07-12'],
  ['5/6/27', '2027-06-05'],
  ['3-11-26', '2026-11-03'],
  ['2027-06-16', '2027-06-16'],
  ['16 ביוני 2027', '2027-06-16'],
  // No year given: completed to the next occurrence still in the future.
  ['30.11', '2026-11-30'],
  ['5.1', '2027-01-05'],
  // Not dates. These must be rejected outright rather than coerced — a guest count or
  // a venue name reaching the date field would put a wrong date on a real lead.
  ['בערך 300', null],
  ['אולם הגן', null],
  ['300 אורחים', null],
  ['0501234567', null],
  // Not a real calendar day: 31 February must not silently become March 3rd.
  ['31.2.27', null],
]) {
  const got = parseIsraeliDate(raw, TODAY);
  check(`date ${JSON.stringify(raw)}`, got ? got.iso : null, expected);
}

section('merge — a later answer must never erase an earlier one');
{
  const stored = { coupleNames: 'יעל ואורי', eventDate: null, venue: 'גן ורדים', guestCount: null };
  const incoming = { coupleNames: null, eventDate: '2027-06-05', venue: null, guestCount: 250 };
  check('fills gaps without overwriting', mergeDetails(stored, incoming), {
    coupleNames: 'יעל ואורי', eventDate: '2027-06-05', venue: 'גן ורדים', guestCount: 250, guestText: null,
  });
  check(
    'a stored value wins over a new one',
    mergeDetails({ venue: 'גן ורדים' }, { ...EMPTY_DETAILS, venue: 'מקום אחר' }).venue,
    'גן ורדים'
  );
  check('nothing known yet', mergeDetails({}, EMPTY_DETAILS), EMPTY_DETAILS);
}

section('what is still missing — drives which question gets asked');
check('all four', missingFields(EMPTY_DETAILS).length, 4);
check(
  'only the venue',
  missingFields({ coupleNames: 'א ו-ב', eventDate: '2027-01-01', venue: null, guestCount: 100 }),
  ['איפה האירוע מתקיים']
);
check(
  'guestCount 0 counts as answered, not missing',
  missingFields({ coupleNames: 'א', eventDate: '2027-01-01', venue: 'ב', guestCount: 0 }),
  []
);
check(
  'complete',
  missingFields({ coupleNames: 'א ו-ב', eventDate: '2027-01-01', venue: 'ג', guestCount: 300 }),
  []
);

// =================================================================================
// PART 4 — Stage 3: the follow-up gate and the price-list split
// =================================================================================

const { decideBotFollowUp, MAX_BOT_MESSAGES } =
  await loadModule('supabase/functions/_shared/whatsappIntent.ts', 'intent2');
const { planPricelistSend } = await loadModule('supabase/functions/_shared/whatsappBotSend.ts', 'botsend2');

// A customer who has been greeted and is now answering.
const flowBase = {
  contactType: 'unknown',
  botEnabled: true,
  state: 'AWAITING_DETAILS',
  isGroup: false,
  typeMessage: 'textMessage',
  inQuietHours: false,
  botMessagesSoFar: 1,
};

section('follow-up gate — intent is NOT re-required mid-flow');
check('a plain answer gets a reply', decideBotFollowUp({ ...flowBase }).shouldReply, true);
check('still in flow after one question', decideBotFollowUp({ ...flowBase, state: 'PARTIAL_DETAILS' }).shouldReply, true);

section('follow-up gate — what still blocks');
for (const [name, override, expectedReason] of [
  ['group chat', { isGroup: true }, 'group'],
  ['became a real lead mid-flow', { contactType: 'lead' }, 'known_contact'],
  ['Daniel answered', { botEnabled: false }, 'bot_muted'],
  ['never greeted', { state: 'NEW' }, 'not_in_flow'],
  ['price list already sent', { state: 'PRICELIST_SENT' }, 'not_in_flow'],
  ['already handed off', { state: 'HANDED_OFF' }, 'not_in_flow'],
  ['voice note answer', { typeMessage: 'audioMessage' }, 'not_text'],
  ['quiet hours', { inQuietHours: true }, 'quiet_hours'],
  ['bot has asked enough', { botMessagesSoFar: MAX_BOT_MESSAGES }, 'too_many_questions'],
]) {
  const d = decideBotFollowUp({ ...flowBase, ...override });
  check(name, [d.shouldReply, d.reason], [false, expectedReason]);
}

section('price list — Green API caps a caption at 1024 chars');
{
  const short = 'מחירון 2026\nחבילה בסיסית 5,000 ש"ח';
  // The studio's real price list is well over the cap and ends with its links.
  const long = 'מחירון 2026 ⭐\n' + 'פרטי חבילה. '.repeat(120) + '\nאינסטגרם: https://instagram.com/avira_weddings';

  check('image + short text rides as one caption', planPricelistSend('https://x/p.jpg', short), {
    imageUrl: 'https://x/p.jpg', caption: short, followUpText: null,
  });

  const split = planPricelistSend('https://x/p.jpg', long);
  check('long text is split, not truncated', [split.imageUrl, split.followUpText === long], ['https://x/p.jpg', true]);
  check('caption stays under the cap', split.caption.length <= 1024, true);
  check(
    'the links at the end survive',
    split.followUpText.includes('https://instagram.com/avira_weddings'),
    true
  );

  check('no image configured → text only', planPricelistSend('', long), {
    imageUrl: null, caption: null, followUpText: long,
  });
  check('nothing configured at all', planPricelistSend('', ''), {
    imageUrl: null, caption: null, followUpText: null,
  });
}

// =================================================================================
// PART 5 — lead temperature (_shared/whatsappLeadTemperature.ts)
//
// Only the pure half is covered: everything after the model returns. That is where the
// interesting failures are, and it is the part that must never write junk — the column
// has a CHECK constraint, so an invented temperature would fail the whole conversation
// UPDATE and cost the row its state transition over a label.
// =================================================================================

const { parseTemperatureResponse } = await loadModule(
  'supabase/functions/_shared/whatsappLeadTemperature.ts', 'temperature'
);

section('temperature — well-formed responses');
check(
  'hot with a reason',
  parseTemperatureResponse('{"temperature":"hot","reason":"מבקש לקבוע פגישה"}'),
  { temperature: 'hot', reason: 'מבקש לקבוע פגישה' }
);
check(
  'wrapped in a code fence',
  parseTemperatureResponse('```json\n{"temperature":"warm","reason":"שואל מה כלול"}\n```').temperature,
  'warm'
);
check(
  'with a chatty preamble',
  parseTemperatureResponse('בוודאי! הנה הניתוח:\n{"temperature":"cold","reason":"מודה ומסיים"}').temperature,
  'cold'
);
check('case-insensitive', parseTemperatureResponse('{"temperature":"HOT","reason":"x"}').temperature, 'hot');

section('temperature — malformed responses must yield null, never junk');
for (const [name, input] of [
  ['a fourth temperature the model invented', '{"temperature":"boiling","reason":"x"}'],
  ['empty temperature', '{"temperature":"","reason":"x"}'],
  ['missing temperature', '{"reason":"x"}'],
  ['prose instead of JSON', 'הלקוח נשמע מעוניין מאוד'],
  ['broken JSON', '{"temperature":"hot",'],
  ['empty string', ''],
  ['a JSON array, not an object', '["hot"]'],
]) {
  check(name, parseTemperatureResponse(input).temperature, null);
}

section('temperature — the reason is display text, not free rein');
check('missing reason becomes null', parseTemperatureResponse('{"temperature":"hot"}').reason, null);
check(
  'a non-string reason is dropped, the rating survives',
  parseTemperatureResponse('{"temperature":"hot","reason":42}'),
  { temperature: 'hot', reason: null }
);
check(
  'an essay is capped — this renders on one line in a list',
  parseTemperatureResponse(`{"temperature":"hot","reason":"${'א'.repeat(500)}"}`).reason.length,
  200
);

section('days since — drives the follow-up queue ordering');
{
  const { daysSince } = await import(
    pathToFileURL(join(repoRoot, 'src/components/whatsapp/whatsappInboxShared.js')).href
  );
  const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
  check('today', daysSince(daysAgo(0)), 0);
  check('three days', daysSince(daysAgo(3)), 3);
  check('missing date', daysSince(null), null);
  check('garbage date', daysSince('not a date'), null);
  // Clock skew between the browser and the server must not render "לפני -1 ימים".
  check('a future timestamp clamps to 0', daysSince(daysAgo(-2)), 0);
}

// =================================================================================
// PART 6 — the "needs attention" queue (components/dashboard/NeedsAttentionCard.jsx)
//
// This merges three previously separate lists, so the failure modes are all about the
// seams: a lead counted twice under two reasons, someone who already signed being
// chased, or the urgent rows sorting to the bottom where nobody scrolls.
// =================================================================================

const { buildAttentionList } = await loadModule(
  'src/lib/needsAttention.js', 'attention'
);

const ago = (days) => new Date(Date.now() - days * 86400000).toISOString();

section('needs attention — who gets in');
{
  const list = buildAttentionList(
    [
      { id: "c1", phone: "0501111111", leadTemperature: "hot", leadTemperatureAt: ago(1), coupleNames: "חם" },
      { id: "c2", phone: "0502222222", state: "PRICELIST_SENT", lastBotMessageAt: ago(9), coupleNames: "שותק 9 ימים" },
      { id: "c3", phone: "0503333333", state: "PRICELIST_SENT", lastBotMessageAt: ago(2), coupleNames: "שותק יומיים" },
      { id: "c4", phone: "0504444444", state: "PRICELIST_SENT", lastBotMessageAt: ago(30), followupSentAt: ago(1), coupleNames: "כבר נדחף" },
      { id: "c5", phone: "0505555555", state: "AWAITING_DETAILS", lastBotMessageAt: ago(30), coupleNames: "עוד באמצע" },
      { id: "c6", phone: "0506666666", state: "AWAITING_DETAILS", lastBotMessageAt: ago(0), coupleNames: "נשאל היום" },
    ],
    []
  );
  const names = list.map((r) => r.name);
  check("a hot lead is included", names.includes("חם"), true);
  check("silent past a week is included", names.includes("שותק 9 ימים"), true);
  check("silent only two days is NOT chased yet", names.includes("שותק יומיים"), false);
  check("already nudged drops out of the queue", names.includes("כבר נדחף"), false);
  // Until 2026-09-15 this asserted the opposite — and that was the hole: a person the
  // bot asked 30 days ago and never heard from again was in no queue at all.
  check("stalled mid-conversation IS chased now", list.find((r) => r.name === "עוד באמצע")?.reason, "stalled_flow");
  check("asked today is not chased yet", names.includes("נשאל היום"), false);
}

section('needs attention — CRM leads, and not chasing closed ones');
{
  const list = buildAttentionList([], [
    { id: "l1", coupleNames: "ישן", status: "נשלחה הצעה", lastContactDate: ago(20) },
    { id: "l2", coupleNames: "טרי", status: "חדש", lastContactDate: ago(1) },
    { id: "l3", coupleNames: "חתם", status: "נסגר/חתימה", lastContactDate: ago(90) },
    { id: "l4", coupleNames: "חוזה", status: "חוזה", lastContactDate: ago(90) },
    { id: "l5", coupleNames: "לא רלוונטי", status: "לא רלוונטי", lastContactDate: ago(90) },
    // Nobody ever logged contact — must still surface rather than being invisible.
    { id: "l6", coupleNames: "בלי תאריך מגע", status: "חדש", updatedDate: ago(40) },
  ]);
  const names = list.map((r) => r.name);
  check("stale lead is included", names.includes("ישן"), true);
  check("recent lead is left alone", names.includes("טרי"), false);
  check("a signed couple is never chased", names.includes("חתם"), false);
  check("a contract is never chased", names.includes("חוזה"), false);
  check("a rejected lead is never chased", names.includes("לא רלוונטי"), false);
  check("no lastContactDate falls back to updatedDate", names.includes("בלי תאריך מגע"), true);
}

section('needs attention — a lead created from a conversation appears ONCE');
{
  // The exact case the merge exists for: the bot handled them, Daniel pressed "צור ליד",
  // and now the same couple exists on both sides.
  const list = buildAttentionList(
    [{ id: "c1", phone: "0501234567", leadTemperature: "hot", leadTemperatureAt: ago(2), coupleNames: "יעל ואורי" }],
    [{ id: "l1", coupleNames: "יעל ואורי", phoneNumber: "0501234567", status: "חדש", lastContactDate: ago(30) }]
  );
  check("counted once, not twice", list.length, 1);
  check("kept under the more urgent reason", list[0].reason, "hot");
}

section('needs attention — order decides who gets called');
{
  const list = buildAttentionList(
    [
      { id: "c1", phone: "1", state: "PRICELIST_SENT", lastBotMessageAt: ago(8), coupleNames: "שותק 8" },
      { id: "c2", phone: "2", state: "PRICELIST_SENT", lastBotMessageAt: ago(20), coupleNames: "שותק 20" },
      { id: "c3", phone: "3", leadTemperature: "hot", leadTemperatureAt: ago(0), coupleNames: "חם היום" },
    ],
    [{ id: "l1", coupleNames: "ליד ישן", phoneNumber: "9", status: "חדש", lastContactDate: ago(60) }]
  );
  check(
    "hot first, then longest-silent, CRM last",
    list.map((r) => r.name),
    ["חם היום", "שותק 20", "שותק 8", "ליד ישן"]
  );
}

section('needs attention — empty and missing inputs');
check("no data at all", buildAttentionList([], []).length, 0);
check("undefined inputs do not throw", buildAttentionList(undefined, undefined).length, 0);

// =================================================================================
// PART 7 — quiet hours hold instead of drop; nudge; digest; alerts (2026-09-15)
//
// Two real holes drove this: a customer answering the bot at 23:30 was dropped and
// stuck, and a night-time first message was never greeted. Everything below is the
// pure half of the fix; the sending half is guarded by the same rules as the live path.
// =================================================================================

section('gate — quiet hours no longer swallow intent');
{
  const q = { ...inquiryBase, inQuietHours: true };
  const held = decideBotReply({ ...q, bodyText: 'היי, כמה עולה צילום חתונה?' });
  check('inquiry at night → deferred, not dropped', [held.wouldReply, held.reason], [false, 'quiet_hours_deferred']);
  check('…and the intent is carried for the enqueue', held.intent.isInquiry, true);
  check('no intent at night → no_intent (the truth, not "quiet")', decideBotReply({ ...q, bodyText: 'היי' }).reason, 'no_intent');
  check('a vendor at night is still a vendor', decideBotReply({ ...q, bodyText: 'היי אני צלם, מה המחירים?' }).reason, 'no_intent');
  check('voice note at night is still not_text', decideBotReply({ ...q, bodyText: null, typeMessage: 'audioMessage' }).reason, 'not_text');
}

section('follow-up gate — quiet hours are checked LAST');
check('budget exhausted at night → too_many_questions, not quiet', decideBotFollowUp({ ...flowBase, inQuietHours: true, botMessagesSoFar: MAX_BOT_MESSAGES }).reason, 'too_many_questions');
check('otherwise quiet_hours = "everything passed, hold the reply"', decideBotFollowUp({ ...flowBase, inQuietHours: true }).reason, 'quiet_hours');

const { composeSends, DEFAULT_FLOW_NUDGE_TEXT } =
  await loadModule('supabase/functions/_shared/whatsappBotSend.ts', 'botsend3');

section('composeSends — the exact payload a deferred row carries');
check('greeting → one text', composeSends('greeting', { text: 'שלום' }), [{ type: 'text', text: 'שלום' }]);
check('empty greeting → nothing', composeSends('greeting', { text: '  ' }), []);
check('question → one text', composeSends('question', { text: 'מתי?' }), [{ type: 'text', text: 'מתי?' }]);
check('short price list with image → file only',
  composeSends('pricelist', { pricelistUrl: 'https://x/p.jpg', pricelistText: 'קצר' }),
  [{ type: 'file', url: 'https://x/p.jpg', caption: 'קצר', fileName: 'pricelist.jpg' }]);
check('long price list with image → file + text',
  composeSends('pricelist', { pricelistUrl: 'https://x/p.jpg', pricelistText: 'א'.repeat(1100) }).map((i) => i.type),
  ['file', 'text']);
check('price list without image → text only',
  composeSends('pricelist', { pricelistUrl: '', pricelistText: 'טקסט' }),
  [{ type: 'text', text: 'טקסט' }]);

// 2026-12-17: the price list may be a PDF. Green API picks image vs document by the file
// name's extension, so a PDF must never go out as 'pricelist.jpg'.
section('price list as a PDF — a file, then the text as its own message');
{
  const bs = await loadModule('supabase/functions/_shared/whatsappBotSend.ts', 'botsendpdf');
  const pdf = 'https://x.supabase.co/storage/v1/object/public/media-uploads/1-abc.pdf';
  check('a PDF never carries the text as its caption (short text too)', bs.planPricelistSend(pdf, 'קצר'),
    { imageUrl: pdf, caption: null, followUpText: 'קצר' });
  check('a PDF with a long text → the same: file, then the whole text', bs.planPricelistSend(pdf, 'א'.repeat(1100)).followUpText.length, 1100);
  check('a PDF and no text → the file alone', bs.planPricelistSend(pdf, ''), { imageUrl: pdf, caption: null, followUpText: null });
  check('an image is unchanged (text rides as the caption)', bs.planPricelistSend('https://x/p.jpg', 'קצר').caption, 'קצר');
  check('.PDF and ?query → still a PDF', [bs.isPdfUrl('https://x/A.PDF'), bs.isPdfUrl(pdf + '?t=1'), bs.isPdfUrl('https://x/p.jpg'), bs.isPdfUrl('')], [true, true, false, false]);
  check('the name the owner chose', bs.pricelistFileName(pdf, 'מחירון אווירה סטודיו'), 'מחירון אווירה סטודיו.pdf');
  check('typed with .pdf → not twice', bs.pricelistFileName(pdf, 'מחירון.pdf'), 'מחירון.pdf');
  check('empty → "מחירון.pdf"', bs.pricelistFileName(pdf, '  '), 'מחירון.pdf');
  check('characters a file name may not hold are removed', bs.pricelistFileName(pdf, 'אווירה / AVIRA: "2027"'), 'אווירה AVIRA 2027.pdf');
  check('at most 60 characters before .pdf', bs.pricelistFileName(pdf, 'א'.repeat(80)).length, 64);
  check('an image keeps its old name', bs.pricelistFileName('https://x/p.jpg', 'מחירון אווירה סטודיו'), 'pricelist.jpg');
  check('deferred row: file (named) + text', bs.composeSends('pricelist', { pricelistUrl: pdf, pricelistText: 'טקסט', pricelistFileName: 'מחירון אווירה סטודיו' }),
    [{ type: 'file', url: pdf, caption: null, fileName: 'מחירון אווירה סטודיו.pdf' }, { type: 'text', text: 'טקסט' }]);
  check('what the chat shows for the file message', [bs.pricelistPlaceholder(pdf), bs.pricelistPlaceholder('https://x/p.jpg')], ['[מחירון — PDF]', '[מחירון — תמונה]']);
  const manual = bs.planManualBotSend('pricelist', { greetingText: '', greetingTextAd: '', pricelistUrl: pdf, pricelistText: 'המחירון', pricelistFileName: 'מחירון אווירה סטודיו' }, { state: 'NEW' });
  check('the chat\'s 🤖 button: same two messages, same name', manual.sends.map((x) => x.type + ':' + (x.fileName || x.text)).join('|') + '|' + manual.nextState,
    'file:מחירון אווירה סטודיו.pdf|text:המחירון|PRICELIST_SENT');
  const set = await bs.loadBotSettings(fakeDb({ settingsRows: [{ key: 'whatsapp_pricelist_file_name', value: ' מחירון אווירה סטודיו ' }] }), 't1');
  check('the setting is read (trimmed)', set.pricelistFileName, 'מחירון אווירה סטודיו');
}

section('new settings — ad greeting, nudge text, digest hour');
{
  const none = await loadBotSettings(fakeDb({ settingsRows: [] }), 't1');
  check('ad greeting defaults empty (= use the regular one)', none.greetingTextAd, '');
  check('nudge text has a default — a nudge must never fail for want of words', none.flowNudgeText, DEFAULT_FLOW_NUDGE_TEXT);
  check('digest hour defaults to 8', none.digestHour, 8);
  for (const [value, expected] of [['6', 6], ['30', 23], ['-1', 0], ['abc', 8]]) {
    const s = await loadBotSettings(fakeDb({ settingsRows: settingRows({ whatsapp_digest_hour: value }) }), 't1');
    check(`digest hour ${JSON.stringify(value)} → ${expected}`, s.digestHour, expected);
  }
  const custom = await loadBotSettings(fakeDb({ settingsRows: settingRows({ whatsapp_flow_nudge_text: ' עדיין כאן ' }) }), 't1');
  check('custom nudge text is trimmed and kept', custom.flowNudgeText, 'עדיין כאן');
}

const { nextQuietHoursEnd } = await loadModule('supabase/functions/_shared/automationGuards.ts', 'guards');

section('nextQuietHoursEnd — when a held message goes out (Jerusalem, IDT = UTC+3 in September)');
{
  const win = { quiet_hours_enabled: true, quiet_hours_start: '22:00', quiet_hours_end: '08:00' };
  check('disabled → null', nextQuietHoursEnd({ ...win, quiet_hours_enabled: false }, new Date('2026-09-15T00:30:00Z')), null);
  check('misconfigured → null', nextQuietHoursEnd({ ...win, quiet_hours_end: 'x' }, new Date('2026-09-15T00:30:00Z')), null);
  check('03:30 local → today 08:00 local', nextQuietHoursEnd(win, new Date('2026-09-15T00:30:00Z'))?.toISOString(), '2026-09-15T05:00:00.000Z');
  check('23:00 local → tomorrow 08:00 local', nextQuietHoursEnd(win, new Date('2026-09-15T20:00:00Z'))?.toISOString(), '2026-09-16T05:00:00.000Z');
}

const { composeDigest } = await loadModule('supabase/functions/_shared/whatsappDigest.ts', 'digest');

section('daily digest — the morning message');
{
  const base = {
    newStrangers: 3, greetings: 2, pricelists: 1, hotLeads: ['נועה ואיתי'], waitingFollowUp: 4,
    stalledFlow: 1, mediaFromStrangers: 0, deferredPending: 0, inboundMessages: 12, botEnabled: true,
  };
  const t = composeDigest(base, '15/09/2026');
  check('names the hot lead', t.includes('נועה ואיתי'), true);
  check('no warning when the line is alive', t.includes('⚠️'), false);
  check('silent 24h → the disconnect warning', composeDigest({ ...base, inboundMessages: 0 }, 'x').includes('ייתכן שהחיבור לוואטסאפ נותק'), true);
  check('bot off is stated', composeDigest({ ...base, botEnabled: false }, 'x').includes('הבוט כבוי'), true);
  check('all zeros still produces a message', composeDigest({ ...base, newStrangers: 0, greetings: 0, pricelists: 0, hotLeads: [], waitingFollowUp: 0, stalledFlow: 0, inboundMessages: 0 }, 'x').length > 20, true);
  check('media count only when non-zero', t.includes('הודעה קולית'), false);
  check('media count shown when non-zero', composeDigest({ ...base, mediaFromStrangers: 2 }, 'x').includes('הודעה קולית'), true);
}

const { composeHotLeadAlert } = await loadModule('supabase/functions/_shared/whatsappStudioAlerts.ts', 'alerts');

section('hot-lead alert — what the owner reads');
{
  const t = composeHotLeadAlert({
    tenantId: 't', phone: '0501234567', reason: 'רוצה לקבוע פגישה',
    replyText: 'נשמע מעולה, מתי אפשר להיפגש?',
    conversation: { couple_names: 'דנה ורון', event_date: '2027-06-16', venue: 'אחוזה' },
  });
  check('names + why + the reply', ['דנה ורון', 'רוצה לקבוע פגישה', 'מתי אפשר להיפגש'].every((x) => t.includes(x)), true);
  check('falls back to the phone when nameless', composeHotLeadAlert({ tenantId: 't', phone: '0501234567', reason: null, replyText: null, conversation: {} }).includes('0501234567'), true);
}

const { isStalledInFlow } = await loadModule('supabase/functions/_shared/whatsappHousekeeping.ts', 'housekeeping');

section('stalled mid-flow — who gets the one-time nudge');
{
  const now = Date.now();
  const h = (n) => new Date(now - n * 3600000).toISOString();
  check('asked 30h ago, never answered', isStalledInFlow({ state: 'AWAITING_DETAILS', last_bot_message_at: h(30), last_inbound_at: h(31) }, now), true);
  check('asked 30h ago, no inbound at all', isStalledInFlow({ state: 'PARTIAL_DETAILS', last_bot_message_at: h(30), last_inbound_at: null }, now), true);
  check('asked 30h ago but they answered since', isStalledInFlow({ state: 'AWAITING_DETAILS', last_bot_message_at: h(30), last_inbound_at: h(2) }, now), false);
  check('asked 5h ago → too soon', isStalledInFlow({ state: 'AWAITING_DETAILS', last_bot_message_at: h(5), last_inbound_at: h(6) }, now), false);
  check('price list already sent → not in flow', isStalledInFlow({ state: 'PRICELIST_SENT', last_bot_message_at: h(30), last_inbound_at: h(31) }, now), false);
  check('never greeted → nothing to nudge', isStalledInFlow({ state: 'AWAITING_DETAILS', last_bot_message_at: null, last_inbound_at: h(31) }, now), false);
}

section('needs attention — media from a stranger, and stalled flows');
{
  const media = { id: 'm1', phone: '11', contactType: 'unknown', state: 'NEW', botLastDecision: 'not_text', botEnabled: true, lastInboundAt: ago(1), displayName: 'קול' };
  check('voice note from a stranger is in', buildAttentionList([media], []).map((r) => r.reason), ['media_from_stranger']);
  check('…not after 8 days', buildAttentionList([{ ...media, lastInboundAt: ago(8) }], []).length, 0);
  check('…not once a human took over', buildAttentionList([{ ...media, botEnabled: false }], []).length, 0);
  check('…not if the gate said something else', buildAttentionList([{ ...media, botLastDecision: 'no_intent' }], []).length, 0);

  const stalled = { id: 's1', phone: '12', contactType: 'unknown', state: 'PARTIAL_DETAILS', botEnabled: true, lastBotMessageAt: ago(2), lastInboundAt: ago(3), coupleNames: 'תקוע' };
  check('stalled mid-flow is in', buildAttentionList([stalled], []).map((r) => r.reason), ['stalled_flow']);
  check('…not if they answered after the bot', buildAttentionList([{ ...stalled, lastInboundAt: ago(1) }], []).length, 0);
  check('…not on the same day', buildAttentionList([{ ...stalled, lastBotMessageAt: ago(0) }], []).length, 0);
  check('after the nudge the detail says so', buildAttentionList([{ ...stalled, nudgeSentAt: ago(1) }], [])[0].detail.includes('תזכורת'), true);

  const order = buildAttentionList(
    [
      { id: 'c1', phone: '1', state: 'PRICELIST_SENT', lastBotMessageAt: ago(9), coupleNames: 'שותק' },
      stalled,
      media,
      { id: 'c3', phone: '3', leadTemperature: 'hot', leadTemperatureAt: ago(0), coupleNames: 'חם' },
    ],
    [{ id: 'l1', coupleNames: 'ליד ישן', phoneNumber: '9', status: 'חדש', lastContactDate: ago(60) }]
  );
  check('order: hot → media → silent → stalled → CRM', order.map((r) => r.reason), ['hot', 'media_from_stranger', 'silent_pricelist', 'stalled_flow', 'stale_lead']);
}

// =================================================================================
// PART 8 — "מצא מחליף" (src/lib/staffReplacement.js, 2026-09-15)
//
// Everyone in the role is pre-ticked; the only judgement is who NOT to pre-tick, and
// each of those must carry a reason the owner can read.
// =================================================================================

const { pickReplacementCandidates, buildTeamWithAssignment, namesBookedOnDate } =
  await loadModule('src/lib/staffReplacement.js', 'replacement');

section('replacement — who is pre-ticked');
{
  const staff = [
    { id: 'a', name: 'אבי', role: 'photographer', phoneNumber: '0501' },
    { id: 'b', name: 'בני', role: 'photographer', phoneNumber: '0502' },
    { id: 'c', name: 'גל', role: 'photographer', phoneNumber: null },
    { id: 'd', name: 'דנה', role: 'photographer', phoneNumber: '0504' },
    { id: 'e', name: 'עומר', role: 'photographer', phoneNumber: '0505' },
    { id: 'v', name: 'וידאו', role: 'videographer', phoneNumber: '0506' },
  ];
  const eventTeam = [{ role: 'photographer1', staffMemberName: 'אבי' }, { role: 'videographer', staffMemberName: 'וידאו' }];
  const eventsOnDate = [
    { id: 'this', date: '2027-06-16', team: eventTeam },
    { id: 'other', date: '2027-06-16', team: [{ role: 'photographer2', staffMemberName: 'דנה' }] },
    { id: 'another-day', date: '2027-06-17', team: [{ role: 'photographer1', staffMemberName: 'עומר' }] },
  ];
  const out = pickReplacementCandidates({
    staffMembers: staff, jobRole: 'photographer', eventTeam, eventsOnDate,
    eventId: 'this', eventDate: '2027-06-16', excludeName: 'בני',
  });
  const by = Object.fromEntries(out.map((c) => [c.staff.name, c]));
  check('only the role', Object.keys(by).sort(), ['אבי', 'בני', 'גל', 'דנה', 'עומר'].sort());
  check('already on this event → not ticked, says so', [by['אבי'].preselected, by['אבי'].reason], [false, 'כבר משובץ כאן']);
  check('the one who cancelled → not ticked', [by['בני'].preselected, by['בני'].reason], [false, 'זה מי שביטל']);
  check('no phone → not ticked', [by['גל'].preselected, by['גל'].reason], [false, 'אין טלפון']);
  check('booked on another event that day (other slot!) → not ticked', [by['דנה'].preselected, by['דנה'].reason], [false, 'משובץ באירוע אחר באותו יום']);
  check('booked on another DAY → ticked', [by['עומר'].preselected, by['עומר'].reason], [true, null]);
  check('booked names ignore the event itself', [...namesBookedOnDate(eventsOnDate, '2027-06-16', 'this')], ['דנה']);
}

section('replacement — assigning into a slot');
{
  const staff = { name: 'עומר', defaultRate: 1000, ratesByRole: [{ role: 'photographer2', rate: 1200 }] };
  const team = [
    { role: 'photographer1', staffMemberName: 'אבי', cost: 900, isPaid: true, progressStatus: 'done' },
    { role: 'photographer2', staffMemberName: 'בני', cost: 800, isPaid: false, progressStatus: 'pending' },
  ];
  const next = buildTeamWithAssignment(team, 'photographer2', staff);
  check('replaces the occupant of that slot', next.find((m) => m.role === 'photographer2').staffMemberName, 'עומר');
  check('per-slot rate wins over default', next.find((m) => m.role === 'photographer2').cost, 1200);
  check('default rate when no per-slot rate', buildTeamWithAssignment(team, 'photographer1', staff).find((m) => m.role === 'photographer1').cost, 1000);
  check('other slots untouched', next.find((m) => m.role === 'photographer1'), team[0]);
  check('input not mutated', team.find((m) => m.role === 'photographer2').staffMemberName, 'בני');
  check('fresh assignment is unpaid and pending', [next[1].isPaid, next[1].progressStatus], [false, 'pending']);
}
{
  // 2026-11-09: one person, one photo/video slot on an event — assigning someone already here MOVES him ("לחץ לשינוי
  // התפקיד" left him in both); "אין סטילס" (a mark, not a person) and the editor slot are left alone.
  const staff = { name: 'אבי', defaultRate: 900 };
  const team = [
    { role: 'photographer1', staffMemberName: 'אבי ', cost: 900 },
    { role: 'videographer', staffMemberName: 'רודי', cost: 1500 },
    { role: 'editor', staffMemberName: 'אבי', cost: 300 },
  ];
  const moved = buildTeamWithAssignment(team, 'photographer2', staff);
  check('change of role: out of צלם 1, into צלם 2 — the editor entry and the others stay', moved.map((m) => [m.role, m.staffMemberName.trim()]),
    [['videographer', 'רודי'], ['editor', 'אבי'], ['photographer2', 'אבי']]);
  const marks = [{ role: 'photographer1', staffMemberName: 'אין סטילס ' }];
  check('"אין סטילס" may be in both slots', buildTeamWithAssignment(marks, 'photographer2', { name: 'אין סטילס ' }).map((m) => m.role), ['photographer1', 'photographer2']);
}

// =================================================================================
// PART 9 — the follow-up queue (src/lib/followUpQueue.js, 2026-09-15)
// =================================================================================

const { isAwaitingFollowUp, isManuallyFlagged, followUpReferenceDate } =
  await loadModule('src/lib/followUpQueue.js', 'followup');

section('follow-up queue — bot path and manual flag');
{
  const botSilent = { state: 'PRICELIST_SENT', lastBotMessageAt: ago(3) };
  check('price list sent, silent → in', isAwaitingFollowUp(botSilent), true);
  check('…but they replied (rated) → out', isAwaitingFollowUp({ ...botSilent, leadTemperature: 'warm' }), false);
  check('…already nudged → out', isAwaitingFollowUp({ ...botSilent, followupSentAt: ago(1) }), false);
  check('threshold 2 days, silent 3 → in', isAwaitingFollowUp(botSilent, 2), true);
  check('threshold 5 days, silent 3 → not yet', isAwaitingFollowUp(botSilent, 5), false);
  check('mid-flow is not the queue', isAwaitingFollowUp({ state: 'AWAITING_DETAILS', lastBotMessageAt: ago(9) }), false);

  const manual = { state: 'NEW', followupFlaggedAt: ago(0) };
  check('flagged by hand → in, whatever the state', isAwaitingFollowUp(manual), true);
  check('flag ignores the day threshold — he asked for it now', isAwaitingFollowUp(manual, 5), true);
  check('flag older than the last nudge → out', isManuallyFlagged({ followupFlaggedAt: ago(5), followupSentAt: ago(1) }), false);
  check('re-flagged after a nudge → in again', isManuallyFlagged({ followupFlaggedAt: ago(0), followupSentAt: ago(1) }), true);
  check('reference date: price list for bot rows', followUpReferenceDate(botSilent), botSilent.lastBotMessageAt);
  check('reference date: the flag for manual rows', followUpReferenceDate(manual), manual.followupFlaggedAt);
  check('null-safe', isAwaitingFollowUp(null), false);
}

// =================================================================================
// PART 10 — money: the reports must add up (src/lib/profitCalculations.js, 2026-09-19)
//
// Not bot code, but this is the only test runner in the repo and these ~60 lines have
// now produced three production money bugs. The rule under test is one sentence:
// gross − VAT − crew cost = profit, from the numbers the screen shows.
// =================================================================================

const { calculateNetProfit } = await loadModule('src/lib/profitCalculations.js', 'profit');
const { getEventVatAmount, getEventTeamCost } = await loadModule('src/lib/financialCalculations.js', 'fin');

section('net profit — adds up, and ignores everything that made it not');
{
  const team = [{ role: 'photographer1', staffMemberName: 'אבי', cost: 1500 }, { role: 'videographer', staffMemberName: 'בני', cost: '2000' }];
  const e = { totalAmountGross: 11800, vatPercent: 18, team };
  check('VAT extracted from gross', getEventVatAmount(e), 1800);
  check('crew cost = the snapshot (strings too)', getEventTeamCost(e), 3500);
  check('profit = gross − VAT − crew', calculateNetProfit(e), 6500);

  const raisedRates = [{ name: 'אבי', ratesByRole: [{ role: 'photographer1', rate: 2500 }] }];
  check('a rate raised TODAY does not rewrite a past wedding', calculateNetProfit(e, raisedRates), 6500);
  check('a stale stored profit_net is ignored', calculateNetProfit({ ...e, profitNet: 1 }), 6500);
  check('stored VAT is the VAT used', calculateNetProfit({ ...e, vatAmount: 1700 }), 6600);
  check('VAT-exempt event (0%)', calculateNetProfit({ totalAmountGross: 10000, vatPercent: 0, team }), 6500);
  check('no team yet → profit is the pre-VAT price', calculateNetProfit({ totalAmountGross: 11800, vatPercent: 18 }), 10000);
  check('no price → 0', calculateNetProfit({ team }), 0);

  // The three months from the owner's screenshots: the summary must reconcile.
  const month = [
    { totalAmountGross: 12000, vatPercent: 18, team: [{ cost: 4400 }] },
    { totalAmountGross: 13700, vatPercent: 18, team: [{ cost: 5300 }] },
    { totalAmountGross: 12000, vatPercent: 18, team: [] },
  ];
  const sum = (f) => Math.round(month.reduce((s, x) => s + f(x), 0) * 100) / 100;
  check('Σprofit = Σgross − ΣVAT − Σexpenses, to the agora',
    sum(calculateNetProfit),
    Math.round((sum((x) => x.totalAmountGross) - sum(getEventVatAmount) - sum(getEventTeamCost)) * 100) / 100);
}

// =================================================================================
// PART 11 — lump-sum staff payments (src/lib/staffPaymentAllocation.js, 2026-09-20)
//
// The preview the owner confirms must match what record_staff_payment (0066) does:
// inside the period on screen, oldest first, stop at the first that doesn't fit, the
// rest is credit FOR THAT PERIOD. The first version (0065) closed against all history —
// his 6,000 for August landed on older months and August still read 7,200. The
// "older months are not touched" cases below exist because of that.
// =================================================================================

const { unpaidRowsForStaff, allocatePayment, creditByStaff, creditForExactPeriod, undoablePaymentIds, periodRange } =
  await loadModule('src/lib/staffPaymentAllocation.js', 'staffpay');

section('period range — the month on screen, or the year for "all months"');
check('August 2026', periodRange(2026, '7'), { from: '2026-08-01', to: '2026-08-31' });
check('February 2028 (leap)', periodRange(2028, '1'), { from: '2028-02-01', to: '2028-02-29' });
check('all months → the year', periodRange(2026, 'all'), { from: '2026-01-01', to: '2026-12-31' });

section("staff payments — the owner's own example: 7,200 owed for August, 6,000 paid");
{
  const ev = (id, date, extra = {}) => ({ id, date, coupleNames: id, team: [{ staffMemberName: 'רודי', role: 'photographer1', cost: 1800, ...extra }] });
  const events = [
    ev('d', '2026-08-27'), ev('a', '2026-08-20'), ev('c', '2026-08-26'), ev('b', '2026-08-24'),
    ev('july', '2026-07-10'),
    ev('paid', '2026-08-01', { isPaid: true }),
    ev('future', '2027-01-01'),
    { id: 'other', date: '2026-08-10', coupleNames: 'other', team: [{ staffMemberName: 'דרור', cost: 1200 }] },
    { id: 'free', date: '2026-08-11', coupleNames: 'free', team: [{ staffMemberName: 'רודי', cost: 0 }] },
  ];
  const august = periodRange(2026, '7');

  check('no period → everything unpaid, oldest first (July too)',
    unpaidRowsForStaff(events, 'רודי', '2026-09-20').map((r) => r.eventId), ['july', 'a', 'b', 'c', 'd']);
  const rows = unpaidRowsForStaff(events, 'רודי', '2026-09-20', august);
  check('August only — July is not in it', rows.map((r) => r.eventId), ['a', 'b', 'c', 'd']);
  check('…his, unpaid, costed, already happened', rows.length, 4);

  const p1 = allocatePayment({ amount: 6000, creditBefore: 0, rows });
  check('6,000 closes three August events', p1.covered.map((r) => r.eventId), ['a', 'b', 'c']);
  check('…applies 5,400', p1.applied, 5400);
  check('…keeps 600 as credit', p1.creditAfter, 600);
  check('…names the one still open', p1.firstUncovered.eventId, 'd');
  // What the card then says: 1,800 still open − 600 credit = 1,200 left.
  check('"נשאר לשלם" = open − credit = 1,200', 1800 - p1.creditAfter, 1200);

  const p2 = allocatePayment({ amount: 1200, creditBefore: 600, rows: rows.slice(3) });
  check('paying the 1,200 closes the last one', [p2.covered.length, p2.applied, p2.creditAfter], [1, 1800, 0]);

  check('too little for anything → all credit', allocatePayment({ amount: 1000, creditBefore: 0, rows }).creditAfter, 1000);
  check('more than the month → the surplus is credit', allocatePayment({ amount: 10000, creditBefore: 0, rows }).creditAfter, 2800);
  check('never skips ahead to a cheaper, newer event',
    allocatePayment({ amount: 2000, creditBefore: 0, rows: [{ eventId: 'big', cost: 2500 }, { eventId: 'small', cost: 1800 }] }).covered.length, 0);
  check('agorot do not drift', allocatePayment({ amount: 0.3, creditBefore: 0, rows: [{ eventId: 'x', cost: 0.1 }, { eventId: 'y', cost: 0.2 }] }).creditAfter, 0);
}

section('credit and undo are per period');
{
  const aug = periodRange(2026, '7');
  const sep = periodRange(2026, '8');
  const year = periodRange(2026, 'all');
  const payments = [
    { id: 'a1', staffMemberName: 'רודי', amount: 6000, appliedAmount: 5400, periodFrom: aug.from, periodTo: aug.to, createdAt: '2026-09-01T10:00:00Z' },
    { id: 'a2', staffMemberName: 'רודי', amount: 500, appliedAmount: 0, periodFrom: aug.from, periodTo: aug.to, createdAt: '2026-09-02T10:00:00Z' },
    { id: 's1', staffMemberName: 'רודי', amount: 2000, appliedAmount: 1800, periodFrom: sep.from, periodTo: sep.to, createdAt: '2026-09-03T10:00:00Z' },
    { id: 'old', staffMemberName: 'דרור', amount: 300, appliedAmount: 0, periodFrom: null, periodTo: null, createdAt: '2026-09-04T10:00:00Z' },
  ];
  check('August view: August credit only (+ undated legacy)', creditByStaff(payments, aug), { 'רודי': 1100, 'דרור': 300 });
  check('September view: not August\'s leftover', creditByStaff(payments, sep), { 'רודי': 200, 'דרור': 300 });
  check('year view: all of the year', creditByStaff(payments, year), { 'רודי': 1300, 'דרור': 300 });
  check('a new August payment starts from August credit only', creditForExactPeriod(payments, 'רודי', aug), 1100);
  check('a new September payment starts from September credit only', creditForExactPeriod(payments, 'רודי', sep), 200);
  check('a new payment for a fresh month starts from zero', creditForExactPeriod(payments, 'רודי', periodRange(2026, '9')), 0);
  check('undo: the latest of each person AND period, so fixing August does not need September undone',
    [...undoablePaymentIds(payments)].sort(), ['a2', 'old', 's1']);
}

// =================================================================================
// PART 12 — which replies get rated hot / warm / cold (shouldRateReply, 2026-09-23)
//
// The rating lived inside the bot's follow-up gate, which requires the bot to be ON in
// the conversation — and the bot is muted the moment the owner touches a chat. The 🔥
// chip stayed empty for two weeks. These cases pin the fix: "is the bot muted?" must
// never be part of the question.
// =================================================================================

const { shouldRateReply } = await loadModule('supabase/functions/_shared/whatsappIntent.ts', 'rate');

section('rating a reply to the price list');
{
  const base = { isInbound: true, isGroup: false, state: 'PRICELIST_SENT', contactType: 'unknown', typeMessage: 'textMessage', currentTemperature: null };
  check('a stranger replies to the price list → rated', shouldRateReply(base), true);
  check('…the input has no botEnabled at all, so a muted bot cannot block it', 'botEnabled' in base, false);
  check('became a lead ("צור ליד") → still rated', shouldRateReply({ ...base, contactType: 'lead' }), true);
  check('a signed client saying thanks → not a sales signal', shouldRateReply({ ...base, contactType: 'client' }), false);
  check('staff → no', shouldRateReply({ ...base, contactType: 'staff' }), false);
  check('a group → no', shouldRateReply({ ...base, isGroup: true }), false);
  check('the studio\'s own message → no', shouldRateReply({ ...base, isInbound: false }), false);
  check('price list not sent yet → no', shouldRateReply({ ...base, state: 'AWAITING_DETAILS' }), false);
  check('never greeted → no', shouldRateReply({ ...base, state: 'NEW' }), false);
  check('voice note / photo → no', shouldRateReply({ ...base, typeMessage: 'audioMessage' }), false);
  check('already hot → left alone', shouldRateReply({ ...base, currentTemperature: 'hot' }), false);
  check('warm is re-rated on the next reply', shouldRateReply({ ...base, currentTemperature: 'warm' }), true);
  check('cold is re-rated on the next reply', shouldRateReply({ ...base, currentTemperature: 'cold' }), true);
}

// =================================================================================
// PART 13 — menu badges: which page a notification lights up
// (src/lib/notificationCategories.js, 2026-09-24)
//
// The owner asked for "1 next to לידים when a contract is signed, the same for albums".
// The badge and the bell read the same rows; these pin the mapping and the two rules
// that keep them honest: only UNREAD rows count, and a type nobody mapped lights nothing.
// =================================================================================

const { navRouteForNotification, unreadCountsByRoute, unreadNotificationsForRoute } =
  await loadModule('src/lib/notificationCategories.js', 'notifcat');

section('menu badges — which page each notification belongs to');
{
  check('contract signed → לידים', navRouteForNotification('contract_signed'), '/Leads');
  check('hot lead → שיחות וואטסאפ (the merged chat, 2026-10-07)', navRouteForNotification('whatsapp_hot_lead'), '/chat');
  check('album round approved → הזמנות אלבומים', navRouteForNotification('album_round_approved'), '/AlbumOrders');
  check('album revision requested → הזמנות אלבומים', navRouteForNotification('album_revision_requested'), '/AlbumOrders');
  check('transfer proof uploaded → הזמנות אלבומים', navRouteForNotification('album_transfer_proof_uploaded'), '/AlbumOrders');
  check('staff answered availability → שיבוץ צוות', navRouteForNotification('staff_availability_response'), '/StaffScheduling');
  check('a failed backup lights no page', navRouteForNotification('monthly_backup_failed'), null);
  check('a failed alert lights no page', navRouteForNotification('contract_alert_delivery_failed'), null);
  check('missing type → null, not a crash', navRouteForNotification(undefined), null);

  const rows = [
    { id: 1, type: 'contract_signed', isRead: false },
    { id: 2, type: 'contract_signed', isRead: true },
    { id: 3, type: 'album_round_approved', isRead: false },
    { id: 4, type: 'album_transfer_proof_uploaded', isRead: false },
    { id: 5, type: 'monthly_backup_failed', isRead: false },
    { id: 6, type: 'whatsapp_hot_lead', isRead: false },
  ];
  const counts = unreadCountsByRoute(rows);
  check('לידים counts unread only', counts['/Leads'], 1);
  check('אלבומים counts both album types', counts['/AlbumOrders'], 2);
  check('וואטסאפ', counts['/chat'], 1);
  check('a page with nothing is absent, not 0', '/StaffScheduling' in counts, false);
  check('the failure is in no page count', Object.values(counts).reduce((a, b) => a + b, 0), 4);
  check('visiting אלבומים marks exactly its two rows', unreadNotificationsForRoute(rows, '/AlbumOrders').map((r) => r.id).join(','), '3,4');
  check('visiting a page with no mapping marks nothing', unreadNotificationsForRoute(rows, '/Payments').length, 0);
  check('empty list → empty counts', Object.keys(unreadCountsByRoute([])).length, 0);
}

// =================================================================================
// PART 14 — the control centre: the studio's own words, required details, question
// wording, message ceiling, nudge hours (2026-09-24)
//
// Every knob here used to be a constant. The one thing that must never change is the
// rule: without overrides the gate is exactly what it was, and a broken setting degrades
// to the old constant — never to "send to everyone".
// =================================================================================

const { detectLeadIntent: detectWithTerms, effectiveTerms, BUILTIN_TERMS, decideBotFollowUp: followUpMax, explainDecision } =
  await loadModule('supabase/functions/_shared/whatsappIntent.ts', 'intent2');
const { renderQuestion, parseJsonStringArray, parseRequiredFields, loadBotSettings: loadBotSettings2 } =
  await loadModule('supabase/functions/_shared/whatsappBotSend.ts', 'botsend2');
const { missingFields: missingWithRequired } = await loadModule('supabase/functions/_shared/whatsappLeadExtract.ts', 'extract2');
const { isStalledInFlow: stalledWith } = await loadModule('supabase/functions/_shared/whatsappHousekeeping.ts', 'housekeeping2');
const botTerms = await loadModule('src/lib/botTerms.js', 'botterms');

section("the studio's words — additions, switched-off built-ins, vendor veto");
{
  check('no overrides = the built-in lists, untouched', effectiveTerms().service.length, BUILTIN_TERMS.service.length);
  check('no overrides = same verdict as before', detectWithTerms('היי, כמה עולה צילום חתונה?').isInquiry, true);
  const noBuiltin = detectWithTerms('היי, כמה עולה אירוע קונספט?');
  check('a word nobody listed does not open the gate', noBuiltin.isInquiry, false);
  const withExtra = detectWithTerms('היי, כמה עולה אירוע קונספט?', { terms: { serviceExtra: ['אירוע קונספט'] } });
  check("the studio's own service word opens it", withExtra.isInquiry, true);
  check('…and is reported as the word that fired', withExtra.matchedService, 'אירוע קונספט');
  const off = detectWithTerms('כמה עולה צילום?', { terms: { disabled: ['צילום'] } });
  check('a switched-off built-in no longer matches', off.matchedService, null);
  check('…so the gate stays shut', off.isInquiry, false);
  const offFinal = detectWithTerms('כמה עולים מגנטים?', { terms: { disabled: ['מגנטימ'] } });
  check('switching off is compared after normalisation (final letters)', offFinal.matchedService, null);
  const veto = detectWithTerms('כמה עולה צילום חתונה? אני מנהל אולם', { terms: { vendorExtra: ['מנהל אולם'] } });
  check("the studio's own vendor word vetoes", veto.isInquiry, false);
  check('…and is reported', veto.matchedVendor, 'מנהל אולם');
  const self = detectWithTerms('אנחנו חוגגים בר מצווה לבן', { terms: { selfEventExtra: ['חוגגים'] } });
  check('an own self-event word stands alone', self.isInquiry, true);
  check('extras are deduped against built-ins', effectiveTerms({ serviceExtra: ['חתונה', 'חתונה'] }).service.length, BUILTIN_TERMS.service.length);
  check('blank / junk entries are ignored', effectiveTerms({ serviceExtra: ['', '   ', null] }).service.length, BUILTIN_TERMS.service.length);
}

section('settings parsing — broken values degrade to the old constants');
{
  check('JSON array parses', parseJsonStringArray('["a","b"]').join(','), 'a,b');
  check('broken JSON → nothing', parseJsonStringArray('[a,b').length, 0);
  check('a non-array → nothing', parseJsonStringArray('"x"').length, 0);
  check('empty string → nothing', parseJsonStringArray('').length, 0);
  check('dedupe + trim', parseJsonStringArray('[" a ","a",""]').join(','), 'a');
  check('required fields: a subset', parseRequiredFields('["venue","coupleNames"]').join(','), 'coupleNames,venue');
  check('required fields: unknown names ignored', parseRequiredFields('["venue","x"]').join(','), 'venue');
  check('required fields: only unknown → all four', parseRequiredFields('["x"]').length, 4);
  check('required fields: empty → all four', parseRequiredFields('').length, 4);
  const s = await loadBotSettings2(fakeDb({ settingsRows: settingRows({
    whatsapp_max_bot_messages: '9', whatsapp_nudge_after_hours: '0',
    whatsapp_terms_service_extra: '["בוק"]', whatsapp_terms_disabled: 'not json',
    whatsapp_required_fields: '["eventDate"]', whatsapp_question_text_one: '',
  }) }), 't1');
  check('maxBotMessages clamped to 6', s.maxBotMessages, 6);
  check('nudgeAfterHours clamped to 1', s.nudgeAfterHours, 1);
  check('service extra read', s.terms.serviceExtra.join(','), 'בוק');
  check('broken disabled list → empty', s.terms.disabled.length, 0);
  check('required fields read', s.requiredFields.join(','), 'eventDate');
  check('empty question template → default', s.questionTextOne.includes('{{missing}}'), true);
  const d = await loadBotSettings2(fakeDb({ settingsRows: [] }), 't1');
  check('no rows: maxBotMessages = 3 (the old constant)', d.maxBotMessages, 3);
  check('no rows: nudge after 24h (the old constant)', d.nudgeAfterHours, 24);
  check('no rows: all four details required', d.requiredFields.length, 4);
}

section('required details and the question wording');
{
  const details = { coupleNames: 'נועה ואיתי', eventDate: null, venue: null, guestCount: null };
  check('all four required → three missing', missingWithRequired(details).length, 3);
  check('only names required → nothing missing → price list', missingWithRequired(details, ['coupleNames']).length, 0);
  check('names + date required → date missing', missingWithRequired(details, ['coupleNames', 'eventDate']).join(','), 'תאריך האירוע');
  const tpl = { questionTextOne: 'חסר לנו רק {{missing}} 🙏', questionTextMany: 'חסרים:\n{{missing_list}}' };
  check('one missing → studio template', renderQuestion(['תאריך האירוע'], tpl), 'חסר לנו רק תאריך האירוע 🙏');
  check('several missing → bullet list', renderQuestion(['א', 'ב'], tpl), 'חסרים:\n• א\n• ב');
  check('template without its placeholder → default (never a question without the question)',
    renderQuestion(['תאריך האירוע'], { questionTextOne: 'תודה!', questionTextMany: 'x' }).includes('תאריך האירוע'), true);
  check('the screen preview renders the same', botTerms.renderQuestionPreview(['א', 'ב'], tpl), renderQuestion(['א', 'ב'], tpl));
  check('screen parseRequiredFields mirrors the server', botTerms.parseRequiredFields('["x"]').length, 4);
}

section('message ceiling and nudge hours');
{
  const base = { contactType: 'unknown', botEnabled: true, state: 'AWAITING_DETAILS', isGroup: false, typeMessage: 'textMessage', inQuietHours: false };
  check('default ceiling 3: third message hands off', followUpMax({ ...base, botMessagesSoFar: 3 }).reason, 'too_many_questions');
  check('ceiling 2: second already hands off', followUpMax({ ...base, botMessagesSoFar: 2, maxBotMessages: 2 }).reason, 'too_many_questions');
  check('ceiling 6: fifth still replies', followUpMax({ ...base, botMessagesSoFar: 5, maxBotMessages: 6 }).reason, 'ok');
  const now = Date.parse('2026-09-24T12:00:00Z');
  const c = { state: 'AWAITING_DETAILS', last_bot_message_at: '2026-09-24T04:00:00Z', last_inbound_at: null };
  check('8h of silence: not stalled at the default 24h', stalledWith(c, now), false);
  check('8h of silence: stalled when the studio set 6h', stalledWith(c, now, 6 * 3600 * 1000), true);
  check('8h of silence: not stalled at 72h', stalledWith(c, now, 72 * 3600 * 1000), false);
}

section('the trace — each step says what it saw');
{
  const input = { contactType: 'unknown', botEnabled: true, state: 'NEW', isGroup: false, typeMessage: 'textMessage', bodyText: 'היי, אני צלם, כמה אתם לוקחים על חתונה?', inQuietHours: false, alreadyDecidedToReply: false };
  const trace = explainDecision(input, decideBotReply(input));
  check('seven steps', trace.length, 7);
  check('stops at the intent step', trace.find((t) => t.status === 'stopped')?.step, 'intent');
  check('…naming the vendor word', trace.find((t) => t.step === 'intent').detail.includes('אני צלם'), true);
  check('later steps are skipped, not judged', trace.find((t) => t.step === 'quiet').status, 'skipped');
  const okInput = { ...input, bodyText: 'כמה עולה צילום חתונה?' };
  const okTrace = explainDecision(okInput, decideBotReply(okInput));
  check('a passing message passes every step', okTrace.every((t) => t.status === 'passed'), true);
  const nightInput = { ...okInput, inQuietHours: true };
  check('quiet hours is "held", not "stopped"', explainDecision(nightInput, decideBotReply(nightInput)).find((t) => t.step === 'quiet').status, 'held');
  const known = { ...okInput, contactType: 'client' };
  check('a known contact stops at step 2', explainDecision(known, decideBotReply(known)).find((t) => t.status === 'stopped')?.step, 'contact');
}

section('term warnings on the screen');
{
  const lists = { service: ['צלם'], inquiry: ['כמה'], selfEvent: [], vendor: ['אני צלם'] };
  check('short word warns', botTerms.termWarnings('כל', 'service', lists).length > 0, true);
  check('a service word as vendor warns', botTerms.termWarnings('צלם', 'vendor', lists).some((w) => w.includes('ספק')), true);
  check('a vendor word as service warns', botTerms.termWarnings('אני צלם', 'service', lists).some((w) => w.includes('ספק')), true);
  check('a plain new word: quiet', botTerms.termWarnings('מגנטים', 'service', lists).length, 0);
  check('serialize/parse round-trip', botTerms.parseTermList(botTerms.serializeTermList(['א', 'ב', 'א'])).join(','), 'א,ב');
}

// =================================================================================
// PART 15 — WhatsApp Pro stage 0: receipts, group names, quotes, chat ids, no double
// sends (_shared/whatsappStatus.ts, _shared/whatsapp.ts, _shared/retry.ts, 2026-10-05)
// =================================================================================

const ws = await loadModule('supabase/functions/_shared/whatsappStatus.ts', 'wstatus');
// 2026-10-09: the 24h-on-one-tick alert skips the team (the owner's private number too)
{
  const staff = new Set(['0500000101']);
  check('stuck alert: staff number skipped', ws.isStaffChat('972500000101@c.us', 'client', staff), true);
  check('stuck alert: staff contact type skipped', ws.isStaffChat('972500000000@c.us', 'staff', new Set()), true);
  check('stuck alert: a client still alerts', ws.isStaffChat('972521234567@c.us', 'client', staff), false);
}
const { resolveChatIdForSend } = await loadModule('supabase/functions/_shared/whatsapp.ts', 'wsend');
const { fetchWithRetry } = await loadModule('supabase/functions/_shared/retry.ts', 'wretry');

section('delivery receipts only move forward');
{
  check('sent < delivered < read', [ws.statusRank('sent'), ws.statusRank('delivered'), ws.statusRank('read')].join(','), '1,2,3');
  check('failures are terminal (9)', ['failed', 'noAccount', 'suspended', 'notInGroup', 'yellowCard'].every((x) => ws.statusRank(x) === 9), true);
  check('unknown status → 0, ignored', ws.statusRank('weird'), 0);
  check('first receipt is recorded', ws.shouldAdvance(null, 1), true);
  check('delivered after sent → advance', ws.shouldAdvance(1, 2), true);
  check('late "delivered" after "read" → kept as read', ws.shouldAdvance(3, 2), false);
  check('the same receipt twice → no change', ws.shouldAdvance(2, 2), false);
  check('failed after sent → advance', ws.shouldAdvance(1, 9), true);
  check('unknown never advances', ws.shouldAdvance(null, 0), false);
}

section('group title stays the group; the member is kept on the message');
{
  const sd = { chatName: 'צוות אווירה', sender: '972501234567@c.us', senderName: 'נטע', senderContactName: 'נטע צלמת' };
  check('group, inbound → group name', ws.pickDisplayName({ isInbound: true, isGroup: true, senderData: sd }), 'צוות אווירה');
  check('group, outbound → group name', ws.pickDisplayName({ isInbound: false, isGroup: true, senderData: sd }), 'צוות אווירה');
  check('private, inbound → phonebook name first', ws.pickDisplayName({ isInbound: true, isGroup: false, senderData: sd }), 'נטע צלמת');
  check('private, outbound → chatName only (never the studio)', ws.pickDisplayName({ isInbound: false, isGroup: false, senderData: { senderName: 'AVIRA', chatName: 'מיכל' } }), 'מיכל');
  const g = ws.groupSender({ isInbound: true, isGroup: true, senderData: sd });
  check('group member name', g.senderName, 'נטע צלמת');
  check('group member id', g.senderChatId, '972501234567@c.us');
  check('private chat → no sender stored', ws.groupSender({ isInbound: true, isGroup: false, senderData: sd }).senderName, null);
  check('our own message in a group → no sender', ws.groupSender({ isInbound: false, isGroup: true, senderData: sd }).senderName, null);
}

section('quotes and media');
{
  check('quoted reply id (documented shape)', ws.extractQuotedId({ typeMessage: 'quotedMessage', extendedTextMessageData: { text: 'x', stanzaId: '46618B98' } }), '46618B98');
  check('plain text → no quote', ws.extractQuotedId({ textMessageData: { textMessage: 'x' } }), null);
  check('jpeg → jpg', ws.mediaExtension('image/jpeg', 'IMG.JPG'), 'jpg');
  check('voice note ogg with codec → ogg', ws.mediaExtension('audio/ogg; codecs=opus', null), 'ogg');
  check('unknown mime → from file name', ws.mediaExtension('application/x-foo', 'contract.docx'), 'docx');
  check('nothing known → bin', ws.mediaExtension(null, null), 'bin');
  check('path starts with the tenant (the read policy keys on it)', ws.mediaPath('t1', 'c1', 'ABC/../x', 'jpg'), 't1/c1/ABC____x.jpg');
}

section('reply goes to the real chat id');
{
  check('Israeli local number → 972…@c.us (unchanged)', resolveChatIdForSend('050-123-4567'), '972501234567@c.us');
  check('a private chat id passes through', resolveChatIdForSend('447700900123@c.us'), '447700900123@c.us');
  check('a number from abroad is NOT re-prefixed with 972', resolveChatIdForSend('447700900123@c.us').startsWith('972'), false);
  check('a group id passes through', resolveChatIdForSend('120363041234567890@g.us'), '120363041234567890@g.us');
  check('old-style group id passes through', resolveChatIdForSend('972501234567-1600000000@g.us'), '972501234567-1600000000@g.us');
  check('an @lid id passes through', resolveChatIdForSend('123456789012345@lid'), '123456789012345@lid');
  check('garbage → null', resolveChatIdForSend('hello'), null);
}

section('a send is never repeated on an ambiguous failure');
{
  const realFetch = globalThis.fetch;
  const run = async (responses, opts) => {
    let calls = 0;
    globalThis.fetch = async () => {
      const r = responses[Math.min(calls, responses.length - 1)];
      calls++;
      if (r === 'throw') throw new Error('network');
      return new Response('{}', { status: r });
    };
    let threw = false, status = null;
    try { status = (await fetchWithRetry('https://x', { method: 'POST' }, opts)).status; } catch { threw = true; }
    return { calls, threw, status };
  };
  try {
    check('send: 500 → one attempt only', (await run([500, 200], { retryUnsafe: false })).calls, 1);
    check('send: network error → one attempt, error surfaces', JSON.stringify(await run(['throw', 200], { retryUnsafe: false })), JSON.stringify({ calls: 1, threw: true, status: null }));
    check('send: 429 (not accepted) → retried', (await run([429, 200], { retryUnsafe: false })).status, 200);
    check('calendar (default): 500 → still retried', (await run([500, 200])).calls, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
}

section('recordDeliveryStatus — one alert per failure, no downgrade');
{
  const db = { status: {}, notifications: [] };
  const fake = {
    from(table) {
      const q = { _t: table, _f: {} };
      q.select = () => q;
      q.eq = (k, v) => { q._f[k] = v; return q; };
      q.limit = () => Promise.resolve({ data: table === 'whatsapp_conversations' ? [{ display_name: 'שני וגל', matched_lead_id: 'L1' }] : [{ body_text: 'הגלריה מוכנה' }] });
      q.maybeSingle = () => Promise.resolve({ data: db.status[q._f.id_message] || null });
      q.upsert = (row) => { db.status[row.id_message] = row; return Promise.resolve({ error: null }); };
      q.insert = (row) => { db.notifications.push(row); return Promise.resolve({ error: null }); };
      return q;
    },
  };
  const p = (status) => ({ typeWebhook: 'outgoingMessageStatus', chatId: '972531234567@c.us', idMessage: 'M1', status, timestamp: 1727691478 });
  check('sent recorded', await ws.recordDeliveryStatus(fake, 't1', p('sent')), 'recorded');
  check('read recorded', await ws.recordDeliveryStatus(fake, 't1', p('read')), 'recorded');
  check('late delivered → stale, stays read', (await ws.recordDeliveryStatus(fake, 't1', p('delivered'))) + '/' + db.status.M1.status, 'stale/read');
  check('no alert for a normal delivery', db.notifications.length, 0);
  const f = (status) => ({ ...p(status), idMessage: 'M2' });
  await ws.recordDeliveryStatus(fake, 't1', f('sent'));
  await ws.recordDeliveryStatus(fake, 't1', f('noAccount'));
  await ws.recordDeliveryStatus(fake, 't1', f('failed'));
  check('a failure → exactly one bell notification', db.notifications.length, 1);
  check('…of a type the bell shows in red', db.notifications[0].type.endsWith('_failed'), true);
  check('…naming the couple and linking the lead', db.notifications[0].title.includes('שני וגל') && db.notifications[0].related_lead_id === 'L1', true);
  check('no idMessage → ignored', await ws.recordDeliveryStatus(fake, 't1', { status: 'sent' }), 'ignored');
}

section('media retention — 18 months (owner, 2026-10-05)');
{
  const now = Date.parse('2028-04-05T00:00:00Z');
  const cutoff = Date.parse(ws.mediaRetentionCutoff(now));
  const days = Math.round((now - cutoff) / 86400000);
  check('cutoff is 540 days back', days, 540);
  check('a file from 2026-10-05 is due by 2028-04-05', Date.parse('2026-10-05T00:00:00Z') < cutoff, true);
  check('a file from a year ago is kept', Date.parse('2027-04-05T00:00:00Z') < cutoff, false);
}

// =================================================================================
// PART 16 — "אווירה צ'אט" rules (src/lib/chatModel.js) and "הסר" detection
// (_shared/whatsappOptOut.ts), 2026-10-05
// =================================================================================

const cm = await loadModule('src/lib/chatModel.js', 'chatmodel');
const { detectOptOut } = await loadModule('supabase/functions/_shared/whatsappOptOut.ts', 'optout');

section('who is waiting for a reply');
{
  const base = { contactType: 'unknown', lastInboundAt: '2026-10-05T10:00:00Z', lastMessageAt: '2026-10-05T10:00:00Z' };
  check('they wrote last → needs reply', cm.needsReply(base), true);
  check('you answered after → no', cm.needsReply({ ...base, lastMessageAt: '2026-10-05T10:05:00Z' }), false);
  check('the bot answered after (its echo does not move lastMessageAt) → no', cm.needsReply({ ...base, lastBotMessageAt: '2026-10-05T10:01:00Z' }), false);
  check('the bot spoke before they wrote → still needs reply', cm.needsReply({ ...base, lastBotMessageAt: '2026-10-05T09:00:00Z' }), true);
  check('a group never "needs reply"', cm.needsReply({ ...base, contactType: 'group' }), false);
  check('staff / vendor / irrelevant → no', ['staff', 'vendor', 'irrelevant'].every((t) => !cm.needsReply({ ...base, contactType: t })), true);
  check('archived → no', cm.needsReply({ ...base, archivedAt: '2026-10-05T11:00:00Z' }), false);
  const now = Date.parse('2026-10-05T10:18:00Z');
  check('waiting label in minutes', cm.waitingLabel(base, now), 'מחכה 18 דק׳');
  check('over two hours → long wait', cm.isLongWait(base, Date.parse('2026-10-05T12:30:00Z')), true);
  check('3 days', cm.waitingLabel(base, Date.parse('2026-10-08T11:00:00Z')), 'מחכה 3 ימים');
}

section('stage — the CRM vocabulary; the CRM wins when there is a lead');
{
  check('the vocabulary is exactly leads.status', cm.STAGES.join('|'), 'חדש|נשלחה הצעה|פולו-אפ|נסגר/חתימה|חוזה|לא רלוונטי');
  check('linked lead → the lead\'s status', cm.effectiveStage({ contactType: 'lead', matchedLeadId: 'L1', leadStage: 'חדש' }, { status: 'חוזה' }), 'חוזה');
  check('no lead → the conversation\'s own stage', cm.effectiveStage({ contactType: 'unknown', leadStage: 'פולו-אפ' }, null), 'פולו-אפ');
  check('bot sent the price list → shown as "נשלחה הצעה" (nothing written)', cm.effectiveStage({ contactType: 'unknown', state: 'PRICELIST_SENT' }, null), 'נשלחה הצעה');
  check('a stranger with nothing else → "חדש"', cm.effectiveStage({ contactType: 'unknown' }, null), 'חדש');
  check('staff has no stage', cm.effectiveStage({ contactType: 'staff' }, null), null);
  check('a change goes to the CRM only when linked', cm.stageTarget({ matchedLeadId: 'L1' }) + '/' + cm.stageTarget({}), 'lead/conversation');
}

section('boxes');
{
  const list = [
    { id: 'a', contactType: 'unknown', lastInboundAt: '2026-10-05T10:00:00Z', lastMessageAt: '2026-10-05T10:00:00Z' },
    { id: 'b', contactType: 'group' },
    { id: 'c', contactType: 'staff' },
    { id: 'd', contactType: 'client', archivedAt: '2026-10-01T00:00:00Z' },
    { id: 'e', contactType: 'past_client', optedOutAt: '2026-10-02T00:00:00Z' },
    { id: 'f', contactType: 'lead', state: 'PRICELIST_SENT' },
  ];
  const ctx = { unread: { a: 2 }, labelsByConv: { f: ['L9'] }, followUpAfterDays: 0 };
  const counts = cm.boxCounts(list, ctx, ['L9']);
  check('"שיחות" = every type but groups, no archive (2026-10-12, like WhatsApp)', counts.all, 4);
  check('archive box', counts.archive, 1);
  check('archived chats are in no other box', cm.matchesBox(list[3], 'client', ctx), false);
  check('clients include past clients', counts.client, 1);
  check('needs reply', counts.needs, 1);
  check('unread', counts.unread, 1);
  check('label box', counts['label:L9'], 1);
  check('opted out box', counts.optedout, 1);
  check('follow-up: price list sent, no reply', cm.matchesBox(list[5], 'followup', ctx), true);
  check('…but never someone who asked to be removed', cm.matchesBox({ ...list[5], optedOutAt: 'x' }, 'followup', ctx), false);
}

section('sort, search, templates');
{
  const s = cm.sortConversations([
    { id: 'old', lastMessageAt: '2026-10-01T00:00:00Z' },
    { id: 'new', lastMessageAt: '2026-10-05T00:00:00Z' },
    { id: 'pinned', lastMessageAt: '2026-09-01T00:00:00Z', pinnedAt: '2026-10-02T00:00:00Z' },
  ]).map((c) => c.id).join(',');
  check('pinned first, then newest', s, 'pinned,new,old');
  const c = { phone: '0544251272', chatId: '972544251272@c.us', displayName: 'נועה', coupleNames: 'נועה ואיתי' };
  check('number as WhatsApp shows it', cm.matchesSearch(c, '+972 54-425-1272'), true);
  check('local number', cm.matchesSearch(c, '054-425'), true);
  check('name', cm.matchesSearch(c, 'איתי'), true);
  check('no match', cm.matchesSearch(c, 'דנה'), false);
  check('template fills from the lead', cm.renderTemplate('היי {{names}}, {{venue}}', c, { coupleNames: 'נועה ואיתי', venueName: 'אולם הגפן' }), 'היי נועה ואיתי, אולם הגפן');
  check('unknown values stay visible, never a hole', cm.renderTemplate('{{event_date}}', {}, null), '[תאריך]');
}

section('undo reverses exactly what was changed');
{
  check('type', JSON.stringify(cm.reverseOf({ action: 'set_type', conversationId: 'c1', before: { contactType: 'unknown', contactTypeManualAt: null } })), JSON.stringify({ kind: 'conversation', id: 'c1', values: { contactType: 'unknown', contactTypeManualAt: null } }));
  check('stage on a linked lead goes back to the CRM', cm.reverseOf({ action: 'set_stage', conversationId: 'c1', before: { leadId: 'L1', leadStatus: 'חדש' } }).kind, 'lead');
  check('stage on the conversation only', JSON.stringify(cm.reverseOf({ action: 'set_stage', conversationId: 'c1', before: { leadStage: null } }).values), JSON.stringify({ leadStage: null }));
  check('label added → removed', cm.reverseOf({ action: 'label_add', conversationId: 'c1', after: { labelId: 'L' } }).kind, 'label_remove');
  check('label removed → added back', cm.reverseOf({ action: 'label_remove', conversationId: 'c1', before: { labelId: 'L' } }).kind, 'label_add');
  check('archive restored', JSON.stringify(cm.reverseOf({ action: 'archive', conversationId: 'c1', before: { archivedAt: null } }).values), JSON.stringify({ archivedAt: null }));
  check('unknown action → nothing', cm.reverseOf({ action: 'note' }), null);
}

section('"הסר" — only unambiguous requests');
{
  for (const t of ['הסר', 'הסר.', 'הסירו', ' STOP ', 'תסירו אותי בבקשה', 'תפסיקו לשלוח לי הודעות', 'אפשר להוריד אותי מהרשימה? תורידו אותי מהרשימה']) {
    check(`opt-out: "${t}"`, detectOptOut(t), true);
  }
  for (const t of ['לא מעוניינים, תודה', 'איך מסירים את הכתם מהשמלה?', 'אפשר להסיר את התמונה הזו מהאלבום?', 'נשמח לשמוע מחירים', '', null]) {
    check(`not an opt-out: "${t}"`, detectOptOut(t), false);
  }
}

// =================================================================================
// PART 17 — which device gets which notification (_shared/pushPrefs.ts, 2026-10-05)
// =================================================================================

const pp = await loadModule('supabase/functions/_shared/pushPrefs.ts', 'pushprefs');
const screenPush = await loadModule('src/lib/pushPrefs.js', 'screenpush');

section('notification switches');
{
  const t0 = Date.parse('2026-10-05T10:00:00Z');
  check('defaults: a lead at noon → notify', pp.shouldNotify({}, 'lead', '12:00', t0), true);
  check('defaults: groups are off', pp.shouldNotify({}, 'group', '12:00', t0), false);
  check('defaults: vendors / irrelevant off', pp.shouldNotify({}, 'other', '12:00', t0), false);
  check('switched off by the owner', pp.shouldNotify({ client: false }, 'client', '12:00', t0), false);
  check('night 22:00–07:00 → quiet at 23:30', pp.shouldNotify({}, 'lead', '23:30', t0), false);
  check('…and at 06:59', pp.shouldNotify({}, 'lead', '06:59', t0), false);
  check('…but not at 07:00', pp.shouldNotify({}, 'lead', '07:00', t0), true);
  check('night switched off → notify at 23:30', pp.shouldNotify({ night: { enabled: false } }, 'lead', '23:30', t0), true);
  check('muted until later → quiet', pp.shouldNotify({ muteUntil: '2026-10-05T11:00:00Z' }, 'hot', '12:00', t0), false);
  check('mute expired → notify', pp.shouldNotify({ muteUntil: '2026-10-05T09:00:00Z' }, 'hot', '12:00', t0), true);
  check('a broken prefs value falls back to defaults', pp.shouldNotify('garbage', 'lead', '12:00', t0), true);
  check('a broken night time falls back', pp.mergePrefs({ night: { start: '25' } }).night.start, '22:00');
  check('daytime window (13:00–14:00)', pp.inWindow('13:30', '13:00', '14:00') && !pp.inWindow('14:00', '13:00', '14:00'), true);
  check('categories by contact type', ['unknown', 'lead', 'client', 'past_client', 'staff', 'group', 'vendor', 'irrelevant'].map(pp.categoryForContactType).join(','), 'lead,lead,client,client,staff,group,other,other');
  check('the screen\'s defaults match the server\'s', JSON.stringify(screenPush.DEFAULT_PREFS), JSON.stringify(pp.DEFAULT_PREFS));
  check('the screen shows a switch for every category', screenPush.PREF_ROWS.map((r) => r[0]).sort().join(','), ['lead', 'hot', 'client', 'staff', 'group', 'other', 'delivery'].sort().join(','));
}

section('"טופל" — out of "דורש מענה" until they write again');
{
  const c = { contactType: 'client', lastInboundAt: '2026-10-05T10:00:00Z', lastMessageAt: '2026-10-05T10:00:00Z' };
  check('"תודה" from a client → needs reply by the rule', cm.needsReply(c), true);
  check('marked handled after it → not', cm.needsReply({ ...c, handledAt: '2026-10-05T10:05:00Z' }), false);
  check('they write again after the mark → back in', cm.needsReply({ ...c, handledAt: '2026-10-05T10:05:00Z', lastInboundAt: '2026-10-05T11:00:00Z', lastMessageAt: '2026-10-05T11:00:00Z' }), true);
  check('undo restores the previous mark', JSON.stringify(cm.reverseOf({ action: 'handled', conversationId: 'c1', before: { handledAt: null } }).values), JSON.stringify({ handledAt: null }));
}

section('"is that date free?" — finding the event date');
{
  const today = new Date(2026, 9, 5); // 5 Oct 2026
  check('30/6/27', cm.findDatesInText('אנחנו מתחתנים ב-30/6/27 באולם', today).join(), '2027-06-30');
  check('30.6.2027', cm.findDatesInText('תאריך 30.6.2027', today).join(), '2027-06-30');
  check('"30 ביוני" without a year → next June', cm.findDatesInText('מתחתנים 30 ביוני', today).join(), '2027-06-30');
  check('"16 ליוני 2027"', cm.findDatesInText('בעזרת השם 16 ליוני 2027', today).join(), '2027-06-16');
  check('"12.12" without a year → this December', cm.findDatesInText('האירוע ב-12.12', today).join(), '2026-12-12');
  check('a price is not a date', cm.findDatesInText('החבילה עולה 5.500 ש"ח', today).length, 0);
  check('a time is not a date', cm.findDatesInText('נדבר ב-14.30', today).length, 0);
  check('a phone number is not a date', cm.findDatesInText('0544251272', today).length, 0);
  check('a past date is ignored', cm.findDatesInText('התחתנו ב-1/1/25', today).length, 0);
  check('31/2 does not exist', cm.findDatesInText('31/2/27', today).length, 0);
  const msgs = [
    { kind: 'message', direction: 'inbound', bodyText: 'היי, מתחתנים ב-1/7/27' },
    { kind: 'message', direction: 'outbound_human', bodyText: 'יש לנו 30/6/27 פנוי' },
    { kind: 'message', direction: 'inbound', bodyText: 'סליחה, התכוונו ל-30/6/27' },
  ];
  check('the newest date the CUSTOMER wrote (not ours)', JSON.stringify(cm.eventDateFor({}, null, msgs, today)), JSON.stringify({ date: '2027-06-30', source: 'message' }));
  check('the CRM lead wins', cm.eventDateFor({ eventDate: '2027-05-01' }, { eventDate: '2027-08-08' }, msgs, today).source, 'lead');
  check('then what the bot collected', cm.eventDateFor({ eventDate: '2027-05-01' }, null, msgs, today).date, '2027-05-01');
  check('no date anywhere → null', cm.eventDateFor({}, null, [], today), null);
  check('"מחכה עכשיו" instead of "0 דק׳"', cm.waitingLabel({ contactType: 'lead', lastInboundAt: '2026-10-05T10:00:00Z', lastMessageAt: '2026-10-05T10:00:00Z' }, Date.parse('2026-10-05T10:00:20Z')), 'מחכה עכשיו');
}

// =================================================================================
// PART 18 — who may create a new studio (_shared/permissions.ts, SEC-02, 2026-10-06)
// =================================================================================

const perms = await loadModule('supabase/functions/_shared/permissions.ts', 'permissions');

section('create-tenant: only the platform studio owner');
{
  const P = perms.PLATFORM_TENANT_ID;
  const other = '43bf2f6b-0000-0000-0000-000000000000';
  check('platform owner may', perms.canCreateTenant({ role: 'owner', tenant_id: P }, P), true);
  check('owner of another studio may not', perms.canCreateTenant({ role: 'owner', tenant_id: other }, P), false);
  check('platform admin may not', perms.canCreateTenant({ role: 'admin', tenant_id: P }, P), false);
  check('platform studio_manager may not', perms.canCreateTenant({ role: 'studio_manager', tenant_id: P }, P), false);
  check('no profile may not', perms.canCreateTenant(null, P), false);
  check('empty platform id → nobody', perms.canCreateTenant({ role: 'owner', tenant_id: '' }, ''), false);
  check('platform id is the real studio', P, '708d9428-f1df-4b8f-86c5-4ef84a161f2b');
}

section('user management hierarchy (SEC-03): only an owner touches owners and admins');
{
  const { canManageUser: m, canAssignRole: a } = perms;
  check('owner manages owner', m('owner', 'owner'), true);
  check('owner manages admin', m('owner', 'admin'), true);
  check('admin manages photographer', m('admin', 'photographer'), true);
  check('studio_manager manages lead_coordinator', m('studio_manager', 'lead_coordinator'), true);
  check('admin may not touch owner', m('admin', 'owner'), false);
  check('admin may not touch another admin', m('admin', 'admin'), false);
  check('studio_manager may not touch admin', m('studio_manager', 'admin'), false);
  check('photographer manages nobody', m('photographer', 'editor'), false);
  check('lead_coordinator manages nobody', m('lead_coordinator', 'photographer'), false);
  check('owner assigns owner', a('owner', 'owner'), true);
  check('owner assigns studio_manager', a('owner', 'studio_manager'), true);
  check('admin assigns editor', a('admin', 'editor'), true);
  check('admin may not assign owner', a('admin', 'owner'), false);
  check('admin may not assign admin', a('admin', 'admin'), false);
  check('studio_manager may not assign studio_manager', a('studio_manager', 'studio_manager'), false);
}

// =================================================================================
// PART 19 — private signed contracts: finding the file behind the stored link (PII-02)
// =================================================================================

const scServer = await loadModule('supabase/functions/_shared/signedContract.ts', 'signedcontract');
const scScreen = await loadModule('src/lib/signedContractPath.js', 'signedcontractpath');

section('signed contract link → storage path (server and screen agree)');
{
  const ours = 'https://yzurelfhjkgqrluifszz.supabase.co/storage/v1/object/public/signed-contracts/0f6c1b2e-1111-2222-3333-444455556666/signed-contract.pdf';
  const cases = [
    ['our public link', ours, '0f6c1b2e-1111-2222-3333-444455556666/signed-contract.pdf'],
    ['already a signed link', ours.replace('/public/', '/sign/') + '?token=abc', '0f6c1b2e-1111-2222-3333-444455556666/signed-contract.pdf'],
    ['legacy Base44 link stays foreign', 'https://base44.app/api/apps/x/files/mp/abc.pdf', null],
    ['another bucket is not ours', 'https://x.supabase.co/storage/v1/object/public/media-uploads/a/b.pdf', null],
    ['path traversal refused', 'https://x.supabase.co/storage/v1/object/public/signed-contracts/../album-files/x', null],
    ['empty', '', null],
    ['null', null, null],
  ];
  for (const [name, url, want] of cases) {
    check(`server: ${name}`, scServer.contractPathFromUrl(url), want);
    check(`screen: ${name}`, scScreen.contractPathFromUrl(url), want);
  }
}

section('signedContractUrl: what the couple gets');
{
  const calls = [];
  const fake = (result) => ({ storage: { from: (b) => ({ createSignedUrl: async (p, s) => { calls.push([b, p, s]); return result; } }) } });
  const ours = 'https://x.supabase.co/storage/v1/object/public/signed-contracts/L1/signed-contract.pdf';
  check('our file → signed link', await scServer.signedContractUrl(fake({ data: { signedUrl: 'SIGNED' } }), ours, 3600), 'SIGNED');
  check('asked the right bucket/path/expiry', JSON.stringify(calls[0]), JSON.stringify(['signed-contracts', 'L1/signed-contract.pdf', 3600]));
  check('signing failed → null (never the permanent link)', await scServer.signedContractUrl(fake({ error: { message: 'x' } }), ours), null);
  check('foreign link → unchanged', await scServer.signedContractUrl(fake({}), 'https://base44.app/f.pdf'), 'https://base44.app/f.pdf');
  check('no link → null', await scServer.signedContractUrl(fake({}), null), null);
}

// =================================================================================
// PART 20 — contract HTML: images in the signed-PDF template (PII-03, 2026-10-06)
// (the HTML cleaning itself needs a browser DOM — verified in the browser against staging)
// =================================================================================

const sanit = await loadModule('src/lib/sanitizeHtml.js', 'sanitizehtml');

section('safeImageSrc: only image data URLs and https');
{
  check('studio signature (data:image/png)', sanit.safeImageSrc('data:image/png;base64,iVBOR'), 'data:image/png;base64,iVBOR');
  check('https logo', sanit.safeImageSrc('https://x.supabase.co/logo.png'), 'https://x.supabase.co/logo.png');
  check('javascript: refused', sanit.safeImageSrc('javascript:alert(1)'), '');
  check('attribute break-out refused', sanit.safeImageSrc('x" onerror="alert(1)'), '');
  check('http refused', sanit.safeImageSrc('http://x/y.png'), '');
  check('data:text/html refused', sanit.safeImageSrc('data:text/html;base64,PHNjcmlwdD4='), '');
  check('empty / not a string', [sanit.safeImageSrc(''), sanit.safeImageSrc(null)], ['', '']);
  check('empty HTML stays empty', sanit.sanitizeContractHtml(null), '');
}

// =================================================================================
// PART 21 — who an automation goes to: "בחירת אנשי צוות" (AUTO-03, 2026-10-06)
// =================================================================================

const guards = await loadModule('supabase/functions/_shared/automationGuards.ts', 'guards21');

section('selected staff = the ONLY recipients; none selected = everyone');
{
  const sel = { selected_staff_ids: ['s1', 's2'] };
  check('nobody ticked → s1 gets it', guards.isStaffSelectedForAutomation({ selected_staff_ids: [] }, 's1'), true);
  check('field missing → s1 gets it', guards.isStaffSelectedForAutomation({}, 's1'), true);
  check('ticked s1 → s1 gets it', guards.isStaffSelectedForAutomation(sel, 's1'), true);
  check('ticked s1,s2 → s3 does NOT get it', guards.isStaffSelectedForAutomation(sel, 's3'), false);
  check('no automation → everyone', guards.isStaffSelectedForAutomation(null, 's1'), true);
}

// =================================================================================
// PART 22 — "הסר" is respected by every automated / bulk send (AUTO-07, 2026-10-06)
// =================================================================================

const oo = await loadModule('supabase/functions/_shared/whatsappOptOut.ts', 'optout22');
const fq22 = await loadModule('src/lib/followUpQueue.js', 'followup22');

section('opt-out list: matching a lead/event phone to the conversation that wrote "הסר"');
{
  const list = oo.buildOptOutList([
    { phone: '0501234567', chat_id: '972501234567@c.us' },
    { phone: null, chat_id: '447700900123@c.us' },           // a number from abroad
    { phone: null, chat_id: '972521112233@c.us' },           // phone column empty
  ]);
  check('same local number', oo.isOptedOut(list, '0501234567'), true);
  check('with dashes / spaces', oo.isOptedOut(list, '050-123 4567'), true);
  check('international form', oo.isOptedOut(list, '+972 50 123 4567'), true);
  check('digits only 972…', oo.isOptedOut(list, '972501234567'), true);
  check('chat id', oo.isOptedOut(list, '972501234567@c.us'), true);
  check('abroad number by digits', oo.isOptedOut(list, '447700900123'), true);
  check('phone column empty → matched through chat id', oo.isOptedOut(list, '0521112233'), true);
  check('someone else', oo.isOptedOut(list, '0509999999'), false);
  check('empty phone', oo.isOptedOut(list, ''), false);
  check('no list (test phone / dry run) → never blocks', oo.isOptedOut(null, '0501234567'), false);
  check('reason text', oo.OPTED_OUT_REASON.includes('הסר'), true);
}

section('follow-up queue never offers someone who wrote "הסר"');
{
  const base = { state: 'PRICELIST_SENT', lastBotMessageAt: '2026-09-01T10:00:00Z' };
  check('normal → in the queue', fq22.isAwaitingFollowUp(base, 0), true);
  check('opted out → not in the queue', fq22.isAwaitingFollowUp({ ...base, optedOutAt: '2026-10-01T10:00:00Z' }, 0), false);
  check('opted out beats a manual flag', fq22.isAwaitingFollowUp({ ...base, followupFlaggedAt: '2026-10-02T10:00:00Z', optedOutAt: '2026-10-01T10:00:00Z' }, 0), false);
}

// =================================================================================
// PART 23 — a queued reminder is re-checked when it is approved (AUTO-19, 2026-10-06)
// =================================================================================

const g23 = await loadModule('supabase/functions/_shared/automationGuards.ts', 'guards23');

section('queued reminder still due at approval time?');
{
  const now = new Date('2026-10-06T10:00:00Z');
  const q = (row) => g23.staleReasonFromRows('questionnaire_reminder', row, now);
  const p = (row) => g23.staleReasonFromRows('payment_reminder', row, now);
  check('questionnaire: still due', q({ event_date: '2026-10-20' }), null);
  check('questionnaire: filled in meanwhile', q({ event_date: '2026-10-20', production_form_filled_at: '2026-10-05T09:00:00Z' }), 'השאלון כבר מולא');
  check('questionnaire: reminded 1 day ago', q({ event_date: '2026-10-20', questionnaire_reminder_sent_at: '2026-10-05T10:00:00Z' }), 'כבר נשלחה תזכורת בימים האחרונים');
  check('questionnaire: reminded 4 days ago → due', q({ event_date: '2026-10-20', questionnaire_reminder_sent_at: '2026-10-02T09:00:00Z' }), null);
  check('questionnaire: event passed', q({ event_date: '2026-10-05' }), 'האירוע כבר עבר');
  check('questionnaire: lead deleted', q(null), 'הליד כבר לא קיים');
  check('payment: not paid → due', p({ client_payment_status: 'Pending' }), null);
  check('payment: paid meanwhile', p({ client_payment_status: 'Paid' }), 'כבר שולם');
  check('payment: event deleted', p(null), 'האירוע כבר לא קיים');
  check('other types are not re-checked', g23.staleReasonFromRows('album_reminder', null, now), null);
}

// =================================================================================
// PART 24 — a pause between messages sent in a row (AUTO-12, 2026-10-06)
// =================================================================================

const wa24 = await loadModule('supabase/functions/_shared/whatsapp.ts', 'wa24');

section('pacing: the first message never waits, the next ones wait 1.2–2.0s');
{
  const t = 1_000_000;
  check('first send of the invocation → no wait', wa24.msToWaitBeforeSend(t, 0, 500), 0);
  check('right after a send, no jitter → 1200ms', wa24.msToWaitBeforeSend(t, t, 0), 1200);
  check('right after a send, max jitter → 2000ms', wa24.msToWaitBeforeSend(t, t, 800), 2000);
  check('jitter is capped', wa24.msToWaitBeforeSend(t, t, 99999), 2000);
  check('half a second later → the rest', wa24.msToWaitBeforeSend(t + 500, t, 0), 700);
  check('long after → no wait', wa24.msToWaitBeforeSend(t + 5000, t, 800), 0);
}

// =================================================================================
// PART 25 — Google Calendar create-lock (AUTO-01/05, 2026-10-06)
// =================================================================================

const gcs = await loadModule('supabase/functions/_shared/googleCalendarSync.ts', 'gcs25');

section('create-lock: in progress vs. left behind by a crashed run');
{
  const now = 1_800_000_000_000;
  check('a real Google id is not a lock', gcs.isCreateLock('abc123'), false);
  check('no id is not a lock', gcs.isCreateLock(null), false);
  check('creating_<ms> is a lock', gcs.isCreateLock(`creating_${now}`), true);
  check('lock from 1 minute ago → still in progress', gcs.isStaleCreateLock(`creating_${now - 60_000}`, now), false);
  check('lock from 11 minutes ago → stale, take over', gcs.isStaleCreateLock(`creating_${now - 11 * 60_000}`, now), true);
  check('garbage lock → stale', gcs.isStaleCreateLock('creating_xyz', now), true);
  check('real id is never stale', gcs.isStaleCreateLock('abc123', now), false);
}

// =================================================================================
// PART 26 — money and dates (BUG-10 / BUG-13, 2026-10-06)
// =================================================================================

const ld = await loadModule('src/lib/localDate.js', 'localdate');

section('"today" is Israel time, not UTC');
{
  check('00:30 Israel on 7 Oct (= 21:30 UTC on 6 Oct) → 7 Oct', ld.todayInIsrael(new Date('2026-10-06T21:30:00Z')), '2026-10-07');
  check('02:59 Israel → still that day', ld.todayInIsrael(new Date('2026-10-06T23:59:00Z')), '2026-10-07');
  check('noon → same day', ld.todayInIsrael(new Date('2026-10-07T09:00:00Z')), '2026-10-07');
  check('winter time (UTC+2): 01:00 on 1 Jan', ld.todayInIsrael(new Date('2026-12-31T23:00:00Z')), '2027-01-01');
}

section('VAT inside a gross amount (the invoices page)');
{
  const vatInside = (gross, pct) => (pct > 0 ? gross - gross / (1 + pct / 100) : 0);
  check('₪10,000 at 18% → ₪1,525.42 (not ₪1,800)', Math.round(vatInside(10000, 18) * 100) / 100, 1525.42);
  check('0% → no VAT', vatInside(10000, 0), 0);
}

// =================================================================================
// PART 27 — screens report what really happened (E2: BUG-03..07, 2026-10-06)
// =================================================================================

const ao = await loadModule('src/lib/actionOutcome.js', 'actionoutcome');

section('"sent N" tells the truth');
{
  check('all sent', ao.sendSummary({ sent: 5 }), { text: 'נשלחו 5', level: 'success' });
  check('some failed', ao.sendSummary({ sent: 3, failed: 2 }).level, 'warning');
  check('all failed', ao.sendSummary({ sent: 0, failed: 2 }).level, 'error');
  check('only skipped', ao.sendSummary({ sent: 0, skipped: 2 }).level, 'warning');
  check('skipped mentioned', ao.sendSummary({ sent: 1, skipped: 1 }).text.includes('דולגו 1'), true);
  check('nothing / missing → "נשלחו 0"', ao.sendSummary(undefined).text, 'נשלחו 0');
}

section('calendar and lead→event sync answers');
{
  check('calendar ok', ao.calendarSyncOutcome({ success: true, results: [] }).ok, true);
  check('calendar: account failed (HTTP 200!) → not ok', ao.calendarSyncOutcome({ success: false, results: [{ status: 'failed', error: 'POST failed: 500' }] }).ok, false);
  check('calendar: lock → "in progress"', ao.calendarSyncOutcome({ success: false, results: [{ status: 'skipped' }] }).text.includes('בתהליך'), true);
  check('lead sync ok', ao.leadSyncOutcome({ success: true }).ok, true);
  check('lead sync skipped → not ok', ao.leadSyncOutcome({ skipped: 'status_blocked: חדש' }).ok, false);
  const settled = [{ status: 'fulfilled', value: { data: {} } }, { status: 'fulfilled', value: { data: { error: 'x' } } }, { status: 'rejected', reason: new Error('x') }];
  check('allSettled counts', ao.settledCounts(settled), { ok: 1, failed: 2 });
}

// =================================================================================
// PART 28 — after a deploy: recognise "old version" load errors (UX-02, 2026-10-06)
// =================================================================================

const sb = await loadModule('src/lib/staleBundle.js', 'stalebundle');

section('stale-version errors (reload once) vs. real bugs (show the message)');
{
  check('Chrome', sb.isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://x/assets/Leads-abc.js')), true);
  check('Safari', sb.isChunkLoadError(new TypeError('Importing a module script failed.')), true);
  check('Firefox', sb.isChunkLoadError(new TypeError('error loading dynamically imported module')), true);
  check('a real bug is not a stale version', sb.isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'map')")), false);
  check('nothing', sb.isChunkLoadError(null), false);
}

// =================================================================================
// PART 29 — a staff broadcast with no real text is never sent (R1ב, 2026-10-06)
// =================================================================================

const g29 = await loadModule('supabase/functions/_shared/automationGuards.ts', 'guards29');

section('placeholder / empty staff message → nothing is sent');
{
  check('the saved placeholder', g29.isPlaceholderTemplate('כתבו כאן הודעה חופשית שתישלח לצוות שתבחרו (למשל לכל צלמי הווידאו).'), true);
  check('empty', g29.isPlaceholderTemplate('   '), true);
  check('null', g29.isPlaceholderTemplate(null), true);
  check('a real message', g29.isPlaceholderTemplate('היי {staff_name}, מחר יש ישיבת צוות ב-10'), false);
}

// =================================================================================
// PART 30 — the "after signing" wizard (src/lib/postSignFlow.js, 2026-10-07)
// =================================================================================

const ps = await loadModule('src/lib/postSignFlow.js', 'postsign');

section('when the wizard pops up');
{
  const now = new Date('2026-10-07T10:00:00Z');
  const base = { id: 'L1', status: 'חוזה', eventDate: '2027-01-14', signedAt: '2026-10-06T18:00:00Z' };
  check('signed, never started → pops up', ps.isPostSignPending(base, now), true);
  check('status "חוזה" picked by hand, no signature → no', ps.isPostSignPending({ ...base, signedAt: null }, now), false);
  // 2026-10-22: a signing cut off between its two steps (signed PDF saved, no signed_at)
  const cut = { ...base, signedAt: null, signedContractPdfUrl: 'x/signed-contract.pdf' };
  check('signed PDF without signed_at → pops up', ps.isPostSignPending(cut, now), true);
  check('cut-off signing still in "נשלחה הצעה" → pops up', ps.isPostSignPending({ ...cut, status: 'נשלחה הצעה' }, now), true);
  check('cut-off signing already closed / irrelevant → no', [ps.isPostSignPending({ ...cut, status: 'נסגר/חתימה' }, now), ps.isPostSignPending({ ...cut, status: 'לא רלוונטי' }, now)], [false, false]);
  check('signature state', [ps.signatureState(base), ps.signatureState(cut), ps.signatureState({ status: 'חוזה' })], ['signed', 'pdf_only', 'none']);
  check('wizard query also loads signed PDFs without signed_at', ps.POST_SIGN_QUERY.includes('and(signed_contract_pdf_url.not.is.null,signed_at.is.null)'), true);
  check('already נסגר/חתימה, never started → no', ps.isPostSignPending({ ...base, status: 'נסגר/חתימה' }, now), false);
  check('started, not finished (status already changed) → pops up', ps.isPostSignPending({ ...base, status: 'נסגר/חתימה', postSignFlow: { step: 'invoice', done: { status: 'done' } } }, now), true);
  check('finished → no', ps.isPostSignPending({ ...base, postSignFlow: { completedAt: '2026-10-01T00:00:00Z' } }, now), false);
  check('wedding already passed → no', ps.isPostSignPending({ ...base, eventDate: '2026-10-01' }, now), false);
  check('wedding today → still yes', ps.isPostSignPending({ ...base, eventDate: '2026-10-07' }, now), true);
  check('snoozed to later → no', ps.isPostSignPending({ ...base, postSignSnoozedUntil: '2026-10-10T05:00:00Z' }, now), false);
  check('snooze already passed → yes', ps.isPostSignPending({ ...base, postSignSnoozedUntil: '2026-10-07T05:00:00Z' }, now), true);
  check('לא רלוונטי → no', ps.isPostSignPending({ ...base, status: 'לא רלוונטי', postSignFlow: { step: 'schedule' } }, now), false);
}

section('"דחה" → 08:00 Israel time on the chosen day');
{
  const now = new Date('2026-10-07T21:30:00Z'); // 00:30 on 8.10 in Israel (UTC+3)
  check('tomorrow = 9.10 (Israel date is already 8.10) 08:00 IDT', ps.snoozeUntil('tomorrow', now).toISOString(), '2026-10-09T05:00:00.000Z');
  check('3 days', ps.snoozeUntil('3days', now).toISOString(), '2026-10-11T05:00:00.000Z');
  check('a week, across the clock change (25.10) → 08:00 IST', ps.snoozeUntil('week', new Date('2026-10-20T09:00:00Z')).toISOString(), '2026-10-27T06:00:00.000Z');
  check('picked date', ps.snoozeUntil('date', now, '2026-11-10').toISOString(), '2026-11-10T06:00:00.000Z');
  check('picked date missing → null', ps.snoozeUntil('date', now, null), null);
  check('"until next login" has no date', ps.snoozeUntil('session', now), null);
}

section('steps: skip, continue where you left, finish');
{
  check('new → first step', ps.currentStep(null), 'status');
  const f1 = ps.advance(null, 'status', 'done', new Date('2026-10-07T10:00:00Z'));
  // 2026-10-21: the work order step comes between status and the deposit invoice.
  check('after status → work order', ps.currentStep(f1), 'order');
  check('after the order → invoice', ps.currentStep(ps.advance(f1, 'order', 'done')), 'invoice');
  check('a flow saved on invoice stays on invoice', ps.currentStep({ step: 'invoice', done: { status: 'done' } }), 'invoice');
  check('startedAt set', f1.startedAt, '2026-10-07T10:00:00.000Z');
  const f2 = ps.advance(f1, 'invoice', 'skipped');
  check('skip invoice → schedule', ps.currentStep(f2), 'schedule');
  check('skip is remembered', f2.done.invoice, 'skipped');
  check('done kept', f2.done.status, 'done');
  const f3 = ps.finish(f2, new Date('2026-10-08T10:00:00Z'));
  check('finish sets completedAt', f3.completedAt, '2026-10-08T10:00:00.000Z');
  check('finished flow no longer pending', ps.isPostSignPending({ status: 'נסגר/חתימה', eventDate: '2027-01-01', postSignFlow: f3 }, new Date('2026-10-08T11:00:00Z')), false);
}

section('date shown in the header');
{
  check('Friday', ps.formatEventDateHe('2026-08-14'), 'יום שישי, 14.8.2026');
  check('empty', ps.formatEventDateHe(null), '');
}

// =================================================================================
// PART 31 — one chat screen: the old inbox's boxes, the date on every row (2026-10-07)
// =================================================================================

const cm31 = await loadModule('src/lib/chatModel.js', 'chatmodel31');

section('boxes from the old inbox');
{
  const list = [
    { id: 'u', contactType: 'unknown' },
    { id: 'l', contactType: 'lead', leadTemperature: 'hot', leadTemperatureReason: 'רוצים להיפגש' },
    { id: 'p', contactType: 'lead', state: 'PRICELIST_SENT', followupSentAt: '2026-10-01T00:00:00Z' },
    { id: 'c', contactType: 'client' },
    { id: 'g', contactType: 'group', leadTemperature: 'hot' },
    { id: 's', contactType: 'staff', followupSentAt: 'x' },
    { id: 'a', contactType: 'unknown', archivedAt: '2026-10-01T00:00:00Z' },
  ];
  const n = (box) => list.filter((c) => cm31.matchesBox(c, box, {})).map((c) => c.id).join(',');
  check('opens on "שיחות" (owner, 2026-10-12)', cm31.DEFAULT_BOX, 'all');
  check('לא מוכר: strangers only, not archived', n('unknown'), 'u');
  check('לידים: leads only (strangers have their own box now)', n('lead'), 'l,p');
  check('שיחות: every type but groups (default), no archive', n('all'), 'u,l,p,c,s');
  check('…the owner can add groups / drop staff (homeTypes)', list.filter((c) => cm31.matchesBox(c, 'all', { homeTypes: ['unknown', 'lead', 'group'] })).map((c) => c.id).join(','), 'u,l,p,g');
  check('ליד חם: never a group', n('hot'), 'l');
  check('נשלח פולו-אפ: never staff', n('followup_sent'), 'p');
  check('נשלח מחירון', n('pricelist_sent'), 'p');
  check('the filter chips, WhatsApp-style (owner, 2026-10-12)', cm31.BOXES.filter((b) => b.primary).map((b) => b.key).join(','), 'all,unread,hot,followup');
}

section('strangers the bot recognised count as leads (display only)');
{
  const n = (c, box) => cm31.matchesBox(c, box, {});
  const asked = { contactType: 'unknown', state: 'PRICELIST_SENT', botWouldReplyAt: 't' };
  const friend = { contactType: 'unknown', state: 'NEW' };
  check('price list sent → לידים', n(asked, 'lead'), true);
  check('…and not לא מוכר', n(asked, 'unknown'), false);
  check('a friend saying hi → לא מוכר', n(friend, 'unknown'), true);
  check('…not לידים', n(friend, 'lead'), false);
  check('mid-details counts too', cm31.isBotLead({ contactType: 'unknown', state: 'AWAITING_DETAILS' }), true);
  check('bot saw an inquiry but the first message is still NEW', cm31.isBotLead({ contactType: 'unknown', state: 'NEW', botWouldReplyAt: 't' }), true);
  check('a real lead is just a lead', cm31.displayType({ contactType: 'lead', state: 'PRICELIST_SENT' }), 'lead');
  check('shown as "ליד (מהבוט)"', cm31.contactTypeLabel(cm31.displayType(asked)), 'ליד (מהבוט)');
}

section('round 3 (2026-10-07): names, file names, follow-up out, pacing');
{
  check('WhatsApp name + the names they gave', cm31.chatTitle({ displayName: 'Adi', coupleNames: 'עדי ואור' }), 'Adi (עדי ואור)');
  check('long names → first names', cm31.shortCoupleNames('דניאל דיין וסבינה גויכמן'), 'דניאל וסבינה');
  check('a name starting with ו is not split', cm31.shortCoupleNames('דני ויקטוריה'), 'דני ויקטוריה');
  check('same name once', cm31.chatTitle({ displayName: 'עדי ואור', coupleNames: 'עדי ואור' }), 'עדי ואור');
  check('no WhatsApp name → the names', cm31.chatTitle({ coupleNames: 'עדי ואור', phone: '050' }), 'עדי ואור');
  check('nothing → phone', cm31.chatTitle({ phone: '0501234567' }), '0501234567');
  const today = new Date('2026-10-07T10:00:00');
  check('a voice-note file name is not a date', cm31.findDatesInText('fd2c06b1-6e5e-4b24-8e77-8f20b1bd5003.oga', today).length, 0);
  check('Hebrew prefix still a date', cm31.findDatesInText('ב30/6', today)[0], '2027-06-30');
  check('row uses the message search once loaded', cm31.rowEventDate({ lastMessagePreview: '1-6' }, null, today, '2027-06-30'), '2027-06-30');
  check('…and null means none, not the preview', cm31.rowEventDate({ lastMessagePreview: '14.8.27' }, null, today, null), null);
  check('file-name preview ignored while loading', cm31.rowEventDate({ lastMessagePreview: 'x-1-6.oga' }, null, today), null);
}
{
  const fq = await loadModule('src/lib/followUpQueue.js', 'fq31');
  const bot = { state: 'PRICELIST_SENT', lastBotMessageAt: '2026-10-01T00:00:00Z' };
  check('bot path in the queue', fq.isAwaitingFollowUp(bot, 0), true);
  check('"הסר מפולו-אפ" takes the bot path out', fq.isAwaitingFollowUp({ ...bot, followupDismissedAt: '2026-10-05T00:00:00Z' }, 0), false);
  check('flagging again after removal brings it back', fq.isAwaitingFollowUp({ ...bot, followupDismissedAt: '2026-10-05T00:00:00Z', followupFlaggedAt: '2026-10-06T00:00:00Z' }, 0), true);
  check('a flag older than the removal stays out', fq.isAwaitingFollowUp({ followupFlaggedAt: '2026-10-04T00:00:00Z', followupDismissedAt: '2026-10-05T00:00:00Z' }, 0), false);
  check('after sending: out of the queue', fq.isAwaitingFollowUp({ ...bot, followupSentAt: '2026-10-06T00:00:00Z' }, 0), false);
  check('re-flag after sending: back in (a reminder)', fq.isAwaitingFollowUp({ ...bot, followupSentAt: '2026-10-06T00:00:00Z', followupFlaggedAt: '2026-10-07T00:00:00Z' }, 0), true);
  check('pace: 10 → 2–4s', fq.followUpPaceRange(10).join('-'), '2000-4000');
  check('pace: 20 → 4–7s', fq.followUpPaceRange(20).join('-'), '4000-7000');
  check('pace: 40 → 8–12s', fq.followUpPaceRange(40).join('-'), '8000-12000');
  check('pace: 50 → 15–25s', fq.followUpPaceRange(50).join('-'), '15000-25000');
  check('50 messages ≈ 17 min', Math.round(fq.followUpEstimateSeconds(50) / 60), 17);
}

section('the date on a row, and whether it is free');
{
  const today = new Date('2026-10-07T10:00:00');
  check('the linked lead wins', cm31.rowEventDate({ eventDate: '2026-12-01' }, { eventDate: '2027-01-05' }, today), '2027-01-05');
  check('then what the bot collected', cm31.rowEventDate({ eventDate: '2026-12-01T00:00:00' }, null, today), '2026-12-01');
  check('then a date in the last message', cm31.rowEventDate({ lastMessagePreview: 'מתחתנים ב 14.8.27 באולם' }, null, today), '2027-08-14');
  check('nothing → null', cm31.rowEventDate({ lastMessagePreview: 'כמה עולה?' }, null, today), null);
  check('weekday', cm31.formatDateWithWeekday('2026-08-14'), 'יום שישי, 14.8.2026');
  // 2026-10-09: own event counted + marked; "closing" only without an event; other leads deciding.
  const map = cm31.buildDateMap({
    events: [
      { id: 'E1', date: '2026-11-26', source_lead_id: 'L1', couple_names: 'ניב ועדן' },
      { id: 'E2', date: '2026-11-26', source_lead_id: 'L2', couple_names: 'דניאל ואביטל' },
      { id: 'E3', date: '2026-11-26', source_lead_id: null, couple_names: 'דוד ויוליה' },
    ],
    closing: [
      { id: 'L1', event_date: '2026-11-26' }, { id: 'L2', event_date: '2026-11-26' },
      { id: 'L9', event_date: '2026-11-26', couple_names: 'בלי אירוע' },
      { id: 'L8', event_date: '2026-11-26' },
    ],
    leadIdsWithEvent: ['L8'],
    openLeads: [{ id: 'L5', event_date: '2026-11-26', couple_names: 'נועה ועידו' }],
    convs: [
      { id: 'C5', event_date: '2026-11-26', matched_lead_id: 'L5' },
      { id: 'C6', event_date: '2026-11-26', couple_names: 'שירן', matched_lead_id: null },
      { id: 'C7', event_date: '2026-11-26', matched_lead_id: 'L2' },
      { id: 'C8', event_date: '2026-11-26', display_name: 'X', ai_tag: 'closed_other' },
      { id: 'C1', event_date: '2026-11-26', matched_lead_id: 'L1' },
    ],
    leadStatusById: { L5: 'פולו-אפ', L2: 'נסגר/חתימה', L1: 'נסגר/חתימה', L6: 'פולו-אפ' },
    convIdByLeadId: { L5: 'C5' },
  });
  const moved = cm31.buildDateMap({ convs: [{ id: 'C9', event_date: '2026-11-26', matched_lead_id: 'L6' }], leadStatusById: { L6: 'פולו-אפ' } });
  check("a linked chat counts on its lead's date, not the bot's", JSON.stringify(moved), '{}');
  const own = cm31.dateStatus(map, '2026-11-26', { ownLeadId: 'L1', ownConvId: 'C1' });
  check('client: 3 in the calendar, theirs marked, 2 others', `${own.total}|${own.others}|${own.ownEvent?.name}`, '3|2|ניב ועדן');
  check('"closing" = signed with no event only (not the 3 already in the calendar)', own.closing.map((l) => l.id).join(), 'L9');
  check('interested: CRM lead + its chat once, a bot chat; signed / closed-other left out', own.interested.map((i) => `${i.name}:${i.convId || '-'}`).join('|'), 'נועה ועידו:C5|שירן:C6');
  const asLead = cm31.dateStatus(map, '2026-11-26', { ownLeadId: 'L5', ownConvId: 'C5' });
  check('a lead on that date: 3 others busy, does not see itself as interested', `${asLead.total}|${asLead.others}|${!!asLead.ownEvent}|${asLead.interested.map((i) => i.name).join()}`, '3|3|false|שירן');
  check('free date', JSON.stringify(cm31.dateStatus(map, '2026-09-01')), JSON.stringify({ total: 0, others: 0, ownEvent: null, otherEvents: [], closing: [], interested: [] }));
  check('undo of "לפולו-אפ"', JSON.stringify(cm31.reverseOf({ action: 'followup_flag', conversationId: 'X', before: {}, after: { followupFlaggedAt: 't' } })), '{"kind":"conversation","id":"X","values":{"followupFlaggedAt":null,"followupDismissedAt":null}}');
}

// =================================================================================
// PART 32 — sales meetings: Israel times, groups, who gets a reminder (2026-10-07)
// =================================================================================

const mt = await loadModule('src/lib/meetings.js', 'meetings32');
const mr = await loadModule('supabase/functions/_shared/meetingReminders.ts', 'meetrem32');
const pp32 = await loadModule('supabase/functions/_shared/pushPrefs.ts', 'pushprefs32');

section('meeting times are Israel wall-clock');
{
  check('summer (UTC+3): 12:00 → 09:00Z', mt.israelLocalToUtc('2026-10-08', '12:00').toISOString(), '2026-10-08T09:00:00.000Z');
  check('winter (UTC+2): 12:00 → 10:00Z', mt.israelLocalToUtc('2026-11-08', '12:00').toISOString(), '2026-11-08T10:00:00.000Z');
  check('back to the form', JSON.stringify(mt.utcToIsraelParts('2026-10-08T09:00:00.000Z')), '{"date":"2026-10-08","time":"12:00"}');
  check('bad input → null', mt.israelLocalToUtc('', '12:00'), null);
  check('when, in words', mt.formatMeetingWhen('2026-10-09T09:00:00.000Z'), 'יום שישי, 9.10 בשעה 12:00');
}

section('meeting groups');
{
  const now = new Date('2026-10-07T07:00:00Z'); // 10:00 Israel
  const m = (id, startsAt, extra = {}) => ({ id, startsAt, status: 'scheduled', durationMin: 30, ...extra });
  const g = mt.groupMeetings([
    m('today', '2026-10-07T13:00:00Z'),
    m('tomorrow', '2026-10-08T09:00:00Z'),
    m('week', '2026-10-11T09:00:00Z'),
    m('later', '2026-10-20T09:00:00Z'),
    m('done', '2026-10-06T09:00:00Z', { status: 'done' }),
    m('over', '2026-10-07T05:00:00Z'),
    m('cancelled', '2026-10-09T09:00:00Z', { status: 'cancelled' }),
  ], now);
  check('today', g.today.map((x) => x.id).join(), 'today');
  check('tomorrow', g.tomorrow.map((x) => x.id).join(), 'tomorrow');
  check('this week', g.week.map((x) => x.id).join(), 'week');
  check('later', g.later.map((x) => x.id).join(), 'later');
  check('past: done, ended, cancelled (newest first)', g.past.map((x) => x.id).join(), 'cancelled,over,done');
  check('starts in 25 min', mt.startsInLabel('2026-10-07T07:25:00Z', now.getTime()), 'בעוד 25 דק׳');
  check('the banner picks the next one within the hour', mt.nextSoon([m('a', '2026-10-07T07:40:00Z'), m('b', '2026-10-07T07:20:00Z')], 60, now.getTime())?.id, 'b');
  check('nothing soon → no banner', mt.nextSoon([m('a', '2026-10-07T12:00:00Z')], 60, now.getTime()), null);
}

section('who gets a reminder');
{
  const now = Date.parse('2026-10-07T09:00:00Z');
  const base = { id: 'M', title: 'עדי ואור', kind: 'call', status: 'scheduled', phone: '050' };
  const at = (min) => new Date(now + min * 60000).toISOString();
  check('11 min ahead → not yet', mr.isFirstDue({ ...base, starts_at: at(11) }, now), false);
  check('10 min ahead → first', mr.isFirstDue({ ...base, starts_at: at(10) }, now), true);
  check('booked 3 min ahead → first at once', mr.isFirstDue({ ...base, starts_at: at(3) }, now), true);
  check('already sent → no', mr.isFirstDue({ ...base, starts_at: at(8), reminder_sent_at: at(-2) }, now), false);
  check('cancelled → no', mr.isFirstDue({ ...base, starts_at: at(5), status: 'cancelled' }, now), false);
  check('started 40 min ago → no (stale)', mr.isFirstDue({ ...base, starts_at: at(-40) }, now), false);
  check('second: 5 min after the first, not seen', mr.isSecondDue({ ...base, starts_at: at(5), reminder_sent_at: at(-5) }, now), true);
  check('second: only 4 min after → not yet', mr.isSecondDue({ ...base, starts_at: at(6), reminder_sent_at: at(-4) }, now), false);
  check('second: seen → no', mr.isSecondDue({ ...base, starts_at: at(5), reminder_sent_at: at(-5), acknowledged_at: at(-1) }, now), false);
  check('second: once only', mr.isSecondDue({ ...base, starts_at: at(5), reminder_sent_at: at(-5), second_reminder_sent_at: at(0) }, now), false);
  check('first text', mr.reminderText({ ...base, starts_at: at(10) }, 'first', now).title, '⏰ בעוד 10 דק׳: שיחה עם עדי ואור');
  check('second text at start', mr.reminderText({ ...base, kind: 'zoom', starts_at: at(0), zoom_url: 'https://zoom.us/j/1' }, 'second', now).body, '050 · https://zoom.us/j/1 · עוד לא אישרת שראית');
  check('a meeting reminder ignores night + mute', pp32.shouldNotify({ muteUntil: '2099-01-01T00:00:00Z' }, 'meeting', '23:30'), true);
  check('…other categories still respect them', pp32.shouldNotify({ muteUntil: '2099-01-01T00:00:00Z' }, 'lead', '12:00'), false);
}

// =================================================================================
// PART 33 — dashboard v2: one "missing team" rule, notes, date search, old debts,
//           the booking message (2026-10-07)
// =================================================================================

const mtm = await loadModule('src/lib/missingTeam.js', 'missingteam33');
const sd = await loadModule('src/lib/searchDate.js', 'searchdate33');
const spa = await loadModule('src/lib/staffPaymentAllocation.js', 'spa33');
const sb33 = await loadModule('src/lib/staffBooking.js', 'booking33');
const ep = await loadModule('src/lib/eventProgress.js', 'progress33');

section('missing team — one rule everywhere');
{
  const today = '2026-10-07';
  const t = (...roles) => roles.map(([role, name]) => ({ role, staffMemberName: name }));
  check('3 shooters + editor, needs 3 → full', mtm.isMissingTeam({ date: '2026-11-01', requiredCrew: 3, team: t(['photographer1', 'א'], ['photographer2', 'ב'], ['videographer', 'ג'], ['editor', 'ד']) }, today), false);
  check('2 shooters + editor, needs 3 → missing (the editor is not crew)', mtm.isMissingTeam({ date: '2026-11-01', requiredCrew: 3, team: t(['photographer1', 'א'], ['videographer', 'ג'], ['editor', 'ד']) }, today), true);
  check('"אין וידאו" fills its slot', mtm.isMissingTeam({ date: '2026-11-01', requiredCrew: 3, team: t(['photographer1', 'א'], ['photographer2', 'ב'], ['videographer', 'אין וידאו']) }, today), false);
  check("today's event still counts (no UTC drop)", mtm.isMissingTeam({ date: '2026-10-07', requiredCrew: 2, team: [] }, today), true);
  check('a past event never counts', mtm.isMissingTeam({ date: '2026-10-06', requiredCrew: 2, team: [] }, today), false);
  check('next year counts too (the sidebar used to stop at Dec 31)', mtm.isMissingTeam({ date: '2027-05-01', team: [] }, today), true);
  check('empty name rows are not crew', mtm.assignedShooters({ team: [{ role: 'photographer1', staffMemberName: '' }] }), 0);
  const yp = mtm.yearProgress([{ date: '2026-01-01' }, { date: '2026-12-01' }, { date: '2025-05-01' }], new Date('2026-10-07T10:00:00Z'));
  check('events this year: held / all', `${yp.done}/${yp.total}`, '1/2');
  check('notes: event + lead', mtm.combinedNotes('ביקשו את דניאל', 'להגיע 17:00'), 'ביקשו את דניאל\nלהגיע 17:00');
  check('notes: only on the lead', mtm.combinedNotes('', 'ביקשו את דודו'), 'ביקשו את דודו');
  check('notes: same text once', mtm.combinedNotes('אותו דבר', 'אותו דבר'), 'אותו דבר');
}

section('which role is missing');
{
  const t = (...roles) => roles.map(([role, name]) => ({ role, staffMemberName: name }));
  check('package 2 photo + 1 video, video missing', mtm.missingRoles({ requiredCrew: 3, team: t(['photographer1', 'א'], ['photographer2', 'ב']) }, { photographers: 2, videographers: 1 }).join(' + '), 'וידאו');
  check('video + second photographer missing', mtm.missingRoles({ requiredCrew: 3, team: t(['photographer1', 'א']) }, null).join(' + '), 'צלם + וידאו');
  check('package with 2 videographers', mtm.missingRoles({ requiredCrew: 4, team: t(['photographer1', 'א'], ['photographer2', 'ב']) }, { photographers: 2, videographers: 2 }).join(' + '), '2 וידאו');
  check('"אין וידאו" counts as filled', mtm.missingRoles({ requiredCrew: 3, team: t(['photographer1', 'א'], ['videographer', 'אין וידאו']) }, null).join(' + '), 'צלם');
  check('no package, crew of 2 → 1 photo + 1 video', JSON.stringify(mtm.expectedSplit({ requiredCrew: 2 }, null)), '{"photo":1,"video":1}');
}

section('search by date');
{
  const now = new Date('2026-10-07T10:00:00');
  check('16/9/26', JSON.stringify(sd.searchDates('16/9/26', now)), '["2026-09-16"]');
  check('16.9.2026', JSON.stringify(sd.searchDates('16.9.2026', now)), '["2026-09-16"]');
  check('16/9 → that day in nearby years', sd.searchDates('16/9', now).join(), '2024-09-16,2025-09-16,2026-09-16,2027-09-16,2028-09-16');
  check('a name is not a date', sd.searchDates('עדי ואור', now), null);
  check('a phone is not a date', sd.searchDates('0501234567', now), null);
  check('lead on that date matches', sd.dateMatches('2026-09-16', '16/9/26', now), true);
  check('…another date does not', sd.dateMatches('2026-09-17', '16/9/26', now), false);
}

section('payments: debts left in earlier months');
{
  const events = [
    { date: '2026-09-10', team: [{ staffMemberName: 'דודו', cost: 1000, isPaid: false }, { staffMemberName: 'רון', cost: 800, isPaid: true }] },
    { date: '2026-08-02', team: [{ staffMemberName: 'דודו', cost: 900, isPaid: false }] },
    { date: '2026-10-03', team: [{ staffMemberName: 'דודו', cost: 700, isPaid: false }] },
    { date: '2026-10-20', team: [{ staffMemberName: 'דודו', cost: 700, isPaid: false }] },
  ];
  const payments = [{ staffMemberName: 'דודו', amount: 400, appliedAmount: 0, periodFrom: '2026-08-01', periodTo: '2026-08-31' }];
  const d = spa.earlierMonthDebts(events, payments, '2026-10-07');
  check('September and August, newest first; this month left out', d.map((x) => `${x.key}:${x.remaining}`).join(' '), '2026-09:1000 2026-08:500');
  check('month index 0-based for the page', d[0].month, 8);
}

section('booking message to the crew');
{
  const v = sb33.bookingVars({ staffName: 'איילון כהן', roleLabel: 'צלם 1', event: { date: '2026-10-08', coupleNames: 'נלי ותמיר', venue: 'גבעה' }, lead: { productionBridePrepLocation: 'סטודיו מאיה' } });
  const msg = sb33.renderBookingMessage('', v);
  check('first name + role + couple', msg.split('\n').slice(0, 2).join(' | '), 'היי איילון 👋 | שובצת כצלם 1 באירוע של נלי ותמיר');
  check('date with the weekday', msg.includes('📅 יום חמישי, 8.10.2026'), true);
  check('empty times are dropped, not left blank', msg.includes('חופה'), false);
  check('getting-ready place kept', msg.includes('💄 התארגנות: סטודיו מאיה'), true);
  check('a saved template wins', sb33.renderBookingMessage('שלום {{name}} — {{role}}', v), 'שלום איילון — צלם 1');
}

section('work progress (shared)');
{
  check('raw + final + crew flags', ep.progressPct({ team: [{ role: 'photographer1' }], photographer1Done: true, rawLink: 'x', finalDoneManual: false }), 67);
  check('nothing → 0', ep.progressPct({}), 0);
}

await rm(outDir, { recursive: true, force: true });
// ---------------------------------------------------------------------------------
// PART 34 — "ליד חם" drops couples who already closed (2026-10-07)
// ---------------------------------------------------------------------------------
console.log('\n— PART 34: hot lead vs closed deal —');
{
  const hotConv = { leadTemperature: 'hot', contactType: 'lead' };
  check('hot, no lead → hot', cm31.isHotLead(hotConv, null), true);
  check('hot, open lead → hot', cm31.isHotLead(hotConv, { status: 'נשלחה הצעה' }), true);
  check('hot, lead נסגר/חתימה → not hot', cm31.isHotLead(hotConv, { status: 'נסגר/חתימה' }), false);
  check('hot, lead חוזה → not hot', cm31.isHotLead(hotConv, { status: 'חוזה' }), false);
  check('hot, lead signed → not hot', cm31.isHotLead(hotConv, { status: 'נשלחה הצעה', signed: true }), false);
  check('hot client → not hot', cm31.isHotLead({ leadTemperature: 'hot', contactType: 'client' }, null), false);
  check('hot group → not hot', cm31.isHotLead({ leadTemperature: 'hot', contactType: 'group' }, null), false);
  check('warm → not hot', cm31.isHotLead({ leadTemperature: 'warm', contactType: 'lead' }, null), false);
  check('box hot uses ctx.leadsById', cm31.matchesBox({ leadTemperature: 'hot', contactType: 'lead', matchedLeadId: 'L1' }, 'hot', { leadsById: { L1: { status: 'חוזה' } } }), false);
}

// PART 35 — follow-up outcome boxes (2026-10-07)
console.log('\n— PART 35: follow-up sent / replied —');
{
  const sent = { contactType: 'lead', followupSentAt: '2026-10-07T10:00:00Z', lastInboundAt: '2026-10-06T10:00:00Z' };
  const replied = { contactType: 'lead', followupSentAt: '2026-10-07T10:00:00Z', lastInboundAt: '2026-10-07T12:00:00Z' };
  check('none → null', cm31.followUpOutcome({ contactType: 'lead' }), null);
  check('no answer since → sent', cm31.followUpOutcome(sent), 'sent');
  check('wrote after → replied', cm31.followUpOutcome(replied), 'replied');
  check('box לא ענו', cm31.matchesBox(sent, 'followup_noreply', {}), true);
  check('box ענו', cm31.matchesBox(replied, 'followup_replied', {}), true);
  check('replied not in לא ענו', cm31.matchesBox(replied, 'followup_noreply', {}), false);
  check('group never', cm31.matchesBox({ ...sent, contactType: 'group' }, 'followup_noreply', {}), false);
}

// PART 36 — "תשובות זמינות" grouping (2026-10-07)
console.log('\n— PART 36: availability answers inbox —');
{
  const ai = await loadModule('src/lib/availabilityInbox.js', 'availinbox');
  const ev = { id: 'E1', sourceLeadId: 'L1', date: '2026-10-08', coupleNames: 'יקור ושני', team: [{ role: 'photographer1', staffMemberName: "ג׳וני" }] };
  const req = (o) => ({ eventId: 'E1', leadId: 'L1', role: 'photographer', eventDateSnapshot: '2026-10-08', requestedAt: '2026-10-07T10:00:00Z', ...o });
  const out = ai.buildAvailabilityInbox({ today: '2026-10-07', events: [ev], requests: [
    req({ id: 'a', staffMemberId: 's1', staffNameSnapshot: "ג׳וני", status: 'available', teamRole: 'photographer1' }),
    req({ id: 'b', staffMemberId: 's2', staffNameSnapshot: 'סלבה', status: 'available', teamRole: 'photographer2' }),
    req({ id: 'c', staffMemberId: 's3', staffNameSnapshot: 'רודי', status: 'pending' }),
    req({ id: 'd', staffMemberId: 's4', staffNameSnapshot: 'אביהו', status: 'declined' }),
    req({ id: 'old', staffMemberId: 's2', staffNameSnapshot: 'סלבה', status: 'declined', requestedAt: '2026-10-01T10:00:00Z' }),
    req({ id: 'past', staffMemberId: 's5', staffNameSnapshot: 'עבר', status: 'available', eventDateSnapshot: '2026-10-01' }),
  ] });
  const g = out.groups[0];
  const st = Object.fromEntries(g.rows.map((r) => [r.request.id, r.state]));
  check('one group, past dropped', out.groups.length, 1);
  check('on team → assigned', st.a, 'assigned');
  check('free slot → decide', st.b, 'decide');
  check('asked slot preselected', g.rows.find((r) => r.request.id === 'b').defaultSlot, 'photographer2');
  check('latest answer per person wins', st.old, undefined);
  check('pending / declined', [st.c, st.d].join(','), 'pending,declined');
  check('toDecide counts 1', out.toDecide, 1);
  const full = ai.buildAvailabilityInbox({ today: '2026-10-07', events: [{ ...ev, team: [{ role: 'photographer1', staffMemberName: 'x' }, { role: 'photographer2', staffMemberName: 'y' }] }], requests: [req({ id: 'e', staffMemberId: 's6', staffNameSnapshot: 'עידן', status: 'available' })] });
  // 2026-11-11: both photographers on, only video missing → a photographer's "פנוי" is not needed (was "full").
  check('photographers full (only video missing) → a photographer\'s answer is not needed', [full.groups[0].rows[0].state, full.toDecide], ['not_needed', 0]);
  const dis = ai.buildAvailabilityInbox({ today: '2026-10-07', events: [ev], requests: [req({ id: 'f', staffMemberId: 's7', staffNameSnapshot: 'ז', status: 'available', decisionDismissedAt: '2026-10-07T11:00:00Z' })] });
  check('לא צריך → dismissed, not counted', [dis.groups[0].rows[0].state, dis.toDecide].join(','), 'dismissed,0');
  const noEv = ai.buildAvailabilityInbox({ today: '2026-10-07', events: [], requests: [req({ id: 'g', eventId: null, leadId: 'L9', staffMemberId: 's8', staffNameSnapshot: 'ח', status: 'available' })] });
  check('no event yet → no_event', noEv.groups[0].rows[0].state, 'no_event');
  // "סגור" on an event (2026-10-09): unanswered rows stop waiting; revoked (resent) rows are ignored
  const cl = ai.buildAvailabilityInbox({ today: '2026-10-07', events: [ev], requests: [
    req({ id: 'p1', staffMemberId: 's3', staffNameSnapshot: 'רודי', status: 'pending', decisionDismissedAt: '2026-10-07T12:00:00Z' }),
    req({ id: 'p2', staffMemberId: 's9', staffNameSnapshot: 'ט', status: 'pending' }),
  ] });
  check('closed → not waiting', [cl.groups[0].rows.find((r) => r.request.id === 'p1').state, cl.groups[0].waiting, cl.groups[0].closed].join(','), 'closed,1,1');
  const rs = ai.buildAvailabilityInbox({ today: '2026-10-07', events: [ev], requests: [
    req({ id: 'oldlink', staffMemberId: 's3', staffNameSnapshot: 'רודי', status: 'pending', revokedAt: '2026-10-07T13:00:00Z' }),
    req({ id: 'newlink', staffMemberId: 's3', staffNameSnapshot: 'רודי', status: 'pending', requestedAt: '2026-10-07T13:00:00Z' }),
  ] });
  check('resend: only the new link counts', rs.groups[0].rows.map((r) => r.request.id).join(), 'newlink');
  // "פתח מחדש" brings back only what "סגור" took out (0086, 2026-10-09)
  const mixed = ai.buildAvailabilityInbox({ today: '2026-10-07', events: [ev], requests: [
    req({ id: 'moshe', staffMemberId: 's3', staffNameSnapshot: 'משה', status: 'available', decisionDismissedAt: '2026-10-06T10:00:00Z' }),
    req({ id: 'david', staffMemberId: 's4', staffNameSnapshot: 'דוד', status: 'pending', decisionDismissedAt: '2026-10-07T12:00:00Z', groupClosedAt: '2026-10-07T12:00:00Z' }),
    req({ id: 'yossi', staffMemberId: 's5', staffNameSnapshot: 'יוסי', status: 'pending', decisionDismissedAt: '2026-10-07T12:00:00Z', groupClosedAt: '2026-10-07T12:00:00Z' }),
  ] });
  check('reopen: the closed ones, not a personal "לא צריך"', ai.reopenRows(mixed.groups[0].rows).map((r) => r.request.id).sort().join(), 'david,yossi');
  const onlyPersonal = ai.buildAvailabilityInbox({ today: '2026-10-07', events: [ev], requests: [
    req({ id: 'a1', staffMemberId: 's3', staffNameSnapshot: 'משה', status: 'available', decisionDismissedAt: '2026-10-06T10:00:00Z' }),
  ] });
  check('never closed → no "פתח מחדש"', onlyPersonal.groups[0].closed, 0);
  check('closed before 0086 (no mark) → the old rule', ai.reopenRows(cl.groups[0].rows).map((r) => r.request.id).join(), 'p1');
}

// PART 36c — "תשובות זמינות" sorted (2026-11-11, the owner): "חסר צוות" first — every upcoming event missing crew, with
// the empty slots to invite for; a full team (or a role with no gap) needs no answer — out of "ממתינים" / "צריך החלטה",
// back by itself when someone leaves the team.
console.log('\n— PART 36c: availability answers — missing crew, full team needs no answer —');
{
  const ai = await loadModule('src/lib/availabilityInbox.js', 'availinbox36c');
  const mt = await loadModule('src/lib/missingTeam.js', 'missingteam36c');
  const pkgs = { P3: { id: 'P3', photographers: 2, videographers: 1 }, P1: { id: 'P1', photographers: 1, videographers: 0 } };
  const t = (...xs) => xs.map(([role, staffMemberName]) => ({ role, staffMemberName }));
  const fullEv = { id: 'F', date: '2027-01-21', coupleNames: 'דניאל ומאי', packageId: 'P3', requiredCrew: 3, team: t(['photographer1', 'אני (דניאל)'], ['photographer2', 'איילון'], ['videographer', 'דודו'], ['editor', 'דרור']) };
  const noVideo = { id: 'V', date: '2027-02-18', coupleNames: 'איוון וטניה', packageId: 'P3', requiredCrew: 3, team: t(['photographer1', 'אני (דניאל)'], ['photographer2', 'איילון']) };
  const nobodyAsked = { id: 'N', date: '2027-03-01', coupleNames: 'עדי וטל', packageId: 'P3', requiredCrew: 3, team: t(['photographer1', 'סלבה']) };
  const onePhoto = { id: 'O', date: '2027-02-11', coupleNames: 'אנג׳לינה ודב', packageId: 'P1', requiredCrew: 1, team: t(['photographer2', 'יריב']) };
  const past = { id: 'X', date: '2026-11-01', coupleNames: 'עבר', packageId: 'P3', team: [] };
  const req = (o) => ({ role: 'photographer', requestedAt: '2026-10-27T10:00:00Z', ...o });
  const requests = [
    req({ id: 'f1', eventId: 'F', eventDateSnapshot: '2027-01-21', staffMemberId: 's1', staffNameSnapshot: 'עמית', role: 'videographer', status: 'pending' }),
    req({ id: 'f2', eventId: 'F', eventDateSnapshot: '2027-01-21', staffMemberId: 's2', staffNameSnapshot: 'סלבה', status: 'available', teamRole: 'photographer2' }),
    req({ id: 'v1', eventId: 'V', eventDateSnapshot: '2027-02-18', staffMemberId: 's1', staffNameSnapshot: 'עמית', role: 'videographer', teamRole: 'videographer', status: 'pending' }),
    req({ id: 'v2', eventId: 'V', eventDateSnapshot: '2027-02-18', staffMemberId: 's3', staffNameSnapshot: 'יריב', status: 'pending' }),
    req({ id: 'v3', eventId: 'V', eventDateSnapshot: '2027-02-18', staffMemberId: 's4', staffNameSnapshot: 'משה', role: 'videographer', status: 'declined' }),
    req({ id: 'o1', eventId: 'O', eventDateSnapshot: '2027-02-11', staffMemberId: 's5', staffNameSnapshot: 'רודי', status: 'available' }),
  ];
  const out = ai.buildAvailabilityInbox({ today: '2026-11-11', events: [fullEv, noVideo, nobodyAsked, onePhoto, past], requests, packagesById: pkgs });
  const g = (k) => out.groups.find((x) => x.key === k);
  const st = (k) => Object.fromEntries(g(k).rows.map((r) => [r.request.id, r.state]).sort(([a], [b]) => a.localeCompare(b)));
  check('full team: the unanswered and the undecided "פנוי" need nothing; not counted', [st('F'), g('F').waiting, g('F').toDecide, g('F').isMissing], [{ f1: 'not_needed', f2: 'not_needed' }, 0, 0, false]);
  check('only video missing: the videographer still waits, the photographer is not needed; "לא פנוי" stays', [st('V'), g('V').waiting, g('V').missing, g('V').missingSlots], [{ v1: 'pending', v2: 'not_needed', v3: 'declined' }, 1, ['וידאו'], ['videographer']]);
  check('a missing event nobody was asked about is a group with no rows; past events are not', [g('N')?.rows, g('N')?.missing, g('N')?.missingSlots, g('X')], [[], ['צלם', 'וידאו'], ['photographer2', 'videographer'], undefined]);
  check('one-photographer package with צלם 2 on: full — a "פנוי" for the free צלם 1 slot is not a decision', [st('O'), g('O').isMissing, out.toDecide], [{ o1: 'not_needed' }, false, 0]);
  check('the counts: missing events, waiting, to decide', [out.missing, out.waiting, out.toDecide], [2, 1, 0]);
  const left = ai.buildAvailabilityInbox({ today: '2026-11-11', events: [{ ...fullEv, team: fullEv.team.filter((m) => m.role !== 'videographer') }], requests: requests.filter((r) => r.eventId === 'F'), packagesById: pkgs });
  check('someone leaves the team → the event is missing again and the answers count again', [left.groups[0].isMissing, left.groups[0].rows.find((r) => r.request.id === 'f1').state, left.waiting], [true, 'pending', 1]);
  const sb = await loadModule('src/lib/staffAvailabilityBatch.js', 'sab36c');
  const it = (o, date, couple, venue = '') => ({ request: { role: 'photographer', ...o }, date, couple, venue });
  const plans = sb.reminderPlans({
    staffMembers: [{ id: 's1', name: 'עמית לוי', phoneNumber: '050' }, { id: 's3', name: 'יריב' }],
    items: [
      it({ id: 'a', staffMemberId: 's1', staffNameSnapshot: 'עמית לוי', role: 'videographer', teamRole: 'videographer' }, '2027-02-18', 'איוון וטניה', 'לאג׳ו'),
      it({ id: 'b', staffMemberId: 's3', staffNameSnapshot: 'יריב' }, '2027-03-01', 'עדי וטל'),
      it({ id: 'c', staffMemberId: 's1', staffNameSnapshot: 'עמית לוי', role: 'videographer', teamRole: 'videographer' }, '2027-01-07', 'נוי ואור'),
      it({ id: 'd', staffMemberId: 's1', staffNameSnapshot: 'עמית לוי', role: 'videographer', teamRole: 'videographer2' }, '2027-04-01', 'דנה ורון'),
    ],
  });
  check('reminders: one message per person with all his dates (in order); a different role is its own message', plans.map((p) => [p.name, p.slot, p.items.map((x) => x.request.id), !!p.staff?.phoneNumber]), [
    ['יריב', null, ['b'], false], ['עמית לוי', 'videographer', ['c', 'a'], true], ['עמית לוי', 'videographer2', ['d'], true],
  ]);
  check('the reminder: who, every date, one link; one date in the singular', [
    sb.reminderMessage({ name: plans[1].name, slot: plans[1].slot, role: plans[1].role, items: plans[1].items, link: 'L' }).split('\n'),
    sb.reminderMessage({ name: 'יריב', slot: null, role: 'photographer', items: plans[0].items }).split('\n').filter((l) => /היי|אפשר|\{\{link\}\}/.test(l)),
  ], [
    ['🔔 תזכורת — עוד לא קיבלנו ממך תשובה', 'היי עמית! רציתי לבדוק זמינות שלך בתור צלם וידאו יום מלא (וידאו 1) לאירועים הבאים:', '• יום חמישי, 7.1.2027 · נוי ואור', '• יום חמישי, 18.2.2027 · לאג׳ו · איוון וטניה', '', 'אפשר לסמן לכל אירוע פנוי / לא פנוי כאן:', 'L'],
    ['היי יריב! רציתי לבדוק זמינות שלך בתור צלם לאירוע הבא:', 'אפשר לסמן פנוי / לא פנוי כאן:', '{{link}}'],
  ]);
  check('the empty slots behind the gap, in order; a placeholder ("אין וידאו") fills its slot', [
    mt.missingSlots({ team: t(['photographer2', 'א']) }, pkgs.P3), mt.missingSlots({ team: t(['photographer1', 'א'], ['videographer', 'אין וידאו']) }, pkgs.P3),
    mt.missingSlots({ team: [] }, null), mt.missingSlots({ team: t(['photographer2', 'א']) }, pkgs.P1), mt.roleGap({ team: t(['photographer1', 'א']) }, pkgs.P3),
  ], [['photographer1', 'videographer'], ['photographer2'], ['photographer1', 'photographer2', 'videographer'], [], { photo: 1, video: 1 }]);
}

// PART 37 — follow-up pulses and the date line (2026-10-07)
console.log('\n— PART 37: follow-up pulses —');
{
  const fq = await loadModule('src/lib/followUpQueue.js', 'fq37');
  check('wave: none sent → 30', fq.followUpWaveLimit(0), 30);
  check('wave: 27 sent → 13 (cap 40)', fq.followUpWaveLimit(27), 13);
  check('wave: 40 sent → 0', fq.followUpWaveLimit(40), 0);
  const tpl = 'היי {{names}}\nהתאריך {{event_date}} עדיין פנוי\nבאולם {{venue}}\nזמינים!';
  check('date filled', fq.renderFollowUpMessage(tpl, { names: 'סוניה ועוז', eventDate: '28/5/2027', venue: 'גן' }), 'היי סוניה ועוז\nהתאריך 28/5/2027 עדיין פנוי\nבאולם גן\nזמינים!');
  check('no date → line dropped', fq.renderFollowUpMessage(tpl, { names: 'גל', venue: 'גן' }), 'היי גל\nבאולם גן\nזמינים!');
  check('no venue → line dropped', fq.renderFollowUpMessage(tpl, { names: 'גל', eventDate: '1/1/2027' }), 'היי גל\nהתאריך 1/1/2027 עדיין פנוי\nזמינים!');
  check('sent today counts Israel day', fq.followUpsSentToday([{ followupSentAt: '2026-10-07T20:30:00Z' }, { followupSentAt: '2026-10-07T22:30:00Z' }], '2026-10-07'), 1);
}

// PART 38 — notification tabs (2026-10-07)
console.log('\n— PART 38: notification tabs —');
{
  const nc = await loadModule('src/lib/notificationCategories.js', 'nc38');
  check('hot lead → whatsapp', nc.notificationTab('whatsapp_hot_lead'), 'whatsapp');
  check('opt-out → whatsapp', nc.notificationTab('whatsapp_opt_out'), 'whatsapp');
  check('availability → staff', nc.notificationTab('staff_availability_response'), 'staff');
  check('signed → contracts', nc.notificationTab('contract_signed'), 'contracts');
  check('album → albums', nc.notificationTab('album_round_approved'), 'albums');
  check('backup failed → system', nc.notificationTab('monthly_backup_failed'), 'system');
  check('meeting → system', nc.notificationTab('meeting_reminder'), 'system');
  check('emoji hot', nc.notificationEmoji('whatsapp_hot_lead'), '🔥');
  check('emoji failure', nc.notificationEmoji('monthly_backup_failed'), '⚠️');
  const now = new Date('2026-10-07T20:00:00Z');
  check('today', nc.notificationDayGroup('2026-10-07T10:00:00Z', now), 'today');
  check('yesterday', nc.notificationDayGroup('2026-10-06T10:00:00Z', now), 'yesterday');
  check('earlier', nc.notificationDayGroup('2026-10-01T10:00:00Z', now), 'earlier');
}

// PART 39 — album design editor, stage 1 (2026-10-08)
console.log('\n— PART 39: album editor —');
{
  const at = await loadModule('src/lib/albumTemplates.js', 'at39');
  const ad = await loadModule('src/lib/albumDesign.js', 'ad39');
  const badArea = at.PHOTO_TEMPLATES.filter((t) => Math.abs(t.cells.reduce((a, c) => a + c[2] * c[3], 0) / 100 - 100) > 1.5);
  check('every template covers the spread', badArea.length, 0);
  check('templates for 1..20 photos', at.PHOTO_COUNTS.join(','), Array.from({ length: 20 }, (_, i) => i + 1).join(','));
  const badGen = at.GENERATED_TEMPLATES.filter((t) => Math.abs(t.cells.reduce((a, c) => a + c[2] * c[3], 0) / 100 - 100) > 1);
  check('generated layouts cover the spread', badGen.length, 0);
  check('every count 2..20 has a mixed or landscape option', [...Array(19)].every((_, i) => at.templatesForCount(i + 2).length >= 2), true);
  check('his layouts listed first', at.templatesForCount(4)[0].id, 'p4-a');
  check('4 portrait columns are portrait', at.templateKind(at.getTemplate('p4-a')), 'portrait');
  const r = at.cellRects(at.getTemplate('p2-a'));
  check('outer edge full bleed', r[0].x, 0);
  check('gutter between cells = 38px', Math.round((r[1].x - (r[0].x + r[0].w)) / 100 * 9449), 38);
  const fl = at.cellRects(at.getTemplate('p2-b'), true);
  check('flip mirrors the big cell to the right', fl[0].x > 20, true);
  check('hebrew date', ad.hebrewDateText('2025-03-16'), 'ט״ז באדר, תשפ״ה');
  check('hebrew 15', ad.hebrewNumeral(15), 'ט״ו');
  check('dot date', ad.formatDotDate('2025-03-16'), '16.03.2025');
  check('camera prefix', ad.cameraOf('AVIRA-S-801.jpg') + '|' + ad.cameraOf('AVIRA-3.jpg'), 'AVIRA-S|AVIRA');
  const a = [
    { name: 'AVIRA-S-2.jpg', camera: 'AVIRA-S', time: '2026:07:05 14:00:00' },
    { name: 'AVIRA-10.jpg', camera: 'AVIRA', time: '2026:07:05 15:00:00' },
    { name: 'AVIRA-2.jpg', camera: 'AVIRA', time: '2026:07:05 13:00:00' },
    { name: 'no-time.jpg', camera: 'no-time', time: null },
  ];
  check('sort by shooting time, two cameras interleave', ad.sortAssets(a).map((x) => x.name).join(' '), 'AVIRA-2.jpg AVIRA-S-2.jpg AVIRA-10.jpg no-time.jpg');
  check('camera offset +2h moves its photos', ad.sortAssets(a, { 'AVIRA-S': 120 }).map((x) => x.name).join(' '), 'AVIRA-2.jpg AVIRA-10.jpg AVIRA-S-2.jpg no-time.jpg');
  const c = ad.computeCrop(200, 300, 6000, 4000, {});
  check('cover fills the cell height', Math.round(c.drawH), 300);
  check('centred', Math.round(c.offX), Math.round((200 - c.drawW) / 2));
  const edge = ad.computeCrop(200, 300, 6000, 4000, { cx: 0 });
  check('pan clamped (no white edge)', edge.offX, 0);
  const fit = ad.computeCrop(200, 300, 6000, 4000, { zoom: 0.01 });
  check('zoom out stops at whole photo inside', Math.round(fit.drawW), 200);
  check('zoomed-out photo stays inside the cell', fit.offY >= 0 && fit.offY + fit.drawH <= 300.001, true);
  check('names for title', ad.coupleNamesForTitle('דניאל וסבינה'), 'דניאל & סבינה');
  let pc = ad.setPageCount(ad.emptyDoc({}), 30);
  check('page count up', pc.doc.pages.length, 30);
  pc = ad.setPageCount(pc.doc, 5);
  check('page count down (empty ones)', pc.doc.pages.length + '/' + pc.blocked, '5/0');
  check('dpi of a 20×30cm cell from 6000×4000', ad.effectiveDpi({ w: 6000, h: 4000 }, { w: 25, h: 100 }), 339);
  let d = ad.emptyDoc({ names: 'Talya & Avinoam', date: '2025-03-16' });
  check('new doc = title + one spread', d.pages.map((p) => p.templateId).join(','), 't-a,p4-a');
  check('title prefilled', d.pages[0].title.hebrewDate, 'ט״ז באדר, תשפ״ה');
  const pid = d.pages[1].id;
  d = ad.placeAsset(d, pid, 0, 'A');
  d = ad.placeAsset(d, pid, 2, 'B');
  d = ad.setTemplate(d, pid, 'p2-a');
  check('template switch keeps photos in order', d.pages[1].slots.map((s) => s.assetId).join(','), 'A,B');
  d = ad.placeAsset(d, d.pages[0].id, 0, 'A');
  check('usage counts', JSON.stringify(ad.usageCounts(d)), JSON.stringify({ A: 2, B: 1 }));
  d = ad.swapSlots(d, { pageId: pid, index: 0 }, { pageId: pid, index: 1 });
  check('swap', d.pages[1].slots.map((s) => s.assetId).join(','), 'B,A');
  d = ad.duplicatePage(d, pid);
  d = ad.movePage(d, 2, 0);
  check('duplicate + move', d.pages.length + ':' + d.pages[0].templateId, '3:p2-a');
  check('price 32 spreads × 45', JSON.stringify(ad.priceSummary(32, 45)), JSON.stringify({ pages: 32, included: 30, extra: 2, extraCost: 90 }));
  check('price under 30', ad.priceSummary(24, 45).extraCost, 0);
}

// PART 40 — album auto-sketch (2026-10-08)
console.log('\n— PART 40: album auto-sketch —');
{
  const al = await loadModule('src/lib/albumAutoLayout.js', 'al40');
  const at = await loadModule('src/lib/albumTemplates.js', 'at40');
  const c = al.distributeCounts(148, 29);
  check('every photo placed (148 → 29 spreads)', c.reduce((a, b) => a + b, 0), 148);
  check('29 spreads', c.length, 29);
  check('hero every 5th (index 2) is small', c[2] <= 3 && c[7] <= 3, true);
  check('no spread over 10', Math.max(...c) <= 10, true);
  check('few photos → 1 each', al.distributeCounts(3, 10).join(','), '1,1,1');
  const capped = al.distributeCounts(400, 29);
  check('400 photos capped at 10 a spread', Math.max(...capped), 10);
  const P = { w: 4000, h: 6000 }; const L = { w: 6000, h: 4000 };
  const pick = al.pickTemplate([{ id: 'a', ...L }, { id: 'b', ...P }], null);
  const rects = at.cellRects(at.getTemplate(pick.templateId), pick.flip);
  const landscapeCell = rects.findIndex((r) => at.cellAspect(r) > 1);
  check('landscape photo lands in the landscape cell', landscapeCell >= 0 ? pick.assign[landscapeCell] : 0, 0);
  const four = [P, P, P, P].map((x, i) => ({ id: 'p' + i, ...x }));
  const first = al.pickTemplate(four, null);
  check('4 portraits → his most used 4-up (p4-a)', first.templateId, 'p4-a');
  // He repeats his 4-up when nothing else fits (e.g. spreads _03 and _04) — repeat is penalised, not forbidden.
  check('4 portraits again → still 4-up (nothing else fits)', al.pickTemplate(four, 'p4-a').templateId, 'p4-a');
  const mixed = [L, P, P].map((x, i) => ({ id: 'm' + i, ...x }));
  const m1 = al.pickTemplate(mixed, null);
  const m2 = al.pickTemplate(mixed, m1.templateId);
  check('with alternatives, the next spread varies', m2.templateId !== m1.templateId || m2.flip !== m1.flip, true);
  const assets = Array.from({ length: 150 }, (_, i) => ({ id: 'x' + i, ...(i % 3 ? L : P) }));
  const { pages, unused } = al.autoLayout(assets, { spreads: 30, title: { names: 'A & B' } });
  check('30 spreads', pages.length, 30);
  check('title spread first, names kept', pages[0].templateId + '|' + pages[0].title.names, 't-a|A & B');
  const used = pages.flatMap((p) => p.slots.map((s) => s.assetId)).filter(Boolean);
  check('all 150 used once', new Set(used).size + '/' + used.length + '/' + unused, '150/150/0');
  const firstIds = pages.slice(1, 4).map((p) => p.slots.map((s) => +s.assetId.slice(1)));
  check('order kept across spreads', Math.max(...firstIds[0]) < Math.min(...firstIds[1]) && Math.max(...firstIds[1]) < Math.min(...firstIds[2]), true);
  check('suggested spreads for 150', al.suggestedSpreads(150), 30);
}

// PART 41 — album export helpers (2026-10-08)
console.log('\n— PART 41: album export —');
{
  const ar = await loadModule('src/lib/albumRender.js', 'ar41');
  const at = await loadModule('src/lib/albumTemplates.js', 'at41');
  const jfif = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
  const out = ar.setJpegDpi(jfif, 300);
  check('dpi unit = inch', out[13], 1);
  check('x density 300', (out[14] << 8) | out[15], 300);
  check('y density 300', (out[16] << 8) | out[17], 300);
  check('non-JFIF untouched', Array.from(ar.setJpegDpi([1, 2, 3, 4])).join(','), '1,2,3,4');
  const rs = at.cellRects(at.getTemplate('p4-a')).map((r) => ar.pixelRect(r, 9449, 3543));
  check('cells end at the right edge', rs[3].x + rs[3].w, 9449);
  check('pixel gutter 38px', rs[1].x - (rs[0].x + rs[0].w), 38);
  check('full height', rs[0].h, 3543);
}

// PART 42 — couple edits: server sanitising + upload quality (2026-10-08)
console.log('\n— PART 42: couple edits —');
{
  const sz = await loadModule('supabase/functions/_shared/albumDesignSanitize.ts', 'sz42');
  const aa = await loadModule('src/lib/albumAssets.js', 'aa42');
  const studio = { assets: [{ id: 'd1' }, { id: 'd2' }], cameraOffsets: { X: 30 }, pages: [{ id: 's', templateId: 'p1-a', slots: [{ assetId: 'd1' }] }] };
  const assets = sz.clientAssets(studio, [{ id: 'up_1', name: 'a.jpg', w: 4000, h: 3000, fileKey: 't/o/client-uploads/a.jpg' }]);
  check('assets = studio + uploads', assets.map((a) => a.id).join(','), 'd1,d2,up_1');
  const evil = {
    assets: [{ id: 'evil', source: 'upload', fileKey: 'other-tenant/x.jpg' }],
    pages: [
      { id: 'a', templateId: 'p2-a', slots: [{ assetId: 'evil', zoom: 99, cx: -3, filter: 'url(javascript:x)' }, { assetId: 'up_1' }] },
      { id: 'a', templateId: '<script>', slots: [] },
      { id: 'c', templateId: 't-a', slots: [], title: { names: 'x'.repeat(500), color: 'red;background:url(x)', font: 'Comic' } },
    ],
  };
  const clean = sz.sanitizeClientDoc(evil, assets, studio);
  check('client assets ignored', clean.assets.map((a) => a.id).join(','), 'd1,d2,up_1');
  check('unknown photo emptied', clean.pages[0].slots[0].assetId, null);
  check('upload kept', clean.pages[0].slots[1].assetId, 'up_1');
  check('zoom clamped', clean.pages[0].slots[0].zoom, 4);
  check('cx clamped', clean.pages[0].slots[0].cx, 0);
  check('bad filter → none', clean.pages[0].slots[0].filter, 'none');
  check('bad template → p4-a', clean.pages[1].templateId, 'p4-a');
  check('duplicate page id fixed', clean.pages[1].id !== clean.pages[0].id, true);
  check('title trimmed', clean.pages[2].title.names.length, 120);
  check('bad colour → default', clean.pages[2].title.color, '#3a3a3a');
  check('bad font → bellefair', clean.pages[2].title.font, 'bellefair');
  check('camera offsets from studio', clean.cameraOffsets.X, 30);
  const rich = sz.sanitizeClientDoc({ pages: [{ id: 'r', templateId: 'g14-m1', blend: 'fade', foldOk: 'k', branding: { show: true, x: 500, y: 5, scale: 9 },
    slots: [{ assetId: 'd1', shape: 'ellipse', adj: { exposure: 9, contrast: -30, evil: 5 }, heal: [{ x: 2, y: 0.5, sx: 0.4, sy: 0.4, r: 0.03 }] }] }] }, assets, studio);
  const rs = rich.pages[0].slots[0];
  check('generated template id accepted', rich.pages[0].templateId, 'g14-m1');
  check('fade kept', rich.pages[0].blend, 'fade');
  check('ellipse kept', rs.shape, 'ellipse');
  check('adjustments clamped + unknown dropped', JSON.stringify(rs.adj), JSON.stringify({ exposure: 2, contrast: -30 }));
  check('heal point clamped', rs.heal[0].x, 1);
  check('branding clamped', JSON.stringify(rich.pages[0].branding), JSON.stringify({ show: true, x: 100, y: 5, scale: 3 }));
  const src = sz.sanitizeSource({ name: 'מגנטים', folderId: '1E27LBxgwCs_nn1jOCOlOp5QaOZTSQVO9', assets: [{ id: '11b94mvTIEWaWg_o7gx0py3zMLWPx3mwZ', name: 'a.jpg', w: 4000, h: 6000 }, { id: '../../x' }] });
  check('source: bad ids dropped', src.assets.length, 1);
  check('source: bad link rejected', sz.sanitizeSource({ name: 'x', folderId: 'javascript:alert(1)' }), null);
  check('source assets in the couple list (tab name)', sz.clientAssets(studio, [], [src]).find((a) => a.id === src.assets[0].id)?.group, 'מגנטים');
  const prods = { c1: { name: 'קנבס 40×60', price: 350, category: 'canvas' } };
  const en = sz.sanitizeEnlargements([{ assetId: 'd1', addonId: 'c1', orientation: 'landscape', by: 'studio' }, { assetId: 'nope', addonId: 'c1' }, { assetId: 'd2', addonId: 'zz' }], new Set(['d1', 'd2']), prods, 'couple');
  check('enlargement: only known photo + product', en.length, 1);
  check('enlargement: price snapshotted', en[0].addonName + '|' + en[0].addonPrice, 'קנבס 40×60|350');
  check('81 pages capped', sz.sanitizeClientDoc({ pages: Array.from({ length: 200 }, (_, i) => ({ id: 'p' + i, templateId: 'p1-a', slots: [] })) }, assets, studio).pages.length, 80);
  check('empty → studio pages', sz.sanitizeClientDoc({}, assets, studio).pages[0].id, 's');
  check('safe file name', sz.safeUploadName('../../etc/פספורט.png'), '.._.._etc_______.png');
  const w = (x) => aa.uploadQualityWarnings(x).map((y) => y.code).join(',');
  check('good photo → no warnings', w({ name: 'a.jpg', type: 'image/jpeg', size: 9e6, width: 6000, height: 4000 }), '');
  check('small photo', w({ name: 'a.jpg', type: 'image/jpeg', size: 2e6, width: 1600, height: 1200 }), 'small');
  check('screenshot', w({ name: 'IMG.PNG', type: 'image/png', size: 3e6, width: 1179, height: 2556 }), 'screenshot');
  check('whatsapp-compressed', w({ name: 'w.jpg', type: 'image/jpeg', size: 300000, width: 1600, height: 1200 }), 'small,compressed');
  check('heic flagged', w({ name: 'x.heic', type: 'image/heic', size: 3e6, width: 4000, height: 3000 }), 'type');
  check('upload src = signed url', aa.assetSrc({ id: 'up', source: 'upload', url: 'https://s/x' }), 'https://s/x');
  check('drive src = lh3', aa.assetSrc({ id: 'abc' }, 200), 'https://lh3.googleusercontent.com/d/abc=w200');
}

// PART 52 — "מידע" / "לקבל פרטים" count as asking (2026-10-09)
console.log('\n— PART 52: information requests —');
{
  const wi52 = await loadModule('supabase/functions/_shared/whatsappIntent.ts', 'wi52');
  check('"אשמח לקבל מידע לגבי צלם לחתונה" → reply', wi52.detectLeadIntent('אשמח לקבל מידע לגבי צלם לחתונה בבקשה', {}).isInquiry, true);
  check('"אפשר לקבל פרטים על צילום חתונה?" → reply', wi52.detectLeadIntent('אפשר לקבל פרטים על צילום חתונה?', {}).isInquiry, true);
  check('"מידע" alone, no service word → silent', wi52.detectLeadIntent('אשמח לקבל מידע', {}).isInquiry, false);
  check('a colleague asking for information → still silent (vendor veto)', wi52.detectLeadIntent('היי, אני צלם, אשמח לקבל מידע על חתונות אצלכם', {}).isInquiry, false);
}

// PART 56 — the automation cards keep their places (2026-10-12)
console.log('\n— PART 56: automation order —');
{
  const ao = await loadModule('src/lib/automationOrder.js', 'ao56');
  const rows = [
    { id: '1', type: 'album_reminder', created_date: '2026-09-01' },
    { id: '2', type: 'custom', created_date: '2026-09-03' },
    { id: '3', type: 'monthly_staff_summary', created_date: '2026-09-05' },
    { id: '4', type: 'custom', created_date: '2026-09-02' },
    { id: '5', type: 'questionnaire_send', created_date: '2026-09-04' },
  ];
  check('team first, then couples, then custom by creation', ao.sortAutomations(rows).map((r) => r.id).join(), '3,5,1,4,2');
  check('the same order whatever order the database returns', ao.sortAutomations([...rows].reverse()).map((r) => r.id).join(), '3,5,1,4,2');
}

// PART 55 — the WhatsApp-like home: which types, and "מה מחכה לי" (2026-10-12)
console.log('\n— PART 55: chat home —');
{
  const cm55 = await loadModule('src/lib/chatModel.js', 'cm55');
  check('home types: default = all but groups', cm55.homeTypesFrom(null).includes('group') + '|' + cm55.homeTypesFrom(null).includes('client'), 'false|true');
  check('home types: saved list kept, unknown keys dropped', cm55.homeTypesFrom(['lead', 'x', 'group']).join(), 'lead,group');
  check('home types: empty saved list → default', cm55.homeTypesFrom([]).length, cm55.DEFAULT_HOME_TYPES.length);
  const old = '2026-10-01T10:00:00Z';
  const waiting = { id: 'w', contactType: 'lead', lastInboundAt: '2026-10-12T09:00:00Z', lastMessageAt: '2026-10-12T09:00:00Z' };
  const hot = { id: 'h', contactType: 'lead', leadTemperature: 'hot', lastInboundAt: old, lastMessageAt: '2026-10-02T10:00:00Z' };
  const both = { ...waiting, id: 'b', leadTemperature: 'hot' };
  const grp = { id: 'g', contactType: 'group', lastInboundAt: '2026-10-12T09:00:00Z' };
  check('mine: waiting for me first, then hot; a group never', [waiting, hot, both, grp].map((c) => cm55.mineSection(c, {}) || '-').join(), 'needs,hot,needs,-');
  check('unread respects the home types (a group is not counted)', cm55.matchesBox(grp, 'unread', { unread: { g: 3 } }), false);
  check('preview: voice file / image type / a sentence kept', [cm55.previewText('b1-6e5e-4b24.oga'), cm55.previewText('imageMessage'), cm55.previewText('היי, מה המחיר?')].join('|'), '🎤 הודעה קולית|📷 תמונה|היי, מה המחיר?');
}

// PART 54 — the search box on "סטטוס עבודה" (2026-10-09)
console.log('\n— PART 54: work-status search —');
{
  const ps = await loadModule('src/lib/progressSearch.js', 'ps54');
  const ev = { date: '2026-06-24', coupleNames: 'עמית ושלומי', venue: 'גן הדר', team: [{ role: 'photographer1', staffMemberName: 'דניאל' }, { role: 'editor', staffMemberName: 'דרור' }] };
  const now = new Date('2026-10-09T10:00:00');
  const m = (q) => ps.matchesProgressSearch(ev, q, now);
  check('couple name', m('שלומי'), true);
  check('venue', m('גן הדר'), true);
  check('a team member', m('דרור'), true);
  check('two words from different fields', m('עמית דרור'), true);
  check('full date / day+month', m('24/6/2026') + '|' + m('24.6'), 'true|true');
  check('no match', m('אופק'), false);
  check('empty search matches all', m('  '), true);
}

// PART 53 — a date + "are you free / price" is enough without a service word (2026-10-09)
console.log('\n— PART 53: date + availability —');
{
  const w53 = await loadModule('supabase/functions/_shared/whatsappIntent.ts', 'w53');
  const yes = (t) => w53.detectLeadIntent(t, {}).isInquiry;
  check('"מתעניין לגבי התאריך 13/6/27 אתם פנויים?" → reply', yes('היי מה קורה אני מתעניין לגבי התאריך 13/6/27 אתם פנויים?'), true);
  check('"אשמח לבדוק זמינות ל13/6/27" → reply', yes('היי אשמח לבדוק זמינות ל13/6/27 בע״ה'), true);
  check('"אתה עוד זמין בתאריך שלנו של ה-10 ביוני?" → reply', yes('בוקר טוב דניאל, אתה עוד זמין בתאריך שלנו של ה-10 ביוני?'), true);
  check('a venue asking to post photos "להעלות … 3/6" → silent', yes('היי, זאת רחלי ממחלקת השיווק של האולם, אשמח שתאשרו לנו להעלות לרשתות תמונות של הזוג ספיר ושליו 3/6'), false);
  check('"פנויים מחר בערב לשיחה?" (no date) → silent', yes('פנויים מחר בערב לשיחה?'), false);
  check('a colleague with a date → silent', yes('היי, אני צלם, אתם פנויים ב-13/6?'), false);
  check('"יש לי זוג … פנויים 13/6" → silent', yes('יש לי זוג, אתם פנויים 13/6?'), false);
  check('the word switched off in the control centre → not counted', w53.detectLeadIntent('אתם פנויים ב-13/6/27?', { terms: { disabled: ['פנויים', 'פנוי'] } }).isInquiry, false);
}

// PART 51 — the chat's "🤖" buttons: send the bot's details request / price list by hand (2026-10-09)
console.log('\n— PART 51: manual bot sends —');
{
  const bs = await loadModule('supabase/functions/_shared/whatsappBotSend.ts', 'bs51');
  const st = { greetingText: 'היי! כדי לשלוח הצעה, מה השמות, התאריך, האולם ומספר המוזמנים?', greetingTextAd: 'היי מהמודעה!', pricelistUrl: 'https://x/p.jpg', pricelistText: 'המחירון שלנו' };
  const g = bs.planManualBotSend('greeting', st, { state: 'NEW', source: null });
  check('details request: the greeting text, NEW → AWAITING_DETAILS', g.sends.map((x) => x.type + ':' + x.text).join() + '|' + g.nextState, 'text:' + st.greetingText + '|AWAITING_DETAILS');
  check('from an ad → the ad greeting', bs.planManualBotSend('greeting', st, { state: 'NEW', source: 'facebook_ad' }).sends[0].text, 'היי מהמודעה!');
  check('already past the greeting → state kept', bs.planManualBotSend('greeting', st, { state: 'PRICELIST_SENT' }).nextState, null);
  const p = bs.planManualBotSend('pricelist', st, { state: 'NEW' });
  check('price list: image with the text as caption → PRICELIST_SENT', p.sends.map((x) => x.type).join() + '|' + p.sends[0].caption + '|' + p.nextState, 'file|המחירון שלנו|PRICELIST_SENT');
  check('no greeting configured → a clear error, nothing to send', bs.planManualBotSend('greeting', { ...st, greetingText: '' }, {}).error, 'אין הודעת פתיחה בהגדרות הבוט');
  check('no price list configured → a clear error', bs.planManualBotSend('pricelist', { ...st, pricelistUrl: '', pricelistText: '' }, {}).error, 'אין מחירון בהגדרות הבוט');
}

// PART 50 — the owner's own order of the chat boxes (2026-10-09)
console.log('\n— PART 50: box order —');
{
  const cm50 = await loadModule('src/lib/chatModel.js', 'cm50');
  const def = cm50.orderBoxes(null);
  check('no saved order → the default', def.primary.map((b) => b.key).join(), cm50.BOXES.filter((b) => b.primary).map((b) => b.key).join());
  const o = cm50.orderBoxes({ primary: ['hot', 'needs', 'lead', 'gone'], more: ['all', 'client', 'hot'] });
  check('saved order wins; "needs" moved up; unknown key and repeats dropped', o.primary.slice(0, 3).map((b) => b.key).join() + '|' + o.more[0].key, 'hot,needs,lead|all');
  check('boxes missing from the saved order still appear in their default place', o.primary.map((b) => b.key).includes('unread') && o.more.map((b) => b.key).includes('archive'), true);
  check('every box exactly once', o.primary.length + o.more.length, cm50.BOXES.length);
}

// PART 49 — the client's crew-role timeline in the chat (2026-10-09)
console.log('\n— PART 49: client role timeline —');
{
  const ct = await loadModule('src/lib/clientTimeline.js', 'ct49');
  const row = (tl) => tl.map((s) => `${s.label}:${s.name || '-'}:${s.done ? 'v' : s.current ? '>' : '.'}`).join('|');
  const ev = {
    team: [
      { role: 'photographer1', staffMemberName: 'דניאל' },
      { role: 'photographer2', staffMemberName: 'משה' },
      { role: 'videographer', staffMemberName: 'רון' },
      { role: 'editor', staffMemberName: 'יוסי' },
    ],
    photographer1Done: true,
  };
  const pkg2 = { photographers: 2, videographers: 1 };
  check('package 2+1: no video 2; צלם 1 done, צלם 2 next', row(ct.roleTimeline(ev, pkg2)), 'צלם 1:דניאל:v|צלם 2:משה:>|וידאו 1:רון:.|עורך:יוסי:.');
  check('package 2+2, video 2 not booked → shown unassigned', row(ct.roleTimeline(ev, { photographers: 2, videographers: 2 })), 'צלם 1:דניאל:v|צלם 2:משה:>|וידאו 1:רון:.|וידאו 2:-:.|עורך:יוסי:.');
  check('"אין צלם 2" → role left out', row(ct.roleTimeline({ ...ev, team: [ev.team[0], { role: 'photographer2', staffMemberName: 'אין צלם 2' }] }, pkg2)), 'צלם 1:דניאל:v|וידאו 1:-:.');
  check('a done flag without a person does not count', ct.roleTimeline({ team: [], photographer1Done: true }, { photographers: 1, videographers: 0 })[0].done, false);
  check('booked beyond the package still shown', row(ct.roleTimeline({ team: [{ role: 'videographer2', staffMemberName: 'אבי' }] }, { photographers: 1, videographers: 0 })), 'צלם 1:-:.|וידאו 2:אבי:>');
  check('all done → no current', ct.roleTimeline({ ...ev, photographer2Done: true, video1Done: true, editorDone: true }, pkg2).some((s) => s.current), false);
  check('no event → empty', ct.roleTimeline(null, pkg2).length, 0);
}

// PART 48 — AI sales help: price rules, parsing (2026-10-09)
console.log('\n— PART 48: AI sales rules —');
{
  const ar = await loadModule('supabase/functions/_shared/aiSalesRules.ts', 'ar48');
  const p2 = ar.DEFAULT_PRICE_RULES.packages.find((p) => p.name === 'חבילה 2');
  const p1 = ar.DEFAULT_PRICE_RULES.packages.find((p) => p.name === 'חבילה 1');
  const p3 = ar.DEFAULT_PRICE_RULES.packages.find((p) => p.name === 'חבילה 3');
  const p4 = ar.DEFAULT_PRICE_RULES.packages.find((p) => p.name === 'חבילה 4');
  check('פרימיום, regular day (Tue 6.4.27): 13,000 then 12,500', ar.allowedOffers(p2, '2027-04-06').join(), '13000,12500');
  check('פרימיום, Thursday (8.4.27): only 13,000', ar.allowedOffers(p2, '2027-04-08').join(), '13000');
  check('פרימיום, Friday (9.4.27): only 13,000', ar.allowedOffers(p2, '2027-04-09').join(), '13000');
  check('פרימיום, winter Thursday (4.2.27): winter wins → down to 12,000', ar.allowedOffers(p2, '2027-02-04').join(), '13000,12500,12000');
  check('פרימיום, unknown date = regular', ar.allowedOffers(p2, null).join(), '13000,12500');
  check('חבילה 1: 9,000; winter 8,500', ar.allowedOffers(p1, '2027-05-04').join() + '|' + ar.allowedOffers(p1, '2027-01-12').join(), '9000|9000,8500');
  check('חבילה 3: 14,500; winter 14,000', ar.allowedOffers(p3, '2027-05-04').join() + '|' + ar.allowedOffers(p3, '2027-01-12').join(), '14500|14500,14000');
  check('חבילה 4: never', ar.allowedOffers(p4, '2027-01-12').length, 0);
  check('rules text names the floor, no-discount and henna', (() => { const t = ar.priceRulesText(ar.DEFAULT_PRICE_RULES, '2027-04-06'); return t.includes('13,000 ← 12,500') && t.includes('חבילה 4: 11,000 ₪ — בלי הנחה') && t.includes('חינה'); })(), true);
  check('bad saved rules → the defaults', ar.parsePriceRules('not json').packages.length, ar.DEFAULT_PRICE_RULES.packages.length);
  const sug = ar.parseSuggestions('```json\n{"suggestions":[{"label":"קצר","text":"היי 😊"},{"label":"חם","text":"  "}],"note":"x"}\n```');
  check('suggestions: fenced JSON read, empty dropped', sug.suggestions.length + '|' + sug.note, '1|x');
  check('suggestions: prose → none', ar.parseSuggestions('sorry').suggestions.length, 0);
  check('improve: text', ar.parseImproved('{"text":"יאללה, נעזור לכם"}'), 'יאללה, נעזור לכם');
  const sm = ar.parseSummary('{"budget":"10K","offers":[{"price":12000,"date":"30.9"},{"price":"x"}],"status":"מחכים"}');
  check('summary: offers kept, junk dropped', sm.offers.map((o) => o.price).join() + '|' + sm.budget, '12000|10K');
  check('tag: known / unknown', ar.parseTag('Needs_Time') + '|' + ar.parseTag('angry'), 'needs_time|null');
  check('cost (Sonnet 5.5, 2/10 USD): 3k in + 400 out ≈ 3.7 agorot', ar.costIls(3000, 400), 0.037);
  const now = new Date('2026-10-09T10:00:00Z');
  check('needs_time → reminder in 3 days', ar.returnUpdateForTag('needs_time', {}, now)?.return_at, '2026-10-12T10:00:00.000Z');
  check('needs_time again while one waits → leave it', ar.returnUpdateForTag('needs_time', { return_at: '2026-10-11T00:00:00Z' }, now), null);
  check('they came back (ready) → pending reminder dropped', ar.returnUpdateForTag('ready', { return_at: '2026-10-11T00:00:00Z' }, now)?.return_at, null);
  check('already fired + needs_time again → a new one', !!ar.returnUpdateForTag('needs_time', { return_at: '2026-10-01T00:00:00Z', return_notified_at: '2026-10-01T00:00:00Z' }, now)?.return_at, true);
  check('no tag → nothing', ar.returnUpdateForTag(null, { return_at: 'x' }, now), null);
  check('hebrewDate: Thursday', ar.hebrewDate('2027-04-08'), 'יום חמישי 8.4.2027');
  const ex = ar.pickStyleExamples(['👍', 'https://x.co ראו את העבודות שלנו כאן בבקשה', 'היי עדי ואור, נשמח לבוא לקראתכם ❤️', 'היי עדי ואור, נשמח לבוא לקראתכם ❤️', 'א'.repeat(600)]);
  check('style examples: short / links / repeats / essays dropped', ex.length, 1);
  check('month start (Israel) for 9.10.2026', ar.israelMonthStartIso(now), '2026-09-30T21:00:00.000Z');
  const temp = await loadModule('supabase/functions/_shared/whatsappLeadTemperature.ts', 'temp48');
  check('one call: temperature + tag', JSON.stringify(temp.parseReplyLabel('{"temperature":"warm","reason":"יקר","tag":"discount"}')), JSON.stringify({ temperature: 'warm', reason: 'יקר', tag: 'discount' }));
  check('unknown tag → null, rating kept', temp.parseReplyLabel('{"temperature":"cold","tag":"angry"}').tag + '|' + temp.parseReplyLabel('{"temperature":"cold","tag":"angry"}').temperature, 'null|cold');
  const wi = await loadModule('supabase/functions/_shared/whatsappIntent.ts', 'tag48');
  const tb = { isInbound: true, isGroup: false, state: 'HANDED_OFF', contactType: 'lead', typeMessage: 'textMessage' };
  check('tag: a lead writes → yes (even when already hot)', wi.shouldTagReply(tb), true);
  check('tag: bot collecting details → no', wi.shouldTagReply({ ...tb, state: 'AWAITING_DETAILS' }), false);
  check('tag: client / staff / group / ours / voice → no',
    [wi.shouldTagReply({ ...tb, contactType: 'client' }), wi.shouldTagReply({ ...tb, contactType: 'staff' }), wi.shouldTagReply({ ...tb, isGroup: true }), wi.shouldTagReply({ ...tb, isInbound: false }), wi.shouldTagReply({ ...tb, typeMessage: 'audioMessage' })].some(Boolean), false);
  const dg = await loadModule('supabase/functions/_shared/whatsappDigest.ts', 'dg48');
  const wk = dg.composeWeekly({ newLeads: 9, hot: 2, tags: { discount: 3, needs_time: 1, other: 5 }, signed: 2, avgSignedPrice: 12750, returnDue: 1 });
  check('weekly: tags, average price, reminders', wk.includes('ביקשו הנחה 3 · צריכים זמן 1') && wk.includes('ממוצע 12,750 ₪') && wk.includes('ממתינים לחזרה שלך: 1') && !wk.includes('other'), true);
  check('weekly: no deals → no average', dg.composeWeekly({ newLeads: 0, hot: 0, tags: {}, signed: 0, avgSignedPrice: null, returnDue: 0 }).includes('ממוצע'), false);
  const aa = await loadModule('src/lib/aiAssist.js', 'aa48');
  const nowMs = Date.parse('2026-10-09T10:00:00Z');
  const conv = { contactType: 'lead', returnAt: '2026-10-09T07:00:00Z', lastInboundAt: '2026-10-06T10:00:00Z', lastMessageAt: '2026-10-06T10:00:00Z' };
  check('return due → yes', aa.isReturnDue(conv, nowMs), true);
  check('…but marked טופל after it → no', aa.isReturnDue({ ...conv, handledAt: '2026-10-09T08:00:00Z' }, nowMs), false);
  check('…or we wrote to them after it → no', aa.isReturnDue({ ...conv, lastMessageAt: '2026-10-09T09:00:00Z' }, nowMs), false);
  check('not yet → no', aa.isReturnDue({ ...conv, returnAt: '2026-10-10T07:00:00Z' }, nowMs), false);
  check('chip: due / tomorrow', aa.returnChip(conv, nowMs) + '|' + aa.returnChip({ ...conv, returnAt: '2026-10-10T07:00:00Z' }, nowMs), '⏰ לחזור עכשיו|⏰ לחזור מחר');
  check('manual reminder = 10:00 Israel (summer, UTC+3)', aa.returnAtFor(3, new Date(nowMs)), '2026-10-12T07:00:00.000Z');
  check('manual reminder = 10:00 Israel (winter, UTC+2)', aa.returnAtFor(1, new Date('2026-12-01T10:00:00Z')), '2026-12-02T08:00:00.000Z');
  check('offers line', aa.offersLine({ offers: [{ price: 13000, date: '30.9' }, { price: 12500 }] }), '13,000 ₪ (30.9) → 12,500 ₪');
  check('summary stale after a new message', aa.summaryIsStale({ aiSummaryAt: '2026-10-09T09:00:00Z', lastInboundAt: '2026-10-09T09:30:00Z' }) + '|' + aa.summaryIsStale({ aiSummaryAt: '2026-10-09T10:00:00Z', lastInboundAt: '2026-10-09T09:30:00Z' }), 'true|false');
  const cm48 = await loadModule('src/lib/chatModel.js', 'cm48');
  const due = { ...conv, returnAt: '2020-01-01T07:00:00Z', lastInboundAt: '2019-12-30T10:00:00Z', lastMessageAt: '2019-12-31T10:00:00Z' };
  check('due reminder → "דורש מענה" with its own label', cm48.needsReply(due) + '|' + cm48.waitingLabel(due), 'true|⏰ לחזור אליהם');
  check('…not "long wait" red', cm48.isLongWait(due), false);
  check('…staff never', cm48.needsReply({ ...due, contactType: 'staff' }), false);
  check('box ⏰ לחזור / tag box', cm48.matchesBox(due, 'return') + '|' + cm48.matchesBox({ ...due, aiTag: 'discount' }, 'tag:discount') + '|' + cm48.matchesBox({ ...due, aiTag: 'discount', contactType: 'client' }, 'tag:discount'), 'true|true|false');
}

// PART 47 — staff availability from the chat (2026-10-09)
console.log('\n— PART 47: staff availability batch —');
{
  const sb = await loadModule('src/lib/staffAvailabilityBatch.js', 'sab47');
  const today = '2026-10-09';
  const ev = (id, date, team, extra = {}) => ({ id, date, team, requiredCrew: 3, venue: 'אולם ' + id, coupleNames: 'זוג ' + id, ...extra });
  const events = [
    ev('a', '2026-11-01', [{ role: 'photographer1', staffMemberName: 'ג׳וני' }]),
    ev('b', '2026-11-02', [{ role: 'photographer1', staffMemberName: 'ג׳וני' }, { role: 'photographer2', staffMemberName: 'סלבה' }]),
    ev('c', '2026-11-03', [], { requiredCrew: 1 }),
    ev('d', '2026-11-04', [{ role: 'videographer', staffMemberName: 'איילון' }]),
    ev('e', '2026-11-04', []),
    ev('old', '2026-09-01', []),
  ];
  const list = sb.eventsMissingSlot({ events, slot: 'photographer2', today, staffName: 'איילון' });
  check('missing צלם 2: needed and empty, upcoming, not his own', list.map((x) => x.event.id).join(), 'a,e');
  check('busy that day flagged', list.find((x) => x.event.id === 'e').busyThatDay, true);
  check('one-photographer package never needs צלם 2', sb.slotNeeded(events[2], 'photographer2', null), false);
  const msg = sb.batchAvailabilityMessage({ name: 'איילון כהן', slot: 'photographer2', events: [events[0], events[4]], link: 'https://x/l' });
  check('batch message: greeting, slot, every event, link', [msg.startsWith('היי איילון!'), msg.includes('צלם ערב'), msg.includes('אולם a') && msg.includes('אולם e'), msg.endsWith('https://x/l')].join(), 'true,true,true,true');
  const combo = sb.combinedBookingMessage({ name: 'איילון', items: [{ event: events[0], slot: 'photographer2' }] });
  check('combined booking message', combo.includes('שובצת לאירועים') && combo.includes('צלם 2 · ערב'), true);
  const h = sb.availabilityHistory({
    staffName: 'איילון',
    eventsById: { a: events[0], d: events[3] },
    requests: [
      { id: 'r1', eventId: 'a', status: 'available', requestedAt: '2026-10-08' },
      { id: 'r0', eventId: 'a', status: 'declined', requestedAt: '2026-10-01' },
      { id: 'r2', eventId: 'd', status: 'available', requestedAt: '2026-10-08', assignedAt: '2026-10-09' },
      { id: 'r3', eventId: 'zz', status: 'pending', requestedAt: '2026-10-08', eventDateSnapshot: '2026-12-01' },
      { id: 'r4', eventId: 'a', status: 'pending', requestedAt: '2026-10-09', revokedAt: '2026-10-09' },
    ],
  });
  check('history: latest per event, revoked ignored', h.map((x) => x.request.id + ':' + x.state).join(), 'r1:available,r2:assigned,r3:pending');
  check('assigned but not told → unnotified', h.find((x) => x.request.id === 'r2').unnotified, true);
}

// PART 46 — availability answers coloured in the bell (2026-10-09)
console.log('\n— PART 46: availability answer colour —');
{
  const nc = await loadModule('src/lib/notificationCategories.js', 'nc46');
  const t = (title) => nc.availabilityAnswer({ type: 'staff_availability_response', title });
  check('free → green', t('סלבה פנוי/ה — עדי וטל'), 'available');
  check('not free → red', t('רודי לא פנוי/ה — שיר ורועי'), 'declined');
  check('other notifications untouched', nc.availabilityAnswer({ type: 'contract_signed', title: 'פנוי' }), null);
}

// PART 45 — year pickers up to 2050 (2026-10-09)
console.log('\n— PART 45: year options —');
{
  const yo = await loadModule('src/lib/yearOptions.js', 'yo45');
  const at = (y) => new Date(`${y}-06-01T12:00:00Z`);
  check('2026: same short list as before', yo.yearOptions({ now: at(2026) }).join(), '2025,2026,2027,2028,2029,2030');
  check('2031: moves forward by itself', yo.yearOptions({ now: at(2031) }).join(), '2030,2031,2032,2033,2034,2035');
  check('years with events are added (not before 2025)', yo.yearOptions({ now: at(2026), dates: ['2023-05-01', '2033-01-02'] }).join(), '2025,2026,2027,2028,2029,2030,2033');
  check('the range is 2025–2050', yo.FIRST_YEAR + '–' + yo.LAST_YEAR, '2025–2050');
  check('never past 2050', yo.yearOptions({ now: at(2048) }).join(), '2047,2048,2049,2050');
  check('the selected year is always there', yo.yearOptions({ now: at(2026), selected: 2040 }).includes(2040), true);
}

// PART 44 — dashboard "חורים השנה" (2026-10-09)
console.log('\n— PART 44: year gaps —');
{
  const eg = await loadModule('src/lib/eventGaps.js', 'eg44');
  const today = '2026-10-09';
  const full = [{ role: 'photographer1', staffMemberName: 'a' }, { role: 'photographer2', staffMemberName: 'b' }, { role: 'videographer', staffMemberName: 'c' }];
  const ok = { id: 'ok', date: '2026-11-20', requiredCrew: 3, team: full, googleCalendarEventId: 'g' };
  check('all good → no holes', eg.eventGaps(ok, { today, questionnaireFilled: true }).join(), '');
  check('missing team + calendar (upcoming)', eg.eventGaps({ ...ok, team: full.slice(0, 2), googleCalendarEventId: null }, { today }).join(), 'team,calendar');
  check('past: no team / calendar hole', eg.eventGaps({ ...ok, date: '2026-08-01', team: [], googleCalendarEventId: null, clientPaymentStatus: 'Paid' }, { today }).join(), '');
  check('past not paid (partial too)', eg.eventGaps({ ...ok, date: '2026-08-01', clientPaymentStatus: 'Partially Paid' }, { today }).join(), 'payment');
  check('today: not yet a payment hole', eg.eventGaps({ ...ok, date: today }, { today, questionnaireFilled: true }).join(), '');
  check('in progress counts, waiting / done do not', [
    eg.eventGaps({ ...ok, date: '2026-08-01', clientPaymentStatus: 'Paid', photographer1Done: true }, { today }).join(),
    eg.eventGaps({ ...ok, date: '2026-08-01', clientPaymentStatus: 'Paid' }, { today }).join(),
    eg.eventGaps({ ...ok, date: '2026-08-01', clientPaymentStatus: 'Paid', photographer1Done: true, photographer2Done: true, video1Done: true, rawDoneManual: true, finalDoneManual: true }, { today }).join(),
  ].join('|'), 'progress||');
  check('questionnaire: within 30 days only', [
    eg.eventGaps({ ...ok, date: '2026-10-30' }, { today, questionnaireFilled: false }).join(),
    eg.eventGaps({ ...ok, date: '2026-12-30' }, { today, questionnaireFilled: false }).join(),
    eg.eventGaps({ ...ok, date: '2026-10-30' }, { today, questionnaireFilled: null }).join(),
  ].join('|'), 'questionnaire||');
  const yg = eg.yearGaps([ok, { ...ok, id: 'x', team: [] }, { ...ok, id: 'y', date: '2027-01-05', team: [] }], { today, year: 2026 });
  check('year gaps: only that year, only with holes', Object.keys(yg).join(), 'x');
}

// PART 43 — album editor round 2: adjustments, fade, split, groups, presets, tags (2026-10-08)
console.log('\n— PART 43: album editor round 2 —');
{
  const aj = await loadModule('src/lib/albumAdjust.js', 'aj43');
  const at = await loadModule('src/lib/albumTemplates.js', 'at43');
  const al = await loadModule('src/lib/albumAutoLayout.js', 'al43');
  const ad = await loadModule('src/lib/albumDesign.js', 'ad43');
  check('neutral adj → no filter', aj.slotFilter({ adj: {} }, 'none'), 'none');
  check('same look → same id', aj.adjId({ exposure: 0.5, contrast: 10 }), aj.adjId({ contrast: 10, exposure: 0.5, tint: 0 }));
  check('adj + B&W chain', aj.slotFilter({ adj: { exposure: 0.5 } }, 'grayscale(1)').startsWith('url(#adj-') && aj.slotFilter({ adj: { exposure: 0.5 } }, 'grayscale(1)').endsWith('grayscale(1)'), true);
  const svg = aj.adjFilterSvg({ exposure: 1, shadows: 40, temp: 30, saturation: -20, sharpness: 50 });
  check('filter has all stages', ['slope="2"', 'type="table"', 'feColorMatrix type="matrix"', 'type="saturate"', 'feConvolveMatrix'].every((x) => svg.includes(x)), true);
  const tone = aj.toneTable({ shadows: 60 });
  check('shadows lift the dark end', tone[3] > 3 / 16, true);
  check('tone stays in 0..1', tone.every((v) => v >= 0 && v <= 1), true);
  check('docFilters dedupes', aj.docFilters({ pages: [{ slots: [{ adj: { exposure: 1 } }, { adj: { exposure: 1 } }, { adj: {} }] }] }).length, 1);
  const fr = at.layoutRects(at.getTemplate('p2-a'), false, 'fade');
  check('fade: first photo no fade', fr[0].fadeL, 0);
  check('fade: second fades over the first', fr[1].fadeL > 0 && fr[1].x < 50, true);
  check('fade: no white gutter', fr[0].x + fr[0].w, 50);
  const f0 = at.layoutRects(at.getTemplate('p2-a'), false, 'fade', 0);
  const f200 = at.layoutRects(at.getTemplate('p2-a'), false, 'fade', 200);
  check('fade 0% = no overlap', f0[1].x, 50);
  check('fade 200% = twice the band', Math.round((50 - f200[1].x) * 100) / 100, Math.round(2 * at.FADE_X * 100) / 100);
  check('fade strength clamped', at.layoutRects(at.getTemplate('p2-a'), false, 'fade', 999)[1].x, f200[1].x);
  const P = { w: 4000, h: 6000 }; const L = { w: 6000, h: 4000 };
  const byId = {}; const ids = [];
  for (let i = 0; i < 18; i++) { const a = { id: 'q' + i, name: 'AVIRA-' + i + '.jpg', ...(i % 2 ? L : P) }; byId[a.id] = a; ids.push(a); }
  check('20-photo layouts exist', al.rankTemplates(ids.slice(0, 18)).length > 0, true);
  let doc = ad.emptyDoc({ spreads: 2 });
  let g = al.placeGroup(doc, ids.slice(0, 8), { afterIndex: 0 });
  check('group → new spread after current', g.doc.pages.length + ':' + g.doc.pages[1].slots.filter((s) => s.assetId).length, '3:8');
  const big = al.placeGroup(doc, [...ids, ...ids.map((x) => ({ ...x, id: x.id + 'b' }))].slice(0, 30), { afterIndex: 0 });
  check('30 photos → 2 spreads (max 20 each)', big.pageIds.length, 2);
  const split = al.splitPage(g.doc, g.doc.pages[1].id, 3, byId);
  check('split 8 → 3 + 5', split.pages[1].slots.filter((s) => s.assetId).length + '+' + split.pages[2].slots.filter((s) => s.assetId).length, '3+5');
  check('split keeps the spread id', split.pages[1].id, g.doc.pages[1].id);
  check('split keeps order', split.pages[2].slots.map((s) => s.assetId).filter(Boolean).every((id) => ['q3', 'q4', 'q5', 'q6', 'q7'].includes(id)), true);
  const preset = al.presetFromDoc(split, 'test');
  const ap = al.applyPreset(ids, preset);
  check('preset reapplies layouts', ap.pages.map((p) => p.templateId).join(','), split.pages.map((p) => p.templateId).join(','));
  let tagged = ad.tagAssets({ tags: {} }, ['a', 'b'], 'chuppah');
  tagged = ad.tagAssets(tagged, ['a'], 'dancing');
  check('tags add up', tagged.tags.a.join(','), 'chuppah,dancing');
  check('tags clear', JSON.stringify(ad.tagAssets(tagged, ['a'], null).tags), JSON.stringify({ b: ['chuppah'] }));
  const withPhotos = ad.placeAsset(ad.placeAsset(ad.emptyDoc({}), 'x', 0, 'A'), 'x', 0, 'A');
  check('insert at index', ad.insertPageAt(withPhotos, 1).pages.length, 3);
  const before = ad.setTitle(g.doc, g.doc.pages[0].id, { names: 'דניאל & סבינה' });
  const reset = ad.resetSketch(before);
  check('reset: no photos left', reset.pages.every((p) => p.slots.every((s) => !s.assetId)), true);
  check('reset: same number of spreads', reset.pages.length, before.pages.length);
  check('reset: opening text kept', reset.pages[0].title.names, 'דניאל & סבינה');
  check('reset: bank kept', reset.assets === before.assets, true);
  // move / paste between pages
  let mv = ad.placeAsset(ad.placeAsset(ad.emptyDoc({ spreads: 3 }), 'x', 0, 'A'), 'x', 0, 'A');
  const p1 = mv.pages[1].id, p2 = mv.pages[2].id;
  mv = ad.placeAsset(mv, p1, 0, 'A');
  mv = ad.placeAsset(mv, p2, 0, 'B');
  const moved = ad.moveSlot(mv, { pageId: p1, index: 0 }, { pageId: p2, index: 0 });
  check('move: target gets the photo', moved.pages[2].slots[0].assetId, 'A');
  check('move: source empties', moved.pages[1].slots[0].assetId, null);
  check('move: replaced photo leaves the album (back to bank)', JSON.stringify(ad.usageCounts(moved)), JSON.stringify({ A: 1 }));
  const sw = ad.swapSlots(mv, { pageId: p1, index: 0 }, { pageId: p2, index: 0 });
  check('swap across pages', sw.pages[1].slots[0].assetId + sw.pages[2].slots[0].assetId, 'BA');
  const pasted = ad.pasteSlot(mv, p2, 1, { assetId: 'A', filter: 'bw-classic', adj: { exposure: 1 }, zoom: 2 });
  check('paste keeps the look, resets the crop', pasted.pages[2].slots[1].filter + '|' + pasted.pages[2].slots[1].zoom, 'bw-classic|1');
  const op = al.autoLayout(ids, { spreads: 6, openingCount: 3, openingEmpty: true });
  check('auto-sketch: opening with 3 empty frames', op.pages[0].templateId + ':' + op.pages[0].slots.filter((s) => s.assetId).length, 't-d:0');
  check('auto-sketch: album starts from the first photo', op.pages[1].slots.map((s) => s.assetId).includes('q0'), true);
  // drop on a page in the strip → joins it, both pages re-layout
  let jd = al.placeGroup(ad.emptyDoc({ spreads: 2 }), ids.slice(0, 4), { afterIndex: 0 }).doc;
  jd = al.placeGroup(jd, ids.slice(4, 9), { afterIndex: 1 }).doc;
  jd = { ...jd, assets: ids };
  const pA = jd.pages[1], pB = jd.pages[2];
  const lookIdx = pA.slots.findIndex((s) => s.assetId);
  jd = ad.updateSlot(jd, pA.id, lookIdx, { filter: 'bw-classic' });
  const movedId = jd.pages[1].slots[lookIdx].assetId;
  const j = al.addToPage(jd, pB.id, [movedId], byId, { pageId: pA.id, index: lookIdx });
  const cnt = (p) => p.slots.filter((s) => s.assetId).length;
  check('join: target +1, source −1', cnt(j.doc.pages[1]) + '/' + cnt(j.doc.pages[2]), '3/6');
  check('join: layouts changed to fit', j.doc.pages[1].slots.length + '/' + j.doc.pages[2].slots.length, '3/6');
  check('join: the photo keeps its B&W', j.doc.pages[2].slots.find((s) => s.assetId === movedId).filter, 'bw-classic');
  const fromBank = al.addToPage(jd, pB.id, ['q12'], byId);
  check('from the bank: target +1, nothing removed', cnt(fromBank.doc.pages[1]) + '/' + cnt(fromBank.doc.pages[2]), '4/6');
  check('opening takes max 3', !!al.addToPage(jd, jd.pages[0].id, ['q12', 'q13', 'q14', 'q15'], byId).error, true);
  const cutDoc = al.removeFromPage(jd, pB.id, 0, byId);
  check('cut: page closes the gap (5 → 4 frames)', cutDoc.pages[2].slots.length + '/' + cutDoc.pages[2].slots.filter((s) => s.assetId).length, '4/4');
  // ⌘+click several photos → move the group to another page (the owner's example: 6 → 2; a page of 3 gets the 4 → 7)
  let gd = al.placeGroup(ad.emptyDoc({ spreads: 2 }), ids.slice(0, 6), { afterIndex: 0 }).doc;
  gd = al.placeGroup(gd, ids.slice(6, 9), { afterIndex: 1 }).doc;
  const g6 = gd.pages[1], g3 = gd.pages[2];
  const pick = g6.slots.map((s, k) => (s.assetId ? k : -1)).filter((k) => k >= 0).slice(0, 4);
  const pickedIds = pick.map((k) => g6.slots[k].assetId);
  const gm = al.addToPage(gd, g3.id, pickedIds, byId, { pageId: g6.id, index: pick[0], indices: pick });
  check('group move: 6 → 2 and 3 → 7', cnt(gm.doc.pages[1]) + '/' + cnt(gm.doc.pages[2]), '2/7');
  check('group move: no empty frames left', gm.doc.pages[1].slots.length + '/' + gm.doc.pages[2].slots.length, '2/7');
  check('group move: the 4 photos are on the target', pickedIds.every((id) => gm.doc.pages[2].slots.some((s) => s.assetId === id)), true);
  check('group move: none left on the source', pickedIds.some((id) => gm.doc.pages[1].slots.some((s) => s.assetId === id)), false);
  check('group move: every photo still once', JSON.stringify(Object.values(ad.usageCounts(gm.doc)).every((n) => n === 1)), 'true');
  const all6 = g6.slots.map((s, k) => k);
  const gAll = al.addToPage(gd, g3.id, g6.slots.map((s) => s.assetId), byId, { pageId: g6.id, index: 0, indices: all6 });
  check('group move: whole page → source empty, target 9', cnt(gAll.doc.pages[1]) + '/' + cnt(gAll.doc.pages[2]), '0/9');
  const gCut = al.removeFromPage(gd, g6.id, pick, byId);
  check('group cut / delete: 6 → 2 frames', gCut.pages[1].slots.length + '/' + cnt(gCut.pages[1]), '2/2');
  check('fromIndices: single / group', al.fromIndices({ index: 3 }).join() + '|' + al.fromIndices({ index: 0, indices: [1, 2] }).join(), '3|1,2');
  const lf = ad.titleLineFonts({ font: 'josefin' });
  check('fonts synced: one font, Hebrew date falls back to a Hebrew font', lf.names.id + lf.date.id + '|' + lf.hebrew.id, 'josefinjosefin|bellefair');
  const lf2 = ad.titleLineFonts({ font: 'josefin', syncFonts: false, fontNames: 'greatvibes', fontHebrew: 'frank' });
  check('fonts per line', lf2.names.id + '|' + lf2.date.id + '|' + lf2.hebrew.id, 'greatvibes|josefin|frank');
  const picked = al.autoLayout(ids, { spreads: 6, openingCount: 2, openingIds: ['q11', 'q5'] });
  check('opening = the 2 picked photos', picked.pages[0].slots.map((s) => s.assetId).sort().join(','), 'q11,q5');
  check('picked photos not repeated later', picked.pages.slice(1).flatMap((p) => p.slots.map((s) => s.assetId)).some((x) => x === 'q11' || x === 'q5'), false);
  check('the rest are all used', picked.pages.slice(1).flatMap((p) => p.slots.map((s) => s.assetId)).filter(Boolean).length + picked.unused, 16);
  // sketch by tags
  const tg = {};
  ids.slice(0, 6).forEach((a) => (tg[a.id] = ['chuppah']));
  ids.slice(6, 10).forEach((a) => (tg[a.id] = ['bride_prep']));
  const bt = al.autoLayoutByTags(ids, { spreads: 8, openingCount: 1, openingIds: ['q15'], tags: tg, sections: [{ id: 'bride_prep', label: 'התארגנות כלה' }, { id: 'chuppah', label: 'חופה' }] });
  check('by tags: opening = picked', bt.pages[0].slots.map((s) => s.assetId).filter(Boolean).join(), 'q15');
  check('by tags: sections in the chosen order', [...new Set(bt.pages.slice(1).map((p) => p.section))].join(' > '), 'התארגנות כלה > חופה > ללא תווית');
  const mixed = bt.pages.slice(1).some((p) => new Set(p.slots.map((s) => (s.assetId ? (tg[s.assetId]?.[0] || 'none') : null)).filter(Boolean)).size > 1);
  check('by tags: no page mixes tags', mixed, false);
  check('by tags: every photo once', bt.pages.flatMap((p) => p.slots.map((s) => s.assetId)).filter(Boolean).length, 18);
  const noUn = al.autoLayoutByTags(ids, { spreads: 8, openingCount: 1, openingIds: ['q15'], tags: tg, sections: [{ id: 'chuppah', label: 'חופה' }], includeUntagged: false });
  check('by tags: untagged left out when asked', noUn.unused, 11);
  const pc = ad.setPageCount(g.doc, 1);
  check('page count never deletes spreads with photos', pc.blocked, 1);
}

// =====================================================================================
// PART 57 — leads pack (2026-10-13): contract opened, unsigned-contract reminder, missed
// calls, lead source, monthly leads report
console.log('\n— PART 57: leads pack —');
{
  const cvS = await loadModule('supabase/functions/_shared/contractViews.ts', 'cvs57');
  check('stamp: couple opens unsigned contract', cvS.shouldStampContractView({ purpose: 'contract', signedAt: null, viewerIsStudio: false }), true);
  check('stamp: questionnaire page does not count', cvS.shouldStampContractView({ purpose: undefined, signedAt: null, viewerIsStudio: false }), false);
  check('stamp: after signing does not count', cvS.shouldStampContractView({ purpose: 'contract', signedAt: '2026-10-01T10:00:00Z', viewerIsStudio: false }), false);
  check('stamp: the studio itself does not count', cvS.shouldStampContractView({ purpose: 'contract', signedAt: null, viewerIsStudio: true }), false);
  const now57 = new Date('2026-10-13T09:00:00Z');
  const u1 = cvS.contractViewUpdate({ contract_viewed_first_at: null, contract_view_count: 0 }, now57);
  check('first view', [u1.first, u1.contract_view_count, u1.contract_viewed_first_at], [true, 1, now57.toISOString()]);
  const u2 = cvS.contractViewUpdate({ contract_viewed_first_at: '2026-10-10T09:00:00Z', contract_view_count: 2 }, now57);
  check('later view keeps first, counts up', [u2.first, u2.contract_view_count, u2.contract_viewed_first_at], [false, 3, '2026-10-10T09:00:00Z']);

  const cv = await loadModule('src/lib/contractViews.js', 'cv57');
  const nowL = new Date('2026-10-13T12:00:00Z');
  check('view info: not sent → null', cv.contractViewInfo({ contractSent: false }, nowL), null);
  check('view info: signed → null', cv.contractViewInfo({ contractSent: true, signedAt: '2026-10-01' }, nowL), null);
  check('view info: sent, never opened', cv.contractViewInfo({ contractSent: true, contractViewCount: 0 }, nowL), { opened: false, text: '📭 עוד לא פתחו את החוזה' });
  check('view info: opened yesterday 3 times', cv.contractViewInfo({ contractSent: true, contractViewCount: 3, contractViewedAt: '2026-10-12T18:40:00Z' }, nowL),
    { opened: true, text: '👁 פתחו את החוזה 3 פעמים · אחרונה אתמול 21:40' });
  check('when label: today', cv.whenLabel('2026-10-13T07:05:00Z', nowL), 'היום 10:05');
  check('when label: older', cv.whenLabel('2026-10-02T07:05:00Z', nowL), '2.10 10:05');

  const cr = await loadModule('src/lib/contractReminder.js', 'cr57');
  const base = { contractSent: true, signedAt: null, status: 'נשלחה הצעה', phoneNumber: '0501234567', eventDate: '2027-05-01', contractSentAt: '2026-10-09T10:00:00Z' };
  check('reminder due after 4 days', cr.isContractReminderDue(base, nowL), true);
  check('not due after 2 days', cr.isContractReminderDue({ ...base, contractSentAt: '2026-10-11T10:00:00Z' }, nowL), false);
  check('not due when signed', cr.isContractReminderDue({ ...base, signedAt: '2026-10-12' }, nowL), false);
  check('not due when done', cr.isContractReminderDue({ ...base, contractReminderDoneAt: '2026-10-12' }, nowL), false);
  check('not due when lost', cr.isContractReminderDue({ ...base, status: 'לא רלוונטי' }, nowL), false);
  check('not due when event passed', cr.isContractReminderDue({ ...base, eventDate: '2026-10-01' }, nowL), false);
  check('not due without phone', cr.isContractReminderDue({ ...base, phoneNumber: '' }, nowL), false);
  check('not due after 60+ days', cr.isContractReminderDue({ ...base, contractSentAt: '2026-07-01T10:00:00Z' }, nowL), false);
  check('oldest first', cr.dueContractReminders([{ ...base, id: 'b', contractSentAt: '2026-10-08T10:00:00Z' }, { ...base, id: 'a', contractSentAt: '2026-10-01T10:00:00Z' }], nowL).map((l) => l.id), ['a', 'b']);

  const mc = await loadModule('supabase/functions/_shared/whatsappMissedCall.ts', 'mc57');
  check('missed statuses', ['offer', 'pickUp', 'hungUp', 'declined', 'missed'].map(mc.isMissedCallStatus), [false, false, true, true, true]);
  const nowC = new Date('2026-10-13T10:00:00Z');
  const ok = { enabled: true, text: 'היי', contactType: 'unknown', isGroup: false, optedOut: false, hasPhone: true,
    missedCallAt: '2026-10-13T09:58:00Z', replyAt: null, studioRepliedSince: false, inQuietHours: false, now: nowC };
  check('reply: unknown number', mc.decideMissedCallReply(ok), { send: true });
  check('reply: lead', mc.decideMissedCallReply({ ...ok, contactType: 'lead' }), { send: true });
  check('no reply: client', mc.decideMissedCallReply({ ...ok, contactType: 'client' }), { send: false, reason: 'not_lead' });
  check('no reply: staff', mc.decideMissedCallReply({ ...ok, contactType: 'staff' }), { send: false, reason: 'not_lead' });
  check('no reply: switched off', mc.decideMissedCallReply({ ...ok, enabled: false }), { send: false, reason: 'disabled' });
  check('no reply: opted out', mc.decideMissedCallReply({ ...ok, optedOut: true }), { send: false, reason: 'opted_out' });
  check('no reply: already replied', mc.decideMissedCallReply({ ...ok, replyAt: '2026-10-13T09:59:00Z' }), { send: false, reason: 'already_replied' });
  check('no reply: studio answered', mc.decideMissedCallReply({ ...ok, studioRepliedSince: true }), { send: false, reason: 'studio_replied' });
  check('later: quiet hours', mc.decideMissedCallReply({ ...ok, inQuietHours: true }), { send: false, reason: 'quiet_hours' });
  check('no reply: older than 12h', mc.decideMissedCallReply({ ...ok, missedCallAt: '2026-10-12T21:00:00Z' }), { send: false, reason: 'expired' });
  check('no reply: unknown number the studio already wrote to', mc.decideMissedCallReply({ ...ok, studioEverWrote: true }), { send: false, reason: 'known_to_studio' });
  check('reply: lead even if the studio wrote before', mc.decideMissedCallReply({ ...ok, contactType: 'lead', studioEverWrote: true }), { send: true });
  check('call time from Green API timestamp', mc.callTime({ timestamp: 1791820800 }, nowC).toISOString(), new Date(1791820800 * 1000).toISOString());
  check('call time: missing → now', mc.callTime({}, nowC).toISOString(), nowC.toISOString());
  check('call time: future → now', mc.callTime({ timestamp: 9999999999 }, nowC).toISOString(), nowC.toISOString());
  check('cooldown: reply 2h ago stays', mc.shouldResetMissedCallReply('2026-10-13T08:00:00Z', nowC), false);
  check('cooldown: reply yesterday resets', mc.shouldResetMissedCallReply('2026-10-12T08:00:00Z', nowC), true);
  check('cooldown: never replied', mc.shouldResetMissedCallReply(null, nowC), false);

  const ls = await loadModule('src/lib/leadSources.js', 'ls57');
  check('sources: defaults then own', ls.leadSourceOptions(['גוגל', 'חתונה של חברים', '', null]).slice(-1), ['חתונה של חברים']);
  check('sources: no repeats', ls.leadSourceOptions(['גוגל']).filter((x) => x === 'גוגל').length, 1);
  check('source from ad chat', ls.sourceFromConversation({ source: 'facebook_ad' }), 'מודעה בפייסבוק');
  check('source from plain chat', ls.sourceFromConversation({ source: null }), '');

  const lr = await loadModule('src/lib/leadReport.js', 'lr57');
  const leads = [
    { createdAt: '2026-09-02T10:00:00Z', signedAt: '2026-09-10T10:00:00Z', status: 'חוזה', finalPrice: 13000, source: 'אינסטגרם' },
    { createdAt: '2026-09-05T10:00:00Z', signedAt: null, status: 'לא רלוונטי', finalPrice: 0, source: 'גוגל' },
    { createdAt: '2026-09-30T22:30:00Z', signedAt: null, status: 'חדש', finalPrice: 0, source: '' }, // 1.10 in Israel
    { createdAt: '2026-08-13T10:00:00Z', signedAt: '2026-09-20T10:00:00Z', status: 'חוזה', finalPrice: 12000, source: null },
  ];
  const convs = [{ createdAt: '2026-09-03T10:00:00Z', contactType: 'unknown' }, { createdAt: '2026-09-04T10:00:00Z', contactType: 'staff' }];
  const sep = lr.monthStats(leads, convs, '2026-09');
  check('report: new leads (Israel month)', sep.newLeads, 2);
  check('report: signed this month', [sep.signed, sep.signedTotal, sep.avgPrice], [2, 25000, 12500]);
  check('report: cohort conversion', [sep.cohortSigned, sep.conversion], [1, 50]);
  check('report: lost', sep.lost, 1);
  check('report: inquiries skip staff', sep.inquiries, 1);
  check('report: by source', sep.bySource.map((r) => [r.source, r.leads, r.signed]), [['אינסטגרם', 1, 1], ['גוגל', 1, 0]]);
  check('report: october gets the late-night lead', lr.monthStats(leads, convs, '2026-10').bySource.map((r) => r.source), ['לא צוין']);
  check('report: august not reliable', lr.monthStats(leads, convs, '2026-08').newLeadsReliable, false);
  check('report: prev month over new year', lr.prevMonthKey('2026-01'), '2025-12');
  check('report: last months', lr.lastMonths('2026-02', 3), ['2025-12', '2026-01', '2026-02']);
  check('report: delta', [lr.delta(5, 3), lr.delta(2, 4), lr.delta(3, 3), lr.delta(1, null)], ['+2', '−2', '0', null]);
}

// =====================================================================================
// PART 58 — reactions on messages, clickable links (2026-10-13)
console.log('\n— PART 58: reactions, links —');
{
  const rx = await loadModule('src/lib/reactions.js', 'rx58');
  const msgs = [
    { idMessage: 'A', direction: 'outbound_human', typeMessage: 'textMessage', bodyText: 'שלום' },
    { idMessage: 'B', direction: 'inbound', typeMessage: 'textMessage', bodyText: 'היי' },
    { idMessage: 'r1', direction: 'inbound', typeMessage: 'reactionMessage', bodyText: '👍', quotedIdMessage: 'A' },
    { idMessage: 'r2', direction: 'inbound', typeMessage: 'reactionMessage', bodyText: '❤️', quotedIdMessage: 'A' },
    { idMessage: 'r3', direction: 'outbound_human', typeMessage: 'reactionMessage', bodyText: '🙏', quotedIdMessage: 'B' },
    { idMessage: 'r4', direction: 'outbound_human', typeMessage: 'reactionMessage', bodyText: '😂', quotedIdMessage: 'B' },
    { idMessage: 'r5', direction: 'outbound_human', typeMessage: 'reactionMessage', bodyText: '', quotedIdMessage: 'B' },
    { idMessage: 'r6', direction: 'inbound', typeMessage: 'reactionMessage', bodyText: '🔥', quotedIdMessage: 'OLD' },
    { idMessage: 'r7', direction: 'inbound', typeMessage: 'reactionMessage', bodyText: '', quotedIdMessage: 'OLD' },
  ];
  const g = rx.groupReactions(msgs);
  check('reactions leave the timeline (old target stays as a line)', g.messages.map((m) => m.idMessage), ['A', 'B', 'r6']);
  check('their newer reaction replaces the older', g.reactionsByTarget.A, [{ emoji: '❤️', mine: false, by: null }]);
  check('my reaction removed → nothing on B', g.reactionsByTarget.B, undefined);
  const g2 = rx.groupReactions([...msgs.slice(0, 2), { idMessage: 'x', direction: 'outbound_human', typeMessage: 'reactionMessage', bodyText: '🙏', quotedIdMessage: 'B' }, { idMessage: 'y', direction: 'inbound', typeMessage: 'reactionMessage', bodyText: '👍', quotedIdMessage: 'B' }]);
  check('both sides on one message', g2.reactionsByTarget.B, [{ emoji: '🙏', mine: true, by: null }, { emoji: '👍', mine: false, by: null }]);
  const g3 = rx.groupReactions([msgs[0], { idMessage: 'g1', direction: 'inbound', senderChatId: '1@c.us', senderName: 'דנה', typeMessage: 'reactionMessage', bodyText: '👍', quotedIdMessage: 'A' }, { idMessage: 'g2', direction: 'inbound', senderChatId: '2@c.us', senderName: 'רון', typeMessage: 'reactionMessage', bodyText: '❤️', quotedIdMessage: 'A' }]);
  check('group: one per person', g3.reactionsByTarget.A.map((r) => r.by), ['דנה', 'רון']);

  const st = await loadModule('supabase/functions/_shared/whatsappStatus.ts', 'st58');
  check('reaction target from quotedMessage', st.extractQuotedId({ typeMessage: 'reactionMessage', quotedMessage: { stanzaId: 'AC8E' }, extendedTextMessageData: { text: '❤️' } }), 'AC8E');
  check('quoted reply target unchanged', st.extractQuotedId({ typeMessage: 'quotedMessage', extendedTextMessageData: { stanzaId: 'Q1' }, quotedMessage: { stanzaId: 'ignored' } }), 'Q1');
  const lk = await loadModule('src/lib/linkify.js', 'lk58');
  check('link in text', lk.linkifyParts('ראו https://studioplan.co.il/x עכשיו'), [{ text: 'ראו ' }, { href: 'https://studioplan.co.il/x', text: 'https://studioplan.co.il/x' }, { text: ' עכשיו' }]);
  check('trailing punctuation stays text', lk.linkifyParts('(https://a.co/b).'), [{ text: '(' }, { href: 'https://a.co/b', text: 'https://a.co/b' }, { text: ').' }]);
  check('www gets https', lk.linkifyParts('www.avira.co.il')[0].href, 'https://www.avira.co.il');
  check('javascript: is not a link', lk.linkifyParts('javascript:alert(1)'), [{ text: 'javascript:alert(1)' }]);
  check('no links', lk.linkifyParts('שלום'), [{ text: 'שלום' }]);
  check('two links', lk.linkifyParts('https://a.co https://b.co').filter((p) => p.href).length, 2);
}

// =====================================================================================
// PART 59 — forward a message (2026-10-13)
console.log('\n— PART 59: forward —');
{
  const fw = await loadModule('supabase/functions/_shared/whatsappForward.ts', 'fw59');
  const fl = await loadModule('src/lib/forward.js', 'fl59');
  for (const [name, mod] of [['server', fw], ['screen', fl]]) {
    check(`${name}: a real message can be forwarded`, mod.isForwardableMessage({ idMessage: '3EB0ABC', typeMessage: 'imageMessage' }), true);
    check(`${name}: a missed-call line cannot`, mod.isForwardableMessage({ idMessage: 'call-ABC', typeMessage: 'missedCall' }), false);
    check(`${name}: a bot row without a send id cannot`, mod.isForwardableMessage({ idMessage: 'bot-x-1', typeMessage: 'textMessage' }), false);
    check(`${name}: a reaction cannot`, mod.isForwardableMessage({ idMessage: 'R1', typeMessage: 'reactionMessage' }), false);
    check(`${name}: no id cannot`, mod.isForwardableMessage({ typeMessage: 'textMessage' }), false);
  }
  const known = ['a', 'b', 'c', 'd', 'e', 'f'];
  check('plan: ok, repeats and the source removed', fw.planForward({ sourceConversationId: 's', targetIds: ['a', 'a', 's', 'b'], knownTargetIds: known }), { ok: true, targets: ['a', 'b'] });
  check('plan: nothing picked', fw.planForward({ sourceConversationId: 's', targetIds: [], knownTargetIds: known }).ok, false);
  check('plan: more than 5', fw.planForward({ sourceConversationId: 's', targetIds: known, knownTargetIds: known }).ok, false);
  check('plan: a chat of another studio', fw.planForward({ sourceConversationId: 's', targetIds: ['zzz'], knownTargetIds: known }), { ok: false, error: 'שיחה לא נמצאה' });
  check('plan: not a list', fw.planForward({ sourceConversationId: 's', targetIds: 'a', knownTargetIds: known }).ok, false);
  const convs = [
    { id: 's', chatId: '1@c.us', title: 'מקור', lastMessageAt: '2026-10-13' },
    { id: 'x', chatId: '2@c.us', title: 'דנה', phone: '0501234567', lastMessageAt: '2026-10-10' },
    { id: 'y', chatId: '3@c.us', title: 'רון', phone: '0529999999', lastMessageAt: '2026-10-12' },
    { id: 'z', chatId: null, title: 'בלי צ׳אט', lastMessageAt: '2026-10-13' },
    { id: 'w', chatId: '4@c.us', title: 'ארכיון', archivedAt: '2026-10-01', lastMessageAt: '2026-10-13' },
  ];
  const title = (c) => c.title;
  check('candidates: newest first, archive last, no source / no chat', fl.forwardCandidates(convs, 's', '', title).map((c) => c.id), ['y', 'x', 'w']);
  check('candidates: by name', fl.forwardCandidates(convs, 's', 'דנ', title).map((c) => c.id), ['x']);
  check('candidates: by phone digits', fl.forwardCandidates(convs, 's', '999', title).map((c) => c.id), ['y']);
}

// =====================================================================================
// PART 60 — payment requests per business (2026-10-14)
console.log('\n— PART 60: payment entity —');
{
  const pe = await loadModule('src/lib/paymentEntity.js', 'pe60');
  check('default: remembered business', pe.defaultEntity({ paymentEntity: 'company' }), 'company');
  check('default: last request when nothing remembered', pe.defaultEntity({ paymentRequestEntity: 'sole_prop' }), 'sole_prop');
  check('default: unknown → null (owner chooses)', pe.defaultEntity({}), null);
  check('default: junk → null', pe.defaultEntity({ paymentEntity: 'x' }), null);
  const tpls = { template_payment_request: 'היי {{names}} יתרה {{balance}} בנק מורשה', template_payment_request_company: '' };
  check('message: sole prop template', pe.paymentMessageFor('sole_prop', tpls, { names: 'דנה ורון', balance: 12500 }).text, 'היי דנה ורון יתרה 12,500 בנק מורשה');
  const co = pe.paymentMessageFor('company', tpls, { names: 'דנה', balance: 500 });
  check('message: empty company template → default + flag', [co.missingTemplate, co.text.includes('500')], [true, true]);
  const inc = pe.paymentMessageFor('company', { template_payment_request_company: 'היי {{names}}\nבנק: \nמספר חשבון: 123' }, { names: 'א', balance: 1 });
  check('message: empty bank line flagged', inc.incomplete, true);
  const full = pe.paymentMessageFor('company', { template_payment_request_company: 'היי\nבנק: לאומי\nמספר חשבון: 123' }, { names: 'א', balance: 1 });
  check('message: full template not flagged', [full.missingTemplate, full.incomplete], [false, false]);
  check('payment link placeholder removed', pe.paymentMessageFor('sole_prop', { template_payment_request: 'שלמו {{payment_link}}!' }, { names: '', balance: 0 }).text, 'שלמו !');
  check('invoice conflict: other business', pe.invoiceEntityConflict({ paymentEntity: 'company' }, 'sole_prop'), 'company');
  check('invoice conflict: same business', pe.invoiceEntityConflict({ paymentEntity: 'company' }, 'company'), null);
  check('invoice conflict: unknown business', pe.invoiceEntityConflict({}, 'company'), null);
  check('request line', pe.paymentRequestLine({ paymentRequestEntity: 'company', paymentRequestSentAt: '2026-10-12T10:00:00Z' }), '💳 דרישת תשלום: חברה בע״מ · 12.10');
  check('request line: none', pe.paymentRequestLine({}), null);
}

// =====================================================================================
// PART 36b — "תשובות זמינות": already booked that day on another event (2026-11-09, the owner: איילון "פנוי" for שחר ובן
// while he is צלם 1 at קמילה ואסף that day — "אסור שזה יקרה")
console.log('\n— PART 36b: availability answers — booked elsewhere that day —');
{
  const ai = await loadModule('src/lib/availabilityInbox.js', 'availinbox36b');
  const shachar = { id: 'S', sourceLeadId: 'LS', date: '2027-06-09', coupleNames: 'שחר ובן', team: [{ role: 'photographer1', staffMemberName: 'אביהו' }, { role: 'editor', staffMemberName: 'דרור' }] };
  const kamila = { id: 'K', date: '2027-06-09', coupleNames: 'קמילה ואסף', team: [{ role: 'photographer1', staffMemberName: 'איילון' }, { role: 'editor', staffMemberName: 'דרור ' }] };
  const req = (o) => ({ eventId: 'S', leadId: 'LS', role: 'photographer', eventDateSnapshot: '2027-06-09', requestedAt: '2026-08-24T10:00:00Z', ...o });
  const out = ai.buildAvailabilityInbox({ today: '2026-11-09', events: [shachar, kamila], requests: [
    req({ id: 'a', staffMemberId: 's1', staffNameSnapshot: 'איילון', status: 'available', teamRole: 'photographer2' }),
    req({ id: 'b', staffMemberId: 's2', staffNameSnapshot: 'אני (דניאל)', status: 'available', teamRole: 'photographer2' }),
    req({ id: 'c', staffMemberId: 's3', staffNameSnapshot: 'איילון', status: 'pending', eventId: 'K2', leadId: 'LX', requestedAt: '2026-08-25T10:00:00Z' }),
    req({ id: 'd', staffMemberId: 's4', staffNameSnapshot: 'דרור', status: 'available', role: 'editor', teamRole: 'editor' }),
  ] });
  const g = out.groups.find((x) => x.key === 'S');
  const row = (name) => g.rows.find((x) => x.request.staffNameSnapshot === name);
  check('booked elsewhere that day → "busy" (where), no slot to assign; the free one still decides; the editor is never busy', [
    row('איילון').state, row('איילון').busy, row('איילון').freeSlots, row('אני (דניאל)').state, row('דרור').state === 'busy',
  ], ['busy', { eventId: 'K', couple: 'קמילה ואסף', role: 'photographer1' }, [], 'decide', false]);
  check('"busy" is not counted in "צריך החלטה" / "ממתינים"; a lead with no event yet: any event that day counts', [
    g.toDecide, out.groups.find((x) => x.key === 'lead:LX').rows[0].state,
  ], [1, 'busy']);
}

// PART 61 — crew picker: search, order, one-time crew member (2026-10-15)
console.log('\n— PART 61: crew picker —');
{
  const sp = await loadModule('src/lib/staffPicker.js', 'sp61');
  check('slot → job role', ['photographer2', 'videographer', 'editor', 'x'].map(sp.jobRoleForSlot), ['photographer', 'videographer', 'editor', null]);
  const staff = [
    { id: 1, name: 'עידן פרץ' }, { id: 2, name: 'איל ברוך', isFavorite: true }, { id: 3, name: 'אלמוג ספדי' }, { id: 4, name: 'בני' },
  ];
  const event = { id: 'e1', date: '2026-11-01' };
  const events = [event, { id: 'e2', date: '2026-11-01', team: [{ role: 'photographer1', staffMemberName: 'אלמוג ספדי' }] }];
  const rows = sp.pickerRows({ staffList: staff, event, events, roleKey: 'photographer1', member: null, search: '' });
  check('order: favourite, א-ב, booked last', rows.map((r) => r.staff.name), ['איל ברוך', 'בני', 'עידן פרץ', 'אלמוג ספדי']);
  check('booked marked', rows.find((r) => r.staff.name === 'אלמוג ספדי').isBooked, true);
  check('search', sp.pickerRows({ staffList: staff, event, events, roleKey: 'photographer1', search: 'עיד' }).map((r) => r.staff.name), ['עידן פרץ']);
  // 2026-11-09 (the owner: "אסור שזה יקרה"): booked that day in ANY slot blocks — before, another slot was free.
  check('booked that day in another slot is blocked too', sp.pickerRows({ staffList: staff, event, events, roleKey: 'videographer', search: 'אלמוג' })[0].isBooked, true);
  check('booked that day: blocked as צלם 2 too, the name trimmed', sp.pickerRows({ staffList: [{ id: 9, name: 'אלמוג ספדי ' }], event, events, roleKey: 'photographer2', search: '' })[0].isBooked, true);
  check('already on THIS event in another slot → blocked, says where; "אין סטילס" is never busy', [
    (() => { const r = sp.pickerRows({ staffList: [{ id: 5, name: 'בני' }], event: { ...event, team: [{ role: 'photographer1', staffMemberName: 'בני' }] }, events, roleKey: 'photographer2', search: '' })[0]; return [r.isBooked, r.bookedText]; })(),
    sp.pickerRows({ staffList: [{ id: 6, name: 'אין וידאו' }], event: { ...event, team: [{ role: 'videographer', staffMemberName: 'אין וידאו' }] }, events: [event, { id: 'e7', date: '2026-11-01', team: [{ role: 'videographer', staffMemberName: 'אין וידאו' }] }], roleKey: 'videographer2', search: '' })[0].isBooked,
  ], [[true, 'כבר משובץ כאן · צלם 1'], false]);
  check('the editor slot is never blocked; an editor elsewhere is not busy', [
    sp.pickerRows({ staffList: staff, event, events, roleKey: 'editor', search: 'אלמוג' })[0].isBooked,
    sp.pickerRows({ staffList: staff, event, events: [event, { id: 'e3', date: '2026-11-01', team: [{ role: 'editor', staffMemberName: 'בני' }] }], roleKey: 'photographer1', search: 'בני' })[0].isBooked,
  ], [false, false]);
  check('editor: no booking check', sp.pickerRows({ staffList: staff, event, events, roleKey: 'photographer1', search: 'אלמוג', checkBooked: false })[0].isBooked, false);
  const sel = sp.pickerRows({ staffList: staff, event, events, roleKey: 'photographer1', member: { staffMemberName: 'איל ברוך' }, search: '' });
  check('Enter picks the first free one (not the selected)', sp.firstPickable(sel).staff.name, 'בני');
  check('one-time member', sp.buildTemporaryMember({ roleKey: 'photographer2', name: ' דני ', phone: '050', cost: '700' }),
    { role: 'photographer2', staffMemberName: 'דני', cost: 700, isPaid: false, progressStatus: 'pending', isTemporary: true, phone: '050' });
  check('one-time: no phone, bad cost', [sp.buildTemporaryMember({ roleKey: 'editor', name: 'x', cost: 'abc' }).phone, sp.buildTemporaryMember({ roleKey: 'editor', name: 'x', cost: '-5' }).cost], [null, 0]);
  check('one-time name: empty', sp.temporaryNameProblem('  ', staff), 'כתבו שם');
  check('one-time name: already on the staff list', sp.temporaryNameProblem('בני', staff) !== null, true);
  check('one-time name: ok', sp.temporaryNameProblem('דני חדש', staff), null);
}

// =====================================================================================
// PART 62 — Morning OAuth login (2026-10-18)
console.log('\n— PART 62: Morning login —');
{
  const ma = await loadModule('supabase/functions/_shared/morningAuth.ts', 'ma62');
  check('token: accessToken', ma.readMorningToken({ accessToken: 'abc', expiresAt: 1 }), 'abc');
  check('token: access_token', ma.readMorningToken({ access_token: 'def', expires_in: 3600 }), 'def');
  check('token: legacy token', ma.readMorningToken({ token: 'ghi' }), 'ghi');
  check('token: nested', ma.readMorningToken({ data: { accessToken: 'jkl' } }), 'jkl');
  check('token: none', ma.readMorningToken({ error: 'x' }), null);
  check('token: not an object', ma.readMorningToken('x'), null);
  check('error: invalid client → new keys hint', ma.morningLoginError(401, '{"error":"invalid_client"}').includes('מפתח API חדש'), true);
  check('error: other', ma.morningLoginError(500, 'boom'), 'שגיאת התחברות ל-Morning (500): boom');
  check('endpoint', ma.MORNING_TOKEN_URL, 'https://api.morning.co/idp/v1/oauth/token');
}

// =====================================================================================
// PART 63 — הזמנת עבודה (2026-10-21)
console.log('\n— PART 63: work orders —');
{
  const so = await loadModule('supabase/functions/_shared/workOrder.ts', 'so63');
  check('date format', so.fmtDate('2026-10-21'), '21/10/2026');
  check('lines: ok + rounding', so.validateOrderLines([{ description: ' צילום סטילס ', price: '7500.004' }]), { lines: [{ description: 'צילום סטילס', price: 7500 }] });
  check('lines: empty list', so.validateOrderLines([]), { error: 'צריך לפחות שורה אחת בהזמנה' });
  check('lines: zero price', 'error' in so.validateOrderLines([{ description: 'x', price: 0 }]), true);
  check('lines: no description', 'error' in so.validateOrderLines([{ description: ' ', price: 5 }]), true);
  check('lines: too many', 'error' in so.validateOrderLines(Array.from({ length: 21 }, () => ({ description: 'a', price: 1 }))), true);
  check('total', so.linesTotal([{ description: 'a', price: 7500 }, { description: 'b', price: 5000 }]), 12500);
  const pl = so.buildOrderPayload({ coupleNames: ' דנה ורון ', eventDate: '2027-06-01', lines: [{ description: 'צילום סטילס', price: 7500 }, { description: 'צילום וידאו', price: 5000 }], remarks: ' הערה ' });
  check('payload: type / lang / vat', [pl.type, pl.lang, pl.currency, pl.vatType], [100, 'he', 'ILS', 0]);
  check('payload: rows VAT included', pl.income.map((r) => [r.description, r.price, r.vatType, r.currency, r.quantity]), [['צילום סטילס', 7500, 1, 'ILS', 1], ['צילום וידאו', 5000, 1, 'ILS', 1]]);
  check('payload: client without emails', pl.client, { name: 'דנה ורון', add: true });
  check('payload: description + remarks', [pl.description, pl.remarks], ['הזמנת עבודה — צילום אירוע · תאריך האירוע 01/06/2027', 'הערה']);
  check('payload: no remarks key when empty', 'remarks' in so.buildOrderPayload({ coupleNames: 'a', lines: [{ description: 'x', price: 1 }], remarks: '' }), false);
  check('merge remarks: default first', so.mergeRemarks('פרטי בנק', 'סעיף ספק'), 'פרטי בנק\nסעיף ספק');
  check('merge remarks: no repeat', so.mergeRemarks('פרטי בנק', 'פרטי בנק\nסעיף'), 'פרטי בנק\nסעיף');
  check('merge remarks: no default', so.mergeRemarks('', 'סעיף'), 'סעיף');
  check('invoice reference', so.orderReferenceText(12, '2026-10-21'), "בהתאם להזמנת עבודה מס' 12 מיום 21/10/2026");
  const order = { morning_id: 'abc', morning_number: 12, document_date: '2026-10-21', morning_client_id: 'c1' };
  check('invoice fields: link', so.invoiceOrderFields(order).link, { linkedDocumentIds: ['abc'], linkType: 'link' });
  check('invoice fields: text only', so.invoiceOrderFields(order, 'text').link, null);
  check('invoice fields: client id', so.invoiceOrderFields(order).clientId, 'c1');
  check('link refusal codes', [2429, 2404, 2405, null].map(so.isLinkRefusal), [true, true, false, false]);
  check('payload: replacement keeps the Morning client', so.buildOrderPayload({ coupleNames: 'דנה ורון', lines: [{ description: 'x', price: 1 }], clientId: 'c9' }).client, { id: 'c9', name: 'דנה ורון' });
  check('payload: remarks never cut', so.buildOrderPayload({ coupleNames: 'a', lines: [{ description: 'x', price: 1 }], remarks: 'א'.repeat(2500) }).remarks.length, 2500);
  check('dates: valid / invalid / empty', [so.dateOrNull('2027-06-01T10:00:00Z'), so.dateOrNull('1/6/27'), so.dateOrNull(''), so.dateOrNull('2027-13-45')], ['2027-06-01', null, null, null]);
  const since = Date.parse('2026-10-21T09:00:00Z');
  const docs = [
    { id: 'm1', type: 100, number: 13, description: 'הזמנת עבודה — צילום אירוע · תאריך האירוע 20/11/2026', client: { name: 'דנה ורון' }, amount: 7500, creationDate: since / 1000 + 30 },
    { id: 'm2', type: 100, number: 12, description: 'הזמנת עבודה — צילום אירוע · תאריך האירוע 20/11/2026', client: { name: 'דנה ורון' }, amount: 12500, creationDate: since / 1000 - 86400 * 40 },
    { id: 'm3', type: 320, number: 300, description: 'הזמנת עבודה — צילום אירוע · תאריך האירוע 20/11/2026', client: { name: 'דנה ורון' }, amount: 7500, creationDate: since / 1000 + 60 },
    { id: 'm4', type: 100, number: 14, description: 'הזמנת עבודה — צילום אירוע · תאריך האירוע 20/11/2026', client: { name: 'זוג אחר' }, amount: 7500, creationDate: since / 1000 + 60 },
  ];
  const cls = (o) => { const r = so.classifyIssuedOrders(docs, { coupleNames: 'דנה ורון', total: 7500, eventDate: '2026-11-20', sinceMs: since, knownIds: new Set(), ...o }); return [r.candidates.map((d) => d.id), r.exact.map((d) => d.id)]; };
  check('interrupted issue: new unrecorded orders = candidates; the exact one found', cls({}), [['m1', 'm4'], ['m1']]);
  check('interrupted issue: different total → candidates remain, no exact (never released)', cls({ total: 9000 }), [['m1', 'm4'], []]);
  check('interrupted issue: one agora of float noise still matches', cls({ total: 7499.999 })[1], ['m1']);
  check('interrupted issue: orders already in the book are not candidates', cls({ knownIds: new Set(['m1', 'm4']) }), [[], []]);
  check('interrupted issue: replacement matched by Morning client id, not name', so.classifyIssuedOrders([{ ...docs[0], client: { id: 'c7', name: 'שם אחר' } }], { coupleNames: 'דנה ורון', clientId: 'c7', total: 7500, eventDate: '2026-11-20', sinceMs: since, knownIds: new Set() }).exact.length, 1);

  const wo = await loadModule('src/lib/workOrder.js', 'wo63');
  check('split: video from package, stills = the rest', wo.defaultOrderLines(12500, { videoPrice: 5000 }).lines, [{ description: 'צילום סטילס', price: 7500 }, { description: 'צילום וידאו', price: 5000 }]);
  check('split: no split on the package → one row + hint', wo.defaultOrderLines(12500, { name: 'חבילה 2' }), { lines: [{ description: 'צילום האירוע', price: 12500 }], needsSplit: 'no_split' });
  check('split: stills-only package', wo.defaultOrderLines(9500, { stillsPrice: 9500, videoPrice: 0 }), { lines: [{ description: 'צילום סטילס', price: 9500 }], needsSplit: false });
  check('split: no package → one event row + hint', wo.defaultOrderLines(9000, null), { lines: [{ description: 'צילום האירוע', price: 9000 }], needsSplit: 'no_package' });
  check('split: video not below the final price', wo.defaultOrderLines(4000, { videoPrice: 5000 }), { lines: [{ description: 'צילום האירוע', price: 4000 }], needsSplit: 'video_over' });
  check('split: video set to 0 = stills only', wo.defaultOrderLines(9000, { videoPrice: 0 }), { lines: [{ description: 'צילום סטילס', price: 9000 }], needsSplit: false });
  check('split: no price', wo.defaultOrderLines(0, { videoPrice: 5000 }).lines, []);
  check('package by id, else name', [wo.packageForLead({ packageId: 'p2' }, [{ id: 'p1', name: 'א' }, { id: 'p2', name: 'ב' }])?.id, wo.packageForLead({ packageChoice: 'א' }, [{ id: 'p1', name: 'א' }])?.id], ['p2', 'p1']);
  const r1 = wo.orderRemarks({ note: 'סעיף ספק', deposit: { amount: 500 }, receivedOn: '2026-09-01', documentDate: '2026-10-21' });
  check('remarks: signing date + deposit + clause', r1, 'ההזמנה התקבלה בתאריך 01/09/2026 (חתימת החוזה).\nמקדמה לשריון התאריך בסך 500 ₪ — חלק מהסכום הכולל.\nסעיף ספק');
  check('remarks: no signing line on the same day', wo.orderRemarks({ receivedOn: '2026-10-21', documentDate: '2026-10-21' }), '');
  const r2 = wo.orderRemarks({ deposit: { amount: 500, invoice: { number: '245', date: '2026-10-21' }, orderNumber: 12 }, replaces: { number: 12, date: '2026-10-21', reason: 'הלקוח בחר לשלם עבור צילום וידאו ישירות לספק', supplier: 'דודו' } });
  check('remarks: replacement', r2, "הזמנה זו מחליפה את הזמנת עבודה מס' 12 מיום 21/10/2026. סיבת העדכון: הלקוח בחר לשלם עבור צילום וידאו ישירות לספק (דודו).\nמקדמה בסך 500 ₪ שולמה בחשבונית מס' 245 מיום 21/10/2026 (מקושרת להזמנה מס' 12) — חלק מהסכום הכולל.");
  const invs = [{ description: 'מקדמה', amount: 500, businessType: 'company' }, { amount: 300 }];
  check('balance: own business invoices; the other business\'s deposit counts when the order has none of its own', [wo.orderBalance({ total: 7500, business_type: 'company' }, invs), wo.orderBalance({ total: 1000, business_type: 'sole_prop' }, invs)], [7000, 200]);
  check('check: partial balance invoice', wo.invoiceOrderCheck({ item: 'תשלום יתרה', amount: 7000, balance: 12000 }), 'partial');
  check('check: full balance ok', wo.invoiceOrderCheck({ item: 'תשלום יתרה', amount: 12000, balance: 12000 }), null);
  check('check: over', wo.invoiceOrderCheck({ item: 'מקדמה', amount: 600, balance: 500 }), 'over');
  check('check: deposit smaller is fine', wo.invoiceOrderCheck({ item: 'מקדמה', amount: 500, balance: 12500 }), null);
  check('check: no order', wo.invoiceOrderCheck({ item: 'תשלום יתרה', amount: 1, balance: null }), null);
  const orders = [{ id: 'a', status: 'replaced', business_type: 'company', created_at: '2026-10-01' }, { id: 'b', status: 'active', business_type: 'company', created_at: '2026-10-21' }, { id: 'c', status: 'active', business_type: 'sole_prop', created_at: '2026-10-02' }];
  check('active order per business', [wo.activeOrder(orders, 'company')?.id, wo.activeOrder(orders, 'sole_prop')?.id, wo.activeOrder([], 'company')], ['b', 'c', null]);
  check('deposit invoice of the business', wo.depositInvoiceOf(invs, 'company')?.amount, 500);
  check('pending order per business', [wo.pendingOrder([{ id: 'p', status: 'issuing', business_type: 'company' }], 'company')?.id, wo.pendingOrder([{ id: 'p', status: 'issuing', business_type: 'company' }], 'sole_prop')], ['p', null]);
  check('signing date in Israel (after midnight = that day)', [wo.israelDateOf('2026-10-20T21:30:00+00:00'), wo.israelDateOf('2026-12-31T22:30:00Z'), wo.israelDateOf(null)], ['2026-10-21', '2027-01-01', null]);
  check('network error in Hebrew', wo.friendlyError(new TypeError('Failed to fetch')).startsWith('לא הצלחנו להגיע לשרת'), true);
  check('network error while issuing → check before retrying', wo.friendlyError(new TypeError('Failed to fetch'), { issuing: true }).includes('ייתכן שהמסמך כן הופק'), true);
  check('server message kept', wo.friendlyError(new Error('הזמנה כבר קיימת')), 'הזמנה כבר קיימת');
  check('gateway timeout while issuing → check before retrying', wo.friendlyError(new Error('generateMorningOrder failed (HTTP 504)'), { issuing: true }).includes('ייתכן שהמסמך כן הופק'), true);
  // retroactive orders (2026-10-21): deposit from the other business, invoices already issued, the date window
  const r3 = wo.orderRemarks({ deposit: { amount: 500, invoice: { number: '31203', date: '2026-04-16', businessLabel: 'עוסק מורשה' } }, prior: [{ description: 'תשלום יתרה', amount: 12500, number: '60001', date: '2026-10-14' }], receivedOn: '2026-04-15', documentDate: '2026-10-21' });
  check('remarks: deposit of the other business + invoices already issued', r3, "ההזמנה התקבלה בתאריך 15/04/2026 (חתימת החוזה).\nמקדמה בסך 500 ₪ שולמה בחשבונית מס' 31203 של העוסק מורשה מיום 16/04/2026 — חלק מהסכום הכולל.\nחשבוניות שכבר הופקו לזוג: תשלום יתרה 12,500 ₪ — חשבונית מס' 60001 מיום 14/10/2026.");
  check('remarks: order dated on the signing day → no "received on" line', wo.orderRemarks({ receivedOn: '2026-04-15', documentDate: '2026-04-15' }), '');
  const yi = [{ amount: 12500, number: '60001', date: '2026-10-14', description: 'תשלום יתרה', businessType: 'company' }, { amount: 500, number: '31203', date: '2026-04-16', description: 'מקדמה' }];
  check('couple invoices oldest first, old = sole prop', wo.coupleInvoices(yi).map((i) => [i.number, i.businessType]), [['31203', 'sole_prop'], ['60001', 'company']]);
  check('deposit of any business (own first)', [wo.depositInvoiceAny(yi, 'company')?.number, wo.depositInvoiceAny(yi, 'sole_prop')?.number, wo.depositInvoiceAny([], 'company')], ['31203', '31203', null]);
  check('business from the latest invoice', [wo.businessFromInvoices(yi), wo.businessFromInvoices([{ amount: 500, date: '2026-01-01' }]), wo.businessFromInvoices([])], ['company', 'sole_prop', null]);
  const win = { today: '2026-10-21', lastDocumentDate: '2026-10-01' };
  check('date window', [wo.orderDateProblem('2026-10-10', win), !!wo.orderDateProblem('2026-09-30', win), !!wo.orderDateProblem('2026-10-22', win), !!wo.orderDateProblem('', win), wo.orderDateProblem('2026-04-15', { today: '2026-10-21', lastDocumentDate: null })], [null, true, true, true, null]);
  check('date window: same rule on the server', [so.orderDateProblem('2026-10-10', win), !!so.orderDateProblem('2026-09-30', win), !!so.orderDateProblem('2026-10-22', win)], [null, true, true]);
  check('quick date choices with what Morning allows', wo.orderDateChoices({ ...win, signedOn: '2026-04-15', depositDate: '2026-10-05' }).map((c) => [c.key, c.allowed]), [['today', true], ['signed', false], ['deposit', true]]);
  const back = wo.orderRemarks({ deposit: { amount: 500, invoice: { number: '31203', date: '2026-04-16', businessLabel: 'עוסק מורשה' } }, prior: [{ description: 'תשלום יתרה', amount: 12500, number: '60001', date: '2026-10-14' }], receivedOn: '2026-04-15', documentDate: '2026-04-15', recordedOn: '2026-10-21' });
  check('remarks: order dated back — says when it was recorded; later invoices not "paid/already"', back, "ההזמנה נרשמה בספר ההזמנות ביום 21/10/2026.\nמקדמה בסך 500 ₪ — בחשבונית מס' 31203 של העוסק מורשה מיום 16/04/2026 — חלק מהסכום הכולל.\nחשבוניות שהופקו לזוג עד יום הרישום: תשלום יתרה 12,500 ₪ — חשבונית מס' 60001 מיום 14/10/2026.");
  check('remarks: dated today → no "recorded on" line', wo.orderRemarks({ documentDate: '2026-10-21', recordedOn: '2026-10-21' }), '');
  check('date: never before the signing day (client + server)', [wo.orderDateProblem('2026-10-10', { today: '2026-10-21', receivedOn: '2026-10-15' }), so.orderDateProblem('2026-10-10', { today: '2026-10-21', receivedOn: '2026-10-15' }), wo.orderDateProblem('2026-10-15', { today: '2026-10-21', receivedOn: '2026-10-15' })].map((x) => x === null ? null : x.startsWith('תאריך ההזמנה לא יכול')), [true, true, null]);
  check('quick choices: a deposit before the signing day is not offered', wo.orderDateChoices({ today: '2026-10-21', lastDocumentDate: null, signedOn: '2026-10-15', depositDate: '2026-10-12' }).map((c) => [c.key, c.allowed]), [['today', true], ['signed', true], ['deposit', false]]);
  check('balance: company order, deposit from the sole proprietor (יקיר ושני)', wo.orderBalance({ total: 13000, business_type: 'company' }, yi), 0);
  check('balance: a deposit linked to the other business\'s own order is not counted twice', wo.orderBalance({ id: 'S', total: 1000, business_type: 'sole_prop' }, [{ description: 'מקדמה', amount: 500, businessType: 'company', workOrderId: 'C' }]), 1000);
  check('payload: chosen document date', [so.buildOrderPayload({ coupleNames: 'a', lines: [{ description: 'x', price: 1 }], date: '2026-10-10' }).date, 'date' in so.buildOrderPayload({ coupleNames: 'a', lines: [{ description: 'x', price: 1 }] })], ['2026-10-10', false]);

  const ob = await loadModule('src/lib/workOrderBook.js', 'ob63');
  const bookLeads = [
    { id: 'L1', status: 'נסגר/חתימה', signedAt: '2026-04-15T19:08:16Z', eventDate: '2026-10-08', finalPrice: 13000, invoicesList: yi, paymentEntity: 'company' },
    { id: 'L2', status: 'חוזה', signedAt: '2026-03-26T10:00:00Z', eventDate: '2027-02-01', finalPrice: 9000, invoicesList: [] },
    { id: 'L3', status: 'נסגר/חתימה', signedAt: '2026-05-01T10:00:00Z', eventDate: '2027-03-01', finalPrice: 9000 },
    { id: 'L4', status: 'לא רלוונטי', signedAt: '2026-02-01T10:00:00Z' },
    { id: 'L5', status: 'חדש', signedAt: null },
  ];
  const book = ob.missingOrders(bookLeads, [{ lead_id: 'L3', status: 'replaced' }], '2026-10-21');
  check('book: signed couples without any order, oldest signature first', book.map((r) => r.lead.id), ['L2', 'L1']);
  check('book: Israeli signing date, deposit, paid in full, past event', [book[1].signedOn, book[1].deposit?.number, book[1].fullyInvoiced, book[1].eventPast, book[0].fullyInvoiced, book[0].deposit], ['2026-04-15', '31203', true, true, false, null]);
  check('book: filters by event date', [ob.filterMissing(book, 'upcoming').map((r) => r.lead.id), ob.filterMissing(book, 'past').map((r) => r.lead.id)], [['L2'], ['L1']]);
  // 2026-10-22: couples closed outside the system, and couples taken off the list
  const more = [
    ...bookLeads,
    { id: 'L6', status: 'נסגר/חתימה', signedAt: null, eventDate: '2026-10-25', finalPrice: 9000 },
    { id: 'L7', status: 'נסגר/חתימה', signedAt: null, eventDate: '2026-09-10', finalPrice: 9000, invoicesList: [{ number: '7', date: '2026-05-01', description: 'מקדמה', amount: 500 }] },
    { id: 'L8', status: 'חוזה', signedAt: null, eventDate: '2026-12-01' },
    { id: 'L9', status: 'נסגר/חתימה', signedAt: null, eventDate: '2026-11-01', workOrderSkippedAt: '2026-10-22T08:00:00Z' },
  ];
  const book2 = ob.missingOrders(more, [{ lead_id: 'L3', status: 'replaced' }], '2026-10-21');
  check('book: closed outside the system included; by receipt day (signature, else deposit), unknown last by event', book2.map((r) => r.lead.id), ['L2', 'L1', 'L7', 'L6']);
  check('book: "חוזה" picked by hand (no signature) and removed couples are not listed', [book2.some((r) => r.lead.id === 'L8'), book2.some((r) => r.lead.id === 'L9')], [false, false]);
  check('book: outside-system flag', book2.map((r) => r.outsideSystem), [false, false, true, true]);
  check('book: removed couples listed apart', ob.skippedRows(more, [], '2026-10-21').map((r) => r.lead.id), ['L9']);
  check('book: "from this month on" filter', ob.filterMissing(book2, 'month', '2026-10-21').map((r) => r.lead.id), ['L2', 'L1', 'L6']);
  check('book: a cut-off signing in "חוזה" is listed, flagged, not "outside the system"', (() => { const r = ob.missingOrders([{ id: 'C1', status: 'חוזה', signedAt: null, signedContractPdfUrl: 'p', eventDate: '2027-11-10' }], [], '2026-10-22'); return [r.length, r[0]?.signingCutOff, r[0]?.outsideSystem]; })(), [1, true, false]);
  check('closedNeedsOrder', [ob.closedNeedsOrder({ status: 'נסגר/חתימה' }), ob.closedNeedsOrder({ status: 'חוזה' }), ob.closedNeedsOrder({ status: 'חוזה', signedAt: 'x' }), ob.closedNeedsOrder({ status: 'חדש', signedAt: 'x' })], [true, false, true, false]);
  check('book: issued orders by number, reservations last', ob.issuedOrders([{ id: 'c', morning_number: null, created_at: '3' }, { id: 'b', morning_number: 10002 }, { id: 'a', morning_number: 10001 }]).map((o) => o.id), ['a', 'b', 'c']);
}

// =====================================================================================
// PART 64 — crew cost ₪0 that shouldn't be (2026-10-23)
console.log('\n— PART 64: crew cost warning —');
{
  const sr = await loadModule('src/lib/staffRates.js', 'sr64');
  const staff = [
    { name: 'אביהו', defaultRate: 0, ratesByRole: [{ role: 'photographer1', rate: 2500 }, { role: 'photographer2', rate: 1200 }] },
    { name: 'זיו', defaultRate: 0, ratesByRole: [{ role: 'photographer2', rate: 1000 }] },
    { name: 'אני (דניאל)', defaultRate: 0, ratesByRole: [] },
    { name: 'רודי', defaultRate: 1800, ratesByRole: [] },
  ];
  check('₪0 with a price for the slot', sr.crewCostWarning({ role: 'photographer1', staffMemberName: 'אביהו', cost: 0 }, staff), { kind: 'zero', rate: 2500 });
  check('₪0, name with a trailing space, default rate', sr.crewCostWarning({ role: 'videographer', staffMemberName: 'רודי ', cost: 0 }, staff), { kind: 'zero', rate: 1800 });
  check('₪0, prices only for another slot', sr.crewCostWarning({ role: 'photographer1', staffMemberName: 'זיו', cost: '0' }, staff), { kind: 'no_rate' });
  check('no warning: priced, the owner, one-time, unknown name, empty slot', [
    sr.crewCostWarning({ role: 'photographer1', staffMemberName: 'אביהו', cost: 2500 }, staff),
    sr.crewCostWarning({ role: 'photographer1', staffMemberName: 'אני (דניאל)', cost: 0 }, staff),
    sr.crewCostWarning({ role: 'photographer1', staffMemberName: 'אביהו', cost: 0, isTemporary: true }, staff),
    sr.crewCostWarning({ role: 'photographer1', staffMemberName: 'מישהו', cost: 0 }, staff),
    sr.crewCostWarning(undefined, staff),
  ], [null, null, null, null, null]);
}

// =====================================================================================
// PART 65 — the crew reminder message, shared by the automation and "שלח לצוות" (2026-10-24)
console.log('\n— PART 65: crew reminder message —');
{
  const eb = await loadModule('supabase/functions/_shared/eventBrief.ts', 'eb65');
  const tpl = 'היי {staffName}! תזכורת לאירוע מחר:\n{coupleNames} · {date} · {venue}\n{photographer} צלם ראשי{photographer2} צלם ערב\n{videographer} וידאו\n{productionDetails}';
  const staff = [{ name: 'אביהו', phone_number: '050-1' }, { name: 'איילון', phone_number: '050-2' }, { name: 'רודי', phone_number: '' }];
  const ev = { couple_names: 'אנאל וגל', venue: 'אולם הגן', date: '2026-10-22', team: [{ role: 'photographer1', staffMemberName: 'אביהו' }, { role: 'photographer2', staffMemberName: 'איילון' }, { role: 'videographer', staffMemberName: 'רודי' }] };
  const lead = { production_checkin_time: '18:30', production_chuppah_time: '19:30' };
  const msg = eb.renderBriefTemplate(tpl, eb.dailyBriefVars({ member: staff[0], memberEvents: [ev], lead, allStaff: staff, dateStr: '2026-10-22' }));
  check('message: names, date d/M/yy, crew with phones, production lines',
    msg,
    'היי אביהו! תזכורת לאירוע מחר:\nאנאל וגל · 22/10/26 · אולם הגן\nאביהו - 050-1 צלם ראשי\n• איילון - 050-2 צלם ערב\nרודי וידאו\n🕐 שעת הגעה / קבלת פנים: 18:30\n💍 שעת חופה משוערת: 19:30');
  check('no questionnaire → summary, else the fixed line', [eb.briefProductionDetails({ final_technical_summary: 'סיכום' }), eb.briefProductionDetails(null)], ['סיכום', 'הזוג טרם מילא שאלון הפקה']);
  check('"מחר" for another day → the date; tomorrow untouched; today → היום',
    [eb.adjustTomorrowWording('תזכורת לאירוע מחר, למחר (מחרוזת)', '2026-10-30', '2026-10-24', '2026-10-25'),
     eb.adjustTomorrowWording('תזכורת לאירוע מחר', '2026-10-25', '2026-10-24', '2026-10-25'),
     eb.adjustTomorrowWording('לאירוע מחר, למחר', '2026-10-24', '2026-10-24', '2026-10-25')],
    ['תזכורת לאירוע ב-30/10, ל-30/10 (מחרוזת)', 'תזכורת לאירוע מחר', 'לאירוע היום, להיום']);
}

// =====================================================================================
// PART 66 — "הזמנות וחשבוניות" + search in the order book (2026-10-24)
console.log('\n— PART 66: orders with their invoices —');
{
  const ob = await loadModule('src/lib/workOrderBook.js', 'ob66');
  const leads = new Map([
    ['L1', { id: 'L1', coupleNames: 'אנאל וגל', eventDate: '2026-10-22', invoicesList: [
      { id: 'i1', number: '31203', description: 'מקדמה', amount: 500, date: '2026-03-15', businessType: 'sole_prop' },
      { id: 'i2', number: '31890', description: 'תשלום יתרה', amount: 12000, date: '2026-10-23', businessType: 'sole_prop', workOrderId: 'O1' },
      { id: 'i3', number: '777', description: 'מקדמה', amount: 300, date: '2026-01-01', businessType: 'company' },
    ] }],
    ['L2', { id: 'L2', coupleNames: 'שירה ועומר', eventDate: '2026-11-12', invoicesList: [
      { id: 'j1', number: '40112', description: 'מקדמה', amount: 500, date: '2026-04-02', businessType: 'company' },
    ] }],
  ]);
  const orders = [
    { id: 'O1', lead_id: 'L1', business_type: 'sole_prop', morning_number: 10023, document_date: '2026-03-20', total: 12500, status: 'active', created_at: '2026-03-20T10:00:00Z' },
    { id: 'O2', lead_id: 'L2', business_type: 'company', morning_number: 10011, document_date: '2026-04-02', total: 12500, status: 'replaced', created_at: '2026-04-02T10:00:00Z' },
    { id: 'O3', lead_id: 'L2', business_type: 'company', morning_number: 10045, document_date: '2026-09-10', total: 7500, status: 'active', replaces_order_id: 'O2', created_at: '2026-09-10T10:00:00Z' },
    { id: 'O4', lead_id: 'LX', business_type: 'sole_prop', morning_number: 10050, document_date: '2026-10-01', total: 9000, status: 'active', created_at: '2026-10-01T10:00:00Z', couple_names: 'בלי ליד' },
  ];
  const ch = ob.orderChains(orders, leads);
  check('one card per couple+business, newest order first', ch.map((c) => c.current.morning_number), [10050, 10045, 10023]);
  const a = ch.find((c) => c.current.id === 'O1');
  check('by date; the other business too when the couple has no order there; tags', a.invoices.map((i) => [i.number, i.otherBusiness, i.linked, i.beforeOrder]), [['777', true, false, true], ['31203', false, false, true], ['31890', false, true, false]]);
  check('paid in full', [a.balance, a.paid, a.covered], [0, true, 12500]);
  const b = ch.find((c) => c.current.id === 'O3');
  check('replaced order first, then the one replacing it; balance on the current', [b.orders.map((o) => o.id), b.balance, b.paid], [['O2', 'O3'], 7000, false]);
  const x = ch.find((c) => c.current.id === 'O4');
  check('couple not loaded → no invoices, balance unknown', [x.invoices.length, x.balance, x.coupleNames], [0, null, 'בלי ליד']);
  check('filters', [ob.filterChains(ch, 'due').map((c) => c.current.id), ob.filterChains(ch, 'paid').map((c) => c.current.id)], [['O3'], ['O1']]);
  // שרי ואיתי (2026-10-24): a company order, the deposit an old invoice with no business (= sole proprietor)
  const sh = ob.orderChains(
    [{ id: 'S1', lead_id: 'LS', business_type: 'company', morning_number: 10002, document_date: '2026-10-20', total: 6000, status: 'active' }],
    new Map([['LS', { id: 'LS', coupleNames: 'שרי ואיתי', eventDate: '2026-10-25', invoicesList: [{ number: '31205', description: 'מקדמה', amount: 500, date: '2026-04-19' }] }]]));
  check('a deposit in the other business shows on the card, counted in the balance', [sh[0].invoices.map((i) => [i.number, i.otherBusiness, i.businessType]), sh[0].balance], [[['31205', true, 'sole_prop']], 5500]);
  // a couple with orders in both businesses: each card keeps its own business's invoices
  const both = ob.orderChains(
    [{ id: 'B1', lead_id: 'LB', business_type: 'sole_prop', morning_number: 1, document_date: '2026-01-01', total: 1000, status: 'active' },
     { id: 'B2', lead_id: 'LB', business_type: 'company', morning_number: 2, document_date: '2026-01-01', total: 1000, status: 'active' }],
    new Map([['LB', { id: 'LB', coupleNames: 'x', invoicesList: [{ number: 'p', amount: 1, date: '2026-01-02', businessType: 'sole_prop' }, { number: 'c', amount: 1, date: '2026-01-02', businessType: 'company' }] }]]));
  check('orders in both businesses → no crossing over', both.map((c) => [c.business, c.invoices.map((i) => i.number)]), [['company', ['c']], ['sole_prop', ['p']]]);
  // "נשאר לגבות": by event date, oldest first (an event that is over and still owes comes first)
  const due = ob.filterChains([
    { current: { id: 'n' }, balance: 100, eventDate: '2026-12-01' },
    { current: { id: 'o' }, balance: 100, eventDate: '2026-09-01' },
    { current: { id: 'x' }, balance: 100, eventDate: null },
    { current: { id: 'p' }, balance: 0, paid: true, eventDate: '2026-01-01' },
  ], 'due');
  check('due: by event date, oldest first, unknown date last; paid ones out', due.map((c) => c.current.id), ['o', 'n', 'x']);
  check('search: name part, order number, invoice number; empty = all', [
    ob.bookSearchMatch('שירה', ob.chainSearchValues(b)), ob.bookSearchMatch('10011', ob.chainSearchValues(b)),
    ob.bookSearchMatch('40112', ob.chainSearchValues(b)), ob.bookSearchMatch('31890', ob.chainSearchValues(b)), ob.bookSearchMatch('  ', ['x']),
  ], [true, true, true, false, true]);
}

// =====================================================================================
// PART 67 — weekly report: Sunday–Saturday weeks (2026-10-24)
console.log('\n— PART 67: weekly report —');
{
  const rw = await loadModule('src/lib/reportWeek.js', 'rw67');
  check('a Saturday, a Sunday, a Wednesday → their Sunday–Saturday week', [rw.weekOf('2026-10-24'), rw.weekOf('2026-10-25'), rw.weekOf('2026-10-21')],
    [{ start: '2026-10-18', end: '2026-10-24' }, { start: '2026-10-25', end: '2026-10-31' }, { start: '2026-10-18', end: '2026-10-24' }]);
  const w = rw.weekOf('2026-10-21');
  check('in the week: both ends, not outside, not empty', [rw.inWeek('2026-10-18', w), rw.inWeek('2026-10-24', w), rw.inWeek('2026-10-25', w), rw.inWeek('2026-10-17', w), rw.inWeek(null, w)], [true, true, false, false, false]);
  check('labels, across a new year too', [rw.weekLabel(w), rw.weekLabel(rw.weekOf('2026-12-31'))], ['18.10 – 24.10.2026', '27.12.2026 – 2.1.2027']);
  check('a week back / forward, across months', [rw.weekOf(rw.addDays(w.start, -7)).start, rw.weekOf(rw.addDays('2026-10-25', 7)).end], ['2026-10-11', '2026-11-07']);
}

// =====================================================================================
// PART 68 — the studio-editable questionnaire (2026-10-24)
console.log('\n— PART 68: questionnaire editor —');
{
  const qc = await loadModule('src/lib/questionnaireConfig.js', 'qc68');
  const qx = await loadModule('supabase/functions/_shared/questionnaireExtras.ts', 'qx68');
  const raw = JSON.stringify({
    builtins: { productionCompanionName: { label: 'שם המלווה ביום האירוע', hidden: false }, productionCompanionPhone: { hidden: true }, productionBridePhone: { required: false }, productionHasSocialCreator: { required: true }, nope: { label: 'x' } },
    custom: [
      { id: 'q1', section: 'logistics', type: 'short', label: '🎵 שיר כניסה לחופה', placeholder: 'Perfect', required: true },
      { id: 'q2', section: 'logistics', type: 'yesno', label: '💃 יש קטע ריקוד מתוכנן?' },
      { id: 'q1', section: 'team', type: 'short', label: 'duplicate id' },
      { id: 'bad id!', label: 'x' }, { id: 'q3', label: '   ' }, { id: 'q4', section: 'nowhere', type: 'weird', label: 'הערה' },
    ],
  });
  const c = qc.parseQuestionnaireConfig(raw);
  check('parse: unknown built-ins, duplicate / bad ids, empty labels dropped; bad section / type fall back', [Object.keys(c.builtins).sort(), c.custom.map((q) => [q.id, q.section, q.type])],
    [['productionBridePhone', 'productionCompanionName', 'productionCompanionPhone'], [['q1', 'logistics', 'short'], ['q2', 'logistics', 'yesno'], ['q4', 'team', 'short']]]);
  check('parse: rubbish / nothing → empty config', [qc.parseQuestionnaireConfig('{oops'), qc.parseQuestionnaireConfig(null)], [{ builtins: {}, custom: [] }, { builtins: {}, custom: [] }]);
  check('server parses the same as the screen (mirror)', qx.parseQuestionnaireConfig(raw).custom.map((q) => q.id), c.custom.map((q) => q.id));
  const secs = qc.questionnaireSections(c);
  const contact = secs.find((s) => s.id === 'contact').items;
  check('sections: new wording, hidden left out, required changed', [contact.map((q) => q.label), contact[0].required], [['📱 נייד כלה', '📱 נייד חתן', 'שם המלווה ביום האירוע'], false]);
  const log = secs.find((s) => s.id === 'logistics').items;
  check('the studio\'s questions after the built-in ones of their section; a yes/no group is never required', [log.slice(-2).map((q) => q.key), log.find((q) => q.key === 'productionHasSocialCreator').required], [['q1', 'q2'], false]);
  check('no config = today\'s form, word for word', qc.questionnaireSections(null).flatMap((s) => s.items.map((q) => qc.questionLabel(q))).slice(0, 5),
    ['📱 נייד כלה *', '📱 נייד חתן *', '🧑‍🤝‍🧑 שם מלווה (אופציונלי)', '📱 נייד מלווה (אופציונלי)', '📍 מקום התארגנות הכלה *']);
  check('editor sees hidden ones too', qc.questionnaireSections(c, { includeHidden: true }).find((s) => s.id === 'contact').items.length, 4);
  check('required yes/no / text not answered', [qc.missingRequiredAnswers(c, {}), qc.missingRequiredAnswers(c, { q1: '  ' }), qc.missingRequiredAnswers(c, { q1: 'Perfect' })], [['🎵 שיר כניסה לחופה'], ['🎵 שיר כניסה לחופה'], []]);

  const existing = [
    { id: 'q2', label: 'ריקוד?', type: 'yesno', section: 'logistics', value: true },
    { id: 'old', label: 'שאלה שנמחקה', type: 'short', section: 'team', value: 'נשאר' },
  ];
  const sc = qx.parseQuestionnaireConfig(raw);
  const merged = qx.mergeExtraAnswers(existing, sc, { q1: '  Perfect  ', q2: false, q4: '', hacker: 'x' });
  check('merge: shown answers now (trimmed, yes/no boolean, empty removed), unknown ignored, deleted question kept', merged.map((a) => [a.id, a.value]), [['q1', 'Perfect'], ['q2', false], ['old', 'נשאר']]);
  const hiddenCfg = qx.parseQuestionnaireConfig({ custom: [{ id: 'q2', section: 'logistics', type: 'yesno', label: 'ריקוד?', hidden: true }] });
  check('merge: a hidden question keeps its answer even if something is sent', qx.mergeExtraAnswers(existing, hiddenCfg, { q2: false }).find((a) => a.id === 'q2').value, true);
  check('lines for calendar / crew reminder; entries for the panel', [qx.extraAnswerLines({ production_extra_answers: merged }), qc.extraAnswerEntries(merged).map((e) => e.text)],
    [['🎵 שיר כניסה לחופה: Perfect', '💃 יש קטע ריקוד מתוכנן?: לא', 'שאלה שנמחקה: נשאר'], ['Perfect', 'לא', 'נשאר']]);
  check('hidden built-in → its columns are not written', [qx.BUILTIN_COLUMNS.productionCompanionPhone, qx.BUILTIN_COLUMNS.productionHasExternalPlanner.length], [['production_companion_phone'], 3]);
  check('new ids', [qc.newQuestionId([]), qc.newQuestionId([{ id: 'q1' }, { id: 'q3' }])], ['q1', 'q4']);
}

// =====================================================================================
// PART 69 — the other weddings that day and who is booked there (2026-10-25)
console.log('\n— PART 69: same-day crew —');
{
  const sd = await loadModule('src/lib/sameDayCrew.js', 'sd69');
  const sp = await loadModule('src/lib/staffPicker.js', 'sp69');
  const me = { id: 'E0', date: '2027-06-23', coupleNames: 'שובל ושלו', team: [{ role: 'photographer1', staffMemberName: 'אביהו' }] };
  const events = [
    me,
    { id: 'E1', date: '2027-06-23', coupleNames: 'נועה ואיתי', venue: 'אולם הגן', team: [{ role: 'videographer', staffMemberName: 'רודי' }, { role: 'photographer1', staffMemberName: 'יריב' }, { role: 'editor', staffMemberName: 'דרור' }, { role: 'photographer2', staffMemberName: ' ' }] },
    { id: 'E2', date: '2027-06-23T00:00:00', coupleNames: 'שירה ועומר', team: [{ role: 'photographer1', staffMemberName: 'סלבה' }] },
    { id: 'E3', date: '2027-06-24', coupleNames: 'מחרתיים', team: [{ role: 'photographer1', staffMemberName: 'ג׳וני' }] },
  ];
  const others = sd.sameDayOthers(events, { date: me.date, eventId: me.id });
  check('the other events that day (not this one, not the next day)', others.map((e) => e.id), ['E1', 'E2']);
  check('no date → none; a lead without an event sees them all', [sd.sameDayOthers(events, {}).length, sd.sameDayOthers(events, { date: '2027-06-23' }).length], [0, 3]);
  check('crew in role order, empty names out', sd.crewByRole(events[1]).map((m) => m.staffMemberName), ['יריב', 'רודי', 'דרור']);
  const bk = sd.bookingsByName(others);
  check('who is booked where (the editor is not busy)', [sd.bookingText(bk, 'יריב'), sd.bookingText(bk, ' סלבה '), sd.bookingText(bk, 'דרור'), sd.bookingText(bk, 'אביהו')],
    ['משובץ: נועה ואיתי · צלם 1', 'משובץ: שירה ועומר · צלם 1', null, null]);
  check('free first, booked after, each in their order', sd.freeFirst([{ name: 'יריב' }, { name: 'אביהו' }, { name: 'סלבה' }, { name: 'ג׳וני' }], bk).map((s) => s.name), ['אביהו', 'ג׳וני', 'יריב', 'סלבה']);
  const rows = sp.pickerRows({ staffList: [{ id: 1, name: 'יריב' }, { id: 2, name: 'ג׳וני' }, { id: 3, name: 'סלבה' }], event: me, events, roleKey: 'photographer2', search: '' });
  // 2026-11-09 (the owner: "אסור שזה יקרה"): booked elsewhere that day in another role is blocked too (was: pickable).
  check('picker: booked elsewhere in another role → text, blocked, after the free ones', rows.map((r) => [r.staff.name, r.isBooked, r.bookedText]),
    [['ג׳וני', false, null], ['יריב', true, 'משובץ: נועה ואיתי · צלם 1'], ['סלבה', true, 'משובץ: שירה ועומר · צלם 1']]);
  check('booked elsewhere that day: where, and the words (as the database says them)', [
    sd.bookedElsewhere(events, { date: me.date, eventId: me.id }, ' סלבה '), sd.bookedElsewhere(events, { date: me.date, eventId: me.id }, 'דרור'),
    sd.bookedElsewhere(events, { date: me.date, eventId: me.id }, 'ג׳וני'),
    sd.doubleBookingText('איילון ', '2027-06-09', { couple: 'קמילה ואסף', role: 'photographer1' }),
  ], [{ eventId: 'E2', couple: 'שירה ועומר', role: 'photographer1' }, null, null, 'איילון כבר משובץ/ת ב-9.6.2027 אצל קמילה ואסף (צלם 1). קודם מוציאים אותו משם.']);
  const clashes = sd.sameDayClashes([
    ...events,
    { id: 'E4', date: '2027-06-23', coupleNames: 'עוד זוג', team: [{ role: 'videographer', staffMemberName: 'סלבה ' }, { role: 'editor', staffMemberName: 'דרור' }] },
    { id: 'E5', date: '2026-01-01', coupleNames: 'עבר', team: [{ role: 'photographer1', staffMemberName: 'x' }] },
    { id: 'E6', date: '2026-01-01', coupleNames: 'עבר 2', team: [{ role: 'photographer2', staffMemberName: 'x' }] },
  ], { from: '2026-11-09' });
  check('double bookings already saved: same person, same day, two events (not the editor, not the past)', clashes, [
    { date: '2027-06-23', name: 'סלבה', items: [{ eventId: 'E2', couple: 'שירה ועומר', role: 'photographer1' }, { eventId: 'E4', couple: 'עוד זוג', role: 'videographer' }] },
  ]);
  const same = sp.pickerRows({ staffList: [{ id: 1, name: 'יריב' }], event: me, events, roleKey: 'photographer1', search: '' });
  check('picker: same slot type elsewhere → blocked as before, with the text', [same[0].isBooked, same[0].bookedText], [true, 'משובץ: נועה ואיתי · צלם 1']);
}

// =====================================================================================
// PART 70 — moving a crew member between two weddings on the same day (2026-10-25)
console.log('\n— PART 70: crew move between same-day events —');
{
  const cm = await loadModule('src/lib/crewMove.js', 'cm70');
  const staff = [
    { id: 's1', name: 'סלבה', role: 'photographer', defaultRate: 900, ratesByRole: [{ role: 'photographer1', rate: 1200 }] },
    { id: 's2', name: 'דודו', role: 'photographer', defaultRate: 800, ratesByRole: [{ role: 'photographer2', rate: 700 }] },
    { id: 's3', name: 'רודי', role: 'videographer', defaultRate: 1500 },
    { id: 's4', name: 'יריב', role: 'photographer', defaultRate: 1000 },
  ];
  const source = { id: 'A', date: '2027-06-23T00:00:00', coupleNames: 'חושן ולידור', venue: 'אחוזה', team: [
    { role: 'photographer1', staffMemberName: 'יריב', cost: 1000, isPaid: false, progressStatus: 'pending' },
    { role: 'photographer2', staffMemberName: 'סלבה', cost: 900, isPaid: true, progressStatus: 'done' },
    { role: 'videographer', staffMemberName: 'רודי', cost: 1500 },
  ] };
  const free = { id: 'B', date: '2027-06-23', coupleNames: 'רון ויונתן', venue: 'גן אירועים', team: [{ role: 'photographer2', staffMemberName: 'דודו', cost: 700 }] };
  const opts = cm.moveOptions({ source, fromSlot: 'photographer2', target: free, staffMembers: staff });
  check('options: his kind of slots — the free one, and the taken one as a swap',
    opts.map((o) => [o.slot, o.occupant, o.canMove, o.swap]), [['photographer1', null, true, false], ['photographer2', 'דודו', true, true]]);
  const odd = { ...free, team: [{ role: 'photographer1', staffMemberName: 'רודי' }] };
  check('a swap that would put a videographer in צלם 2 → not offered, with why',
    cm.moveOptions({ source, fromSlot: 'photographer2', target: odd, staffMembers: staff }).find((o) => o.slot === 'photographer1'),
    { slot: 'photographer1', label: 'צלם 1', occupant: 'רודי', canMove: false, reason: 'רודי לא יכול להיות צלם 2', swap: false });
  const already = { ...free, team: [{ role: 'photographer2', staffMemberName: ' סלבה ' }] };
  check('already on this event → nothing movable', cm.moveOptions({ source, fromSlot: 'photographer2', target: already, staffMembers: staff }).map((o) => [o.canMove, o.reason]),
    [[false, 'כבר משובץ באירוע הזה'], [false, 'כבר משובץ באירוע הזה']]);
  const both = { ...free, team: [{ role: 'photographer1', staffMemberName: 'יריב' }] };
  check('a swap with someone already on the other event → not offered', cm.moveOptions({ source, fromSlot: 'photographer2', target: both, staffMembers: staff })[0].reason,
    'יריב כבר משובץ באירוע של חושן ולידור');
  check('an empty slot on the source → no options', cm.moveOptions({ source, fromSlot: 'videographer2', target: free, staffMembers: staff }), []);

  const p = cm.planCrewMove({ source, fromSlot: 'photographer2', target: free, toSlot: 'photographer1', staffMembers: staff });
  check('move to a free slot: the new event gets him at his price for that slot, unpaid',
    p.targetTeam, [{ role: 'photographer2', staffMemberName: 'דודו', cost: 700 }, { role: 'photographer1', staffMemberName: 'סלבה', cost: 1200, isPaid: false, progressStatus: 'pending' }]);
  check('…and the old event keeps everyone else', p.sourceTeam.map((m) => [m.role, m.staffMemberName]), [['photographer1', 'יריב'], ['videographer', 'רודי']]);
  check('…moved / not swapped', [p.moved.name, p.moved.staff.id, p.moved.fromSlot, p.moved.toSlot, p.moved.toEvent.id, p.swapped], ['סלבה', 's1', 'photographer2', 'photographer1', 'B', null]);

  const sw = cm.planCrewMove({ source, fromSlot: 'photographer2', target: free, toSlot: 'photographer2', staffMembers: staff });
  check('swap: each one in the other\'s slot, each at his own price',
    [sw.targetTeam.map((m) => [m.role, m.staffMemberName, m.cost]), sw.sourceTeam.map((m) => [m.role, m.staffMemberName, m.cost])],
    [[['photographer2', 'סלבה', 900]], [['photographer1', 'יריב', 1000], ['videographer', 'רודי', 1500], ['photographer2', 'דודו', 700]]]);
  check('…the swapped one is described the other way round', [sw.swapped.name, sw.swapped.fromEvent.id, sw.swapped.fromSlot, sw.swapped.toEvent.id, sw.swapped.toSlot], ['דודו', 'B', 'photographer2', 'A', 'photographer2']);

  // 2026-11-09 (0115): the database refuses anyone on two events of a day, even for a moment — the saves of a move go in
  // an order where nobody is on both after any one of them (a swap: the target's person leaves first).
  const replay = (plan, src, tgt, slot) => {
    const teams = { [src.id]: src.team || [], [tgt.id]: tgt.team || [] };
    const states = [];
    for (const w of cm.moveWrites(plan, src, tgt, slot)) {
      teams[w.eventId] = w.team;
      const names = (id) => new Set(teams[id].filter((m) => m.role !== 'editor').map((m) => String(m.staffMemberName).trim()));
      states.push([w.step, [...names(src.id)].filter((n) => names(tgt.id).has(n))]);
    }
    return { states, final: [teams[src.id], teams[tgt.id]] };
  };
  const mv = replay(p, source, free, 'photographer1');
  const sv = replay(sw, source, free, 'photographer2');
  check('a move: out of the old event, then into the new one — nobody on both at any step; the end is the plan', [mv.states, mv.final],
    [[['source', []], ['target', []]], [p.sourceTeam, p.targetTeam]]);
  check('a swap: the target\'s person leaves, then the source, then the target — nobody on both at any step', [sv.states, sv.final],
    [[['free', []], ['source', []], ['target', []]], [sw.sourceTeam, sw.targetTeam]]);

  const temp = { ...source, team: [{ role: 'photographer2', staffMemberName: 'מישהו חד פעמי', cost: 650, isTemporary: true, phone: '0501234567' }] };
  check('a one-time member keeps the price that was typed (and his phone)',
    cm.planCrewMove({ source: temp, fromSlot: 'photographer2', target: free, toSlot: 'photographer1', staffMembers: staff }).targetTeam[1],
    { role: 'photographer1', staffMemberName: 'מישהו חד פעמי', cost: 650, isPaid: false, progressStatus: 'pending', isTemporary: true, phone: '0501234567' });

  const err = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };
  check('refuses: another day / the same event / a slot not his kind / a swap that does not fit', [
    err(() => cm.planCrewMove({ source, fromSlot: 'photographer2', target: { ...free, date: '2027-06-24' }, toSlot: 'photographer1', staffMembers: staff })),
    err(() => cm.planCrewMove({ source, fromSlot: 'photographer2', target: source, toSlot: 'photographer1', staffMembers: staff })),
    err(() => cm.planCrewMove({ source, fromSlot: 'photographer2', target: free, toSlot: 'videographer', staffMembers: staff })),
    err(() => cm.planCrewMove({ source, fromSlot: 'photographer2', target: odd, toSlot: 'photographer1', staffMembers: staff })),
  ], ['האירועים לא באותו יום', 'צריך שני אירועים שונים', 'התפקיד לא מתאים לאיש הצוות', 'רודי לא יכול להיות צלם 2']);

  const lead = { productionBridePrepLocation: '', productionCheckinTime: '19:30', productionChuppahTime: '20:15' };
  const msg = cm.moveMessage('', p.moved, lead);
  const lines = msg.split('\n');
  check('message: first name, from where to where, the new event\'s details, an empty line dropped', [
    lines[0], lines[2], lines[3], lines.includes('📍 גן אירועים'), lines.some((l) => l.startsWith('💄')), lines.includes('🕐 קבלת פנים: 19:30'), lines.includes('💍 חופה: 20:15'),
  ], ['היי סלבה 👋', 'עברת מהאירוע של חושן ולידור (צלם 2)', 'לאירוע של רון ויונתן — צלם 1', true, false, true, true]);
  check('a failed send never shows the gateway URL (it carries the token)', [
    cm.friendlySendError('Network error sending request for url (https://x.api.green-api.com/waInstance77/sendMessage/SECRET): dns error'),
    cm.friendlySendError('POST https://x.api.green-api.com/waInstance77/sendMessage/SECRET 500'),
    cm.friendlySendError('לא נמצא מספר טלפון עבור סלבה'),
    cm.friendlySendError(undefined),
  ], ['אין חיבור לשירות הוואטסאפ — נסו שוב בעוד רגע', 'שליחת הוואטסאפ נכשלה', 'לא נמצא מספר טלפון עבור סלבה', 'שליחת הוואטסאפ נכשלה']);
  check('message: the date has the weekday; a studio template wins', [/יום/.test(lines[1]), cm.moveMessage('{{name}} → {{names}} ({{role}})', sw.swapped, null)], [true, 'דודו → חושן ולידור (צלם 2)']);
}

// =====================================================================================
// PART 71 — schedule recipients, "+ → זמינות צוות", send errors (2026-10-27)
console.log('\n— PART 71: schedule recipients + crew availability —');
{
  const sr = await loadModule('src/lib/scheduleRecipients.js', 'sr71');
  check('bride + groom from the questionnaire, the lead phone when it is another number',
    sr.scheduleRecipients({ productionBridePhone: '050-123-4567', productionGroomPhone: '0527654321', phoneNumber: '+972 54 111 2222' }).map((r) => [r.key, r.label, r.phone]),
    [['bride', 'כלה', '050-123-4567'], ['groom', 'חתן', '0527654321'], ['lead', 'הטלפון בליד', '+972 54 111 2222']]);
  check('the same number twice shows once (the lead phone is the bride\'s)',
    sr.scheduleRecipients({ productionBridePhone: '0501234567', productionGroomPhone: '', phoneNumber: '972501234567' }).map((r) => r.key), ['bride']);
  check('no questionnaire yet → only the lead phone; nothing at all → none',
    [sr.scheduleRecipients({ phoneNumber: '0541112222' }).map((r) => r.key), sr.scheduleRecipients({}), sr.scheduleRecipients(null)], [['lead'], [], []]);

  const ca = await loadModule('src/lib/crewAvailability.js', 'ca71');
  const pkg = { P2: { id: 'P2', photographers: 2, videographers: 1 }, P1: { id: 'P1', photographers: 1, videographers: 0 } };
  const events = [
    { id: 'A', date: '2027-01-06', coupleNames: 'נאור ושילת', packageId: 'P2', team: [{ role: 'photographer1', staffMemberName: 'אני' }] },
    { id: 'B', date: '2027-01-06', coupleNames: "אנג'לינה ודבי", packageId: 'P2', team: [{ role: 'photographer1', staffMemberName: 'יוסי' }, { role: 'videographer', staffMemberName: 'רודי' }] },
    { id: 'C', date: '2027-02-11', coupleNames: 'סיון ומאור', packageId: 'P1', team: [] },
    { id: 'D', date: '2026-01-01', coupleNames: 'עבר', packageId: 'P2', team: [] },
  ];
  const by = ca.missingBySlot({ events, today: '2026-10-27', packagesById: pkg });
  check('missing per slot by package, upcoming only, oldest first', [by.photographer1.map((e) => e.id), by.photographer2.map((e) => e.id), by.videographer.map((e) => e.id), by.videographer2.map((e) => e.id)],
    [['C'], ['A', 'B'], ['A'], []]);
  const staff = [
    { id: 's1', name: 'רודי', role: 'videographer', orderIndex: 1 },
    { id: 's2', name: 'דודו', role: 'videographer', orderIndex: 2, teamSlots: ['videographer'] },
    { id: 's3', name: 'יוסי', role: 'photographer', orderIndex: 0 },
  ];
  check('who can be asked: his job, his own slots first, then the studio order', ca.staffForSlot(staff, 'videographer').map((s) => s.name), ['דודו', 'רודי']);
  const reqs = [
    { staffMemberId: 's2', eventId: 'A', status: 'pending', requestedAt: '2026-10-20', teamRole: 'videographer', staffNameSnapshot: 'דודו' },
    { staffMemberId: 's2', eventId: 'A', status: 'available', requestedAt: '2026-10-21', revokedAt: '2026-10-22' },
    { staffMemberId: 's1', eventId: 'A', status: 'declined', requestedAt: '2026-10-20', teamRole: 'videographer', staffNameSnapshot: 'רודי' },
    { staffMemberId: 's2', eventId: 'A', status: 'pending', requestedAt: '2026-10-19', teamRole: 'videographer', staffNameSnapshot: 'דודו' },
  ];
  const sel = [events[0], events[2]];
  const pr = ca.planForStaff({ staff: staff[0], selected: sel, allEvents: events, requests: reqs });
  check('a date he works another wedding is left out of his message', [pr.send.map((e) => e.id), pr.busy.map((b) => [b.event.id, b.where])], [['C'], [['A', "אנג'לינה ודבי"]]]);
  const pd = ca.planForStaff({ staff: staff[1], selected: sel, allEvents: events, requests: reqs });
  check('free on both → both; asked before (not revoked, not declined) → noted', [pd.send.map((e) => e.id), pd.asked.map((a) => [a.event.id, a.status])], [['A', 'C'], [['A', 'pending']]]);
  check('already asked about this event for this slot — latest per person', ca.askedForEvent(reqs, 'A', 'videographer'), [{ name: 'דודו', status: 'pending' }, { name: 'רודי', status: 'declined' }]);

  const se = await loadModule('src/lib/sendErrors.js', 'se71');
  check('send errors: shared helper, never the gateway URL', [se.friendlySendError('POST https://x.api.green-api.com/waInstance1/sendMessage/T 500'), se.friendlySendError('Network error: dns')],
    ['שליחת הוואטסאפ נכשלה', 'אין חיבור לשירות הוואטסאפ — נסו שוב בעוד רגע']);
}

// =====================================================================================
// PART 72 — no Green API token ever reaches the screen through functions.invoke (2026-10-27)
console.log('\n— PART 72: gateway token redaction —');
{
  const se = await loadModule('src/lib/sendErrors.js', 'se72');
  const net = 'Network error: error sending request for url (https://7107.api.green-api.com/waInstance7107558672/sendMessage/abcdef0123456789abcdef): dns error';
  check('a network error with the token URL → Hebrew', se.redactGatewaySecrets(net), 'אין חיבור לשירות הוואטסאפ — נסו שוב בעוד רגע');
  check('nested in a response body (results array, error field) → replaced; the rest untouched',
    se.redactGatewaySecrets({ success: false, error: 'x https://h/waInstance1/sendFileByUrl/TOKEN123456 y', results: [{ name: 'דודו', error: net }, { name: 'רודי', ok: true }], count: 2 }),
    { success: false, error: 'שליחת הוואטסאפ נכשלה', results: [{ name: 'דודו', error: 'אין חיבור לשירות הוואטסאפ — נסו שוב בעוד רגע' }, { name: 'רודי', ok: true }], count: 2 });
  check('left alone: the bare api URL (settings screen), ordinary errors, non-strings',
    [se.redactGatewaySecrets('https://7107.api.green-api.com'), se.redactGatewaySecrets('לא נמצא מספר טלפון'), se.redactGatewaySecrets(null), se.redactGatewaySecrets(5)],
    ['https://7107.api.green-api.com', 'לא נמצא מספר טלפון', null, 5]);
}

// =====================================================================================
// PART 73 — Pixieset "send to photographer" email → WhatsApp to the album group (2026-10-29)
console.log('\n— PART 73: pixieset favorites done —');
{
  const px = await loadModule('supabase/functions/_shared/pixiesetFavorites.ts', 'px73');
  const inner = JSON.stringify({ u: 30039548, v: 1, url: 'https://gallery.pixieset.com/collection/favoriteview/31830330/', id: 'x' });
  const p = Buffer.from(JSON.stringify({ s: 'abc', v: 1, p: inner })).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const tracked = `https://mandrillapp.com/track/click/30039548/gallery.pixieset.com?p=${p}`;
  // the body as Gmail's plain text renders the real email (table pipes and all)
  const body = ` View Favorites by couple@example.com\n\n| |\n| Check out these favorites |\n\n| |\n| couple@example.com wants to share their favorite photos from Alon & Inbar with you. |\n\n| |\n| Message: |\n\n| |\n| היי סיימנו לבחור 150 תמונות מועדפים, בחרנו 2 כריכות לאלבומים. |\n\n| |\n| View Favorites[](${tracked}) |\n\n| Have a question? Visit our Knowledge Base[](https://help.pixieset.com) |`;
  const r = px.parsePixiesetFavoritesEmail('[Pixieset] Check out favorites from Alon & Inbar', body);
  check('the real "send to photographer" email: couple, client, message, the unwrapped Pixieset link', r,
    { couple: 'Alon & Inbar', clientEmail: 'couple@example.com', message: 'היי סיימנו לבחור 150 תמונות מועדפים, בחרנו 2 כריכות לאלבומים.', link: 'https://gallery.pixieset.com/collection/favoriteview/31830330/' });
  check('"New favorites list created" (they only STARTED) and other emails → not a done', [
    px.parsePixiesetFavoritesEmail('[Pixieset] New favorites list created for קורל & נתנאל', 'x'),
    px.parsePixiesetFavoritesEmail('Your Photos for רחלי & אמיר are ready for download', 'x'),
  ], [null, null]);
  check('the link also from the HTML, no message → empty', px.parsePixiesetFavoritesEmail('Check out favorites from קורל & נתנאל', 'no message here', `<a href="${tracked.replace(/&/g, '&amp;')}">View Favorites</a>`),
    { couple: 'קורל & נתנאל', clientEmail: null, message: '', link: 'https://gallery.pixieset.com/collection/favoriteview/31830330/' });
  check('same couple: & / ו / order / case', [px.sameCouple('קורל & נתנאל', 'קורל ונתנאל'), px.sameCouple('נתנאל וקורל', 'קורל & נתנאל'), px.sameCouple('Alon & Inbar', 'alon and inbar'), px.sameCouple('קורל & נתנאל', 'קורל ושניר'), px.sameCouple('ויקי & ורד', 'ויקי וורד')],
    [true, true, true, false, true]);
  const evs = [{ id: 1, couple_names: 'קורל ונתנאל', date: '2024-11-20' }, { id: 2, couple_names: 'קורל ונתנאל', date: '2026-09-01' }, { id: 3, couple_names: 'קורל ושניר', date: '2026-10-01' }];
  check('the event: the same couple, closest to today', [px.matchEvent(evs, 'קורל & נתנאל', '2026-10-29')?.id, px.matchEvent(evs, 'דנה & יוסי', '2026-10-29')], [2, null]);
  check('date with the weekday', [px.hebrewDay('2027-01-06'), px.hebrewDay(''), px.hebrewDay(null)], ['יום רביעי, 6.1.2027', '', '']);
  check('the message: empty lines dropped, a studio template wins', [
    px.renderPixiesetDone('', { names: 'קורל ונתנאל', event_date: '', message: 'סיימנו!', link: 'https://x' }),
    px.renderPixiesetDone('{{names}} — {{link}}', { names: 'א וב', link: 'L' }),
  ], ['✅ קורל ונתנאל סיימו לבחור תמונות בפיקסיסט\n💬 סיימנו!\n🔗 המועדפים: https://x', 'א וב — L']);

  const sc = await loadModule('src/lib/pixiesetScript.js', 'sc73');
  const script = sc.pixiesetAppsScript({ url: 'https://example.supabase.co/functions/v1/pixieset-favorites-notify', token: 'T0KEN"x' });
  let parses = true; try { new Function(script); } catch { parses = false; }
  check('the Apps Script parses, carries the url and the token (escaped), and setup() labels before it triggers', [
    parses, script.includes('"https://example.supabase.co/functions/v1/pixieset-favorites-notify"'), script.includes('"T0KEN\\"x"'),
    script.indexOf('t.addLabel(label); });') < script.indexOf('ScriptApp.newTrigger'),
  ], [true, true, true, true]);
}

// =====================================================================================
// PART 74 — album orders: print-shop details, shipping split, reminder, awaiting payment (2026-10-29)
console.log('\n— PART 74: album print details —');
{
  const ap = await loadModule('src/lib/albumPrintDetails.js', 'ap74');
  check('address split after the house number; no number / number last → whole street', [
    ap.splitAddress('שוחט ישראל 12 הרצליה'), ap.splitAddress('הרצל 5, תל אביב'), ap.splitAddress('בן גוריון 10/3 רמת גן'),
    ap.splitAddress('תל אביב, הרצל 5'), ap.splitAddress('מושב בית יצחק'), ap.splitAddress(''),
  ], [
    { street: 'שוחט ישראל 12', city: 'הרצליה' }, { street: 'הרצל 5', city: 'תל אביב' }, { street: 'בן גוריון 10/3', city: 'רמת גן' },
    { street: 'תל אביב, הרצל 5', city: '' }, { street: 'מושב בית יצחק', city: '' }, { street: '', city: '' },
  ]);
  check('separate city/street win over the old one-line address', ap.shippingParts({ shippingCity: 'חיפה', shippingStreet: 'הנמל 3', shippingAddress: 'x 1 y' }), { street: 'הנמל 3', city: 'חיפה' });

  const selection = { productNameSnapshot: 'סט 3 אלבומים ', coverNameSnapshot: 'HM404', engravingText: 'יובל & דניאל', engravingTextLine2: '17.09.2026', engravingType: 'colored', engravingColorNameSnapshot: 'זהב', engravingFontNameSnapshot: 'Classic', engravingScope: 'full_set' };
  const addons = [
    { addonId: 'p', addonNameSnapshot: 'תוספת אלבום הורים', quantity: 1 },
    { addonId: 'm', addonNameSnapshot: 'תוספת משביצון', quantity: 2 },
    { addonId: 'x', addonNameSnapshot: 'עמוד נוסף לאלבום', quantity: 2 },
    { addonId: 'g', addonNameSnapshot: 'הגדלה זכוכית 30/45', quantity: 1 },
  ];
  const cat = { p: { category: 'parent_album' }, m: { category: 'mini_album' }, x: { category: 'extra_pages' }, g: { category: 'glass' } };
  const rows = ap.printDetailRows({ order: {}, selection, cover: { previewImageUrl: 'https://img/hm404.jpg' }, addons, addonCatalogById: cat, spreadsCount: 32, coupleNames: 'יובל ודניאל', printLink: 'https://x/print/abc' });
  check('the owner\'s order, nothing else (an enlargement is not a print-form field)', rows.map((r) => [r.key, r.value]), [
    ['product', 'סט 3 אלבומים'], ['names', 'יובל ודניאל'], ['link', 'https://x/print/abc'], ['pages', '32 כפולות (30 + 2 נוספות)'], ['cover', 'HM404'],
    ['engraving', '"יובל & דניאל" · שורה 2: "17.09.2026" · צבעונית · צבע: זהב · גופן: Classic · כל הסט'], ['parents', 'כן'], ['mini', 'כן × 2'],
  ]);
  check('the cover row carries its picture', rows.find((r) => r.key === 'cover').image, 'https://img/hm404.jpg');
  const bare = ap.printDetailRows({ order: {}, selection: { productNameSnapshot: 'אלבום זוג', coverNameSnapshot: 'אגם' }, addons: [{ addonNameSnapshot: 'תוספת אלבום הורים', quantity: 1 }], spreadsCount: 30, coupleNames: 'א וב' });
  check('no link yet, no engraving, no mini album → those rows are left out; a missing catalog falls back to the name', bare.map((r) => r.key), ['product', 'names', 'pages', 'cover', 'parents']);
  const ship = ap.shippingRows({ shippingName: 'יובל נוף', shippingPhone: '0548050650', shippingAddress: 'שוחט ישראל 12 הרצליה' });
  check('shipping: name, city, street, phone', ship.map((r) => [r.label, r.value]), [['שם', 'יובל נוף'], ['עיר', 'הרצליה'], ['רחוב', 'שוחט ישראל 12'], ['טלפון', '0548050650']]);
  check('"copy all": one line per field, shipping after an empty line', ap.printDetailsText(bare.slice(0, 2), ship.slice(0, 2)), 'מוצר: אלבום זוג\nשמות הזוג: א וב\n\nמשלוח:\nשם: יובל נוף\nעיר: הרצליה');

  check('waiting for payment: chose & unpaid, or a transfer to approve — not paid', [
    ap.isAwaitingPayment({ workflowStatus: 'awaiting_payment', paymentStatus: 'unpaid' }),
    ap.isAwaitingPayment({ workflowStatus: 'awaiting_payment', paymentStatus: 'transfer_pending_review' }),
    ap.isAwaitingPayment({ workflowStatus: 'paid', paymentStatus: 'paid' }),
    ap.isAwaitingPayment({ workflowStatus: 'in_review', paymentStatus: 'unpaid' }),
  ], [true, true, false, false]);
  const now = new Date('2026-10-29T12:00:00Z');
  check('last opened: today / yesterday / a date, Israel time (DST until 25.10); none → null', [
    ap.lastOpenedText('2026-10-29T08:05:00Z', now), ap.lastOpenedText('2026-10-28T18:40:00Z', now), ap.lastOpenedText('2026-10-12T06:15:00Z', now), ap.lastOpenedText(null, now),
  ], ['היום 10:05', 'אתמול 20:40', '12/10 09:15', null]);
  check('which reminder: in review → check the sketch; approved & unpaid → finish the order; others none', [
    ap.reminderKind({ workflowStatus: 'in_review', paymentStatus: 'unpaid' }), ap.reminderKind({ workflowStatus: 'approved', paymentStatus: 'unpaid' }),
    ap.reminderKind({ workflowStatus: 'approved', paymentStatus: 'paid' }), ap.reminderKind({ workflowStatus: 'awaiting_payment', paymentStatus: 'unpaid' }), ap.reminderKind(null),
  ], ['review', 'purchase', null, null, null]);
  check('the "finish the order" reminder has its own default text', ap.renderAlbumReminder('purchase', '', { names: 'שיר ורון', link: 'L' }).split('\n'),
    ['היי שיר ורון 😊', 'האלבום שלכם אושר 💛', 'נשאר רק לבחור כריכה, תוספות ופרטי משלוח — ולסיים את ההזמנה:', 'L']);
  check('the reminder: names and link; a studio template wins', [
    ap.renderReviewReminder('', { names: 'שקד ורוני', link: 'L' }).split('\n')[0], ap.renderReviewReminder('{{names}}: {{link}}', { names: 'א', link: 'L' }),
  ], ['היי שקד ורוני 😊', 'א: L']);
}

// =====================================================================================
// PART 75 — the album group hears the couple's portal actions; the list order (2026-10-30)
console.log('\n— PART 75: album group messages + list order —');
{
  const g = await loadModule('supabase/functions/_shared/albumGroupNotify.ts', 'ag75');
  check('spread numbers: in order, each once, gaps skipped', [g.spreadNumbersText([18, 3, 7, null, 12, 3]), g.spreadNumbersText([])], ['3, 7, 12, 18', '']);
  check('shekels and add-ons (engraving first, quantities)', [
    g.formatShekels(3450), g.formatShekels('1200.4'), g.formatShekels(null), g.formatShekels('x'),
    g.addonsText([{ name: 'אלבום הורים', quantity: 1 }, { name: 'עמוד נוסף', quantity: 2 }, { name: '' }], true),
    g.addonsText([], false),
  ], ['3,450', '1,200', '0', '', 'הטבעת שמות, אלבום הורים, עמוד נוסף × 2', '']);
  check('revision: the default, as the owner approved it', g.renderAlbumGroupMessage('revision', '', { names: 'נועה ואיתי', event_date: 'יום חמישי, 14.8.2026', round: '1', count: '4', spreads: '3, 7, 12, 18' }),
    '✏️ נועה ואיתי ביקשו תיקונים בסקיצת האלבום\n📅 חתונה: יום חמישי, 14.8.2026\n🔁 סבב 1 · 4 כפולות לתיקון: 3, 7, 12, 18');
  check('payment: no date, no add-ons → those lines dropped; the amount stays', g.renderAlbumGroupMessage('payment', null, { names: 'א וב', event_date: '', product: 'סט 3 אלבומים', cover: 'HM404', addons: '', total: '3,450' }),
    '💳 א וב סיימו לבחור — ממתין לתשלום\n📖 סט 3 אלבומים · כריכה: HM404\n💰 סה"כ לתשלום: ₪3,450');
  check('transfer default; a studio template wins', [
    g.renderAlbumGroupMessage('transfer', '  ', { names: 'א וב', event_date: '' }),
    g.renderAlbumGroupMessage('transfer', '{{names}} שילמו', { names: 'א וב' }),
  ], ['🏦 א וב העלו אישור העברה בנקאית\nצריך לבדוק שהכסף נכנס ולסמן "שולם" במערכת', 'א וב שילמו']);
  check('asked to pay another way: every line, and without a date or a phone', [
    g.renderAlbumGroupMessage('payother', '', { names: 'א וב', event_date: 'יום שני, 19.10.2026', method: 'בביט', total: '1,915', phone: '0501234567' }),
    g.renderAlbumGroupMessage('payother', null, { names: 'א וב', event_date: '', method: 'במזומן', total: '1,915', phone: '' }),
  ], ['💬 א וב מבקשים לשלם על האלבום בביט\n📅 חתונה: יום שני, 19.10.2026\n💰 סכום: ₪1,915\n📞 0501234567\nצריך ליצור איתם קשר, ולסמן "שולם" במערכת כשהכסף מתקבל',
    '💬 א וב מבקשים לשלם על האלבום במזומן\n💰 סכום: ₪1,915\nצריך ליצור איתם קשר, ולסמן "שולם" במערכת כשהכסף מתקבל']);
  {
    const { readFileSync } = await import('node:fs');
    const tab = readFileSync(resolve(repoRoot, 'src/components/settings/MessageTemplatesTab.jsx'), 'utf8');
    check('the album group\'s default texts in Settings are the ones sent', Object.entries(g.ALBUM_GROUP_TEMPLATE_KEYS).filter(([kind, key]) => {
      const at = tab.indexOf(`key: "${key}"`);
      const shown = at < 0 ? '' : /defaultValue: `([^`]*)`/.exec(tab.slice(at))?.[1].replaceAll('\\n', '\n');
      return shown !== g.DEFAULT_ALBUM_GROUP_TEMPLATES[kind];
    }).map(([kind]) => kind), []);
  }
  check('the keys: one group (Pixieset\'s), a switch and a template per message', [g.ALBUM_GROUP_CHAT_KEY, g.ALBUM_GROUP_ENABLED_KEYS.payment, g.ALBUM_GROUP_TEMPLATE_KEYS.revision],
    ['pixieset_notify_group_chat_id', 'album_group_notify_payment', 'template_album_revision_group']);

  const ap = await loadModule('src/lib/albumPrintDetails.js', 'ap75');
  const list = [
    { id: 'a', workflowStatus: 'in_review' },
    { id: 'b', workflowStatus: 'in_print' },
    { id: 'c', workflowStatus: 'awaiting_payment', paymentStatus: 'unpaid' },
    { id: 'd', workflowStatus: 'revision_requested' },
    { id: 'e', workflowStatus: 'approved' },
    { id: 'f', workflowStatus: 'awaiting_payment', paymentStatus: 'transfer_pending_review' },
    { id: 'g', workflowStatus: 'revision_requested' },
    { id: 'h', workflowStatus: 'awaiting_payment', paymentStatus: 'paid' },
    { id: 'i', workflowStatus: 'delivered' },
  ];
  check('the list: corrections, then waiting for payment, then open, print shop and past it last — newest-first kept inside each',
    ap.sortOrdersForList(list).map((o) => o.id), ['d', 'g', 'c', 'f', 'a', 'e', 'h', 'b', 'i']);
  check('sorting leaves the given list alone', list.map((o) => o.id).join(''), 'abcdefghi');
}

{
  section('gallery "סיימנו לבחור" → the album group (2026-10-31, 0099)');
  const gc = await loadModule('supabase/functions/_shared/galleryChoice.ts', 'gc76');
  const token = 'AbCdEfGhIjKlMnOpQrStUvWx';
  check('the link', gc.galleryChoiceLink('https://gallery.avira-studio.com/', token), `https://gallery.avira-studio.com/choice/${token}`);
  check('no link for a token that is not one', [gc.galleryChoiceLink('https://g', ''), gc.galleryChoiceLink('https://g', 'short'), gc.galleryChoiceLink('https://g', 'a/b'.repeat(10))], ['', '', '']);
  check('a phone for people', [gc.phoneForPeople('0501234567'), gc.phoneForPeople('+972501234567'), gc.phoneForPeople(null)], ['050-1234567', '+972501234567', '']);
  check('every line', gc.renderGalleryChoice('', { names: 'דניאלה ודן', event_date: 'יום ראשון, 19.10.2026', venue: 'שפיים', phone: '050-1234567', count: '152', link: 'https://x/choice/t' }),
    '✅ דניאלה ודן סיימו לבחור תמונות לאלבום\n📅 חתונה: יום ראשון, 19.10.2026\n📍 שפיים\n📞 050-1234567\n🖼️ נבחרו 152 תמונות\n🔗 להורדה: https://x/choice/t');
  check('a gallery without an event: no date, venue or phone lines', gc.renderGalleryChoice(null, { names: 'נועה & תומר', event_date: '', venue: '', phone: '', count: '80', link: 'https://x/choice/t' }),
    '✅ נועה & תומר סיימו לבחור תמונות לאלבום\n🖼️ נבחרו 80 תמונות\n🔗 להורדה: https://x/choice/t');
  check('the studio\'s own words', gc.renderGalleryChoice('{{names}} — {{link}}', { names: 'א', link: 'L' }), 'א — L');
}

{
  section('galleries "שלח לזוג": the gallery\'s own words (2026-11-02)');
  const gl = await loadModule('supabase/functions/_shared/galleryLinkMessage.ts', 'gl77');
  check('the closing day in Israel', [gl.israelDay('2026-12-18T21:59:59.000Z'), gl.israelDay('2026-12-18T22:30:00.000Z'), gl.israelDay(''), gl.israelDay('x')], ['18.12.2026', '19.12.2026', '', '']);
  check('every line', gl.renderGalleryLink('', { names: 'דניאלה ודן', link: 'https://g/avira/1', expires: '18.12.2026' }),
    'היי דניאלה ודן 😊\nהגלריה מהחתונה שלכם מוכנה! 🎉\nלצפייה, הורדה ובחירת תמונות: https://g/avira/1\nהגלריה פתוחה עד 18.12.2026.\n❤ סמנו לב על התמונות לאלבום, וכשסיימתם לחצו "סיימנו לבחור".\n👥 לשיתוף עם האורחים — הכפתור "שתפו עם האורחים" בגלריה.\nבאהבה, אווירה סטודיו');
  check('no closing day: that line goes', gl.renderGalleryLink(null, { names: 'א', link: 'L', expires: '' }).includes('פתוחה עד'), false);
  check('the studio\'s own words', gl.renderGalleryLink('{{names}}: {{link}} · {{venue}}', { names: 'א', link: 'L', venue: 'שפיים' }), 'א: L · שפיים');
}

{
  section('the Google Drive helper (2026-11-02, 0101)');
  const dh = await loadModule('supabase/functions/_shared/driveHelper.ts', 'dh78');
  const ds = await loadModule('src/lib/driveScript.js', 'ds78');
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
  check('the report: space and results', dh.parseSync({ storage: { used: 1.2e12, limit: '2000000000000' }, results: [{ id, ok: true, prevParentId: 'octoberFolder123' }, { id, ok: false, error: 'x'.repeat(500) }] }),
    { storage: { used: 1.2e12, limit: 2e12 }, results: [{ id, ok: true, error: '', prevParentId: 'octoberFolder123' }, { id, ok: false, error: 'x'.repeat(300), prevParentId: '' }], version: 1 });
  check('no space when it isn\'t two good numbers (an unlimited Drive says -1)', [dh.parseSync({ storage: { used: 5, limit: -1 } }).storage, dh.parseSync({}).storage, dh.parseSync(null).storage], [null, null, null]);
  check('a result without a real task id, or a bad parent, is dropped / blanked', dh.parseSync({ results: [{ id: 'nope', ok: true }, { id, ok: true, prevParentId: '../../x' }] }).results, [{ id, ok: true, error: '', prevParentId: '' }]);
  const script = ds.driveAppsScript({ url: 'https://example.supabase.co/functions/v1/drive-helper', token: 'tok_ABCDEFGHIJKLMNOPQRSTUVWX' });
  check('the script carries its address and token once each', [script.split('drive-helper').length - 1, script.split('tok_ABCDEFGHIJKLMNOPQRSTUVWX').length - 1], [1, 1]);
  check('the script trashes, moves to the favourites, moves back, and reports the space', ['setTrashed(true)', "FAVORITES = 'גלריות מועדפים'", 'moveTo(favorites_())', 'getStorageUsed()', "newTrigger('runAvira')"].every((x) => script.includes(x)), true);
  check('the script never deletes for good', /setTrashed\(false\)|\.remove|Drive\.Files\.(remove|delete)|emptyTrash/.test(script), false);
}

{
  section('"לוח עבודות לאנשי צוות" (2026-11-02)');
  const ss = await loadModule('supabase/functions/_shared/staffSchedule.ts', 'ss79');
  const ev = [
    { date: '2026-11-24', venue: 'טרויה', team: [{ role: 'photographer1', staffMemberName: 'איילון' }] },
    { date: '2026-11-01', venue: 'עבר', team: [{ role: 'photographer1', staffMemberName: 'איילון' }] },
    { date: '2026-12-30', venue: 'עדיה', team: [{ role: 'photographer2', staffMemberName: ' איילון ' }, { role: 'editor', staffMemberName: 'איילון' }] },
    { date: '2027-01-21', venue: '', team: [{ role: 'videographer', staffMemberName: 'איילון' }] },
    { date: '2027-03-02', venue: 'דואה', team: [{ role: 'photographer1', staffMemberName: 'רודי' }] },
    { date: '2028-01-21', venue: 'רחוק', team: [{ role: 'videographer', staffMemberName: 'איילון' }] },
    { date: null, venue: 'בלי תאריך', team: [{ role: 'videographer', staffMemberName: 'איילון' }] },
  ];
  const both = ss.staffSchedule(ev, 'איילון', '2026-11-02', ['2026', '2027']);
  check('from today on, the years asked, the roles at the wedding only (no editor), by date', both.map((e) => `${e.date} ${e.role}`), ['2026-11-24 צלם ראשי', '2026-12-30 צלם שני', '2027-01-21 צלם וידאו']);
  check('one year only', ss.staffSchedule(ev, 'איילון', '2026-11-02', ['2027']).map((e) => e.date), ['2027-01-21']);
  check('the owner\'s layout: months, a year banner where a new year starts, "date venue - role"', ss.renderStaffSchedule(null, 'איילון', both),
    ['היי איילון 👋\nאלה כל התאריכים שלך אצלנו מהיום והלאה:\n\nנובמבר 2026 🗓️\n24/11/26 טרויה - צלם ראשי\n\nדצמבר 2026 🗓️\n30/12/26 עדיה - צלם שני\n\n🎉 2027 🎉\nינואר 2027 🗓️\n21/1/27 אולם לא צוין - צלם וידאו\n\nסה״כ 3 תאריכים\nאם משהו לא מסתדר, נשמח לדעת 🙏\nאווירה סטודיו']);
  check('the studio\'s own words', ss.renderStaffSchedule('{staff_name}: {count}\n{schedule}', 'רודי', ss.staffSchedule(ev, 'רודי', '2026-11-02', ['2027'])), ['רודי: 1\nמרץ 2027 🗓️\n2/3/27 דואה - צלם ראשי']);
  check('Israel\'s day', [ss.israelToday(new Date('2026-11-01T21:59:00Z')), ss.israelToday(new Date('2026-11-01T22:01:00Z'))], ['2026-11-01', '2026-11-02']);
  const many = Array.from({ length: 180 }, (_, i) => ({ date: `2027-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 27)).padStart(2, '0')}`, venue: 'אולם עם שם ארוך לבדיקה', team: [{ role: 'photographer1', staffMemberName: 'א' }] }));
  const parts = ss.renderStaffSchedule(null, 'א', ss.staffSchedule(many, 'א', '2026-11-02', ['2027']));
  const lines = parts.join('\n').split('\n').filter((l) => /^\d+\/\d+\/27 /.test(l));
  check('long: in parts, each under the limit, numbered, no date lost or repeated, months whole', [parts.length > 1, parts.every((p) => p.length <= 4000 + 30), parts.every((p, i) => p.startsWith(`(חלק ${i + 1} מתוך ${parts.length})`)), lines.length, new Set(parts.flatMap((p) => p.split('\n').filter((l) => / 2027 🗓️$/.test(l)))).size], [true, true, true, 180, 12]);
  check('the greeting opens the first part and the total closes the last', [parts[0].includes('היי א 👋'), parts[parts.length - 1].includes('סה״כ 180 תאריכים'), parts.slice(1).some((p) => p.includes('היי א'))], [true, true, false]);
  check('no dates: just the greeting and the total', ss.renderStaffSchedule(null, 'א', []).length, 1);
  check('one date: "תאריך אחד", not "1 תאריכים"; 11 stays 11', [ss.renderStaffSchedule(null, 'א', both.slice(0, 1))[0].includes('סה״כ תאריך אחד'), ss.renderStaffSchedule('{count} תאריכים', 'א', Array(11).fill(both[0]))[0].startsWith('11 תאריכים')], [true, true]);
}

{
  section('"חשבוניות מהצוות" (2026-11-02, 0106)');
  const si = await loadModule('supabase/functions/_shared/staffInvoices.ts', 'si80');
  // The links staff members really send (shapes from the owner's screenshots; ids made up).
  check('Morning, SmartBee, iCount: the PDF itself; Paperless, Invoice4U: a page', [
    si.invoiceLink('קיבלת חשבונית מס / קבלה 60145 מדודו פרץ - צילום ועריכת וידאו https://mrng.to/ZFieVbYffs\r\nכדאי לדעת'),
    si.invoiceLink("קישור ל חשבונית מס קבלה מס' 500284 על סך 2,124.00₪ https://smartbee.co.il/public/files/abc/1.def/500284_Original.pdf"),
    si.invoiceLink('קיבלת חשבונית מס קבלה ממלינקוב אילון: https://www.paperless.tax/invoice?sID=5aoP5DL-wkPo'),
    si.invoiceLink('חשבונית מס קבלה מספר 70156 התקבלה מ "משה". לפתיחה לחץ כאן: https://newview.invoice4u.co.il/Views/NewViewMobile.aspx?docid=9853&docNumber=70156&original=true'),
  ].map((l) => l && [l.provider, l.direct]), [['morning', true], ['smartbee', true], ['paperless', true], ['invoice4u', false]]);
  check("Paperless: the page's API is asked for the document", [
    si.paperlessInfoUrl('https://www.paperless.tax/invoice?sID=5aoP5DL-wkPqD-ZNcA_X8ISckAmmAMSI'),
    si.paperlessInfoUrl(' https://paperless.tax/invoice?sID=5aoP5DL-wkPqD-ZNcA\r'),
  ], ['https://api.paperless.tax/invoices/getinfo/5aoP5DL-wkPqD-ZNcA_X8ISckAmmAMSI', 'https://api.paperless.tax/invoices/getinfo/5aoP5DL-wkPqD-ZNcA']);
  check('Paperless: only its own pages, with a real sID', [
    si.paperlessInfoUrl('https://evil.example/invoice?sID=5aoP5DL-wkPqD-ZNcA'),
    si.paperlessInfoUrl('https://paperless.tax.evil.example/invoice?sID=5aoP5DL-wkPqD-ZNcA'),
    si.paperlessInfoUrl('http://www.paperless.tax/invoice?sID=5aoP5DL-wkPqD-ZNcA'),
    si.paperlessInfoUrl('https://www.paperless.tax/invoice?sID=../../x'),
    si.paperlessInfoUrl('https://www.paperless.tax/invoice'),
    si.paperlessInfoUrl(null),
  ], [null, null, null, null, null, null]);
  check("Paperless: the PDF's address from its answer", [
    si.paperlessPdfUrl({ basedOnInfo: { sDocNumber: '30038', sDocumentURL: 'https://ezradb.s3.eu-west-1.amazonaws.com/documents/x.pdf?X-Amz-Signature=1' } }),
    si.paperlessPdfUrl({ basedOnInfo: { sDocumentURL: 'http://insecure.example/x.pdf' } }),
    si.paperlessPdfUrl({ salesPageInfo: {} }),
    si.paperlessPdfUrl(null),
  ], ['https://ezradb.s3.eu-west-1.amazonaws.com/documents/x.pdf?X-Amz-Signature=1', null, null, null]);
  check('the Morning link without the line break after it', si.invoiceLink('קבלה https://mrng.to/8eHCIMZa3t\nחשוב לדעת').url, 'https://mrng.to/8eHCIMZa3t');
  check('photo deliveries and plain links are not invoices', [si.invoiceLink('מצלמה 1 https://mab.to/t/65QPz65Ccsm/eu2'), si.invoiceLink('https://example.com/x'), si.invoiceLink('הנה הקבלה https://drive.google.com/x')], [null, null, null]);
  check('an unknown provider next to "קבלה": kept as a page to save by hand', si.invoiceLink('הנה הקבלה שלך https://docs.example-invoices.co.il/d/42'), { url: 'https://docs.example-invoices.co.il/d/42', provider: 'other', direct: false });
  {
    // 2026-12-08, the owner's screenshot: the link sent while WhatsApp brought nothing in, then a reply "זה" quoting it.
    const link = "קישור ל חשבונית מס קבלה  מס'  500301  על סך  ₪4,248.00  https://smartbee.co.il/public/files/abc/1.def/500301_Original.pdf";
    const o = { isSender: (c) => c === '972542458050@c.us', known: (id) => id === 'IN-DB' };
    const reply = (extra) => ({ direction: 'inbound', body_text: 'זה', quoted_text: link, quoted_from: '972542458050@c.us', quoted_id_message: 'LOST', ...extra });
    check('a reply quoting his own invoice link that never came in: the quoted text is read', [si.invoiceLinkText(reply({}), o), si.invoiceTextFacts(si.invoiceLinkText(reply({}), o))], [link, { docType: 'חשבונית מס קבלה', docNumber: '500301', amount: 4248 }]);
    check('a quote is not read when: the quoted message is in the system, it is someone else\'s, it has no invoice link, the reply is ours', [
      si.invoiceLinkText(reply({ quoted_id_message: 'IN-DB' }), o),
      si.invoiceLinkText(reply({ quoted_from: '972547070233@c.us' }), o),
      si.invoiceLinkText(reply({ quoted_text: 'https://mab.to/t/OqVc84und2L/eu2' }), o),
      si.invoiceLinkText(reply({ direction: 'outbound_human' }), o),
      si.invoiceLinkText(reply({ quoted_id_message: null }), o),
    ], [null, null, null, null, null]);
    check('the message\'s own link first; a plain message as before', [
      si.invoiceLinkText(reply({ body_text: 'קבלה https://mrng.to/8eHCIMZa3t' }), o),
      si.invoiceLinkText({ direction: 'inbound', body_text: link }, o),
      si.invoiceLinkText({ direction: 'inbound', body_text: 'https://mab.to/t/x' }, o),
    ], ['קבלה https://mrng.to/8eHCIMZa3t', link, null]);
  }
  check('what the message itself says', [
    si.invoiceTextFacts("קישור ל חשבונית מס קבלה מס' 500284 על סך 2,124.00₪ https://x"),
    si.invoiceTextFacts('קיבלת חשבונית מס / קבלה 60145 מדודו פרץ https://mrng.to/a מספר הקצאה 202611011200588 3330508875 1'),
    si.invoiceTextFacts('קיבלת קבלה מספר 80020 מאייל ברוך'),
  ], [
    { docType: 'חשבונית מס קבלה', docNumber: '500284', amount: 2124 },
    { docType: 'חשבונית מס קבלה', docNumber: '60145', allocation: '20261101120058833305088751' },
    { docType: 'קבלה', docNumber: '80020' },
  ]);
  const payers = { company: { name: 'אווירה מדיה צילום בע"מ', id: '517309670', accounts: ['615-027088'] }, sole_prop: { name: 'דניאל דיין', id: '313569964', accounts: ['540-482994'] } };
  check('the paying business from the screenshot: the account, else the name', [
    si.payerOf({ account: 'מספר סניף וחשבון: 615-027088', name: 'אווירה מדיה צילום בע"מ' }, payers),
    si.payerOf({ account: '540-482994', name: 'דיין דניאל-אווירה צלמים' }, payers),
    si.payerOf({ name: 'אווירה מדיה צילום בעמ' }, payers),
    si.payerOf({ account: '12-345678' }, payers),
  ], ['company', 'sole_prop', 'company', null]);
  const open = [
    { id: 'a', amount: 1800, remaining: 1800, paid_on: '2026-10-27' },
    { id: 'b', amount: 324, remaining: 324, paid_on: '2026-10-28' },
    { id: 'c', amount: 4248, remaining: 4248, paid_on: '2026-10-28' },
    { id: 'd', amount: 2400, remaining: 2400, paid_on: '2026-10-19' },
  ];
  check('one transfer; a transfer and its VAT top-up together (1,800 + 324 = 2,124); one of two invoices; no match', [
    si.matchTransfers(4248, '2026-10-29', open),
    si.matchTransfers(2124, '2026-10-30', open),
    si.matchTransfers(1200, '2026-10-20', [open[3]]),
    si.matchTransfers(999, '2026-10-20', open),
  ], [['c'], ['a', 'b'], ['d'], []]);
  check('no amount: the only open transfer; else the latest one paid by the invoice\'s date (Ayalon\'s two Paperless links); none before it or no date: the owner', (() => {
    const ay = [{ id: 'oct15', amount: 7080, remaining: 7080, paid_on: '2026-10-15' }, { id: 'oct28', amount: 7080, remaining: 7080, paid_on: '2026-10-28' }];
    return [si.matchTransfers(null, null, [open[0]]), si.matchTransfers(null, '2026-10-20', ay), si.matchTransfers(null, '2026-11-01', ay), si.matchTransfers(null, '2026-10-01', ay), si.matchTransfers(null, null, ay)];
  })(), [['a'], ['oct15'], ['oct28'], [], []]);
  check('the checks', [
    si.invoiceWarnings({ docType: 'חשבונית מס קבלה', amount: 4248, vat: 648, issuedTo: 'אווירה מדיה צילום בע"מ', issuedToId: '517309670' }, [{ amount: 4248, entity: 'company' }], payers, 'authorized'),
    si.invoiceWarnings({ docType: 'חשבונית מס', amount: 1200, vat: 183, issuedTo: 'דניאל דיין', issuedToId: '313569964' }, [{ amount: 1200, entity: 'company' }], payers, 'authorized').length,
    si.invoiceWarnings({ docType: 'חשבונית מס קבלה', amount: 7080, vat: 1080 }, [{ amount: 7080 }], payers, 'authorized').length,
    si.invoiceWarnings({ docType: 'חשבונית מס קבלה', amount: 7080, vat: 1080, allocation: '123456789' }, [{ amount: 7080 }], payers, 'authorized'),
    si.invoiceWarnings({ docType: 'קבלה', amount: 2000 }, [{ amount: 2000 }], payers, 'authorized').length,
    si.invoiceWarnings({ docType: 'קבלה', amount: 2000 }, [{ amount: 2000 }], payers, 'exempt'),
    si.invoiceWarnings({ docType: 'חשבונית מס', amount: 3000, vat: 457 }, [{ amount: 2124 }], payers, 'authorized').length,
  ], [[], 1, 1, [], 1, [], 1]);
  check('VAT inside 2,400 ₪', si.vatInside(2400), 366.1);
  const events = [
    { id: 'e1', date: '2026-10-24', venue: 'טרויה', team: [{ staffMemberName: 'איילון', role: 'photographer2', cost: 1200, isPaid: true, paidAt: '2026-10-27T15:00:00Z' }, { staffMemberName: 'דרור', role: 'editor', cost: 600, isPaid: true, paidAt: '2026-10-27T15:01:00Z' }] },
    { id: 'e2', date: '2026-10-26', venue: 'עדיה', team: [{ staffMemberName: 'איילון', role: 'photographer2', cost: 1200, isPaid: true, paidAt: '2026-10-27T22:30:00Z' }, { staffMemberName: 'רודי', role: 'videographer', cost: 1500, isPaid: false }] },
    { id: 'e3', date: '2026-09-10', venue: 'ישן', team: [{ staffMemberName: 'איילון', role: 'photographer1', cost: 1500, isPaid: true, paidAt: '2026-09-12T10:00:00Z' }] },
  ];
  const marks = si.paidMarks(events, '2026-10-01', new Set(['e1|editor']));
  check('"שולם" marks from 1/10, not the unpaid, not one already in a transfer; one staff member and day = one transfer (by Israel day)', si.groupMarks(marks).map((g) => [g.staff, g.paidOn, g.amount, g.marks.length]), [['איילון', '2026-10-27', 1200, 1], ['איילון', '2026-10-28', 1200, 1]]);
  // The owner's real cases (2026-11-02): marks are the cost before VAT, the transfer cost + 18%, marked days apart.
  const shots = [
    { id: 'ay15', staff: 'איילון', amount: 7080, paidOn: '2026-10-15' },
    { id: 'ro15', staff: 'רותם נחמני', amount: 2124, paidOn: '2026-10-15' },
    { id: 'dr19', staff: 'דרור', amount: 15576, paidOn: '2026-10-19' },
    { id: 'am28', staff: 'אמיר', amount: 1600, paidOn: '2026-10-28' },
    { id: 'al11', staff: 'אלכס', amount: 2360, paidOn: '2026-10-11' },
  ];
  check('"שולם" marks and the screenshot of the same payment: cost or cost + VAT within 3 weeks, else within 3 days', [
    si.screenshotOf({ staff: 'איילון', amount: 6000, paidOn: '2026-10-15' }, shots),
    si.screenshotOf({ staff: 'רותם נחמני', amount: 1800, paidOn: '2026-10-26' }, shots),
    si.screenshotOf({ staff: 'דרור', amount: 13200, paidOn: '2026-10-26' }, shots),
    si.screenshotOf({ staff: 'אמיר', amount: 1800, paidOn: '2026-10-28' }, shots),
    si.screenshotOf({ staff: 'אלכס', amount: 2000, paidOn: '2026-11-15' }, shots),
    si.screenshotOf({ staff: 'רודי', amount: 19800, paidOn: '2026-10-09' }, shots),
  ], ['ay15', 'ro15', 'dr19', 'am28', null, null]);
  check('an invoice of cost + VAT closes a "שולם" transfer (cost before VAT)', si.matchTransfers(2124, '2026-10-29', [{ id: 'm', amount: 1800, remaining: 1800, paid_on: '2026-10-28', beforeVat: true }]), ['m']);
  check('no "larger than the transfer" warning for cost + VAT on a "שולם" transfer', si.invoiceWarnings({ docType: 'חשבונית מס קבלה', amount: 2124, vat: 324 }, [{ amount: 1800, beforeVat: true }], {}, 'authorized'), []);
  check('business names spelled differently', [si.sameName('דיין דניאל-אווירה צלמים', 'דניאל דיין'), si.sameName("אוירה מדיה צילום בע'מ", 'אווירה מדיה צילום בע"מ'), si.sameName('אווירה בגים', 'אווירה מדיה צילום בע"מ'), si.payerOf({ name: 'דיין דניאל-אווירה צלמים' }, payers)], [true, true, false, 'sole_prop']);
  check('Amir\'s receipt to "אוירה … בע\'מ" is the company: no warning', si.invoiceWarnings({ docType: 'קבלה', amount: 1600, issuedTo: "אוירה מדיה צילום בע'מ" }, [{ amount: 1600, entity: 'company' }], payers, 'exempt'), []);
  const t0 = { status: 'waiting', reminders_on: true, reminders_sent: 0, last_reminder_at: null, paid_on: '2026-10-27' };
  check('reminders after 3 and 7 days, once each, never on an old or a closed transfer', [
    si.reminderDue(t0, new Date('2026-10-29T12:00:00+02:00')),
    si.reminderDue(t0, new Date('2026-10-30T12:00:00+02:00')),
    si.reminderDue({ ...t0, reminders_sent: 1, last_reminder_at: '2026-10-30T10:00:00Z' }, new Date('2026-11-01T12:00:00+02:00')),
    si.reminderDue({ ...t0, reminders_sent: 1, last_reminder_at: '2026-10-30T10:00:00Z' }, new Date('2026-11-03T12:00:00+02:00')),
    si.reminderDue({ ...t0, reminders_sent: 2 }, new Date('2026-12-01T12:00:00+02:00')),
    si.reminderDue({ ...t0, reminders_on: false }, new Date('2026-11-03T12:00:00+02:00')),
    si.reminderDue({ ...t0, status: 'received' }, new Date('2026-11-03T12:00:00+02:00')),
  ], [false, true, false, true, false, false, false]);
  check('reminders on working hours only', [si.reminderHours(new Date('2026-11-02T11:00:00+02:00')), si.reminderHours(new Date('2026-11-02T20:00:00+02:00')), si.reminderHours(new Date('2026-11-06T11:00:00+02:00')), si.reminderHours(new Date('2026-11-07T12:00:00+02:00'))], [true, false, false, false]);
  check('the reminder', si.reminderText(null, { name: 'איילון', amount: 2400, paidOn: '2026-10-27' }), 'היי איילון, תזכורת קטנה 🙏\nעדיין לא קיבלתי חשבונית / קבלה על ההעברה מ-27/10 על סך 2,400 ₪.\nאפשר לשלוח לי כאן בוואטסאפ? תודה!');
  check('a chat and a team member', [si.last9('972523699501@c.us'), si.last9('052-369-9501')], ['523699501', '523699501']);
  check('Morning\'s short "חש׳ מס/קבלה"', si.invoiceTextFacts('קיבלת חש׳ מס/קבלה מספר 420 מיריב ברוך https://mrng.to/qXXufNysL4'), { docType: 'חשבונית מס קבלה', docNumber: '420' });
}

{
  section('"שילמתי" and the invoice asked for before paying (2026-11-02, 0108)');
  const si = await loadModule('supabase/functions/_shared/staffInvoices.ts', 'si81');
  const pm = await loadModule('src/lib/staffPaymentMessages.js', 'pm81');
  const sl = await loadModule('src/lib/staffInvoices.js', 'sl81');
  const rows = [
    { id: 'conf', staff_member_name: 'דודו', amount: '23600.00', paid_on: '2026-11-02', source: 'confirmed', message_id: null },
    { id: 'old', staff_member_name: 'דודו', amount: '23600.00', paid_on: '2026-10-01', source: 'confirmed', message_id: null },
    { id: 'shot', staff_member_name: 'דודו', amount: '2360', paid_on: '2026-11-02', source: 'screenshot', message_id: 'm1' },
  ];
  check('the screenshot sent by hand after "שילמתי" is that payment; another amount, another person, or 3+ days apart is not', [
    si.confirmedTwin({ staff: 'דודו', amount: 23600, paidOn: '2026-11-03' }, rows),
    si.confirmedTwin({ staff: 'דודו', amount: 2360, paidOn: '2026-11-02' }, rows),
    si.confirmedTwin({ staff: 'רודי', amount: 23600, paidOn: '2026-11-02' }, rows),
    si.confirmedTwin({ staff: 'דודו', amount: 23600, paidOn: '2026-11-09' }, rows),
    si.confirmedTwin({ staff: 'דודו', amount: 23600, paidOn: '2026-11-02' }, rows.map((r) => ({ ...r, message_id: 'joined' }))),
  ], ['conf', null, null, null, null]);
  const evs = [
    { id: 'e1', team: [{ role: 'photographer1', isPaid: true, paidAt: '2026-11-02T08:00:00Z' }, { role: 'editor', isPaid: false }] },
    { id: 'e2', team: [{ role: 'photographer1', isPaid: true, paidAt: '2026-11-03T22:30:00Z' }] },
  ];
  check('an invoice asked for before paying is paid once all its works are marked "שולם" — on the last mark\'s Israel day', si.paidRequests([
    { id: 'all', events: [{ eventId: 'e1', role: 'photographer1' }, { eventId: 'e2', role: 'photographer1' }] },
    { id: 'part', events: [{ eventId: 'e1', role: 'photographer1' }, { eventId: 'e1', role: 'editor' }] },
    { id: 'gone', events: [{ eventId: 'e9', role: 'photographer1' }] },
    { id: 'none', events: [] },
  ], evs), [{ id: 'all', paidOn: '2026-11-04' }]);

  const ten = Array.from({ length: 10 }, (_, i) => ({ eventId: `e${i}`, role: 'photographer2', cost: 2000, date: `2026-10-${String(3 + i).padStart(2, '0')}`, venue: i ? 'טרויה' : 'האחוזה מודיעין' }));
  check('10 events × 2,000: 20,000 + 18% = 23,600; an exempt dealer: 20,000, no VAT', [pm.paymentTotals(ten, 'authorized'), pm.paymentTotals(ten, null), pm.paymentTotals(ten, 'exempt'), pm.totalLine(pm.paymentTotals(ten, 'authorized')), pm.totalLine(pm.paymentTotals(ten, 'exempt'))],
    [{ net: 20000, vat: 3600, gross: 23600 }, { net: 20000, vat: 3600, gross: 23600 }, { net: 20000, vat: 0, gross: 20000 }, '20,000 ₪ + מע״מ = 23,600 ₪', '20,000 ₪']);
  const company = { name: 'אווירה מדיה צילום בע"מ', id: '517309670', email: 'avira.media1@gmail.com' };
  const msg = pm.confirmMessage({ name: 'דודו פרץ', events: [...ten].reverse(), type: 'authorized', payer: company });
  check('the message after paying: the owner\'s own wording, events by date, with the company\'s details and the allocation line (above 5,000)', msg,
    'היי דודו 😊\nהעברתי לך עכשיו את התשלום על האירועים האלה:\n' + ten.map((e, i) => `• ${3 + i}/10/26 - ${e.venue} - ₪2,000`).join('\n') +
    '\nסה״כ: 20,000 ₪ + מע״מ = 23,600 ₪\nצילום ההעברה מצורף 👆\n\nחשבונית מס:\nאווירה מדיה צילום בע"מ\n517309670\navira.media1@gmail.com\n(אני אשמח שתשלח לי לפה לוואטסאפ שזה לא יתפספס לי במייל)\nתודה רבה 🙏🏻♥️\n*סכום מעל 5 אלף חייב במספר הקצאה*');
  const small = [{ cost: 1800, date: '2026-10-24', venue: 'עדיה' }];
  check('under 5,000: no allocation line; no email saved: no email line; an exempt dealer: a receipt, no VAT, no allocation', [
    pm.invoiceRequest(pm.DEFAULT_INVOICE_AFTER, { type: 'authorized', payer: company, net: 1800 }).includes('הקצאה'),
    pm.invoiceRequest(pm.DEFAULT_INVOICE_AFTER, { type: 'authorized', payer: { name: 'דניאל דיין', id: '313569964' }, net: 1800 }),
    pm.confirmMessage({ name: 'אמיר', events: ten, type: 'exempt', payer: company }).split('\n').filter((l) => /קבלה:|הקצאה|מע״מ/.test(l)),
  ], [false, 'חשבונית מס:\nדניאל דיין\n313569964\n(אני אשמח שתשלח לי לפה לוואטסאפ שזה לא יתפספס לי במייל)\nתודה רבה 🙏🏻♥️', ['קבלה:']]);
  check('nothing asked of a team member who issues no documents; a thank-you when the invoice asked for before paying came', [
    pm.confirmMessage({ name: 'רודי', events: small, type: 'none', payer: company }),
    pm.confirmMessage({ name: 'רודי', events: small, type: 'authorized', payer: company, invoiceArrived: true }).split('\n').slice(-1)[0],
  ], ['היי רודי 😊\nהעברתי לך עכשיו את התשלום על האירועים האלה:\n• 24/10/26 - עדיה - ₪1,800\nסה״כ: 1,800 ₪\nצילום ההעברה מצורף 👆', 'תודה על החשבונית 🙏🏻♥️']);
  check('"שלח פירוט" asking before paying: the owner\'s wording', pm.invoiceRequest(pm.DEFAULT_INVOICE_BEFORE, { type: 'authorized', payer: company, net: 20000 }),
    'נא להוציא חשבונית מס כדי שנעביר לך את התשלום\nעם הפרטים הבאים:\nאווירה מדיה צילום בע"מ\n517309670\navira.media1@gmail.com\n(אני אשמח שתשלח לי לפה לוואטסאפ שזה לא יתפספס לי במייל)\nתודה רבה 🙏🏻♥️\n*סכום מעל 5 אלף חייב במספר הקצאה*');
  check('a studio\'s own template keeps its words; an unknown {{x}} stays as typed', pm.fill('{{doc}} ל{{business_name}} {{x}}\n{{business_email}}\nסוף', { doc: 'קבלה', business_name: 'א', business_email: '' }), 'קבלה לא {{x}}\nסוף');
  check('the works a transfer keeps, and the open request a payment settles', [
    pm.transferEvents([{ eventId: 'e1', role: 'photographer1', cost: 2000, date: '2026-10-03T00:00:00', venue: 'טרויה', coupleNames: 'x' }]),
    pm.requestFor([{ id: 'r1', staff_member_name: 'דודו', events: [{ eventId: 'e1', role: 'photographer1' }] }], 'דודו', [{ eventId: 'e1', role: 'photographer1' }])?.id,
    pm.requestFor([{ id: 'r1', staff_member_name: 'דודו', events: [{ eventId: 'e1', role: 'photographer1' }] }], 'דודו', [{ eventId: 'e2', role: 'photographer1' }]),
  ], [[{ eventId: 'e1', role: 'photographer1', date: '2026-10-03', venue: 'טרויה', amount: 2000 }], 'r1', null]);
  const now = new Date('2026-11-02T12:00:00+02:00');
  const w = (paid_on, more = {}) => ({ status: 'waiting', paid_on, reminders_on: true, reminders_sent: 0, ...more });
  check('"מחכה לך": the reminders are done (day 8 after two), never had them (day 3), or no reminder could go (day 10)', [
    sl.stuck(w('2026-10-30'), now), sl.stuck(w('2026-10-25', { reminders_sent: 2 }), now), sl.stuck(w('2026-10-25', { reminders_sent: 1 }), now),
    sl.stuck(w('2026-10-30', { reminders_on: false }), now), sl.stuck(w('2026-10-23'), now), sl.stuck({ ...w('2026-10-01'), status: 'received' }, now),
  ], [false, true, false, true, true, false]);
  check('where a transfer stands, in plain words', [
    sl.transferState(w('2026-11-01'), { now }), sl.transferState(w('2026-10-27', { reminders_sent: 1 }), { now }), sl.transferState(w('2026-10-26', { reminders_on: false }), { now }),
    sl.transferState({ status: 'requested' }, { now }), sl.transferState({ status: 'requested' }, { arrived: true, now }),
  ], ['יום אחד בלי מסמך · תזכורת תצא לבד בעוד 2 ימים', '6 ימים בלי מסמך · נשלחה תזכורת', '7 ימים בלי מסמך · תזכורת רק בלחיצה', 'ביקשת חשבונית לפני התשלום · עוד לא שילמת', 'ביקשת חשבונית לפני התשלום — היא הגיעה, אפשר להעביר']);
}

{
  // Production gives a new table no privileges at all (0103): 0101 and 0102 passed staging and failed live. Every table
  // a migration from 0101 on creates must grant itself to the service role (the Worker / Edge Functions) explicitly.
  section('every new table grants itself (2026-11-02, 0103)');
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = resolve(repoRoot, 'supabase/migrations');
  const sql = readdirSync(dir).filter((f) => /^\d{4}_.*\.sql$/.test(f) && Number(f.slice(0, 4)) >= 101).sort().map((f) => readFileSync(join(dir, f), 'utf8')).join('\n').toLowerCase();
  const created = [...sql.matchAll(/create table (?:if not exists )?(?:public\.)?([a-z_][a-z0-9_]*)/g)].map((m) => m[1]);
  const granted = (t) => new RegExp(`grant [a-z, ]+ on (?:table )?(?:[a-z_.]+, *)*(?:public\\.)?${t}\\b[^;]*service_role`).test(sql);
  check('tables created since 0101 are granted to service_role', created.filter((t) => !granted(t)), []);
}

{
  section('album editor: frames sized by hand — the white line dragged (2026-11-03)');
  const ac = await loadModule('src/lib/albumCells.js', 'ac82');
  const ad = await loadModule('src/lib/albumDesign.js', 'ad82');
  const sz = await loadModule('supabase/functions/_shared/albumDesignSanitize.ts', 'sz82');
  const p3a = [[0, 0, 50, 100], [50, 0, 25, 100], [75, 0, 25, 100]];
  const p3d = [[0, 0, 75, 100], [75, 0, 25, 50], [75, 50, 25, 50]];
  const p5b = [[0, 0, 56.5, 100], [56.5, 0, 29.5, 50], [56.5, 50, 13.5, 50], [70, 50, 30, 50], [86, 0, 14, 50]];
  const sum = (ds) => ds.map((d) => `${d.dir}${d.at}:${d.a.join('.')}|${d.b.join('.')}`).sort();
  check('the lines that can be dragged: one per touching edge, a long line moves every frame along it', [sum(ac.dividers(p3a)), sum(ac.dividers(p3d)), sum(ac.dividers(p5b))], [
    ['v50:0|1', 'v75:1|2'],
    ['h50:1|2', 'v75:0|1.2'],
    ['h50:1.4|2.3', 'v56.5:0|1.2', 'v70:2|3', 'v86:1|4'],
  ]);
  const v75 = ac.dividers(p3a).find((d) => d.at === 75);
  check('dragging the line between the two right photos: one grows, its neighbour shrinks, nothing else moves', ac.moveDivider(p3a, v75, 65), [[0, 0, 50, 100], [50, 0, 15, 100], [65, 0, 35, 100]]);
  check('no frame under 6 cm: the line stops (7.5% of the width, 20% of the height)', [
    ac.moveDivider(p3a, v75, 52)[1][2], ac.moveDivider(p3a, v75, 99)[2][2],
    ac.moveDivider(p3d, ac.dividers(p3d).find((d) => d.dir === 'h'), 95)[2][3],
  ], [7.5, 7.5, 20]);
  check('it clicks onto the fold, the template\'s own place, or another line; else stays where dropped', [
    ac.snapDivider(50.6, v75, { original: 75 }).why, ac.snapDivider(74.2, v75, { original: 75 }).at, ac.snapDivider(60, v75, { original: 75 }), ac.snapDivider(69.5, ac.dividers(p5b)[0], { others: [{ dir: 'v', at: 70 }] }).at,
  ], ['fold', 75, { at: 60, why: null }, 70]);
  const page = { id: 'pg', templateId: 'p3-a', flip: false, slots: [{}, {}, {}] };
  const sized = ad.setPageCells({ pages: [page] }, 'pg', ac.moveDivider(p3a, v75, 65)).pages[0];
  check('the page keeps its own sizes (made on its template); back to the template\'s exact sizes = none kept', [
    sized.cellsFor, ac.hasOwnCells(sized), ac.pageTemplate(sized).cells[2],
    ac.hasOwnCells(ad.setPageCells({ pages: [sized] }, 'pg', p3a).pages[0]), 'cells' in ad.setPageCells({ pages: [sized] }, 'pg', null).pages[0],
  ], ['p3-a', true, [65, 0, 35, 100], false, false]);
  check('another layout drops them: a new template, a recommended one, or sizes made on another template', [
    'cells' in ad.setTemplate({ pages: [sized] }, 'pg', 'p3-b').pages[0],
    'cells' in ad.setTemplateAssigned({ pages: [sized] }, 'pg', 'p3-a', true, [0, 1, 2]).pages[0],
    ac.hasOwnCells({ ...sized, templateId: 'p3-b' }), ac.hasOwnCells({ ...sized, cells: [[0, 0, 50, 100]] }),
    'cells' in ad.toggleFlip({ pages: [sized] }, 'pg').pages[0],
  ], [false, false, false, false, true]);
  const fromCouple = (p) => sz.sanitizeClientDoc({ pages: [p] }, [], {}).pages[0];
  check('the couple\'s sketch keeps its sizes through the server check, only on the template they were made on and inside the spread', [
    fromCouple(sized).cells, fromCouple({ ...sized, cellsFor: 'p4-a' }).cells, fromCouple({ ...sized, cells: [[0, 0, 150, 100]] }).cells, fromCouple({ ...sized, cells: 'x' }).cells,
  ], [[[0, 0, 50, 100], [50, 0, 15, 100], [65, 0, 35, 100]], undefined, undefined, undefined]);
  check('the size the drag shows, in cm', [ac.frameCm(p3a, 0, 'v'), ac.frameCm(p3d, 1, 'h')], [40, 15]);
}

{
  section('gallery photos uploaded to Google Drive from the gallery page (2026-11-03, 0109)');
  const du = await loadModule('src/lib/driveUploadPlan.js', 'du83');
  const f = (path, size = 10) => ({ path, size });
  const plan = du.planUpload([
    f('צלם ראשון/02 התארגנות/AVIRA-10.jpg'), f('צלם ראשון/02 התארגנות/AVIRA-9.jpg'), f('צלם ראשון/01 חופה/A.JPG'), f('צלם ראשון/01 חופה/A.jpg'),
    f('צלם שני/B.jpeg'), f('טיזר/a/b/c/deep.jpg'), f('cover.png'), f('צלם שני/.DS_Store'), f('צלם שני/clip.mp4'), f('.hidden/x.jpg'),
  ]);
  check('what is dropped keeps its folders: each top folder by its name, photos dropped by themselves lie in the event folder', [
    plan.files.map((x) => [...x.dir, x.name].join('/')), plan.groups.map((g) => `${g.name}:${g.count}:${g.folders}`), plan.skipped, plan.deep, plan.count, plan.bytes,
  ], [
    ['טיזר/a/b/c/deep.jpg', 'צלם ראשון/01 חופה/A.JPG', 'צלם ראשון/01 חופה/A (2).jpg', 'צלם ראשון/02 התארגנות/AVIRA-9.jpg', 'צלם ראשון/02 התארגנות/AVIRA-10.jpg', 'צלם שני/B.jpeg', 'cover.png'],
    ['טיזר:1:1', 'צלם ראשון:4:2', 'צלם שני:1:0', ':1:0'], 3, 1, 7, 70,
  ]);
  {
    // 2026-11-10: folders picked one after another (the Mac's window takes one) join one list; "X" takes a folder out.
    const first = [f('צלם ראשון/01 חופה/A.jpg'), f('צלם ראשון/01 חופה/B.jpg', 12)];
    const second = [f('צלם שני/C.jpg'), f('צלם שני/notes.txt')];
    const both = du.addPicked(first, second);
    const again = du.addPicked(both, [f('צלם ראשון/01 חופה/A.jpg'), f('צלם ראשון/01 חופה/B.jpg', 12)]);
    const other = du.addPicked(both, [f('צלם ראשון/01 חופה/A.jpg', 11)]);
    const loose = du.addPicked(both, [f('cover.png')]);
    check('folders chosen one after another join one upload; the same folder again is kept once; X takes one folder out', [
      du.planUpload(both).groups.map((g) => `${g.name}:${g.count}`), again.length === both.length,
      du.planUpload(other).files.map((x) => [...x.dir, x.name].join('/')),
      du.planUpload(du.withoutFolder(both, 'צלם ראשון')).groups.map((g) => g.name), du.withoutFolder(loose, '').length, du.withoutFolder(both, 'צלם שני').length,
      [du.topFolderOf('צלם ראשון/x/a.jpg'), du.topFolderOf(' טיזר /a.jpg'), du.topFolderOf('a.jpg'), du.topFolderOf('')],
      du.addPicked(null, [f('a.jpg'), null, { size: 1 }]).length, du.addPicked([], []).length,
    ], [
      ['צלם ראשון:2', 'צלם שני:1'], true,
      ['צלם ראשון/01 חופה/A.jpg', 'צלם ראשון/01 חופה/A (2).jpg', 'צלם ראשון/01 חופה/B.jpg', 'צלם שני/C.jpg'],
      ['צלם שני'], 4, 2,
      ['צלם ראשון', 'טיזר', '', ''],
      1, 0,
    ]);
  }
  check('the event folder by the owner\'s naming, filed by its date; a stopped upload goes on with what is missing (name and size)', [
    du.galleryFolderName('ויקה ואיליה', '2026-11-01'), du.galleryFolderName('עידן & ליני', '2027-01-09'), du.galleryFolderName('א', ''),
    du.drivePath('2026-11-01'), du.drivePath('2027-01-09'), du.drivePath(''),
    du.alreadyThere([{ name: 'A.jpg', size: '10' }], { name: 'A.jpg', size: 10 }), du.alreadyThere([{ name: 'A.jpg', size: '9' }], { name: 'A.jpg', size: 10 }),
  ], ['ויקה ואיליה 1/11/26', 'עידן & ליני 9/1/27', 'א', ['גלריות אווירה 2026', 'גלריות 11/2026'], ['גלריות אווירה 2027', 'גלריות 1/2027'], null, true, false]);
  const dh = await loadModule('supabase/functions/_shared/driveHelper.ts', 'dh84');
  check('the server files it the same way; the script says its version (an old one sends none)', [
    dh.galleryDrivePath('2026-11-01'), dh.galleryDrivePath('2027-13-01'), dh.parseSync({ v: 2, results: [] }).version, dh.parseSync({ results: [] }).version,
  ], [['גלריות אווירה 2026', 'גלריות 11/2026'], null, 2, 1]);
  const ds = await loadModule('src/lib/driveScript.js', 'ds84');
  const script = ds.driveAppsScript({ url: 'https://x.invalid/functions/v1/drive-helper', token: 'tok_' + 'a'.repeat(30) });
  check('the Drive helper script files a gallery into its year / month folder and reports version 2', [script.includes("t.kind === 'file'"), script.includes('path_(t.path)'), (script.match(/v: 2/g) || []).length], [true, true, 2]);
  check('time left and sizes, in plain words', [
    du.etaText(4.7e9, 18e6), du.etaText(30e6, 18e6), du.etaText(2e10, 4e6), du.etaText(1e9, 0), du.sizeText(11.2 * 1024 ** 3), du.sizeText(840 * 1024 ** 2), du.sizeText(1.1 * 1024 ** 4), du.photosText(1), du.photosText(1548),
  ], ['נשארו כ-5 דקות', 'נשארה פחות מדקה', 'נשארו כשעה ו-25 דקות', '', '11.2GB', '840MB', '1.1TB', 'תמונה אחת', '1,548 תמונות']);
  check('whose materials: the event\'s photographers as work status shows them, each with the field it marks', du.teamPhotographers([
    { role: 'photographer1', staffMemberName: 'ניר (דניאל)' }, { role: 'editor', staffMemberName: 'עורך' }, { role: 'photographer2', staffMemberName: 'שגיא' },
  ]).map((m) => `${m.label}·${m.name}·${m.field}`), ['צלם 1·ניר (דניאל)·photographer1_done', 'צלם 2·שגיא·photographer2_done']);
  const two = du.teamPhotographers([{ role: 'photographer1', staffMemberName: 'ג׳וני' }, { role: 'photographer2', staffMemberName: 'סלבה' }]);
  check('chosen at first (2026-11-07): the first photographer not marked yet — the second one\'s upload after the first\'s', [
    du.defaultUploadRoles(two, { photographer1_done: false, photographer2_done: false }),
    du.defaultUploadRoles(two, { photographer1_done: true, photographer2_done: false }),
    du.defaultUploadRoles(two, { photographer1_done: true, photographer2_done: true }),
    du.defaultUploadRoles(two, null),
    du.defaultUploadRoles(du.teamPhotographers([{ role: 'photographer2', staffMemberName: 'סלבה' }]), { photographer2_done: false }),
    du.defaultUploadRoles([], { photographer1_done: false }),
  ], [['photographer1'], ['photographer2'], ['photographer1'], ['photographer1'], ['photographer2'], []]);
}

{
  section('album editor export: a dropped request is tried again, Drive falls back to the image server (2026-11-05)');
  const nr = await loadModule('src/lib/netRetry.js', 'nr85');
  const net = new TypeError('Failed to fetch');
  check('which failures are worth another try', [
    nr.isTransient(net), nr.isTransient({ message: 'TypeError: Failed to fetch' }), nr.isTransient({ name: 'StorageUnknownError', message: 'Failed to fetch' }),
    nr.isTransient({ status: 503 }), nr.isTransient({ statusCode: '502' }), nr.isTransient({ status: 429 }), nr.isTransient({ status: 403, transient: true }),
    nr.isTransient({ status: 404 }), nr.isTransient({ status: 403 }), nr.isTransient({ code: '23505', message: 'duplicate key' }), nr.isTransient(null),
  ], [true, true, true, true, true, true, true, false, false, false, false]);
  let calls = 0;
  const retries = [];
  const ok = await nr.withRetry(async () => { calls++; if (calls < 3) throw net; return 'done'; }, { delays: [0, 0, 0, 0], onRetry: (n) => retries.push(n) });
  let gaveUp = null;
  let tries404 = 0;
  await nr.withRetry(async () => { tries404++; throw Object.assign(new Error('x'), { status: 404 }); }, { delays: [0, 0] }).catch((e) => { gaveUp = e.status; });
  let tries = 0;
  const last = await nr.withRetry(async () => { tries++; throw net; }, { delays: [0, 0, 0, 0] }).catch((e) => e);
  let stopped = 0;
  await nr.withRetry(async () => { stopped++; throw net; }, { delays: [0, 0, 0], isCancelled: () => stopped >= 2 }).catch(() => {});
  check('tried again until it works; a missing file is not; four more tries at most; "ביטול" stops the tries', [ok, calls, retries, gaveUp, tries404, tries, last === net, stopped], ['done', 3, [1, 2], 404, 1, 5, true, 2]);
  check('the reason in words', [
    nr.reasonText(net), nr.reasonText(net, { drive: true }), nr.reasonText({ status: 429 }), nr.reasonText({ status: 500 }), nr.reasonText({ message: 'התמונה הגיעה קטנה', hebrew: true, transient: true }),
  ], ['החיבור לאינטרנט נקטע', 'גוגל דרייב לא ענה, או שהחיבור לאינטרנט נקטע', 'גוגל ביקש להאט (יותר מדי הורדות ברצף)', 'שגיאה 500', 'התמונה הגיעה קטנה']);

  const gd = await loadModule('src/lib/googleDrive.js', 'gd85');
  const realFetch = globalThis.fetch;
  const seen = [];
  const blob = (n) => ({ size: n });
  try {
    // the API refuses like on 2026-11-05 (503 without CORS → TypeError) → the image server, and the API rests
    globalThis.fetch = async (url, opts = {}) => {
      seen.push(`${url.includes('googleapis') ? 'api' : 'img'}${opts.referrerPolicy === 'no-referrer' ? ':noref' : ''}`);
      if (url.includes('googleapis')) throw new TypeError('Failed to fetch');
      return { ok: true, status: 200, blob: async () => blob(7) };
    };
    const a = await gd.fetchDriveImage('ID1');
    const b = await gd.fetchDriveImage('ID2');
    check('the API refuses → the full-size image from the image server, without a referrer; the API is left alone for a while', [a.via, b.via, seen], ['image', 'image', ['api', 'img:noref', 'img:noref']]);
  } finally {
    globalThis.fetch = realFetch;
  }
  const gd2 = await loadModule('src/lib/googleDrive.js', 'gd85b');
  try {
    globalThis.fetch = async (url) => (url.includes('googleapis')
      ? { ok: false, status: 404, json: async () => ({ error: { errors: [{ reason: 'notFound' }] } }) }
      : { ok: true, status: 200, blob: async () => blob(7) });
    const e = await gd2.fetchDriveImage('GONE').catch((x) => x);
    globalThis.fetch = async (url) => (url.includes('googleapis')
      ? { ok: false, status: 403, json: async () => ({ error: { errors: [{ reason: 'userRateLimitExceeded' }] } }) }
      : { ok: true, status: 200, blob: async () => blob(7) });
    const rl = await gd2.fetchDriveImage('RL');
    check('a file that is gone is not looked for elsewhere; a rate limit (403) is', [e.status, e.transient, rl.via], [404, false, 'image']);
  } finally {
    globalThis.fetch = realFetch;
  }
}

{
  section('album editor chapters: dividers in the bank, pages by count / shape / importance, sketch by chapters (2026-11-05)');
  const ch = await loadModule('src/lib/albumChapters.js', 'ch86');
  const photo = (i, land = false) => ({ id: `p${i}`, w: land ? 6000 : 4000, h: land ? 4000 : 6000, time: `2026:08:27 1${String(i).padStart(3, '0')}` });
  const ten = Array.from({ length: 10 }, (_, i) => photo(i, i % 3 === 0));
  let m = {};
  m = ch.setDivider(m, ten, 3, 'prep');
  const afterPrep = ch.suggestChapter(ch.DEFAULT_CHAPTERS, ten, m, 7);
  m = ch.setDivider(m, ten, 7, 'outdoor');
  const runs = ch.chapterRuns(ten, m).map((r) => `${r.chapterId}:${r.start}-${r.end}`);
  check('a divider closes the photos since the previous one; the next chapter in his order is offered first', [runs, afterPrep, ch.suggestChapter(ch.DEFAULT_CHAPTERS, ten, m, 9), ch.dividerRange(ten, m, 9).ids.length],
    [['prep:0-3', 'outdoor:4-7', 'null:8-9'], 'outdoor', 'venue', 2]);
  const split = ch.setDivider(m, ten, 5, 'families');
  const up = ch.shiftBoundary(m, ten, 1, -1);
  const down = ch.shiftBoundary(m, ten, 1, 1);
  check('a divider inside a chapter splits it; ↑ ↓ move the line by one photo; × takes a chapter off', [
    ch.chapterRuns(ten, split).map((r) => `${r.chapterId}:${r.start}-${r.end}`),
    ch.chapterRuns(ten, up).map((r) => `${r.chapterId}:${r.start}-${r.end}`),
    ch.chapterRuns(ten, down).map((r) => `${r.chapterId}:${r.start}-${r.end}`),
    ch.chapterRuns(ten, ch.setRun(m, ['p0', 'p1', 'p2', 'p3'], null)).map((r) => `${r.chapterId}:${r.start}-${r.end}`),
    ch.suggestChapter(ch.DEFAULT_CHAPTERS, ten, m, 5),
  ], [
    ['prep:0-3', 'families:4-5', 'outdoor:6-7', 'null:8-9'],
    ['prep:0-4', 'outdoor:5-7', 'null:8-9'],
    ['prep:0-2', 'outdoor:3-7', 'null:8-9'],
    ['null:0-3', 'outdoor:4-7', 'null:8-9'],
    'outdoor',
  ]);

  // the owner's example: ~150 photos, 2 on the opening, six chapters
  let n = 0;
  const make = (count, landscape) => Array.from({ length: count }, (_, i) => photo(n++, i < landscape));
  const imp = { prep: 'low', outdoor: 'high', venue: 'low', families: 'high', chuppah: 'mid', dancing: 'low' };
  const spec = [['prep', 22, 6], ['outdoor', 34, 14], ['venue', 12, 7], ['families', 30, 24], ['chuppah', 24, 14], ['dancing', 26, 18]];
  const sections = spec.map(([id, c, l]) => ({ id, label: id, importance: imp[id], photos: make(c, l) }));
  const p150 = ch.planPages(sections, { openingPhotos: 2 });
  const per = (k) => sections[k].photos.length / p150.pages[k];
  check('150 photos → 30 pages with the opening; important chapters get fewer photos a page', [p150.total, p150.extra, p150.photos, per(1) < per(0), per(3) < per(5), per(4) < per(5), p150.pages.every((x) => x >= 1)], [30, 0, 150, true, true, true, true]);
  const more = sections.map((x) => ({ ...x, photos: [...x.photos, ...make(5, 2)] }));
  const p180 = ch.planPages(more, { openingPhotos: 2 });
  const sq = ch.planPages(more, { openingPhotos: 2, squeeze: true });
  check('180 photos → an extra page for every 5 over 150; "לדחוס" keeps 30', [p180.photos, p180.total, p180.extra, sq.total, sq.extra], [180, 36, 6, 30, 0]);
  const fixed = ch.planPages(sections, { openingPhotos: 2, overrides: { 1: 12 } });
  const crowded = ch.planPages([{ importance: 'low', photos: make(25, 0) }, { importance: 'high', photos: make(40, 20) }], { openingPhotos: 0, pagesIncluded: 4, baselinePhotos: 999 });
  check('pages fixed by hand stay, the others even out; never more than 10 photos a page', [fixed.pages[1], fixed.total, crowded.pages[0] >= 3, crowded.pages[1] >= 4], [12, 30, true, true]);

  const al = await loadModule('src/lib/albumAutoLayout.js', 'al86');
  const assets = sections.flatMap((x) => x.photos);
  const opening = [sections[1].photos[0].id, sections[1].photos[1].id];
  const secs = ch.chapterSections(assets, Object.fromEntries(sections.flatMap((x) => x.photos.map((a) => [a.id, x.id]))), ch.DEFAULT_CHAPTERS, { skip: opening });
  const plan = ch.planPages(secs, { openingPhotos: 2 });
  const built = al.autoLayoutByChapters(assets, { openingCount: 2, openingIds: opening, sections: secs, pages: plan.pages });
  const chapterOfId = Object.fromEntries(secs.flatMap((x) => x.photos.map((a) => [a.id, x.label])));
  const pagesBy = {};
  for (const pg of built.pages.slice(1)) pagesBy[pg.section] = (pagesBy[pg.section] || 0) + 1;
  const placed = built.pages.flatMap((pg) => pg.slots.map((x) => x.assetId)).filter(Boolean);
  check('the sketch: the opening, then each chapter on exactly its pages — no page mixes chapters, every photo is in', [
    built.pages.length, built.pages.slice(1).every((pg) => pg.slots.every((x) => chapterOfId[x.assetId] === pg.section)),
    secs.map((x) => pagesBy[x.label]), placed.length, new Set(placed).size, built.pages[0].slots.map((x) => x.assetId).sort(),
  ], [30, true, plan.pages, assets.length, assets.length, [...opening].sort()]);
  const tight = al.autoLayoutByChapters(assets, { openingCount: 2, openingIds: opening, sections: secs, pages: secs.map(() => 3) });
  check('a chapter squeezed onto few pages keeps all its photos (more than 10 a page)', tight.pages.flatMap((pg) => pg.slots.map((x) => x.assetId)).filter(Boolean).length, assets.length);
}

{
  section('a sketch from the couple\'s choice: chapters from the sets, the right clock, the opening by shape (2026-12-29, §12קפא)');
  const fc = await loadModule('src/lib/albumFromChoice.js', 'fc181');
  const ch = await loadModule('src/lib/albumChapters.js', 'ch181');
  const al = await loadModule('src/lib/albumAutoLayout.js', 'al181');
  const C = ch.DEFAULT_CHAPTERS;
  check('a set → the studio\'s chapter: his own name first, then what the name speaks of', [
    fc.chapterForSet('מסיבה', C), fc.chapterForSet('טקס חופה', C), fc.chapterForSet('הכנות', C), fc.chapterForSet('טיזר', C), fc.chapterForSet('סבתא', C),
    fc.chapterForSet('סבתא', [...C, { id: 'c_1', label: 'סבתא' }]), fc.chapterForSet('מסיבה', C.filter((c) => c.id !== 'dancing')),
  ], ['dancing', 'chuppah', 'prep', null, null, 'c_1', null]);

  const sets = [['s0', 'טיזר'], ['s1', 'התארגנות'], ['s2', 'צילומי חוץ'], ['s3', 'משפחות'], ['s4', 'טקס חופה'], ['s5', 'מסיבה'], ['s8', 'בחירת אלבום']].map(([id, name]) => ({ id, name }));
  const day = (hhmm) => Date.parse(`2026-12-16T${hhmm}:00Z`);
  let k = 0;
  const shoot = (cam, set, start, n, off = 0) => Array.from({ length: n }, (_, i) => ({ key: `k${++k}`, name: `${cam}-${k}.jpg`, set, t: start + i * 60000 + off * 3600000, ar: i % 4 ? 0.667 : 1.5, ref: `g:drive_file_${String(k).padStart(4, '0')}` }));
  const items = [
    ...shoot('AVIRA-E', 's3', day('18:50'), 70, 1), ...shoot('AVIRA-E', 's4', day('20:52'), 25, 1), ...shoot('AVIRA-E', 's5', day('21:35'), 120, 1),
    ...shoot('AVIRA-H', 's4', day('20:50'), 25), ...shoot('AVIRA-H', 's5', day('21:30'), 90),
    ...shoot('AVIRA', 's1', day('13:30'), 60), ...shoot('AVIRA', 's2', day('15:30'), 40),
  ];
  const outdoor = items.filter((i) => i.set === 's2');
  const teaser = [{ ...outdoor[5], key: 'tz1', name: 'AVIRA-T-1.jpg', set: 's0', ref: 'g:drive_teaser_01' }, { ...outdoor[6], key: 'tz2', name: 'AVIRA-T-2.jpg', set: 's0', ref: 'g:drive_teaser_02' }];
  const product = { key: 'pr1', name: '1.png', set: 's8', ar: 1.5, ref: 'g:drive_product_1' };
  const every = items.filter((_, i) => i % 3 === 0 || items[i] === outdoor[5]);
  const elsewhere = every[0];
  const data = { sets, items: [...items.map((i) => (i === elsewhere ? { ...i, ref: 'p:/dropbox/x.jpg' } : i)), ...teaser, product], favorites: [...every.map((i) => i.key), 'tz1', 'tz2', 'pr1', 'gone'] };
  const choice = fc.readChoice(data, C);
  const idOf = (i) => i.ref.slice(2);
  const wantIds = [...every.filter((i) => i !== elsewhere).map(idOf), ...(every.includes(outdoor[6]) ? [] : ['drive_teaser_02'])].sort();
  check('every heart once: not the teaser copy beside its own photo, not an album product; a teaser photo goes to its chapter', [
    choice.photos.map((p) => p.id).sort().join() === wantIds.join(), choice.notInDrive, choice.cameraOffsets, choice.photos.find((p) => p.id === 'drive_teaser_02')?.chapterId || 'its own photo', choice.photos.every((p) => p.chapterId),
  ], [true, 1, { 'AVIRA-E': -60 }, every.includes(outdoor[6]) ? 'its own photo' : 'outdoor', true]);

  const stamp = (t) => new Date(t).toISOString().slice(0, 19).replace('T', ' ').replace(/-/g, ':');
  const byId = Object.fromEntries([...items, ...teaser].map((i) => [idOf(i), i]));
  const assets = choice.photos.map((p) => ({ id: p.id, name: p.name, w: byId[p.id].ar > 1 ? 6000 : 4000, h: byId[p.id].ar > 1 ? 4000 : 6000, time: stamp(byId[p.id].t), camera: byId[p.id].name.replace(/-\d+\.jpg$/, '') }));
  const doc = fc.docFromChoice({ choice, assets, names: 'לידור ודורין', date: '2026-12-16', galleryId: 'g1' });
  const secs = ch.chapterSections(doc.assets, doc.chapterOf, C);
  const chuppah = secs.find((x) => x.id === 'chuppah').photos;
  check('the design: chapters in the day\'s order, two cameras of the chuppah together, names and date on the opening', [
    secs.map((x) => x.id), new Set(chuppah.slice(0, 8).map((a) => a.camera)).size, doc.pages.length, doc.pages[0].title.names, doc.pages[0].title.date, doc.fromGallery, doc.pages.some((p) => p.slots.some((x) => x.assetId)),
  ], [['prep', 'outdoor', 'families', 'chuppah', 'dancing'], 2, 30, 'לידור & דורין', '16.12.2026', 'g1', false]);
  check('what was done to the clock, in words', [fc.clockNote({ 'AVIRA-E': -60 }), fc.clockNote({ A: 120 }), fc.clockNote({})], ['השעון של AVIRA-E תוקן: שעה אחורה', 'השעון של A תוקן: שעתיים קדימה', '']);

  const P = (id) => ({ id, w: 4000, h: 6000 });
  const L = (id) => ({ id, w: 6000, h: 4000 });
  const rest = Array.from({ length: 20 }, (_, i) => P(`r${i}`));
  const open = (photos, more = {}) => {
    const pg = al.autoLayoutByChapters([...photos, ...rest], { openingCount: photos.length, openingIds: photos.map((p) => p.id), sections: [{ label: 'x', photos: rest }], pages: [4], ...more }).pages[0];
    return `${pg.templateId}:${pg.slots.map((x) => x.assetId).join()}`;
  };
  check('the opening follows its photos: landscape + portrait = 75%, two portraits = 50%, one landscape = 50%', [
    open([L('l'), P('p')]), open([P('p'), L('l')]), open([P('a'), P('b')]), open([L('l')]), open([P('a'), P('b')], { openingTemplate: 't-b' }),
  ], ['t-b:l,p', 't-e:p,l', 't-a:a,b', 't-c:l', 't-b:a,b']);
}

{
  section('payments: one event\'s "שילמתי", and the screenshot sent later for an event marked "שולם" (2026-11-06)');
  const pm = await loadModule('src/lib/staffPaymentMessages.js', 'pm87');
  check('the day a mark was made, in Israel (late UTC evening is the next day there); tracking starts 1/10/26', [
    pm.israelDayOf('2026-11-06T08:47:30.114Z'), pm.israelDayOf('2026-11-05T22:30:00Z'), pm.israelDayOf(''), pm.israelDayOf('x'), pm.STAFF_TRACK_SINCE,
  ], ['2026-11-06', '2026-11-06', '', '', '2026-10-01']);
}

{
  section('payments: a team member\'s cost for one event, and his fixed rate if asked (2026-11-06)');
  const sr = await loadModule('src/lib/staffRates.js', 'sr88');
  const yonatan = { defaultRate: 1100, ratesByRole: [{ role: 'videographer2', rate: 900 }] };
  check('the fixed rate is changed where it is read from: the per-role price when there is one, else the default', [
    sr.rateUpdateForRole(yonatan, 'videographer2', 950), sr.rateUpdateForRole(yonatan, 'photographer1', 1150), sr.rateUpdateForRole({ defaultRate: 1100 }, 'photographer1', 1150),
    sr.getStaffRateForRole({ ...yonatan, ...sr.rateUpdateForRole(yonatan, 'videographer2', 950) }, 'videographer2'),
  ], [{ ratesByRole: [{ role: 'videographer2', rate: 950 }] }, { defaultRate: 1150 }, { defaultRate: 1150 }, 950]);
  const pc = await loadModule('src/lib/profitCalculations.js', 'pc88');
  const ev = { totalAmountGross: 10620, vatAmount: 1620, team: [{ cost: 3600 }, { cost: 1100 }] };
  check('the event\'s profit follows the cost: 1,100 → 1,150 = 50 less', [pc.calculateNetProfit(ev), pc.calculateNetProfit({ ...ev, team: [{ cost: 3600 }, { cost: 1150 }] })], [4300, 4250]);
}

{
  section('video editing: the editor\'s page, the film message and his password (2026-11-06)');
  const ep = await loadModule('supabase/functions/_shared/editorPortal.ts', 'ep89');
  const ve = await loadModule('src/lib/videoEditing.js', 've89');
  check('the film message: the editor\'s own words, the same on the screen and on the server', [ep.DEFAULT_FILM_TEMPLATE === ve.DEFAULT_FILM_TEMPLATE, ep.FILM_TEMPLATE_KEY, ve.FILM_TEMPLATE_KEY], [true, 'template_film_link', 'template_film_link']);
  const msg = ep.renderFilmMessage('', { link: 'https://my-wedd.com/watch/abc', names: 'דן ובר' });
  check('by default: the link first, then his text, its blank lines kept', [msg.split('\n')[0], msg.split('\n')[1], msg.includes('VLC'), ve.renderFilmMessage(null, { link: 'https://my-wedd.com/watch/abc' }) === msg], ['https://my-wedd.com/watch/abc', '', true, true]);
  check('a line whose variable is empty is dropped', ep.renderFilmMessage('היי {{names}}\n{{venue}}\n{{link}}', { names: 'דן', venue: '', link: 'L' }), 'היי דן\nL');
  check('a film link: http(s), trimmed — anything else is not one', [
    ep.cleanFilmLink(' https://my-wedd.com/watch/x '), ep.cleanFilmLink('my-wedd.com/x'), ep.cleanFilmLink('javascript:alert(1)'), ep.cleanFilmLink('https://a b'), ep.cleanFilmLink('https://x/' + 'a'.repeat(600)), ve.cleanFilmLink('https://vimeo.com/1'),
  ], ['https://my-wedd.com/watch/x', null, null, null, null, 'https://vimeo.com/1']);
  const h = await ep.hashPassword('dror1234', 1000);
  check('his password: hashed with its own salt; the right one passes, a wrong one does not', [
    h.startsWith('pbkdf2$sha256$1000$'), await ep.verifyPassword('dror1234', h), await ep.verifyPassword('dror1235', h), await ep.verifyPassword('dror1234', 'x'), (await ep.hashPassword('dror1234', 1000)) !== h,
  ], [true, true, false, false, true]);
  check('a password of 6 characters at least', [ep.passwordProblem('12345'), ep.passwordProblem('123456'), ep.passwordProblem('x'.repeat(101))], ['סיסמה של 6 תווים לפחות', '', 'סיסמה ארוכה מדי']);
  const t1 = ep.newSessionToken();
  check('a sign-in token: 43 url-safe characters, a new one each time', [/^[A-Za-z0-9_-]{43}$/.test(t1), t1 !== ep.newSessionToken()], [true, true]);
  const row = {
    id: 'e1', date: '2026-11-04', couple_names: 'נויה ושגיב', venue: 'סרה', phone_number: '0552281525', total_amount_gross: 12500, raw_link: 'https://mab.to/x', raw_sent_to_editor: true, editor_done: false, film_link: null,
    team: [{ role: 'photographer1', staffMemberName: 'יונתן', cost: 1150 }, { role: 'videographer', staffMemberName: 'רודי', cost: 1500 }, { role: 'videographer2', staffMemberName: 'שמואל' }, { role: 'editor', staffMemberName: 'דרור ', cost: '1200', isPaid: 'true', paidAt: '2026-11-06T10:07:28Z' }],
  };
  const view = ep.portalEventView(row, 'דרור');
  const seen = JSON.stringify(view);
  check('what the editor sees: his weddings only — no couple phone, no prices but his own pay', [
    ep.isEditorOf(row.team, 'דרור'), ep.isEditorOf(row.team, 'רודי'), seen.includes('0552281525') || seen.includes('12500') || seen.includes('1150') || seen.includes('1500'),
    view.videographers, view.pay, view.rawSent, view.coupleNames,
  ], [true, false, false, [{ label: 'וידאו 1', name: 'רודי' }, { label: 'וידאו 2', name: 'שמואל' }], { cost: 1200, isPaid: true, paidAt: '2026-11-06T10:07:28Z' }, true, 'נויה ושגיב']);
  check('the film, step by step', [
    ve.filmStateOf({}), ve.filmStateOf(view), ve.filmStateOf({ ...view, filmLink: 'https://x' }), ve.filmStateOf({ ...view, filmLink: 'https://x', filmSentAt: '2026-11-06' }), ve.filmStateOf({ editorDone: true }), ve.filmStateOf({ rawSentToEditor: true }),
  ], ['no_raw', 'editing', 'ready', 'sent', 'sent', 'editing']);
  check('backup is asked only of films sent from the page; the menu counts the films waiting to be sent', [
    ve.needsBackup({ filmSentAt: 'x' }), ve.needsBackup({ filmSentAt: 'x', filmBackedUpAt: 'y' }), ve.needsBackup({ editorDone: true }), ve.isFilmWaiting({ filmLink: 'https://x' }), ve.isFilmWaiting({ filmLink: 'https://x', editorDone: 'true' }),
  ], [true, false, false, true, false]);
  check('the editor\'s pay as the payments page keeps it (team[editor]), and a day as d/M in Israel', [
    ve.editorPayOf({ team: row.team }), ve.editorPayOf({ team: [] }), ve.dayMonth('2026-11-05T22:30:00Z'), ve.dayMonth(''),
  ], [{ cost: 1200, isPaid: true, paidAt: '2026-11-06T10:07:28Z' }, { cost: 0, isPaid: false, paidAt: null }, '6/11', '']);
  const nc = await loadModule('src/lib/notificationCategories.js', 'nc89');
  check('"התראה בדף עצמו": the bell and the count beside "עריכת וידאו", in the staff tab', [nc.navRouteForNotification('staff_film_ready'), nc.notificationTab('staff_film_ready')], ['/VideoEditing', 'staff']);
}

{
  section('video editing: months, the editor\'s corrections and their message (2026-11-06)');
  const ep = await loadModule('supabase/functions/_shared/editorPortal.ts', 'ep90');
  const ve = await loadModule('src/lib/videoEditing.js', 've90');
  check('the correction message: the same on the screen and on the server; the link line drops when there is none', [
    ep.DEFAULT_FILM_FIX_TEMPLATE === ve.DEFAULT_FILM_FIX_TEMPLATE, ep.FILM_FIX_TEMPLATE_KEY, ve.FILM_FIX_TEMPLATE_KEY,
    ep.renderFilmMessage('', { names: 'דן ובר', link: 'https://x/1' }, ep.DEFAULT_FILM_FIX_TEMPLATE).split('\n').slice(0, 3),
    ep.renderFilmMessage(null, { names: 'דן ובר', link: '' }, ep.DEFAULT_FILM_FIX_TEMPLATE).includes('לצפייה'),
    ve.renderFilmMessage('', { link: 'L' }) === ep.renderFilmMessage('', { link: 'L' }),
  ], [true, 'template_film_fix_link', 'template_film_fix_link', ['היי דן ובר 😊', 'הסרט שלכם עודכן עם התיקונים שביקשתם 🎬', 'לצפייה: https://x/1'], false, true]);
  const f1 = ep.applyFix([], { at: '2026-11-09T10:00:00Z', link: 'https://x/1', newLink: false, note: '  החלפתי שיר  ' });
  const f1b = ep.applyFix(f1, { at: '2026-11-09T12:00:00Z', link: 'https://x/2', newLink: true, note: 'גם קיצרתי' });
  const sent = ep.markFixSent(f1b, '2026-11-10T08:00:00Z');
  const f2 = ep.applyFix(sent, { at: '2026-11-12T08:00:00Z', link: 'https://x/2', newLink: false });
  check('"עשיתי תיקונים": round 1; pressed again before it was sent = the same round; after it was sent = round 2', [
    f1, f1b.length, f1b[0].n, f1b[0].link, sent[0].sentAt, ep.pendingFix(sent), f2.map((f) => [f.n, Boolean(f.sentAt)]), ep.pendingFix(f2).n, ep.markFixSent([], 'x'), ep.pendingFix('junk'),
  ], [[{ n: 1, at: '2026-11-09T10:00:00Z', link: 'https://x/1', newLink: false, note: 'החלפתי שיר', sentAt: null }], 1, 1, 'https://x/2', '2026-11-10T08:00:00Z', null, [[1, true], [2, false]], 2, [], null]);
  check('a note is at most 300 characters; at most 30 rounds are kept', [ep.applyFix([], { at: 'a', link: null, newLink: false, note: 'x'.repeat(400) })[0].note.length, Array.from({ length: 35 }).reduce((l, _, i) => ep.markFixSent(ep.applyFix(l, { at: String(i), link: null, newLink: false }), 'y'), []).length], [300, 30]);
  const view = ep.portalEventView({ id: 'e', team: [{ role: 'editor', staffMemberName: 'דרור' }], film_fixes: f2, film_sent_at: 'x' }, 'דרור');
  check('the editor sees his rounds; a corrected film waits like a new one (menu count, work status)', [
    view.fixes.length, ve.pendingFix(view).n, ve.lastFix({ filmFixes: sent }).sentAt, ve.isFilmWaiting({ filmSentAt: 'x', filmFixes: f2 }), ve.isFilmWaiting({ filmSentAt: 'x', filmFixes: sent }), ve.pendingFix({}),
  ], [2, 2, '2026-11-10T08:00:00Z', true, false, null]);
  const rows = [{ id: 'a', date: '2026-10-15' }, { id: 'b', date: '2026-10-22' }, { id: 'c', date: '2026-11-02' }, { id: 'd', date: null }];
  check('months as on work status: cut where the month changes, in the order given', [
    ve.monthGroups(rows).map((g) => [g.label, g.items.map((x) => x.id)]), ve.monthLabel('2026-01-31'), ve.eventsCount(1), ve.eventsCount(5),
  ], [[['אוקטובר 2026', ['a', 'b']], ['נובמבר 2026', ['c']], ['בלי תאריך', ['d']]], 'ינואר 2026', 'אירוע אחד', '5 אירועים']);
  const nc = await loadModule('src/lib/notificationCategories.js', 'nc90');
  check('the correction notice goes to "עריכת וידאו", staff tab', [nc.navRouteForNotification('staff_film_fix'), nc.notificationTab('staff_film_fix')], ['/VideoEditing', 'staff']);
}

{
  section('video editing: before sending — did the couple pay, did their photo gallery go out (2026-11-06)');
  const ve = await loadModule('src/lib/videoEditing.js', 've91');
  check('the events page\'s payment status; nothing set counts as not paid', [
    ve.couplePayOf({ clientPaymentStatus: 'Paid' }).label, ve.couplePayOf({ clientPaymentStatus: 'Partially Paid' }).tone, ve.couplePayOf({}).label, ve.couplePayOf({ clientPaymentStatus: 'weird' }).key,
  ], ['הזוג שילם', 'amber', 'הזוג לא שילם', 'Unpaid']);
  check('the gallery: sent from the galleries (with the day), from Pixieset, only marked, or not yet', [
    ve.galleryOf({ finalDoneManual: true, finalSentVia: 'gallery', finalSentAt: '2026-11-03T08:00:00Z' }).label,
    ve.galleryOf({ finalDoneManual: true, finalLink: 'https://aviramedia.pixieset.com/x/' }).label,
    ve.galleryOf({ finalDoneManual: 'true' }).label,
    ve.galleryOf({ finalLink: 'https://aviramedia.pixieset.com/x/' }),
  ], ['הגלריה נשלחה מהגלריות 3/11', 'הגלריה נשלחה (פיקסיסט)', 'הגלריה נשלחה', { sent: false, label: 'הגלריה עוד לא נשלחה' }]);
}

{
  section('galleries: "המלל לזוג" — the preview says what is sent (2026-11-06)');
  const ts = await loadModule('supabase/functions/_shared/galleryLinkMessage.ts', 'gl92');
  const js = await loadModule('src/lib/galleryLinkMessage.js', 'gl92js');
  const vars = { names: 'נועה ונועם', link: 'https://g/x', expires: '6.1.2027', event_date: '22.10.2026', venue: '', album_guide_link: '' };
  const custom = 'היי {{names}}\nהגלריה: {{link}}\nאולם: {{venue}}\nעד {{expires}}';
  check('the same default, key and text on the screen and on the server (a line with an empty variable drops)', [
    js.DEFAULT_GALLERY_LINK_TEMPLATE === ts.DEFAULT_GALLERY_LINK_TEMPLATE, js.GALLERY_LINK_TEMPLATE_KEY === ts.GALLERY_LINK_TEMPLATE_KEY,
    js.renderGalleryLink('', vars) === ts.renderGalleryLink('', vars), js.renderGalleryLink(custom, vars), js.renderGalleryLink(custom, vars) === ts.renderGalleryLink(custom, vars),
  ], [true, true, true, 'היי נועה ונועם\nהגלריה: https://g/x\nעד 6.1.2027', true]);
  const gallery = { coupleName: 'מעיין ואליאור', date: '2026-12-27', venue: '' };
  const short = js.renderGalleryLink(js.DEFAULT_GALLERY_SHORT_TEMPLATE, js.galleryMessageVars(gallery, 'https://g/x', '2027-01-28T21:59:59.000Z'));
  check('a gallery with no event: the short words name no wedding and no album, with the link and the closing day', [
    /חתונה|אלבום|כלה|חתן|\{\{/.test(short), short.includes('https://g/x'), short.includes('פתוחה עד 28.1.2027'), short.startsWith('היי מעיין ואליאור'),
    js.galleryMessageVars(gallery, 'l', '').expires, js.galleryMessageVars(gallery, 'l', '').event_date,
    js.renderGalleryLink(js.DEFAULT_GALLERY_SHORT_TEMPLATE, js.galleryMessageVars(gallery, 'l', '')).includes('פתוחה'),
  ], [false, true, true, true, '', '27.12.2026', false]);
}

{
  section('album guide in two versions (Pixieset / our gallery), and the galleries\' message from the Pixieset one (2026-11-06)');
  const gv = await loadModule('src/lib/albumGuideVariants.js', 'gv93');
  check('?v=gallery is the gallery version; anything else is Pixieset', [gv.guideVariant('?v=gallery'), gv.guideVariant(''), gv.guideVariant('?v=x'), gv.guideVariant('?a=1&v=gallery')], ['gallery', 'pixieset', 'pixieset', 'gallery']);
  const g = { photoSelectionIntro: 'פיקסיסט 1-3', submissionInstructions: 'Favorites…', afterOrderText: ' אחרי ההזמנה ' };
  check('each version its own two sections (the gallery one has a built-in start); "after the order" shared', [
    gv.guideTexts(g, 'pixieset'), gv.guideTexts(g, 'gallery').intro === gv.DEFAULT_GALLERY_INTRO, gv.guideTexts({ ...g, submissionInstructionsGallery: 'משלנו' }, 'gallery').submission, gv.guideTexts(g, 'gallery').afterOrder, gv.guideTexts(null, 'pixieset'),
  ], [{ intro: 'פיקסיסט 1-3', submission: 'Favorites…', afterOrder: 'אחרי ההזמנה' }, true, 'משלנו', 'אחרי ההזמנה', { intro: '', submission: '', afterOrder: '' }]);
  const { readFileSync } = await import('node:fs');
  const mig = readFileSync(resolve(repoRoot, 'supabase/migrations/0114_album_guide_gallery.sql'), 'utf8');
  const msg = mig.split('$msg$')[1];
  const gl = await loadModule('src/lib/galleryLinkMessage.js', 'gl93');
  const vars = { names: 'נועה ונועם', link: 'https://g/x', expires: '6.1.2027', album_guide_link: 'https://a/g?v=gallery' };
  const out = gl.renderGalleryLink(msg, vars);
  check('the approved message: only known variables; with no closing day that line drops; no Pixieset steps left', [
    [...new Set([...msg.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]))].sort(), out.includes('הגלריה פתוחה עד 6.1.2027 בלבד'), gl.renderGalleryLink(msg, { ...vars, expires: '' }).includes('פתוחה עד'),
    /Favorites|Send To Photographer|High Resolution/.test(msg), out.split('\n')[0], out.includes('🔗 https://a/g?v=gallery'),
  ], [['album_guide_link', 'expires', 'link', 'names'], true, false, false, 'היושש נועה ונועם 😊', true]);
}

{
  section('galleries: the dot beside the photo count — did every photographer upload (2026-11-06)');
  const gu = await loadModule('src/lib/galleryUploads.js', 'gu94');
  const team = [{ role: 'photographer1', staffMemberName: 'יונתן ' }, { role: 'photographer2', staffMemberName: 'שמואל' }, { role: 'videographer', staffMemberName: 'רודי' }];
  const both = gu.uploadsOf({ team, photographer1_done: true, photographer2_done: true }, 'photos');
  const one = gu.uploadsOf({ team, photographer1_done: true, photographer2_done: false }, 'photos');
  check('green when every photographer on the event uploaded, red when one is missing; films look at the videographers', [
    both.all, one.all, gu.uploadsTitle(one), gu.uploadsTitle(both), gu.uploadsOf({ team, video1_done: true }, 'films'),
    gu.uploadsOf({ team: [{ role: 'editor', staffMemberName: 'דרור' }] }, 'photos'), gu.uploadsOf(null), gu.uploadsTitle(null),
  ], [true, false, 'חסרים חומרים: צלם 2 (שמואל)', 'כל הצלמים העלו חומרים: צלם 1 (יונתן), צלם 2 (שמואל)', { all: true, items: [{ label: 'צלם וידאו', name: 'רודי', done: true }] }, null, null, '']);
}

{
  section('Google Drive folder colours: red until sent, green after — only the system\'s own uploads (2026-11-06)');
  const dc = await loadModule('src/lib/driveColors.js', 'dc95');
  const tasks = [{ gallery_id: 'g1', folder_id: 'F1' }, { gallery_id: 'g2', folder_id: 'F2' }, { gallery_id: 'g2', folder_id: 'F2' }, { gallery_id: 'gX', folder_id: null }];
  check('each system folder once, by the gallery\'s sent state; folders it never made and colours already painted are skipped', [
    dc.colorPlan(tasks, [{ galleryId: 'g1', sent: false }, { galleryId: 'g2', sent: true }, { galleryId: 'g3', sent: true }]),
    dc.colorPlan(tasks, [{ galleryId: 'g1', sent: false }, { galleryId: 'g2', sent: true }], { F1: 'open', F2: 'open' }),
    dc.colorPlan([], [{ galleryId: 'g1', sent: true }]), dc.DRIVE_RED, dc.DRIVE_GREEN,
  ], [[{ folderId: 'F1', sent: false }, { folderId: 'F2', sent: true }], [{ folderId: 'F2', sent: true }], [], '#f83a22', '#16a765']);
}

{
  section('galleries: past weddings since November with no gallery yet (2026-11-07)');
  const gm = await loadModule('src/lib/galleryMissing.js', 'gm96');
  const team = [{ role: 'photographer1', staffMemberName: 'יריב' }, { role: 'photographer2', staffMemberName: 'יונתן' }, { role: 'videographer', staffMemberName: 'רודי' }];
  const ev = (id, date, couple_names, extra = {}) => ({ id, date, couple_names, venue: 'אולם', team, photographer1_done: false, photographer2_done: false, final_done_manual: false, ...extra });
  const events = [
    ev('e1', '2026-11-04', 'מישל ועדן ', { photographer1_done: true }),
    ev('e2', '2026-11-04', 'נויה ושגיב'),
    ev('e3', '2026-11-05', 'דן ובר'),
    ev('e4', '2026-10-28', 'דורין וסתיו'),
    ev('e5', '2026-11-06', 'שירה ותום', { final_done_manual: true }),
    ev('e6', '2026-11-06', 'רק וידאו', { team: [{ role: 'videographer', staffMemberName: 'רודי' }] }),
    ev('e7', '2026-11-07', 'היום והיום'),
    ev('e8', '2026-11-03', 'גל ומאיה'),
    ev('e9', '2026-11-02', 'רוני וליה'),
    ev('e10', '2026-11-06', 'אלה ובן'),
  ];
  const galleries = [
    { kind: 'photos', eventId: 'e2', coupleName: 'נויה & שגיב', date: '2026-11-04' },
    { kind: 'photos', eventId: null, coupleName: 'בר & דן', date: '2026-11-05' },
    { kind: 'films', eventId: 'e8', coupleName: 'גל & מאיה', date: '2026-11-03' },
    { kind: 'photos', eventId: 'e9', coupleName: 'רוני & ליה', date: '2026-11-02', deletedAt: '2026-11-06T10:00:00Z' },
    { kind: 'photos', eventId: null, coupleName: 'אלה & בן', date: '2026-10-06' },
  ];
  const rows = gm.missingGalleries(events, galleries, '2026-11-07');
  check('weddings from 1.11 up to and including today (2026-11-09) with a photographer, not sent, no photo gallery (linked, or by names on the day); trash does not count; oldest first', [
    rows.map((r) => r.id), rows[1].names, rows[1].daysAgo, rows[1].uploads.items.map((i) => [i.name, i.done]), rows[4].daysAgo,
    gm.agoText(0), gm.agoText(1), gm.agoText(2), gm.agoText(3), gm.missingGalleries(null, null, '2026-11-07'), gm.MISSING_FROM,
    gm.missingGalleries(events, galleries, '2026-11-06').map((r) => r.id),
  ], [['e9', 'e8', 'e1', 'e10', 'e7'], 'גל & מאיה', 4, [['יריב', false], ['יונתן', false]], 0, 'היום', 'אתמול', 'לפני יומיים', 'לפני 3 ימים', [], '2026-11-01', ['e9', 'e8', 'e1', 'e10']]);
  check('the row of Michelle & Eden as on the page', gm.missingGalleries([events[0]], [], '2026-11-07'), [
    { id: 'e1', date: '2026-11-04', names: 'מישל & עדן', venue: 'אולם', daysAgo: 3, uploads: { all: false, items: [{ label: 'צלם 1', name: 'יריב', done: true }, { label: 'צלם 2', name: 'יונתן', done: false }] }, photographer: 'יריב' },
  ]);
}

{
  section('galleries list: red rows — not sent to the couple / a photographer did not upload (2026-11-09)');
  const gu = await loadModule('src/lib/galleryUploads.js', 'gu98');
  const team = [{ role: 'photographer1', staffMemberName: 'אני (דניאל)' }, { role: 'photographer2', staffMemberName: 'סלבה' }];
  const up = (p1, p2, t = team) => gu.uploadsOf({ team: t, photographer1_done: p1, photographer2_done: p2 }, 'photos');
  check('the reason under the couple\'s names; null when sent and both uploaded', [
    gu.galleryAlert(false, up(true, false)), gu.galleryAlert(false, up(false, false)), gu.galleryAlert(true, up(true, false)),
    gu.galleryAlert(false, up(true, true)), gu.galleryAlert(true, up(true, true)), gu.galleryAlert(true, null), gu.galleryAlert(false, null),
    gu.galleryAlert(true, up(false, false, [{ role: 'photographer1', staffMemberName: '' }, { role: 'photographer2', staffMemberName: 'יונתן' }])),
  ], [
    'לא נשלח לזוג · סלבה עוד לא העלה', 'לא נשלח לזוג · אני (דניאל) וסלבה עוד לא העלו', 'סלבה עוד לא העלה',
    'לא נשלח לזוג', null, null, 'לא נשלח לזוג', 'צלם 1 ויונתן עוד לא העלו',
  ]);
}

{
  section('photos after a load, in the background + whose materials: all of them / more to come (2026-11-09)');
  const pp = await loadModule('src/lib/photoProcessingPlan.js', 'pp99');
  const data = {
    timesV: 2,
    sets: [{ id: 's1', name: 'התארגנות' }, { id: 's2', name: 'אולם' }],
    items: [
      { key: 'a', ar: 1.5, t: 10, label: 'red' },
      { key: 'b', t: 20, label: '' },
      { key: 'c', ar: 0.66 },
      { key: 'd', ar: 1.5, t: null, label: 'red', set: 's2' },
      { key: 'e', ar: 1.5, t: 30, label: '', folder: 'טופ' },
    ],
  };
  check('what is left: shapes (no ar) and reading (no label); "again" = the photos without a time', [
    pp.processingTodo(data), pp.processingTodo(data, { again: true }).dates, pp.processingTodo({ ...data, timesV: 1 }, { again: true }).dates.length,
    pp.hasWork(data), pp.hasWork({ items: [{ key: 'x', ar: 1, label: '' }] }), pp.processingTodo(null),
  ], [{ measure: ['b'], dates: ['c'] }, ['c', 'd'], 5, true, false, { measure: [], dates: [] }]);
  check('what was read → the patch; unread stays unread; the old time goes only when all are re-read before P64', [
    pp.datePatches(data, ['c'], { dates: { c: 40 }, labels: { c: 'yellow' } }),
    pp.datePatches(data, ['b', 'c'], { dates: { b: 5 }, labels: {}, failed: ['c'] }),
    pp.datePatches({ ...data, timesV: 1 }, ['a', 'b', 'c', 'd', 'e'], { dates: {}, labels: {}, failed: ['a'] }).patches.a,
    pp.datePatches({ ...data, timesV: 1 }, ['a', 'b', 'c', 'd', 'e'], { failed: [] }).markV2,
    pp.datePatches(data, [], {}),
  ], [
    { patches: { c: { t: 40, label: 'yellow' } }, markV2: false },
    { patches: { b: { t: 5, label: '' } }, markV2: false },
    { t: null }, true, { patches: {}, markV2: false },
  ]);
  check('sets by colour: only photos with no set; no colour = "none"; the teaser folder is left alone', [
    pp.labelSetPatches(data, { red: 'התארגנות', none: 'אולם' }), pp.labelSetPatches(data, {}), pp.isUnmarked(data.items[1]), pp.isUnmarked(data.items[4]),
  ], [{ a: { set: 's1' }, b: { set: 's2' } }, {}, true, false]);
  const people = [{ role: 'photographer1', label: 'צלם 1', field: 'photographer1_done', name: 'אני (דניאל)' }, { role: 'photographer2', label: 'צלם 2', field: 'photographer2_done', name: 'סלבה' }];
  check('"כל החומרים שלו" is marked at the end, "יהיו עוד בהמשך" is not; names for the messages; who is still to ask', [
    pp.uploadMarks(people, ['photographer2']).mark.map((p) => p.name), pp.uploadMarks(people, ['photographer2']).later.map((p) => p.name),
    pp.uploadMarks(people).mark.length, pp.uploadMarks([], ['photographer1']), pp.peopleText(people), pp.peopleText([{ label: 'צלם 2', name: '' }]), pp.peopleText([]),
    pp.notMarkedYet(people, { photographer1_done: true }).map((p) => p.role), pp.notMarkedYet(people, null).length,
  ], [['אני (דניאל)'], ['סלבה'], 2, { mark: [], later: [] }, 'אני (דניאל) וסלבה', 'צלם 2', '', ['photographer2'], 2]);
}

{
  section('video editing: "כבר שלחתי בעצמי" — a film sent on WhatsApp outside the system (2026-11-08)');
  const ve = await loadModule('src/lib/videoEditing.js', 've97');
  const at = '2026-11-08T09:00:00Z';
  const ready = { filmLink: 'https://my-wedd.com/watch/1', filmBackedUpAt: '2026-11-08T08:00:00Z', editorDone: false };
  const marked = { ...ready, ...ve.sentFields(ready, 'film', at) };
  const unbacked = { filmLink: 'https://x/2', ...ve.sentFields({ filmLink: 'https://x/2' }, 'film', at) };
  const withEditor = { rawSentToEditor: true, ...ve.sentFields({ rawSentToEditor: true }, 'film', at) };
  check('the film: marked sent today + the editor\'s square, exactly as a send — it leaves "ממתינים", and asks for a backup like one', [
    ve.sentFields(ready, 'film', at), ve.filmStateOf(ready), ve.filmStateOf(marked), ve.isFilmWaiting(marked), ve.needsBackup(marked), ve.needsBackup(unbacked), ve.filmStateOf(withEditor), ve.sentFields(ready, undefined, at),
  ], [{ filmSentAt: at, editorDone: true }, 'ready', 'sent', false, false, true, 'sent', { filmSentAt: at, editorDone: true }]);
  const fixes = [{ n: 1, at: 'a', link: 'L1', newLink: false, sentAt: 'b' }, { n: 2, at: 'c', link: 'L2', newLink: true, note: 'קיצרתי', sentAt: null }];
  const fixed = { filmSentAt: 'x', filmFixes: fixes };
  const after = { ...fixed, ...ve.sentFields(fixed, 'fix', at) };
  check('a correction: only the open round gets the day (the older ones untouched); nothing when no round is open', [
    after.filmFixes, ve.pendingFix(after), ve.isFilmWaiting(fixed), ve.isFilmWaiting(after), ve.sentFields(after, 'fix', at), ve.sentFields({}, 'fix', at), fixes[1].sentAt,
  ], [[fixes[0], { ...fixes[1], sentAt: at }], null, true, false, null, null, null]);
}

{
  section('reports: "אני מול הצוות" — the owner\'s events vs the team\'s (2026-11-11)');
  const mt = await loadModule('src/lib/meVsTeam.js', 'mvt1');
  check('who is "me": a name starting with the word "אני" — never "אין וידאו" or "אניטה"', [
    mt.isMeName('אני (דניאל)'), mt.isMeName(' אני (דניאל) '), mt.isMeName('אני'), mt.isMeName('אני(דניאל)'), mt.isMeName('אין וידאו'), mt.isMeName('אניטה'), mt.isMeName(null),
    mt.meStaffName([{ name: 'אין וידאו' }, { name: 'אני (דניאל)' }]), mt.meStaffName([{ name: 'סלבה' }]), mt.meStaffName(undefined),
  ], [true, true, true, true, false, false, false, 'אני (דניאל)', null, null]);
  const mine = { date: '2026-01-15', totalAmountGross: 11800, vatAmount: 1800, team: [
    { role: 'photographer1', staffMemberName: 'אני (דניאל)', cost: 0 }, { role: 'videographer', staffMemberName: 'דודו', cost: 2000 }, { role: 'editor', staffMemberName: 'דרור', cost: 1200 }] };
  const theirs = { date: '2026-01-20', totalAmountGross: 9440, vatPercent: 18, team: [{ role: 'photographer1', staffMemberName: 'סלבה', cost: 1300 }, { role: 'videographer', staffMemberName: 'רודי', cost: '1800' }] };
  const noPrice = { date: '2026-12-31', team: [{ role: 'photographer1', staffMemberName: 'יונתן', cost: 1200 }] };
  const split = mt.splitMeTeam([mine, theirs, noPrice]);
  check('the split: his event keeps his pay (cost 0) and pays only the rest of the team; the same numbers as "סיכום פיננסי", so me + team = the total', [
    split.me, split.team, split.meShare, split.me.profit + split.team.profit === mt.sumEvents([mine, theirs, noPrice]).profit,
  ], [{ count: 1, gross: 11800, vat: 1800, cost: 3200, profit: 6800 }, { count: 2, gross: 9440, vat: 1440, cost: 4300, profit: 4900 }, 58, true]);
  const loss = { date: '2026-02-01', totalAmountGross: 1180, vatAmount: 180, team: [{ staffMemberName: 'סלבה', cost: 3000 }] };
  check('no share bar when a side lost money or nothing at all; an empty period is zeros', [
    mt.splitMeTeam([mine, loss]).meShare, mt.splitMeTeam([]).meShare, mt.splitMeTeam([]).me, mt.splitMeTeam([mine]).meShare, mt.splitMeTeam([theirs]).meShare,
  ], [null, null, { count: 0, gross: 0, vat: 0, cost: 0, profit: 0 }, 100, 0]);
  const months = mt.meVsTeamByMonth([mine, theirs, noPrice, { ...mine, date: '2025-01-10' }], 2026);
  check('the annual table: 12 months by the calendar date, other years left out', [
    months.length, months[0].me.count, months[0].team.count, months[0].meShare, months[11].team.count, months[5].me.count + months[5].team.count, months.map((m) => m.month).join(','),
  ], [12, 1, 1, 58, 1, 0, '0,1,2,3,4,5,6,7,8,9,10,11']);
}

{
  section('albums: חשבונית מס קבלה — issued from the album screens, saved on the album order (2026-11-12)');
  const ai = await loadModule('src/lib/albumInvoice.js', 'albuminv1');
  const sv = await loadModule('supabase/functions/_shared/albumInvoice.ts', 'albuminv2');
  const sel = [
    { product_name_snapshot: 'סט 3 אלבומים ', cover_name_snapshot: 'HM111' },
    { product_name_snapshot: 'סט 3 אלבומים', cover_name_snapshot: 'HM111' },
  ];
  const add = [{ addon_name_snapshot: 'הגדלה זכוכית 50/70', quantity: 1 }, { addon_name_snapshot: 'עמוד נוסף לאלבום', quantity: 12 }];
  check('the line text from the order: products, covers, add-ons; the same thing twice is ×2; nothing chosen → "אלבומים"; camelCase rows too; capped at 200', [
    ai.albumInvoiceDescription(sel.slice(0, 1), add),
    ai.albumInvoiceDescription(sel, []),
    ai.albumInvoiceDescription([], []),
    ai.albumInvoiceDescription([{ productNameSnapshot: 'אלבום זוג', coverNameSnapshot: 'פשתן טבעי' }], [{ addonNameSnapshot: 'תוספת אלבום הורים' }]),
    ai.albumInvoiceDescription([{ product_name_snapshot: 'א'.repeat(300) }], []).length,
  ], [
    'אלבומים: סט 3 אלבומים, כריכה HM111, הגדלה זכוכית 50/70, עמוד נוסף לאלבום ×12',
    'אלבומים: סט 3 אלבומים ×2, כריכה HM111 ×2',
    'אלבומים',
    'אלבומים: אלבום זוג, כריכה פשתן טבעי, תוספת אלבום הורים',
    200,
  ]);
  const noTotal = { totalAmount: null, invoicesList: [] };
  const todo = { totalAmount: '1860.00', invoicesList: [] };
  const done = { totalAmount: 1860, invoicesList: [{ number: '40214', amount: 1860, url: 'u' }] };
  const grew = { totalAmount: 2310, invoicesList: [{ number: '40214', amount: 1860 }, { number: '40220', amount: 0.5 }] };
  check('what is left to invoice and the button: none without a total, "הוצאת חשבונית" before, the number after, "על ההפרש" when the order grew', [
    ai.albumInvoiceState(noTotal), ai.albumInvoiceState(todo), ai.albumInvoiceState(done), ai.albumInvoiceState(grew), ai.albumInvoiceState({}),
    ai.leftToInvoice(todo), ai.leftToInvoice(done), ai.leftToInvoice(grew), ai.invoicedTotal(grew), ai.lastAlbumInvoice(grew).number, ai.lastAlbumInvoice(todo),
    ai.albumInvoiceState({ totalAmount: 800, invoicesList: [{ amount: 900 }] }), ai.leftToInvoice({ totalAmount: 800, invoicesList: [{ amount: 900 }] }),
    ai.invoiceDateText('2026-11-12'), ai.invoiceDateText(null),
  ], ['none', 'todo', 'done', 'partial', 'none', 1860, 0, 449.5, 1860.5, '40220', null, 'done', 0, '12/11/2026', '']);
  const now = new Date('2026-11-12T10:00:00Z');
  const entry = sv.albumInvoiceEntry({ invoice: { id: 'abc', number: 40214 }, url: 'https://m/1', date: '2026-11-12T00:00', amount: '1860.004', businessType: 'sole_prop', description: 'אלבומים: סט', paymentType: 4, now });
  check('the saved entry: number as text, date, amount in agorot, the business and the text', [entry], [{
    id: 'abc', number: '40214', date: '2026-11-12', amount: 1860, url: 'https://m/1', businessType: 'sole_prop', description: 'אלבומים: סט', paymentType: 4, createdAt: '2026-11-12T10:00:00.000Z',
  }]);
  const old = { number: '1', amount: 100 };
  check('the album order after the invoice: appended to what is there; "לסמן שולם" marks it like "סמן כשולם" (awaiting_payment → paid); a paid order is left as it is; unticked changes nothing else', [
    sv.albumOrderInvoicePatch({ invoices_list: [old], payment_status: 'unpaid', workflow_status: 'awaiting_payment' }, entry, true),
    sv.albumOrderInvoicePatch({ invoices_list: null, payment_status: 'transfer_pending_review', workflow_status: 'in_print' }, entry, true),
    sv.albumOrderInvoicePatch({ invoices_list: [], payment_status: 'paid', workflow_status: 'awaiting_payment' }, entry, true),
    sv.albumOrderInvoicePatch({ invoices_list: [], payment_status: 'unpaid', workflow_status: 'awaiting_payment' }, entry, false),
  ], [
    { invoices_list: [old, entry], payment_status: 'paid', workflow_status: 'paid' },
    { invoices_list: [entry], payment_status: 'paid' },
    { invoices_list: [entry] },
    { invoices_list: [entry] },
  ]);
  check('the line text on the server: spaces collapsed, capped at 200, empty stays empty', [
    sv.albumInvoiceText('  אלבומים:\n סט  3 '), sv.albumInvoiceText('ב'.repeat(250)).length, sv.albumInvoiceText(undefined),
  ], ['אלבומים: סט 3', 200, '']);
}

{
  section('expenses: מרכז הוצאות — sorting, duplicates, Morning, the group and the mailboxes (2026-11-23)');
  const ex = await loadModule('supabase/functions/_shared/expenses.ts', 'expensesPure');
  const rd = await loadModule('supabase/functions/_shared/expenseDocReader.ts', 'expenseReader');
  const ui = await loadModule('src/lib/expenses.js', 'expensesUi');
  const ms = await loadModule('src/lib/expensesMailScript.js', 'expensesMailScript');
  const payers = { company: { name: 'אווירה מדיה צילום בע"מ', id: '517309670', accounts: [] }, sole_prop: { name: 'דניאל דיין', id: '039999995', accounts: [] } };
  const R = (o) => ({ kind: 'purchase', category: 'other', doc_type: '', doc_number: '', issuer: '', issuer_tax_id: '', issued_to: '', issued_to_id: '', date: '', amount: '', vat: '', currency: '', allocation_number: '', description: '', card_last4: '', ...o });
  const pick = (s) => [s.status, s.entity, s.entityBy, s.suggested];
  check('issued to the company (its ח.פ., or its name in any spelling) → the company, always — even with a rule for the supplier', [
    pick(ex.sortExpense(R({ issuer: 'פז', issued_to_id: '517309670', amount: '400' }), payers, {})),
    pick(ex.sortExpense(R({ issuer: 'פז', issued_to: 'אוירה מדיה צילום בעמ', amount: '400' }), payers, {})),
    pick(ex.sortExpense(R({ issuer: 'פז', issuer_tax_id: '520000001', issued_to_id: '517309670', amount: '400' }), payers, { 'id:520000001': 'home' })),
  ], [['done', 'company', 'issued_to', null], ['done', 'company', 'issued_to', null], ['done', 'company', 'issued_to', null]]);
  check('issued to the owner / no "לכבוד": nothing yet — the AI suggests (home bills → home, the rest → עוסק), the owner confirms once', [
    pick(ex.sortExpense(R({ issuer: 'חברת החשמל', issued_to: 'דניאל דיין', issued_to_id: '039999995', category: 'home', amount: '687' }), payers, {})),
    pick(ex.sortExpense(R({ issuer: 'מיקה תפעול תחנות דלק', category: 'fuel', amount: '412' }), payers, {})),
  ], [['done', null, null, 'home'], ['done', null, null, 'sole_prop']]);
  check('the owner\'s rule for the supplier: by its tax id, else by its name ("בע"מ" and quotes ignored)', [
    pick(ex.sortExpense(R({ issuer: 'חברת החשמל', issuer_tax_id: '52-002726-1', amount: '687' }), payers, { 'id:520027261': 'home' })),
    pick(ex.sortExpense(R({ issuer: 'מיקה תפעול תחנות דלק בע"מ', amount: '412' }), payers, { 'name:מיקה תפעול תחנות דלק': 'sole_prop' })),
  ], [['done', 'home', 'supplier', null], ['done', 'sole_prop', 'supplier', null]]);
  check('not an expense: the studio\'s own invoice to a client, a transfer screenshot, a photo', [
    pick(ex.sortExpense(R({ issuer: 'אווירה מדיה צילום בע"מ', issuer_tax_id: '517309670', amount: '5900' }), payers, {})),
    pick(ex.sortExpense(R({ issuer: 'דניאל דיין', amount: '3000' }), payers, {})),
    ex.sortExpense(R({ kind: 'payment_proof' }), payers, {}).note.slice(0, 11),
    pick(ex.sortExpense(R({ kind: 'other' }), payers, {})),
    // A one-word name is some other business, not the studio ("צילום", "דניאל").
    pick(ex.sortExpense(R({ issuer: 'דניאל', amount: '50' }), payers, {})),
    pick(ex.sortExpense(R({ issuer: 'צילום', issued_to: 'מדיה', amount: '50' }), payers, {})),
  ], [['not_expense', null, null, null], ['not_expense', null, null, null], 'אישור תשלום', ['not_expense', null, null, null], ['done', null, null, 'sole_prop'], ['done', null, null, 'sole_prop']]);
  check('warnings: no amount, a quote, a foreign currency, issued to someone else while sorted to the company, no allocation number above ₪5,000', [
    ex.expenseWarnings(R({ doc_type: 'קבלה' }), 'sole_prop', payers),
    ex.expenseWarnings(R({ doc_type: 'הצעת מחיר', amount: '800' }), null, payers).length,
    ex.expenseWarnings(R({ amount: '20', currency: 'USD' }), 'sole_prop', payers),
    ex.expenseWarnings(R({ amount: '20', currency: 'ILS' }), 'sole_prop', payers),
    ex.expenseWarnings(R({ amount: '300', issued_to: 'דניאל דיין' }), 'company', payers).length,
    ex.expenseWarnings(R({ doc_type: 'חשבונית מס', amount: '7080', vat: '1080' }), 'company', payers).length,
    ex.expenseWarnings(R({ doc_type: 'חשבונית מס', amount: '7080', vat: '1080', allocation_number: '123456789' }), 'company', payers).length,
    ex.expenseWarnings(R({ doc_type: 'חשבונית מס', amount: '5800' }), 'company', payers).length,
    ex.expenseWarnings(R({ doc_type: 'חשבונית מס', amount: '7080' }), 'home', payers).length,
  ], [['לא נמצא סכום — לבדוק במסמך'], 1, ['סכום במטבע USD'], [], 1, 1, 0, 0, 0]);
  check('the supplier key: a tax id (padded to 9), else the name without "בע"מ" / quotes / punctuation; nothing → null', [
    ex.supplierKey('x', '52-002726-1'), ex.supplierKey('x', '12345678'), ex.supplierKey('הראל חברה לביטוח בע"מ', ''), ex.supplierKey('הראל חברה לביטוח בעמ', '12'),
    ex.supplierKey('Adobe Systems Ltd.', ''), ex.supplierKey('', ''),
  ], ['id:520027261', 'id:012345678', 'name:הראל חברה לביטוח', 'name:הראל חברה לביטוח', 'name:adobe systems', null]);
  check('amounts and dates as the reader gives them', [
    ex.amountOf('2,124.50 ₪'), ex.amountOf(''), ex.amountOf('0'), ex.dateOf('2026-11-16'), ex.dateOf('2026-02-30'), ex.dateOf('16/11/2026'),
  ], [2124.5, null, null, '2026-11-16', null, null]);
  const a = { id: 'a', content_hash: 'h1', supplier_key: 'id:520027261', doc_number: '88123', amount: 3860 };
  check('the same document twice: the same file, or the same supplier + number + amount (not itself, not another number)', [
    ex.findDuplicate({ id: 'b', content_hash: 'h1' }, [a]),
    ex.findDuplicate({ id: 'b', supplier_key: 'id:520027261', doc_number: 'חשבונית 88123', amount: '3860.4' }, [a]),
    ex.findDuplicate({ id: 'b', supplier_key: 'id:520027261', doc_number: '88124', amount: 3860 }, [a]),
    ex.findDuplicate({ id: 'a', content_hash: 'h1' }, [a]),
    ex.findStaffDuplicate({ issuer: 'יוני צלם', doc_number: '500284', amount: 2124 }, [{ id: 's1', issuer: 'יוני צלם', doc_number: '500284', amount: 2124 }]),
    ex.findStaffDuplicate({ issuer: 'אחר', doc_number: '500284', amount: 2124 }, [{ id: 's1', issuer: 'יוני צלם', doc_number: '500284', amount: 2124 }]),
  ], ['a', 'a', null, null, 's1', null]);
  const rows = [
    { account: 'sole_prop', morning_id: 'm1', number: '20462', amount: 490.04, doc_date: '2026-10-28', supplier_name: 'מיקה תפעול תחנות דלק' },
    { account: 'company', morning_id: 'm2', number: '30091', amount: 5900, doc_date: '2026-10-30', supplier_name: 'אביהוא בשארי' },
    { account: 'company', morning_id: 'm3', number: '777', amount: 100, doc_date: '2026-11-02', supplier_name: 'ספק כפול' },
    { account: 'sole_prop', morning_id: 'm4', number: '777', amount: 100, doc_date: '2026-11-02', supplier_name: 'ספק כפול' },
  ];
  const mm = (d) => ex.matchMorning(d, rows)?.morning_id ?? null;
  check('already in Morning: the same number + amount in its business; else the same supplier + amount within a week; none for home; not sorted and in both → not matched', [
    mm({ entity: 'sole_prop', doc_number: '20462', amount: 490.04 }),
    mm({ entity: 'company', doc_number: '20462', amount: 490.04 }),
    mm({ entity: null, doc_number: '20462', amount: 490 }),
    mm({ entity: 'company', issuer: 'אביהוא בשארי', amount: 5900, doc_date: '2026-11-04' }),
    mm({ entity: 'company', issuer: 'אביהוא בשארי', amount: 5900, doc_date: '2026-11-20' }),
    mm({ entity: 'home', doc_number: '20462', amount: 490.04 }),
    mm({ entity: null, doc_number: '777', amount: 100 }),
    mm({ entity: 'company', doc_number: '777', amount: 100 }),
  ], ['m1', null, 'm1', 'm2', null, null, null, 'm3']);
  check('Morning\'s search answer → a row (no id → nothing)', [
    ex.morningRowOf({ id: 'x1', date: '2026-10-29', number: 6366, amount: '836.87', vat: 127.66, supplier: { name: 'לייזר לינק' }, documentType: 320, status: 10 }, 'sole_prop'),
    ex.morningRowOf({ number: 1 }, 'company'),
  ], [{ account: 'sole_prop', morning_id: 'x1', doc_date: '2026-10-29', number: '6366', amount: 836.87, vat: 127.66, supplier_name: 'לייזר לינק', document_type: 320, status: 10 }, null]);
  check('a message in the "קבלות" group: a photo / PDF, an invoice link, or nothing (text, a Word file); who sent it', [
    ex.groupDocOf({ id: '1', media_mime: 'application/pdf' }),
    ex.groupDocOf({ id: '2', type_message: 'imageMessage', media_url: 'https://g/1' }),
    ex.groupDocOf({ id: '3', body_text: 'החשבונית: https://mrng.to/AbC123' })?.link?.provider,
    ex.groupDocOf({ id: '4', body_text: 'קניתי דלק' }),
    ex.groupDocOf({ id: '5', media_mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
    ex.groupSenderName({ direction: 'inbound', sender_name: 'סבינה' }), ex.groupSenderName({ direction: 'outbound_human' }), ex.groupSenderName({ direction: 'inbound' }),
  ], [{ kind: 'file', mime: 'application/pdf' }, { kind: 'file', mime: 'image/jpeg' }, 'morning', null, null, 'סבינה', 'מספר הסטודיו', '']);
  const rep = ex.parseMailReport({ mail: { id: '18c2f3a9b0d1e2f3', from: 'Harel <no@harel.co.il>', subject: 'חשבונית מס 88123', date: '2026-11-16T08:00:00Z', text: 'מצורפת', html: true,
    parts: [{ n: 0, name: 'inv.pdf', mime: 'application/pdf', size: 120000 }, { n: 1, name: 'x.zip', mime: 'application/zip', size: 5 }, { n: 2, name: 'big.jpg', mime: 'image/jpeg', size: 20 * 1024 * 1024 }] } });
  check('a mailbox script\'s report: checked, only readable files up to 10MB; a bad id is refused', [
    rep.parts.map((p) => p.n), rep.date, ex.parseMailReport({ mail: { id: 'a b' } }), ex.parseMailReport({}),
  ], [[0], '2026-11-16T08:00:00.000Z', null, null]);
  const plan = (o) => { const p = ex.mailPlan({ id: 'abcdef', from: '', subject: '', date: null, text: '', parts: [], html: true, ...o }); return [p.parts.length, p.link?.provider ?? null, p.body]; };
  check('what is taken from a mail: its files; else its invoice link; else the mail itself as a PDF when the subject says receipt / invoice', [
    plan({ parts: [{ n: 0, name: 'a.pdf', mime: 'application/pdf', size: 1 }] }),
    plan({ text: 'לצפייה בחשבונית: https://mrng.to/Zx9' }),
    plan({ subject: 'Your receipt from Adobe' }),
    plan({ subject: 'מבצע! קבלו הנחה' }),
    plan({ subject: 'Your receipt from Adobe', html: false }),
    // Any other link only when the subject says invoice / receipt (a newsletter mentioning "invoice" is not one).
    plan({ subject: '🔥Gemini Decisions API', text: 'Route every invoice and receipt https://c.gle/abc' }),
    plan({ subject: 'החשבונית החודשית שלך', text: 'לצפייה בחשבונית https://8596jmye.r.eu-central-1.awstrack.me/L0/x' }),
    plan({ subject: 'עדכון', text: 'החשבונית https://www.paperless.tax/invoice?sID=abcdefghij12' }),
  ], [[1, null, false], [0, 'morning', false], [0, null, true], [0, null, false], [0, null, false], [0, null, false], [0, 'other', false], [0, 'paperless', false]]);
  const ml = (t) => { const l = ex.mailInvoiceLink(t); return l ? [l.provider, l.url] : null; };
  check('links in a mail\'s plain text ("<https://…>"): the closing ">" is not part of the address; Rivhit and Morning\'s mail links are known', [
    ml('לצפייה בחשבונית <https://api.rivhit.co.il/pdf/FileService.svc/GetDocument/515149078/abc/true/02_006584>'),
    ml('הורדה <https://api.morning.co/communication/t/05b4af.0.WZHm4W>'),
    ml('חשבונית <https://www.paperless.tax/invoice?sID=5aoP5Dabcdef12>'),
    ml('Invoice: https://mrng.to/AbC123.'),
    ex.cleanLink('https://x.co/a/b>'), ex.cleanLink(' https://x.co/a). '), ml('שלום, אין כאן קישור'),
  ], [
    ['rivhit', 'https://api.rivhit.co.il/pdf/FileService.svc/GetDocument/515149078/abc/true/02_006584'],
    ['morning', 'https://api.morning.co/communication/t/05b4af.0.WZHm4W'],
    ['paperless', 'https://www.paperless.tax/invoice?sID=5aoP5Dabcdef12'],
    ['morning', 'https://mrng.to/AbC123'],
    'https://x.co/a/b', 'https://x.co/a', null,
  ]);
  check('one mail\'s parts, and an invoice + a receipt for the same purchase in it (counted once; no amount → never twins)', [
    ex.mailPrefix('mail:box1:18c2f3a9:0'), ex.mailPrefix('mail:box1:18c2f3a9:body'), ex.mailPrefix('wa:123'), ex.mailPrefix(null),
    ex.sameMailTwin({ id: 'b', supplier_key: 'name:railway corporation', amount: 5 }, [{ id: 'a', supplier_key: 'name:railway corporation', amount: '5.00' }]),
    ex.sameMailTwin({ id: 'b', supplier_key: 'name:el al', amount: null }, [{ id: 'a', supplier_key: 'name:el al', amount: null }]),
    ex.sameMailTwin({ id: 'b', supplier_key: 'name:railway corporation', amount: 5 }, [{ id: 'a', supplier_key: 'name:railway corporation', amount: 20 }]),
    ex.sameMailTwin({ id: 'a', supplier_key: 'x', amount: 5 }, [{ id: 'a', supplier_key: 'x', amount: 5 }]),
  ], ['mail:box1:18c2f3a9:', 'mail:box1:18c2f3a9:', null, null, 'a', null, null, null]);
  check('the answer in the group', [
    ex.confirmText({ read_status: 'done', issuer: 'מיקה תפעול תחנות דלק', amount: 412, entity: 'sole_prop' }),
    ex.confirmText({ read_status: 'done', issuer: 'חברת החשמל', amount: 687.5, entity: null }),
    ex.confirmText({ read_status: 'duplicate', issuer: 'פז', amount: 100 }),
    ex.confirmText({ read_status: 'not_expense', note: 'אישור תשלום' }),
    ex.confirmText({ read_status: 'failed' }),
  ], ['✅ נקלט: מיקה תפעול תחנות דלק ₪412 · עוסק', '✅ נקלט: חברת החשמל ₪687.5 · לבחור עסק במסך "הוצאות"', '🔁 כבר קיים במערכת: פז ₪100', '⚪ לא נקלט כהוצאה: אישור תשלום', '⚠️ לא הצלחתי לקרוא את המסמך — אפשר לבדוק במסך "הוצאות"']);
  check('the reader\'s answer cleaned: an unknown kind / category falls back, fields trimmed and capped', [
    rd.cleanReading({ kind: 'weird', category: 'toys', issuer: '  פז  ', amount: 12 }).kind, rd.cleanReading({ kind: 'purchase', category: 'toys' }).category,
    rd.cleanReading({ kind: 'purchase', issuer: '  פז  ' }).issuer, rd.cleanReading({ issuer: 'x'.repeat(300) }).issuer.length, rd.cleanReading(null).kind,
  ], ['other', 'other', 'פז', 200, 'other']);
  const D = (o) => ({ id: 'abcdef12', read_status: 'done', entity: null, received_at: '2026-11-16T10:00:00Z', ...o });
  const docs = [
    D({ entity: 'company', amount: 100, file_path: 'p1', morning_expense_id: 'm' }), D({ entity: 'company', amount: 50, file_path: 'p2' }), D({ entity: 'home', file_path: 'p3' }),
    D({}), D({ read_status: 'failed' }), D({ read_status: 'pending' }), D({ read_status: 'duplicate' }), D({ read_status: 'not_expense' }),
    D({ entity: 'sole_prop', doc_date: '2026-10-30', file_path: 'p4' }),
  ];
  check('the screen\'s tabs: "הכל" without what is not an expense; "צריך החלטה" = not sorted or not read', [
    ui.tabCounts(docs), docs.map(ui.tabOf),
  ], [{ all: 7, company: 2, sole_prop: 1, home: 1, missing: 2, decide: 2, skip: 2 }, ['company', 'company', 'home', 'decide', 'decide', 'reading', 'skip', 'skip', 'sole_prop']]);
  check('the row\'s chip', docs.slice(0, 8).map((d) => ui.chipOf(d).text),
    ['חברה · כבר במורנינג ✓', 'חברה · עוד לא במורנינג', 'בית · לרואה החשבון', 'צריך החלטה שלך', 'לא נקרא', 'בקריאה…', 'כפילות', 'לא הוצאה']);
  check('the ZIP: read, with a file, the month by the document\'s date, by default only what Morning lacks; its file names and summary', [
    ui.zipList(docs, '2026-11', 'company').length, ui.zipList(docs, '2026-11', 'company', { onlyMissing: false }).length, ui.zipList(docs, '2026-11', 'sole_prop').length, ui.zipList(docs, '2026-10', 'sole_prop').length,
    ui.docFileName({ id: 'abcdef1234', doc_date: '2026-11-16', issuer: 'הראל/ביטוח', doc_type: 'חשבונית מס', doc_number: '88123', amount: 3860, file_mime: 'application/pdf' }),
    ui.summaryCsv([{ id: 'x', issuer: 'פז, בע"מ', amount: 1 }]).split('\n')[1].startsWith(',"פז, בע""מ"'), ui.summaryCsv([]).charCodeAt(0), ui.zipName('2026-11', 'company'),
  ], [1, 2, 0, 1, '2026-11-16 הראל-ביטוח חשבונית מס 88123 3,860₪ abcdef.pdf', true, 65279, 'הוצאות 2026-11 חברה.zip']);
  check('the months to choose, where it came from, and why it is in its business', [
    ui.monthsSince('2026-11-01', new Date('2027-01-05T10:00:00Z')),
    ui.sourceText({ source: 'whatsapp', sender_name: 'סבינה' }), ui.sourceText({ source: 'email', mailbox_id: 'b1' }, [{ id: 'b1', label: 'avira.media1@gmail.com' }]), ui.sourceText({ source: 'upload' }),
    ui.reasonText({ entity_by: 'issued_to', issued_to: 'אווירה מדיה צילום בע"מ', issued_to_id: '517309670' }), ui.reasonText({ read_status: 'done', suggested_entity: 'home' }).slice(0, 9),
  ], [['2027-01', '2026-12', '2026-11'], 'מהקבוצה (סבינה)', 'מהמייל avira.media1', 'הועלה במסך', 'הונפק ל"אווירה מדיה צילום בע"מ", 517309670', 'הצעה: בית']);
  const script = ms.expensesMailScript({ url: 'https://x.supabase.co/functions/v1/expenses-mail', token: 'T'.repeat(64), since: '2026-11-01' });
  let parses = true;
  try { new Function(script); } catch { parses = false; }
  check('the mailbox script: parses, carries the address / token / start day, searches from that day, and labels what went through', [
    parses, script.includes('"https://x.supabase.co/functions/v1/expenses-mail"'), script.includes(`"${'T'.repeat(64)}"`), script.includes('const SINCE = "2026-11-01"'),
    script.includes("'after:' + SINCE.replace"), script.includes('thread.addLabel(label)'), script.includes('everyMinutes(10)'),
  ], [true, true, true, true, true, true, true]);

  // "חסר במורנינג" with the staff's invoices (2026-12-02): the owner's real case — the staff's November invoices were
  // never checked against Morning, and a mailed copy of one was hidden as a duplicate, so nothing put them in the ZIP.
  const MR = [
    { account: 'company', morning_id: 'm1', number: '71027', amount: 14160, doc_date: '2026-11-17', supplier_name: 'קדימה פיתוח עסקי' },
    { account: 'company', morning_id: 'm2', number: '6586', amount: 591.18, doc_date: '2026-11-11', supplier_name: 'לייזרלינק ל.ב בע"מ' },
    { account: 'sole_prop', morning_id: 'm3', number: '0127', amount: 1000, doc_date: '2026-09-14', supplier_name: 'Camera zy' },
    { account: 'company', morning_id: 'm4', number: '555', amount: 300, doc_date: '2026-11-02', supplier_name: 'פז' },
    { account: 'sole_prop', morning_id: 'm5', number: '555', amount: 300, doc_date: '2026-11-02', supplier_name: 'פז' },
  ];
  const mmBoth = (doc) => [ui.matchMorning(doc, MR)?.morning_id ?? null, ex.matchMorning(doc, MR)?.morning_id ?? null];
  check('Morning matching in the screen = the server\'s (number + amount; else supplier + amount + week; unsorted in both → none; home never)', [
    mmBoth({ entity: 'company', doc_number: '71027', amount: 14160, issuer: 'קדימה - פיתוח עסקי', doc_date: '2026-11-17' }),
    mmBoth({ entity: 'company', doc_number: '02/006586', amount: 591.18, issuer: 'לייזרלינק ל.ב בע"מ', doc_date: '2026-11-11' }),
    mmBoth({ entity: 'company', doc_number: '71028', amount: 15576, issuer: 'קדימה - פיתוח עסקי', doc_date: '2026-11-30' }),
    mmBoth({ entity: null, doc_number: '555', amount: 300, issuer: 'פז', doc_date: '2026-11-02' }),
    mmBoth({ entity: 'sole_prop', doc_number: '555', amount: 300.5, issuer: 'פז', doc_date: '2026-11-02' }),
    mmBoth({ entity: 'home', doc_number: '555', amount: 300 }),
  ], [['m1', 'm1'], ['m2', 'm2'], [null, null], [null, null], ['m5', 'm5'], [null, null]]);
  const PAY = { company: { id: '517309670' }, sole_prop: { id: '039876543' } };
  check('a staff invoice\'s business: issued to one of the two numbers, else the business its transfers came from (one only)', [
    ui.staffEntityOf({ issued_to_id: '517-309-670' }, PAY, []), ui.staffEntityOf({ issued_to_id: '39876543' }, PAY, ['company']),
    ui.staffEntityOf({ issued_to_id: '' }, PAY, ['company', 'company']), ui.staffEntityOf({}, PAY, ['company', 'sole_prop']), ui.staffEntityOf({}, PAY, [null]),
  ], [{ entity: 'company', by: 'issued_to' }, { entity: 'sole_prop', by: 'issued_to' }, { entity: 'company', by: 'transfer' }, { entity: null, by: null }, { entity: null, by: null }]);
  const SI = (o) => ({ id: o.id, staff_member_name: 'דרור', read_status: 'done', issuer: 'קדימה - פיתוח עסקי', doc_type: 'חשבונית מס קבלה', amount: '15576.00', file_path: `t/${o.id}.pdf`, file_mime: 'application/pdf', created_at: '2026-11-30T10:00:00Z', ...o });
  const staff = ui.staffDocs([
    SI({ id: 's1', doc_number: '71028', issued_on: '2026-11-30', issued_to_id: '517309670' }),
    SI({ id: 's2', doc_number: '71027', issued_on: '2026-11-17', amount: 14160 }),
    SI({ id: 's3', doc_number: '0137', issued_on: '2026-11-10', amount: 1000, staff_member_name: 'זיו', issuer: null }),
    SI({ id: 's4', doc_number: '1', read_status: 'manual' }),
  ], { payers: PAY, links: [{ invoice_id: 's3', transfer_id: 't3' }], transfers: [{ id: 't3', entity: 'company' }] });
  check('the staff\'s read invoices as rows: business, file in their own bucket; not read → not a row', staff.map((s) => [s.id, s.kind, s.entity, s.entity_by, s.morning_expense_id, s.amount, s.bucket, s.issuer]), [
    ['s1', 'staff', 'company', 'issued_to', null, 15576, 'staff-invoices', 'קדימה - פיתוח עסקי'],
    ['s2', 'staff', null, null, null, 14160, 'staff-invoices', 'קדימה - פיתוח עסקי'],
    ['s3', 'staff', 'company', 'transfer', null, 1000, 'staff-invoices', 'זיו'],
  ]);
  const mailed = [
    D({ id: 'e1', entity: 'company', entity_by: 'issued_to', issuer: 'קדימה - פיתוח עסקי', doc_number: '71028', amount: 15576, doc_date: '2026-11-30', file_path: 'x/e1.pdf', received_at: '2026-11-30T12:00:00Z' }),
    D({ id: 'e2', entity: 'company', issuer: 'באג מולטיסיסטם', doc_number: '2026/47/15296', amount: 3207, doc_date: '2026-11-28', file_path: 'x/e2.pdf', received_at: '2026-11-28T08:00:00Z' }),
    D({ id: 'e3', read_status: 'duplicate', issuer: 'קדימה', doc_number: '71026', amount: 15104, received_at: '2026-11-08T08:00:00Z' }),
  ];
  const all = ui.matchAllMorning(ui.withStaff(mailed, staff), MR);
  check('one list, no document twice: the mailed copy of a staff invoice is "כבר בחשבוניות מהצוות" (and cannot be put back); newest first', [
    all.map((d) => [d.id, d.read_status, !!d.twin]), ui.chipOf(all.find((d) => d.id === 'e1')).text,
  ], [[['e1', 'duplicate', true], ['s1', 'done', false], ['s2', 'done', false], ['s3', 'done', false], ['e2', 'done', false], ['e3', 'duplicate', false]], 'כבר בחשבוניות מהצוות']);
  check('a staff invoice with no business of its own takes the one Morning has it in', [all.find((d) => d.id === 's2')].map((d) => [d.entity, d.entity_by, d.morning_expense_id, d.morning_row.supplier_name]), [['company', 'morning', 'm1', 'קדימה פיתוח עסקי']]);
  const nov = all.filter((d) => ui.docMonth(d) === '2026-11');
  check('"חסר במורנינג": both businesses, the staff\'s too, nothing twice; the company\'s ZIP has them, each from its own bucket', [
    ui.inTab(nov, 'missing').map((d) => d.id), ui.tabCounts(nov).missing, ui.tabCounts(nov).company,
    ui.zipList(nov, '2026-11', 'company').map((d) => [d.id, d.bucket || 'expense-docs']),
    ui.summaryCsv(ui.zipList(nov, '2026-11', 'company')).split('\n').map((r) => r.split(',').pop()),
  ], [['s1', 's3', 'e2'], 3, 4, [['s1', 'staff-invoices'], ['s3', 'staff-invoices'], ['e2', 'expense-docs']], ['מקור', 'חשבוניות מהצוות (דרור)', 'חשבוניות מהצוות (זיו)', '']]);
  const lone = ui.matchAllMorning(ui.withStaff([], ui.staffDocs([SI({ id: 's9', doc_number: '9', issued_on: '2026-11-05', amount: 50 })], { payers: PAY })), MR)[0];
  check('a staff invoice whose business is not known: in "הכל", not in "חסר במורנינג", and sent to its own screen', [
    ui.tabOf(lone), ui.chipOf(lone).text, ui.isMissing(lone), ui.sourceText(lone), ui.reasonText(lone).slice(0, 13),
  ], ['staff', 'עסק לא ידוע — בחשבוניות מהצוות', false, 'מחשבוניות מהצוות (דרור)', 'לא ידוע לאיזה']);
  // A staff invoice with no business of its own takes the mailed copy's (the same document, sorted by who it was issued to).
  const inherit = ui.withStaff([D({ id: 'e7', entity: 'company', entity_by: 'issued_to', issuer: 'קדימה', doc_number: '77', amount: 10, doc_date: '2026-11-05' })],
    ui.staffDocs([SI({ id: 's7', doc_number: '77', amount: 10, issued_on: '2026-11-05', issuer: 'קדימה' })], { payers: PAY }));
  check('…and takes the mailed copy\'s business when it has none', inherit.map((d) => [d.id, d.read_status, d.entity]), [['s7', 'done', 'company'], ['e7', 'duplicate', 'company']]);
  const noAmount = ui.withStaff([D({ id: 'e8', entity: 'company', issuer: 'שמואל בן זקי', doc_number: '1013', amount: null, doc_date: null, received_at: '2026-11-07T08:00:00Z' })],
    ui.staffDocs([SI({ id: 's8', doc_number: '1013', amount: 1200, issued_on: '2026-11-06', issuer: 'שמואל בן זקי' })], { payers: PAY }));
  check('a mailed receipt with no amount read is the staff invoice of the same number and supplier (not "missing" twice)', noAmount.map((d) => [d.id, d.read_status]), [['s8', 'done'], ['e8', 'duplicate']]);

  // Matched the way the owner reads Morning (2026-12-02, approved): the real copy had these as "missing" though they
  // are there — a shortened number, a space in the name, Morning's own reading typo, the wrong supplier name.
  const AT = '2026-12-02T09:28:45Z';
  const MQ = [
    { account: 'sole_prop', morning_id: 'q1', number: '6447', amount: 1219.99, doc_date: '2026-11-03', supplier_name: 'לייזר לינק ל.ב בע"מ', synced_at: AT },
    { account: 'sole_prop', morning_id: 'q2', number: '4', amount: 25, doc_date: '2026-11-03', supplier_name: 'supabase', synced_at: AT },
    { account: 'sole_prop', morning_id: 'q3', number: '12', amount: 100, doc_date: '2026-11-28', supplier_name: 'Grammarly', synced_at: AT },
    { account: 'sole_prop', morning_id: 'q4', number: '350623', amount: 400, doc_date: '2026-11-20', supplier_name: 'חפןז ערותי תדליק נעם', synced_at: AT },
    { account: 'sole_prop', morning_id: 'q5', number: '1', amount: 5, doc_date: '2026-11-06', supplier_name: 'Grammarly', synced_at: AT, document_type: 305 },
    { account: 'sole_prop', morning_id: 'q6', number: '2125', amount: 5, doc_date: '2026-11-06', supplier_name: 'Railway Corporation', synced_at: AT, document_type: 400 },
    { account: 'sole_prop', morning_id: 'q7', number: '6526', amount: 836.87, doc_date: '2026-11-08', supplier_name: 'לייזר לינק ל.ב בע"מ', synced_at: AT },
    { account: 'company', morning_id: 'q8', number: '777', amount: 80, doc_date: '2026-11-01', supplier_name: 'נמחק', synced_at: '2026-11-30T09:00:00Z' },
    { account: 'company', morning_id: 'q9', number: '9001', amount: 12, doc_date: '2026-11-02', supplier_name: 'אחר', synced_at: AT },
  ];
  const E = (o) => D({ entity: 'sole_prop', received_at: '2026-11-30T08:00:00Z', ...o });
  const matched = ui.matchAllMorning([
    E({ id: 'r1', issuer: 'לייזרלינק ל.ב בע"מ', doc_number: '02/006447', amount: 1219.99, doc_date: '2026-11-03' }),
    E({ id: 'r2', issuer: 'Supabase', doc_number: 'CFPFPW-00004', amount: 25, doc_date: '2026-11-03' }),
    E({ id: 'r3', issuer: 'Anthropic, PBC', doc_number: 'QAEIP3SP-0012', amount: 100, doc_date: '2026-11-28' }),
    E({ id: 'r4', issuer: 'תפוז שרותי תדלוק בעמ', doc_number: '350523', amount: 400, doc_date: '2026-11-20' }),
    // an invoice and its receipt from one mail: the server put both on Railway's row; each finds its own
    E({ id: 'r5', issuer: 'Railway Corporation', doc_number: 'KYCZNIOX-0001', amount: 5, doc_date: '2026-11-06', morning_expense_id: 'q6', morning_account: 'sole_prop' }),
    E({ id: 'r6', issuer: 'Railway Corporation', doc_number: '2350-2125', amount: 5, doc_date: '2026-11-06', morning_expense_id: 'q6', morning_account: 'sole_prop' }),
    // the same document twice in Avira, once in Morning: one of them is still missing
    E({ id: 'r7', issuer: 'לייזרלינק ל.ב בע"מ', doc_number: '02/006526', amount: 836.87, doc_date: '2026-11-08' }),
    E({ id: 'r8', issuer: 'לייזרלינק ל.ב בע"מ', doc_number: '02/006526', amount: 836.87, doc_date: '2026-11-08' }),
    // a short number a month away is not the same document; a row Morning no longer has does not count
    E({ id: 'r9', issuer: 'Anthropic, PBC', doc_number: 'X-0012', amount: 100, doc_date: '2026-10-20' }),
    E({ id: 'r10', entity: 'company', issuer: 'נמחק', doc_number: '777', amount: 80, doc_date: '2026-11-01', morning_expense_id: 'q8', morning_account: 'company' }),
    E({ id: 'r11', entity: 'home', issuer: 'לייזר לינק', doc_number: '6447', amount: 1219.99, doc_date: '2026-11-03' }),
  ], MQ);
  check('Morning, read like the owner: shortened number, last part of a number, a space in the name, a one-digit typo, one row per document; a deleted row / a month away → missing; home never', matched.map((d) => [d.id, d.morning_expense_id ?? null]), [
    ['r1', 'q1'], ['r2', 'q2'], ['r3', 'q3'], ['r4', 'q4'], ['r5', 'q5'], ['r6', 'q6'], ['r7', 'q7'], ['r8', null], ['r9', null], ['r10', null], ['r11', null],
  ]);
  check('…and "חסר במורנינג" is exactly what is not there', matched.filter(ui.isMissing).map((d) => d.id), ['r8', 'r9', 'r10']);
  const big = Array.from({ length: 480 }, (_, i) => ({ account: 'company', morning_id: `b${i}`, number: String(i), amount: 1, synced_at: AT }));
  check('a row the last copy did not bring is gone — unless that copy may have stopped at its page limit', [
    ui.freshMorning(MQ).length, ui.freshMorning([...big, MQ[7]]).length,
  ], [8, 481]);
  const dups = ui.morningDuplicates([
    ...MQ,
    { account: 'sole_prop', morning_id: 'd1', number: '265372474', amount: 1749.4, doc_date: '2026-09-23', supplier_name: 'עיריית אשקלון', synced_at: AT, document_type: 320 },
    { account: 'sole_prop', morning_id: 'd2', number: '265372474', amount: 1749.4, doc_date: '2026-09-23', supplier_name: 'עיריית אשקלון', synced_at: AT, document_type: 20 },
    { account: 'company', morning_id: 'd3', number: '265372474', amount: 1749.4, doc_date: '2026-09-23', supplier_name: 'עיריית אשקלון', synced_at: AT },
    { account: 'sole_prop', morning_id: 'd4', number: '36724', amount: 390, doc_date: '2026-11-15', supplier_name: 'מיקה', synced_at: AT },
    { account: 'sole_prop', morning_id: 'd5', number: '36724', amount: 391, doc_date: '2026-11-15', supplier_name: 'מיקה', synced_at: AT },
    { account: 'sole_prop', morning_id: 'd6', number: '5', amount: 9, doc_date: '2026-10-01', synced_at: AT },
    { account: 'sole_prop', morning_id: 'd7', number: '5', amount: 9, doc_date: '2026-10-09', synced_at: AT },
    ...['80235', '80236', '80237'].map((n) => ({ account: 'sole_prop', morning_id: `s${n}`, number: n, amount: 5000, doc_date: '2026-09-30', synced_at: AT, document_type: 400 })),
    { account: 'company', morning_id: 'd8', number: '777', amount: 80, doc_date: '2026-11-01', supplier_name: 'נמחק', synced_at: '2026-11-30T09:00:00Z' },
  ]);
  check('"נראה כפול במורנינג": the same number + amount in one business, or an invoice and its receipt the same day — not another business, another amount, a short number on another day, three receipts, or a deleted row', dups.map((g) => [g.kind, g.account, g.rows.map((r) => r.morning_id).sort().join('+')]), [
    ['pair', 'sole_prop', 'q5+q6'], ['same', 'sole_prop', 'd1+d2'],
  ]);
}

{
  section('"הוואטסאפ לא מחובר למערכת" (2026-12-08, _shared/whatsappHealth.ts)');
  const wh = await loadModule('supabase/functions/_shared/whatsappHealth.ts', 'whhealth');
  const pp2 = await loadModule('supabase/functions/_shared/pushPrefs.ts', 'pushprefs2');
  const nc2 = await loadModule('src/lib/notificationCategories.js', 'notifcat2');
  const at = (s) => new Date(s);
  // 29.11.2026 was a Sunday: the last message 19:05, nothing until 08:00 on Monday.
  const lastIn = '2026-11-29T17:05:14Z';
  check('Green API: "authorized" / "starting" / unknown are not down; the rest are', ['authorized', 'starting', null, 'notAuthorized', 'blocked', 'sleepMode', 'yellowCard'].map(wh.isDownState), [false, false, false, true, true, true, true]);
  check('the silence counts Sunday–Thursday, checked 13:00–23:59 (the 3 hours inside 10:00–23:00)', [
    wh.silenceWatched(at('2026-11-29T10:59:00Z')), wh.silenceWatched(at('2026-11-29T11:00:00Z')), wh.silenceWatched(at('2026-11-29T21:00:00Z')),
    wh.silenceWatched(at('2026-11-29T21:59:00Z')), wh.silenceWatched(at('2026-11-29T22:00:00Z')),
    wh.silenceWatched(at('2026-12-04T12:00:00Z')), wh.silenceWatched(at('2026-12-05T12:00:00Z')),
  ], [false, true, true, true, false, false, false]);
  check('"19:05" today, "29.11 19:05" another day', [wh.whenText(lastIn, at('2026-11-29T21:00:00Z')), wh.whenText(lastIn, at('2026-11-30T06:00:00Z')), wh.whenText(null, at('2026-11-30T06:00:00Z'))], ['19:05', '29.11 19:05', '']);
  const d = (o) => wh.decideHealth({ state: 'authorized', lastIn, firstInAfter: null, prev: {}, ...o });
  check('29.11: quiet at 22:00 (under 3 hours), the alert at 23:00, once', [
    d({ now: at('2026-11-29T20:00:00Z') }).alert,
    d({ now: at('2026-11-29T21:00:00Z') }).alert?.kind,
    d({ now: at('2026-11-29T21:00:00Z') }).next,
    d({ now: at('2026-11-29T22:00:00Z'), prev: { down_since: '2026-11-29T21:00:00.000Z', last_in: lastIn, reason: 'silence' } }).alert,
  ], [null, 'down', { down_since: '2026-11-29T21:00:00.000Z', last_in: lastIn, reason: 'silence' }, null]);
  check('the alert\'s words', d({ now: at('2026-11-29T21:00:00Z') }).alert, { kind: 'down', title: 'הוואטסאפ לא מחובר למערכת', body: 'מ-19:05 לא נכנסות הודעות. מה שלקוחות וצוות כותבים לא מגיע למערכת. כדאי לבדוק בהגדרות ← אינטגרציות ← וואטסאפ.' });
  check('Green API says it is down: an alert at any hour, saying so', [
    d({ state: 'notAuthorized', now: at('2026-11-29T18:00:00Z') }).alert?.body.startsWith('מ-19:05 לא נכנסות הודעות (Green API: החיבור לא פעיל).'),
    d({ state: 'notAuthorized', now: at('2026-12-05T01:00:00Z') }).alert?.kind,
    d({ state: 'notAuthorized', now: at('2026-11-29T18:00:00Z') }).next.reason,
  ], [true, 'down', 'state']);
  const down = { down_since: '2026-11-29T21:00:00.000Z', last_in: lastIn, reason: 'silence' };
  check('not "back" at midnight just because the watched hours ended — only when a message comes in', [
    d({ now: at('2026-11-29T22:00:00Z'), prev: down }).alert,
    d({ now: at('2026-11-29T22:00:00Z'), prev: down }).next,
  ], [null, down]);
  check('back when a message comes in after the fall: the hours to look at on the phone, the state cleared', [
    d({ now: at('2026-11-30T07:00:00Z'), firstInAfter: '2026-11-30T06:00:30Z', prev: down }).alert,
    d({ now: at('2026-11-30T07:00:00Z'), firstInAfter: '2026-11-30T06:00:30Z', prev: down }).next,
  ], [{ kind: 'up', title: 'הוואטסאפ חזר לעבוד', body: 'בין 29.11 19:05 ל-08:00 הודעות לא נכנסו למערכת. כדאי לעבור בטלפון על מה שנכתב בזמן הזה.' }, {}]);
  check('still down while Green API says so, even if a message slipped in', d({ state: 'notAuthorized', now: at('2026-11-30T07:00:00Z'), firstInAfter: '2026-11-30T06:00:30Z', prev: down }).alert, null);
  check('no messages ever (a studio without WhatsApp traffic): no silence alert', wh.decideHealth({ state: 'authorized', lastIn: null, now: at('2026-11-29T21:00:00Z'), prev: {} }).alert, null);
  check('the push goes out even in the night window and under mute (once per fall)', [
    pp2.shouldNotify({}, 'connection', '23:00'), pp2.shouldNotify({ muteUntil: '2099-01-01T00:00:00Z' }, 'connection', '12:00'), pp2.shouldNotify({}, 'delivery', '23:00'),
  ], [true, true, false]);
  check('the bell: red when it falls, green when it is back, opens the WhatsApp settings', [
    nc2.connectionTone({ type: 'whatsapp_disconnected' }), nc2.connectionTone({ type: 'whatsapp_reconnected' }), nc2.connectionTone({ type: 'whatsapp_hot_lead' }),
    nc2.notificationEmoji('whatsapp_disconnected'), nc2.notificationEmoji('whatsapp_reconnected'), nc2.notificationTab('whatsapp_disconnected'), nc2.CONNECTION_SETTINGS_URL,
  ], ['down', 'up', null, '🔌', '✅', 'whatsapp', '/Settings?tab=integrations']);
}


{
  section('album reminder by year and month (2026-12-08)');
  const srv = await loadModule('supabase/functions/_shared/albumReminder.ts', 'albumreminder');
  const ui = await loadModule('src/lib/albumReminder.js', 'albumreminderui');
  check('the window and the engine send the same default text', ui.ALBUM_REMINDER_TEMPLATE, srv.ALBUM_REMINDER_TEMPLATE);
  check('the text has the album guide link', srv.ALBUM_REMINDER_TEMPLATE.includes('{albumGuideLink}'), true);
  const old = 'שלום {coupleNames}! 💕\nהאלבום שלכם מוכן 📸✨\n{studioName} 🖤';
  const edited = 'היי {coupleNames}\n{albumGuideLink}';
  check('the old saved text (no link) → the new one; an edited text with the link is kept; empty → new', [
    srv.pickAlbumReminderTemplate(old) === srv.ALBUM_REMINDER_TEMPLATE, srv.pickAlbumReminderTemplate(edited), srv.pickAlbumReminderTemplate(null) === srv.ALBUM_REMINDER_TEMPLATE,
    ui.pickAlbumReminderTemplate(old) === ui.ALBUM_REMINDER_TEMPLATE, ui.pickAlbumReminderTemplate(` ${edited} `),
  ], [true, edited, true, true, edited]);
  const ev = (o) => ({ id: 'e1', date: '2026-06-16', album_status: 'pending', phone_number: '050-1234567', ...o });
  const none = new Set();
  check('who did not do an album: past, not "נשלח", no album order, a phone', [
    srv.isAlbumReminderCandidate(ev(), none, '2026-12-08'),
    srv.isAlbumReminderCandidate(ev({ album_status: null }), none, '2026-12-08'),
    srv.isAlbumReminderCandidate(ev({ album_status: 'sent' }), none, '2026-12-08'),
    srv.isAlbumReminderCandidate(ev(), new Set(['e1']), '2026-12-08'),
    srv.isAlbumReminderCandidate(ev({ phone_number: '' }), none, '2026-12-08'),
    srv.isAlbumReminderCandidate(ev({ date: '2026-12-08' }), none, '2026-12-08'),
    srv.isAlbumReminderCandidate(ev({ date: '2026-12-20' }), none, '2026-12-08'),
    srv.isAlbumReminderCandidate(ev({ date: null }), none, '2026-12-08'),
  ], [true, true, false, false, false, false, false, false]);
  const p = (eventDate, o = {}) => ({ eventId: eventDate, name: 'זוג', eventDate, daysSinceEvent: 60, album_reminder_sent: false, ...o });
  const list = [p('2026-06-16'), p('2026-06-22'), p('2026-02-01'), p('2025-12-31'), p('2026-11-20', { daysSinceEvent: 18 })];
  check('the years, newest first', ui.reminderYears(list), [2026, 2025]);
  check('the chips: the whole year, then the months that have couples', ui.monthChips(list, 2026).map((c) => [c.label, c.count]),
    [['כל השנה', 4], ['פברואר', 1], ['יוני', 2], ['נובמבר', 1]]);
  check('a month / the whole year', [list.filter((x) => ui.inPeriod(x, 2026, 6)).length, list.filter((x) => ui.inPeriod(x, 2025, null)).length], [2, 1]);
  check('ticked: not reminded and a month passed', [
    ui.isDefaultSelected(p('2026-06-16')), ui.isDefaultSelected(p('2026-06-16', { album_reminder_sent: true })),
    ui.isDefaultSelected(p('2026-11-20', { daysSinceEvent: 29 })), ui.isDefaultSelected(p('2026-11-08', { daysSinceEvent: 30 })),
  ], [true, false, false, true]);
  check('the line under the name', [
    ui.reminderStatus(p('2026-06-16')).text,
    ui.reminderStatus(p('2026-11-20', { daysSinceEvent: 18 })).text,
    ui.reminderStatus(p('2026-06-30', { album_reminder_sent: true, album_reminder_sent_at: '2026-12-02T10:00:00Z' })).text,
    ui.reminderStatus(p('2026-06-30', { album_reminder_sent: true, album_reminder_sent_at: '2026-12-01T23:30:00Z', daysSinceEvent: 3 })).text,
  ], ['לא נשלחה תזכורת', 'עוד לא עבר חודש', 'תזכורת נשלחה ב-2.12', 'תזכורת נשלחה ב-2.12']);
  check('the date as the owner writes it', [ui.shortDate('2026-06-16'), ui.shortDate('2026-12-02T00:00:00'), ui.shortDate('')], ['16.6.2026', '2.12.2026', '']);
  check('the text with the couple\'s details (every {key}, twice too)', ui.renderReminder('היי {coupleNames} {coupleNames}\n{albumGuideLink}\n{nope}', { coupleNames: 'רוני ורז', albumGuideLink: 'https://x/album-guide/t?v=gallery' }),
    'היי רוני ורז רוני ורז\nhttps://x/album-guide/t?v=gallery\n{nope}');
  const ids = Array.from({ length: 60 }, (_, i) => i);
  check('sent 25 at a time (one engine call must answer within ~150s)', ui.chunks(ids).map((c) => c.length), [25, 25, 10]);
  check('the results of every call add up', ui.addResults(ui.addResults({}, { sent: 20, skipped: 5 }), { sent: 9, failed: 1 }), { sent: 29, failed: 1, skipped: 5 });
}

{
  section('Claude request after Sonnet 4.5 was retired (2026-12-08)');
  const an = await loadModule('supabase/functions/_shared/anthropic.ts', 'anthropic');
  const msgs = [{ role: 'user', content: 'מיטל ועדן 05.04.27' }];
  const body = an.buildClaudeRequestBody({ system: 's', messages: msgs });
  check('the model is the documented replacement, not the retired one', [body.model, an.DEFAULT_MODEL], ['claude-sonnet-5-5', 'claude-sonnet-5-5']);
  check('no temperature — Sonnet 5.5 answers 400 to a non-default one', 'temperature' in body, false);
  check('thinking kept short: effort low by default, medium when asked', [body.output_config, an.buildClaudeRequestBody({ system: 's', messages: msgs, effort: 'medium' }).output_config], [{ effort: 'low' }, { effort: 'medium' }]);
  check('room for thinking + the answer (1024 / 1200 asked → 4096; more kept)', [body.max_tokens, an.buildClaudeRequestBody({ system: 's', messages: msgs, maxTokens: 1200 }).max_tokens, an.buildClaudeRequestBody({ system: 's', messages: msgs, maxTokens: 8000 }).max_tokens], [4096, 4096, 8000]);
  check('no thinking field (adaptive by default; "disabled" is a 400 on this model)', 'thinking' in body, false);
  check('tools only when given', ['tools' in body, an.buildClaudeRequestBody({ system: 's', messages: msgs, tools: [{ name: 't' }] }).tools.length], [false, 1]);
  const saved = globalThis.Deno;
  globalThis.Deno = { env: { get: (k) => (k === 'ANTHROPIC_MODEL' ? 'claude-opus-5-5' : undefined) } };
  check('ANTHROPIC_MODEL secret still overrides the default', an.buildClaudeRequestBody({ system: 's', messages: msgs }).model, 'claude-opus-5-5');
  globalThis.Deno = saved;
}

{
  section('"ה-AI לא עונה" alert (2026-12-08)');
  const ah = await loadModule('supabase/functions/_shared/aiHealth.ts', 'aihealth');
  const an = await loadModule('supabase/functions/_shared/anthropic.ts', 'anthropic2');
  const nc = await loadModule('src/lib/notificationCategories.js', 'notifcats');
  check('why a call failed, from the status and the body', [
    an.claudeFailureKind(404), an.claudeFailureKind(401), an.claudeFailureKind(400, '{"error":{"message":"Your credit balance is too low to access the Anthropic API"}}'),
    an.claudeFailureKind(429), an.claudeFailureKind(529), an.claudeFailureKind(400, 'temperature'), an.claudeFailureKind(418),
  ], ['model_gone', 'bad_key', 'no_credit', 'rate_limit', 'overloaded', 'bad_request', 'other']);
  check('a thrown ClaudeApiError keeps its kind; anything else is "other"', [ah.failureOf(new an.ClaudeApiError('x', 'model_gone', 404)), ah.failureOf(new Error('x')), ah.failureOf(null)], ['model_gone', 'other', 'other']);
  const t0 = new Date('2026-11-30T19:10:00Z'); // 21:10 Israel
  const at = (min) => new Date(t0.getTime() + min * 60_000);
  let st = {};
  const step = (ok, min, error = 'model_gone') => { const r = ah.decideAiHealth({ ok, error, now: at(min), prev: st }); st = r.next; return r.alert?.kind ?? null; };
  check('all fine → nothing stored, nothing sent', [step(true, 0), JSON.stringify(st)], [null, '{}']);
  check('3 failures inside 10 minutes (a passing overload) → no alert yet', [step(false, 0), step(false, 1), step(false, 2), st.failures], [null, null, null, 3]);
  check('a 4th failure 10+ minutes after the first → "ה-AI לא עונה"', step(false, 12), 'down');
  const down = ah.decideAiHealth({ ok: false, error: 'model_gone', now: at(12), prev: { failures: 3, first_failed_at: t0.toISOString() } }).alert;
  check('the alert says since when, how many, why, and what it breaks', [down.title, down.body.includes('מ-21:10'), down.body.includes('4 ברצף'), down.body.includes('הוצא משימוש'), down.body.includes('לא שולח מחירונים')], ['ה-AI לא עונה', true, true, true, true]);
  check('still down the same day → no second alert', [step(false, 60), step(false, 600)], [null, null]);
  check('still down a day later → one more', step(false, 12 + 24 * 60), 'down');
  const upAlert = ah.decideAiHealth({ ok: true, now: at(13 + 24 * 60), prev: st }).alert;
  check('first success after an alert → "ה-AI חזר לעבוד", from when to look back', [step(true, 13 + 24 * 60), upAlert.title, upAlert.body.includes('מ-30.11 21:10'), JSON.stringify(st)], ['up', 'ה-AI חזר לעבוד', true, '{}']);
  st = {};
  check('a failure or two, then a success (no alert went out) → quietly reset', [step(false, 0, 'overloaded'), step(false, 15, 'overloaded'), step(true, 16), JSON.stringify(st)], [null, null, null, '{}']);
  check('bell icons: ⚠️ down, ✅ back', [nc.notificationEmoji('ai_failed'), nc.notificationEmoji('ai_recovered')], ['⚠️', '✅']);
}

{
  section('album "שינוי בחירה" (2026-12-08)');
  const sv = await loadModule('supabase/functions/_shared/albumChoice.ts', 'albumchoice_srv');
  const cl = await loadModule('src/lib/albumChoice.js', 'albumchoice_cli');
  const nc = await loadModule('src/lib/notificationCategories.js', 'notifcats_choice');
  const orders = {
    'never chosen (approved)': { workflow_status: 'approved', payment_status: 'unpaid' },
    'studio reopened, proof already sent': { workflow_status: 'approved', payment_status: 'transfer_pending_review', transfer_proof_file_key: 'x' },
    'chosen, waiting for payment': { workflow_status: 'awaiting_payment', payment_status: 'unpaid', transfer_proof_file_key: null, invoices_list: [] },
    'chosen, payment_status still empty': { workflow_status: 'awaiting_payment', payment_status: null },
    'transfer proof uploaded': { workflow_status: 'awaiting_payment', payment_status: 'transfer_pending_review', transfer_proof_file_key: 't/o/transfer-proof/1.jpg' },
    'invoice already issued': { workflow_status: 'awaiting_payment', payment_status: 'unpaid', invoices_list: [{ number: 1, amount: 1540 }] },
    'paid': { workflow_status: 'paid', payment_status: 'paid' },
    'in print': { workflow_status: 'in_print', payment_status: 'paid' },
    'still in review': { workflow_status: 'in_review', payment_status: 'unpaid' },
  };
  const want = [true, true, true, true, false, false, false, false, false];
  check('who may (re)choose — server', Object.values(orders).map(sv.canCoupleChangeChoice), want);
  check('who may (re)choose — couple page agrees', Object.values(orders).map(cl.canCoupleChangeChoice), want);
  // §12קפח: "רוצים לשלם אחרת?" — only on the payment page, until a proof, an invoice or the money is in.
  const payWant = [false, false, true, true, false, false, false, false, false];
  check('who may ask to pay in bit / cash — server and page', [Object.values(orders).map(sv.canChoosePayment), Object.values(orders).map(cl.canChoosePayment)], [payWant, payWant]);
  check('the same ways to pay on both sides', cl.PAYMENT_CHOICES, sv.PAYMENT_CHOICES);
  check('the studio sees the request until the order is paid', [
    cl.paymentChoiceText({ paymentChoice: 'bit', paymentStatus: 'unpaid' }), cl.paymentChoiceText({ paymentChoice: 'cash' }),
    cl.paymentChoiceText({ paymentChoice: 'bit', paymentStatus: 'paid' }), cl.paymentChoiceText({ paymentChoice: null }), cl.paymentChoiceText(null),
  ], ['ביקשו לשלם בביט', 'ביקשו לשלם במזומן', '', '', '']);
  check('the couple page reads camelCase too', [
    cl.canCoupleChangeChoice({ workflowStatus: 'awaiting_payment', paymentStatus: 'unpaid' }),
    cl.canCoupleChangeChoice({ workflowStatus: 'awaiting_payment', paymentStatus: 'unpaid', transferProofFileKey: 'x' }),
    cl.canCoupleChangeChoice({ workflowStatus: 'awaiting_payment', paymentStatus: 'unpaid', invoicesList: [{}] }),
  ], [true, false, false]);
  const phones = ['טובול', '', '   ', '050-1234567', '0501234567', '+972 50 123 4567', '972501234567', '501234567', '02-6234567', '12345', '050123456789'];
  const phoneWant = [sv.PHONE_INVALID, sv.PHONE_MISSING, sv.PHONE_MISSING, null, null, null, null, null, null, sv.PHONE_INVALID, sv.PHONE_INVALID];
  check('shipping phone — server ("טובול" no longer goes through)', phones.map(sv.shippingPhoneProblem), phoneWant);
  check('shipping phone — couple page agrees', phones.map(cl.shippingPhoneProblem), phoneWant);
  const engr = [[true, ''], [true, '   '], [true, 'זיו וטוהר'], [false, ''], [false, null]];
  const engrWant = [sv.ENGRAVING_TEXT_MISSING, sv.ENGRAVING_TEXT_MISSING, null, null, null];
  check('engraving on with no text — server', engr.map(([on, t]) => sv.engravingProblem(on, t)), engrWant);
  check('engraving on with no text — couple page agrees', engr.map(([on, t]) => cl.engravingProblem(on, t)), engrWant);
  check('same texts on both sides', [cl.PHONE_INVALID, cl.PHONE_MISSING, cl.ENGRAVING_TEXT_MISSING, cl.CHOICE_LOCKED], [sv.PHONE_INVALID, sv.PHONE_MISSING, sv.ENGRAVING_TEXT_MISSING, sv.CHOICE_LOCKED]);
  check('two lines picked → the second is needed too (page only)', [
    cl.engravingLinesProblem({ enabled: true, lines: 2, text: 'זיו וטוהר', textLine2: '' }),
    cl.engravingLinesProblem({ enabled: true, lines: 2, text: 'זיו וטוהר', textLine2: '12.06.2026' }),
    cl.engravingLinesProblem({ enabled: true, lines: 1, text: 'זיו וטוהר', textLine2: '' }),
    cl.engravingLinesProblem({ enabled: true, lines: 2, text: '', textLine2: 'x' }),
    cl.engravingLinesProblem({ enabled: false, lines: 2, text: '', textLine2: '' }),
  ], [cl.ENGRAVING_LINE2_MISSING, null, null, cl.ENGRAVING_TEXT_MISSING, null]);
  check('shipping back into the wizard from the order', [
    cl.shippingFromOrder({ shippingName: 'זיו', shippingPhone: '0501234567', shippingCity: 'חיפה', shippingStreet: 'הרצל 5', shippingNotes: 'קומה 2', shippingAddress: 'הרצל 5, חיפה' }),
    cl.shippingFromOrder({ shippingAddress: 'הרצל 5, חיפה' }),
    cl.shippingFromOrder(null),
  ], [
    { name: 'זיו', phone: '0501234567', city: 'חיפה', street: 'הרצל 5', notes: 'קומה 2' },
    { name: '', phone: '', city: '', street: 'הרצל 5, חיפה', notes: '' },
    { name: '', phone: '', city: '', street: '', notes: '' },
  ]);
  check('a change while waiting for payment lands under הזמנות אלבומים', [nc.navRouteForNotification('album_choice_changed'), nc.notificationTab('album_choice_changed')], ['/AlbumOrders', 'albums']);
  check('...and so does a request to pay another way', [nc.navRouteForNotification('album_payment_choice'), nc.notificationTab('album_payment_choice')], ['/AlbumOrders', 'albums']);
}

{
  section('bot: guest count read right (2026-12-08, Liraz)');
  const lx = await loadModule('supabase/functions/_shared/whatsappLeadExtract.ts', 'leadextract_guests');
  const answers = ['680', '600 מוזמנים', 'כ-300', 'בערך 250 איש', '350מוזמנים', '1,200', '‏680‏', '400 אורחים.', ' 300 '];
  check('a plain guest-count answer is read without the AI', answers.map((a) => lx.readGuestCountAnswer(a)?.count), [680, 600, 300, 250, 350, 1200, 680, 400, 300]);
  const notAnswers = ['18.11.27', '10/12', '2', 'מה?', '', null, 'אני אבדוק ואחזור', 'כתבתי', '12/2027', 'עדן על המים 300'];
  check('anything else goes to the AI (null here)', notAnswers.map((a) => lx.readGuestCountAnswer(a)), notAnswers.map(() => null));
  check('the AI is told what the bot asked — names only, then the answer', [
    lx.withQuestion('680', ['guestCount']),
    lx.withQuestion('680', []),
    lx.withQuestion('680', undefined),
    lx.withQuestion('לירז ואלמוג\n680', ['coupleNames', 'guestCount']),
  ], [
    'הסטודיו שאל את הלקוח: כמה מוזמנים?\nתשובת הלקוח:\n680',
    '680',
    '680',
    'הסטודיו שאל את הלקוח: השמות שלכם, כמה מוזמנים?\nתשובת הלקוח:\nלירז ואלמוג\n680',
  ]);
  // Ranges (2026-12-29, the owner): what 9 couples really wrote, and were asked again.
  const range = (t) => { const r = lx.findGuestRange(t); return r && [r.count, r.text]; };
  check('a range inside a whole message is a full answer', [
    'רומי ויהונתן\n18.8.27\nקולוניה רחובות\n400-450 שיגיעו',
    'אשמח לקבל הצעת מחיר לחתונה ב18.8.27 בקולוניה ברחובות, בין 400-450 אורחים',
    'סימונה סופיצאייב ודניאל חזן\n1.6.2027\nהרמוניה בגן\nבערךך 450-550 מוזמנים',
    'אמילי סטלמך ואופק שרון\n19/9/27\nשבע בתל אביב\n220-250',
    'נוי גלאם\nלידור לזימי\n\nבערך 200-250',
    'בר ונועם סיטון\n20.5\nחוות עמק איילון\n200-250',
    'שיר ואפרים \n16/4\nקולוניה ברחובות\n300-400',
    'עדן ואושר\n24.11.2027\nעדיה - יבנה\n500-600',
    'אביתר ונועה \n7.4.27\nחצר נצר \nסביבות 450-500',
    'מתן הודיה \nבאר שבע \n550-500',
    'לירז ואלמוג\n18.11.27\nעדן על המים \n680 מוזמנים מעריכים 450-500 אורחים',
    'יעל ואורי / 5.6.27 / גן ורדים / בין 200 ל-300',
    'תקווה וישראל\n14.4.27\nאשדוד\n600-700~',
    'בערך 250/300 🙏',
    'יש 850 מוזמנים בערך, יגיעו בין 500-600 לדעתי',
  ].map(range), [[425, '400-450'], [425, '400-450'], [500, '450-550'], [235, '220-250'], [225, '200-250'], [225, '200-250'], [350, '300-400'], [550, '500-600'], [475, '450-500'], [525, '550-500'], [680, null], [250, '200-300'], [650, '600-700'], [275, '250-300'], [850, null]]);
  check('a range as the whole answer', ['220-250', '200/250', 'בין 200 ל-300', '300 עד 500', 'בערך 450-550', '200 או 250', 'מ-200 עד 250', '50-70', '400-450 שיגיעו', '1,000-1,200', '22-250'].map((t) => lx.readGuestCountAnswer(t)?.text),
    ['220-250', '200-250', '200-300', '300-500', '450-550', '200-250', '200-250', '50-70', '400-450', '1000-1200', '22-250']);
  check('dates, hours, phones and prices are never a guest range', [
    '18/11/27', '18-11-2027', '2026-2027', 'ב-12/2027', '24/06', '10-11', 'בשעות 17:00-19:00', '052-833-7383', '050-1234567', 'תקציב 5000-6000', 'תקציב 3000-4000', '300-400 תמונות', '100-150 שקל', '100-150₪', '27.10-300', '📎 64b43321-d863-4204-a204-b6b053bb7cd8.jpg', '', null,
  ].map(range), Array(18).fill(null));
  check('the words stay with their number', [
    lx.mergeDetails({ guestCount: 300 }, { ...lx.EMPTY_DETAILS, guestCount: 235, guestText: '220-250' }).guestText,
    lx.mergeDetails({ guestCount: null, guestText: null }, { ...lx.EMPTY_DETAILS, guestCount: 235, guestText: '220-250' }).guestText,
    lx.mergeDetails({ guestCount: 235, guestText: '220-250' }, lx.EMPTY_DETAILS).guestText,
  ], [null, '220-250', '220-250']);
  check('the guests are asked once: only them missing, and already asked', [
    lx.guestsAskedEnough(['guestCount'], 'PARTIAL_DETAILS'), lx.guestsAskedEnough(['guestCount'], 'AWAITING_DETAILS'),
    lx.guestsAskedEnough(['venue', 'guestCount'], 'PARTIAL_DETAILS'), lx.guestsAskedEnough([], 'PARTIAL_DETAILS'),
  ], [true, false, false, false]);
  check('someone who says it is off gets no price list', ['כבר סגרנו עם צלם', 'לא רלוונטי תודה', 'מצאנו צלם', 'כתבתי', 'עוד לא יודעים', 'סגרנו אולם'].map(lx.saysNotInterested), [true, true, true, false, false, false]);
  const liraz = { coupleNames: 'לירז ואלמוג', eventDate: '2027-11-18', venue: 'עדן על המים', guestCount: null };
  check('what is missing, by key (Liraz after her first answer: only the guests)', [
    lx.missingFieldKeys(liraz),
    lx.missingFieldKeys({ ...liraz, guestCount: 680 }),
    lx.missingFieldKeys({}, ['coupleNames', 'eventDate']),
    lx.missingFields(liraz),
  ], [['guestCount'], [], ['coupleNames', 'eventDate'], ['כמה מוזמנים']]);
  // The request the extractor sends: the question line goes in, and the reply is read as before.
  const realFetch = globalThis.fetch;
  let sent = null;
  globalThis.fetch = async (_url, opts = {}) => {
    sent = JSON.parse(opts.body);
    return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"couple_names":null,"event_date_raw":null,"venue":null,"guest_count":680}' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const r = await lx.extractLeadDetails('680', 'test-key', new Date('2026-12-08T12:00:00Z'), { askedFor: ['guestCount'] });
    check('the extractor sends the question with the answer, and reads 680', [sent.messages[0].content, r.details.guestCount, r.failed], ['הסטודיו שאל את הלקוח: כמה מוזמנים?\nתשובת הלקוח:\n680', 680, false]);
    globalThis.fetch = async () => new Response(JSON.stringify({ content: [{ type: 'text', text: '{"couple_names":"א וב","event_date_raw":null,"venue":null,"guest_count":"200-300"}' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    const words = await lx.extractLeadDetails('מאתיים עד שלוש מאות', 'test-key', new Date('2026-12-29T12:00:00Z'));
    check('a range in words, as the AI returns it', [words.details.guestCount, words.details.guestText], [250, '200-300']);
    check('the prompt now says: invited over expected attendance', sent.system.includes('680 מוזמנים מעריכים 450-500 אורחים" -> 680'), true);
  } finally {
    globalThis.fetch = realFetch;
  }
}

{
  section('album enlargements: the original only, preview + print link (2026-12-09)');
  const en = await loadModule('src/lib/albumEnlargement.js', 'album_enlargement');
  const pd = await loadModule('src/lib/albumPrintDetails.js', 'album_printdetails_enl');
  // A JPEG head: SOI, a 1000-byte EXIF block, a fill byte, then the frame header (SOF0 / SOF2) with height, width.
  const jpeg = (marker, w, h) => {
    const exif = new Uint8Array(1002); exif.set([0xff, 0xe1, (1000 >> 8) & 0xff, 1000 & 0xff]);
    const sof = new Uint8Array([0xff, 0xff, marker, 0x00, 0x11, 0x08, (h >> 8) & 0xff, h & 0xff, (w >> 8) & 0xff, w & 0xff, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const out = new Uint8Array(2 + exif.length + sof.length);
    out.set([0xff, 0xd8]); out.set(exif, 2); out.set(sof, 2 + exif.length);
    return out;
  };
  const png = (w, h) => {
    const b = new Uint8Array(33); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    const v = new DataView(b.buffer); v.setUint32(16, w); v.setUint32(20, h);
    return b;
  };
  check('pixel size from the file head (JPEG after EXIF, progressive JPEG, PNG, not an image)', [
    en.pixelSizeFromBytes(jpeg(0xc0, 6000, 4000)),
    en.pixelSizeFromBytes(jpeg(0xc2, 1080, 1350)),
    en.pixelSizeFromBytes(png(3600, 2400)),
    en.pixelSizeFromBytes(new TextEncoder().encode('not an image at all, just some text here')),
  ], [{ width: 6000, height: 4000 }, { width: 1080, height: 1350 }, { width: 3600, height: 2400 }, null]);
  check('readImageSize reads a Blob the same way', await en.readImageSize(new Blob([jpeg(0xc0, 4000, 6000)])), { width: 4000, height: 6000 });
  const problem = (w, h) => en.enlargementFileProblem(w ? { width: w, height: h } : null, 'IMG_1.jpeg');
  check('which files are refused (long side under 3000, or unreadable)', [
    problem(6000, 4000), problem(4000, 6000), problem(3000, 2000), problem(2999, 2000), problem(1080, 1350) !== null, problem(null) !== null,
  ], [null, null, null, problem(2999, 2000), true, true]);
  check('the refusal says why and what to do', [
    problem(1080, 1350).includes('קטן מדי להגדלה (\u20661080×1350\u2069)'),
    problem(1080, 1350).includes('הקובץ המקורי מהגלריה'),
    problem(null).includes('JPG'),
    en.MIN_ENLARGEMENT_LONG_SIDE,
  ], [true, true, true, 3000]);
  // album-portal createAddonUploadUrl keeps [a-zA-Z0-9._-] and stores `${Date.now()}-${fileName}`: the size survives.
  const { readFileSync } = await import('node:fs');
  const portal = readFileSync(resolve(repoRoot, 'supabase/functions/album-portal/index.ts'), 'utf8');
  const addonBlock = portal.slice(portal.indexOf("action === 'createAddonUploadUrl'"), portal.indexOf("action === 'createTransferProofUploadUrl'"));
  check('album-portal still names add-on files the way the size is read back', [
    addonBlock.includes(".replace(/[^a-zA-Z0-9._-]/g, '_')"),
    addonBlock.includes('/addons/${addonRow.id}/${Date.now()}-${fileName}'),
  ], [true, true]);
  const stored = (name) => `t/o/addons/a/1796000000000-${name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  check('the size rides in the stored name (Hebrew names too); old files have none', [
    en.sizeFromKey(stored(en.uploadNameWithSize({ width: 6000, height: 4000 }, 'IMG_3258.jpeg'))),
    en.sizeFromKey(stored(en.uploadNameWithSize({ width: 3600, height: 2400 }, 'הגדלה שלנו.jpg'))),
    en.sizeFromKey('t/o/addons/a/1795430917436-IMG_3258.jpeg'),
    en.sizeFromKey('t/o/addons/a/1793545319646-8fa5a732-a59a-416f-87fc-3b12dd9dcd7b.jpeg'),
  ], [{ width: 6000, height: 4000 }, { width: 3600, height: 2400 }, null, null]);
  const key = 't/o/addons/a/1795430917436-IMG_3258.jpeg';
  const names = ['1795430917436-IMG_3258.jpeg', '1795430917436-IMG_3258.jpeg.thumb-1080x1350.jpg', '11795430917436-IMG_3258.jpeg.thumb-9x9.jpg', '1796000000000-6000x4000-a.jpg'];
  check('the studio preview sits next to the original and is found again (with the size it measured)', [
    en.thumbKeyFor(key, { width: 1080, height: 1350 }),
    en.thumbKeyFor(key, null),
    en.findThumbName(names, key),
    en.sizeFromThumbName(en.findThumbName(names, key)),
    en.findThumbName(names, 't/o/addons/a/1796000000000-6000x4000-a.jpg'),
    en.isThumbName('x.jpg'),
  ], [`${key}.thumb-1080x1350.jpg`, `${key}.thumb.jpg`, '1795430917436-IMG_3258.jpeg.thumb-1080x1350.jpg', { width: 1080, height: 1350 }, null, false]);
  // §12קפז: a photo picked from the couple's gallery — named by the gallery Worker, read back here.
  const gp = await loadModule('gallery-worker/worker/enlargements.ts', 'gallery_enlargements');
  const pickedKey = `t/o/addons/a/${gp.pickedName(1796000000000, [4000, 6000], 'צילומי חוץ', 'IMG_12.jpg')}`;
  check('a picked photo: its set, name and size come back from the stored name; an uploaded one has none', [
    en.fromGallery(pickedKey), en.sizeFromKey(pickedKey), en.fromGallery(`t/o/addons/a/${gp.pickedName(1, [6000, 4000], '', 'a.jpg')}`), en.fromGallery('t/o/addons/a/1796000000000-6000x4000-a.jpg'),
    /^[\w/!.*'() &$@=;:+,?-]+$/.test(pickedKey),
  ], [{ set: 'צילומי חוץ', name: 'IMG_12.jpg' }, { width: 4000, height: 6000 }, { set: '', name: 'a.jpg' }, null, true]);
  check('the gallery Worker keeps the same smallest size', gp.MIN_LONG_SIDE, en.MIN_ENLARGEMENT_LONG_SIDE);
  const ac = await loadModule('supabase/functions/_shared/albumChoice.ts', 'album_choice_enl');
  const states = ['approved', 'product_selected', 'awaiting_payment', 'in_review', 'in_print', 'completed'].flatMap((w) => ['unpaid', 'paid', ''].flatMap((p) => [false, true].flatMap((proof) => [0, 1].map((inv) => [w, p, proof, inv]))));
  check('...and lets the couple pick exactly when they may change their choice', states.filter(([w, p, proof, inv]) =>
    gp.choiceOpen({ workflowStatus: w, paymentStatus: p, proof, invoices: inv }) !== ac.canCoupleChangeChoice({ workflow_status: w, payment_status: p, transfer_proof_file_key: proof ? 'x' : null, invoices_list: inv ? [{}] : [] })), []);
  const pick = await loadModule('src/lib/galleryPick.js', 'gallery_pick');
  const tabs = pick.pickerTabs([{ id: 'g1', gen: 7, thumbsToken: 'a+b', sets: [{ id: 's2', name: 'טיזר' }, { id: 's1', name: 'משפחות' }, { id: 's9', name: 'ריק' }], photos: [{ key: 'k1', set: 's1', ar: 0.667 }, { key: 'k2', set: '' }, { key: 'k3', set: 's2', ar: 1.5 }] }], 'https://g');
  check('the picker: the gallery\'s sets in their order, photos in no set at the end', tabs.map((x) => [x.name, x.photos.map((p) => p.key)]), [['טיזר', ['k3']], ['משפחות', ['k1']], ['תמונות נוספות', ['k2']]]);
  check('...a small preview by the gallery\'s generation', tabs[1].photos[0].src, 'https://g/api/photos/g1/v7/k1?s=m&pt=a%2Bb');
  check('...a gallery without sets is one tab', pick.pickerTabs([{ id: 'g', sets: [], photos: [{ key: 'k', set: '' }] }], '').map((x) => x.name), ['כל התמונות']);
  check('quality label for the studio', [en.enlargementQuality({ width: 6000, height: 4000 }), en.enlargementQuality({ width: 1080, height: 1350 }), en.enlargementQuality(null)], ['ok', 'small', 'unknown']);
  check('the print shop file name: couple - add-on (50/70 → 50x70), numbered only when several', [
    en.printFileName({ coupleName: 'זיו וטוהר', addonName: 'הגדלה זכוכית 50/70', key }),
    en.printFileName({ coupleName: 'זיו וטוהר', addonName: 'הגדלה קנבס 40/60', index: 1, count: 2, key: 't/o/addons/a/1-6000x4000-x.PNG' }),
    en.printFileName({ coupleName: '', addonName: '', key: 't/o/addons/a/1-noext' }),
  ], ['זיו וטוהר - הגדלה זכוכית 50x70.jpeg', 'זיו וטוהר - הגדלה קנבס 40x60 - 2.png', 'הגדלה.jpg']);
  const msg = en.printShopMessage({
    coupleName: 'זיו וטוהר', dateText: '03/09/2026', days: 30,
    items: [
      { addonName: 'הגדלה זכוכית 50/70', quantity: 1, links: ['https://x/1'] },
      { addonName: 'הגדלה קנבס 40/60', quantity: 2, links: ['https://x/2'] },
      { addonName: 'הגדלה קנבס 30/45', quantity: 2, links: ['https://x/3', 'https://x/4'] },
    ],
  });
  check('the message for the print shop', msg.split('\n'), [
    'הגדלות — זיו וטוהר (03/09/2026)', '',
    '1. הגדלה זכוכית 50/70', 'https://x/1',
    '2. הגדלה קנבס 40/60 × 2 (אותה תמונה לכולן)', 'https://x/2',
    '3. הגדלה קנבס 30/45 × 2 — תמונה 1 מתוך 2', 'https://x/3',
    '4. הגדלה קנבס 30/45 × 2 — תמונה 2 מתוך 2', 'https://x/4',
    '', 'הקבצים באיכות מלאה. הקישורים פעילים 30 יום.',
  ]);
  check('the download name is added encoded once (supabase-js encodes its own option twice)', [
    en.withDownloadName('https://x/sign/a.jpg?token=T', 'זיו - הגדלה 50x70.jpg'),
    decodeURIComponent(en.withDownloadName('https://x/a.jpg', 'זיו - 1.jpg').split('download=')[1]),
  ], ['https://x/sign/a.jpg?token=T&download=%D7%96%D7%99%D7%95%20-%20%D7%94%D7%92%D7%93%D7%9C%D7%94%2050x70.jpg', 'זיו - 1.jpg']);
  check('"נשלחו להדפסה" holds in_print / delivered / completed only', ['in_print', 'delivered', 'completed', 'paid', 'awaiting_payment', 'in_review', undefined].map((w) => pd.isSentToPrint({ workflowStatus: w })), [true, true, true, false, false, false, false]);
}

{
  section('gallery editor: as wide as the screen, new galleries by file name, a photo big (2026-12-10)');
  const pp = await loadModule('src/lib/photoProcessingPlan.js', 'pp_fresh');
  const { readFileSync } = await import('node:fs');
  const read = (f) => readFileSync(resolve(repoRoot, f), 'utf8');
  check('a new list (nothing read, no order chosen) starts by file name; a list read before, or with an order, is left as is', [
    pp.isFreshList({ items: [{ key: 'a' }, { key: 'b', ar: 1.5 }] }),
    pp.isFreshList({ items: [{ key: 'a' }, { key: 'b', label: '' }] }),
    pp.isFreshList({ timeOrder: true, items: [{ key: 'a' }] }),
    pp.isFreshList({ timeOrder: false, items: [{ key: 'a' }] }),
    pp.isFreshList({ items: [] }), pp.isFreshList(null),
  ], [true, false, false, false, false, false]);
  const proc = read('src/lib/photoProcessing.js');
  check('the background job saves "by file name" before it measures and reads the capture times', [
    /if \(isFreshList\(job\.data\)\) await save\(job, \{ timeOrder: false \}\);\s*await measure\(job\);/.test(proc),
  ], [true]);
  const ed = read('src/components/films/PhotosEditor.jsx');
  const form = read('src/pages/films/FilmsGalleryForm.jsx');
  check('a double click opens the photo big; the set keys wait while it is open; the form and the editor have no width cap', [
    /onDoubleClick=\{\(\) => setViewKey\(p\.key\)\}/.test(ed),
    /keyHandler\.current = \(e\) => \{[^}]*if \(viewKey\) return;/.test(ed),
    /<PhotoViewer[\s\S]*onCover=\{async \(key\) => \{\s*const d = await save\(\{ cover: key \}\);/.test(ed),
    /max-w-(4xl|6xl)/.test(form),
  ], [true, true, true, false]);
}

{
  section('the photographers\' upload page: what may go up, where, and the studio\'s side (2026-12-24)');
  const pp = await loadModule('supabase/functions/_shared/photographerPortal.ts', 'pp122');
  const ef = await loadModule('supabase/functions/_shared/eventFolder.ts', 'ef122');
  const nm = await loadModule('gallery-worker/shared/names.ts', 'nm122');
  const team = [{ role: 'photographer1', staffMemberName: 'יריב' }, { role: 'photographer2', staffMemberName: 'איילון ' }, { role: 'editor', staffMemberName: 'דרור' }];
  check('whose event: a photographer of it by name (spaces aside), nobody else — not its editor', [
    pp.shooterRole(team, 'יריב'), pp.shooterRole(team, 'איילון'), pp.shooterRole(team, 'דרור'), pp.shooterRole(team, ''), pp.shooterRole(null, 'יריב'),
  ], ['photographer1', 'photographer2', null, null, null]);
  check('a photo: an image by its ending (the type is ours), a real size, a plain name', [
    pp.cleanPhoto({ name: 'A.JPG', dir: ['חופה'], size: 5 }), pp.cleanPhoto({ name: 'a.exe', size: 5 }), pp.cleanPhoto({ name: '../a.jpg', size: 5 }), pp.cleanPhoto({ name: 'a.jpg', size: 0 }),
    pp.cleanPhoto({ name: 'a.jpg', size: pp.MAX_PHOTO_BYTES + 1 }), pp.cleanPhoto({ name: '.a.jpg', size: 5 }), pp.cleanPhoto(null),
  ], [{ name: 'A.JPG', dir: ['חופה'], size: 5, type: 'image/jpeg' }, null, null, null, null, null, null]);
  check('a folder: two levels at most, no slashes, no dots', [
    pp.cleanDir(['א', 'ב']), pp.cleanDir(undefined), pp.cleanDir(['א', 'ב', 'ג']), pp.cleanDir(['א/ב']), pp.cleanDir(['..']), pp.cleanDir(['']), pp.cleanDir('א'),
  ], [['א', 'ב'], [], null, null, null, null, null]);
  const names = ['ויקה ואיליה', 'דניאל וסבינה', 'רונית ודניאל וייס', 'דן ובר', 'שירה & רון', 'משפחת וקנין', '  דנה   ורון ', ''];
  const plan = await loadModule('src/lib/driveUploadPlan.js', 'du122');
  check('the event\'s folder has the very name the gallery page gives it', names.map((n) => ef.eventFolderName(n, '2026-11-01')), names.map((n) => plan.galleryFolderName(nm.withAmpersand(n), '2026-11-01')));
  const seen = pp.portalEvent({ id: 'e', date: '2027-01-06', couple_names: 'דן ובר', venue: 'סרה', phone_number: '0521234567', total_amount_gross: 12000, team, photographer1_done: true }, 'photographer1', null);
  check('what he sees of an event: no phone, no price, no team', [Object.keys(seen), seen.state, pp.portalEvent({ team }, 'photographer1', { photo_count: 0 }).state, pp.portalEvent({ team }, 'photographer1', { photo_count: 9, finished_at: 'x' }).state], [
    ['id', 'date', 'coupleNames', 'venue', 'state', 'count', 'finishedAt'], 'received', 'started', 'uploaded']);
  const al = { name: 'יריב', couple: 'דן ובר', date: '2027-01-06', count: 1300, added: 1300, first: true, waitingFor: 'אני (דניאל)', gallery: 'none' };
  check('the alert: who, how many, whose, who is still missing; photos added to a gallery that exists', [pp.finishAlert(al), pp.finishAlert({ ...al, first: false, added: 1, waitingFor: '', gallery: 'same' })], [
    { title: '📸 יריב סיים להעלות 1,300 תמונות של דן ובר', body: '6.1 · דניאל עוד לא העלה · אפשר ליצור גלריה בעמוד הגלריות' },
    { title: '📸 יריב הוסיף תמונה אחת של דן ובר', body: '6.1 · יש כבר גלריה: פותחים אותה ולוחצים "טעינה מחדש"' },
  ]);
  check('which gallery the event has: none / from this folder / empty / from another link (its "טעינה מחדש" would not bring them)', [
    pp.galleryState(null, 'FID'), pp.galleryState({ folder_url: 'https://drive.google.com/drive/folders/FID', photo_count: 9 }, 'FID'), pp.galleryState({ folder_url: null, photo_count: 0 }, 'FID'),
    pp.galleryState({ folder_url: 'https://www.dropbox.com/x', photo_count: 9 }, 'FID'), pp.finishAlert({ ...al, gallery: 'other' }).body.includes('לא בתוכה'), pp.finishAlert({ ...al, gallery: 'empty' }).body.includes('לפח'),
  ], ['none', 'same', 'empty', 'other', true, true]);
  const half = { photo_count: 9, finished_at: '2027-01-08T10:00:00.5+00:00', last_upload_at: '2027-01-08T12:00:00+00:00' };
  check('photos added after he finished, stopped half way: "לא הסתיימה" again', [pp.portalEvent({ team }, 'photographer1', half).state, pp.portalEvent({ team }, 'photographer1', { ...half, last_upload_at: half.finished_at }).state], ['started', 'uploaded']);
  const pl = await loadModule('src/lib/photographerPlan.js', 'pl122');
  check('a deep folder fits: two levels in his folder (three with it, as the gallery reads)', [pl.fitDir(['א', 'ב', 'ג', 'ד']), pl.fitDir(['א']), pl.fitDir([]), pl.MAX_DIRS === pp.MAX_DIRS, pl.MAX_PHOTO_BYTES === pp.MAX_PHOTO_BYTES, pp.MAX_DIRS + 1 === plan.READ_DEPTH], [['א', 'ב - ג - ד'], ['א'], [], true, true, true]);
  const f = (path, size = 10) => ({ path, size });
  const ps = pl.planShooter([f('ח/a.jpg'), f('ח/b.jpg', 0), f('ח/c.CR3'), f('ח/d.nef'), f('ח/note.txt')]);
  check('RAW, empty and other files stay out, in words', [ps.count, ps.raw, ps.bad, pl.leftOutText(ps), pl.leftOutText(pl.planShooter([f('a.jpg')])), pl.leftOutText(null)], [1, 2, 1, '2 קובצי RAW לא יעלו, רק תמונות מוכנות (JPG) · 2 קבצים שאינם תמונות לא יעלו', '', '']);
  const placed = pl.placeFiles(pl.planShooter([f('ח/a.jpg', 10), f('ח/b.jpg', 20), f('ח/c.jpg', 30), f('a.jpg', 10)]).files, [{ d: 'ח', n: 'a.jpg', s: 10 }, { d: 'ח', n: 'B.jpg', s: 99 }, { d: 'ח', n: 'c.jpg', s: 1 }, { d: 'ח', n: 'c (2).jpg', s: 30 }]);
  check('going on: the same name and size is there already; the same name with another size is another photo', placed.map((x) => `${x.dir.join('/')}/${x.name}:${x.there}`), ['ח/a.jpg:true', 'ח/b (2).jpg:false', 'ח/c (2).jpg:true', '/a.jpg:false']);
  const up = await loadModule('src/lib/galleryUploads.js', 'gu122');
  const gm = await loadModule('src/lib/galleryMissing.js', 'gm122');
  const u = (done1, done2) => up.uploadsOf({ team, photographer1_done: done1, photographer2_done: done2 }, 'photos');
  const row = (role, name, n, fin) => ({ role, photographer_name: name, photo_count: n, total_bytes: n * 10, finished_at: fin, event_folder_id: 'F' });
  const one = gm.shooterUploads(u(true, false), [row('photographer1', 'יריב', 1300, 'x')]);
  const two = gm.shooterUploads(u(true, true), [row('photographer1', 'יריב', 1300, 'x'), row('photographer2', 'איילון', 900, 'y')]);
  check('the red row: each photographer\'s count, who is missing, and when a gallery can be made', [
    one.people.map(gm.shooterText), one.missing, one.ready, two.missing, two.ready, gm.shooterUploads(u(false, false), []),
    gm.shooterUploads(u(false, false), [row('photographer2', 'איילון', 0, null)]).ready, gm.shooterUploads(u(true, true), [row('photographer2', 'איילון', 5, 'x')]).people.map(gm.shooterText),
  ], [['1,300 תמונות', 'עוד לא העלה'], ['איילון'], { count: 1300, bytes: 13000, folderId: 'F' }, [], { count: 2200, bytes: 22000, folderId: 'F' }, null, null, ['החומרים אצלך', '5 תמונות']]);
  const more = gm.shooterUploads(u(true, true), [{ ...row('photographer1', 'יריב', 1300, half.finished_at), last_upload_at: half.last_upload_at }, row('photographer2', 'איילון', 900, half.finished_at)]);
  check('and on the red row: "מוסיף עוד", asked before a gallery is made without the rest', [more.people.map(gm.shooterText), more.missing, more.ready.count], [['1,300 תמונות, מוסיף עוד', '900 תמונות'], ['יריב'], 2200]);
  const odd = pl.planShooter([f('ח/ a\\b.jpg'), f('ח/c\u0007.jpg')]).files;
  check('a name the server would refuse is mended before it goes', [odd.map((x) => x.name).sort(), odd.every((x) => pp.cleanPhoto(x))], [['a-b.jpg', 'c-.jpg'], true]);
  const nc = await loadModule('src/lib/notificationCategories.js', 'nc122');
  check('the alerts lead to the galleries, in the staff tab', ['staff_photos_uploaded', 'staff_photos_problem'].map((x) => [nc.navRouteForNotification(x), nc.notificationTab(x), nc.notificationEmoji(x)]), [['/photos', 'staff', '📸'], ['/photos', 'staff', '⚠️']]);
  const { readFileSync } = await import('node:fs');
  const fn = readFileSync(resolve(repoRoot, 'supabase/functions/photographer-portal/index.ts'), 'utf8');
  const sql = readFileSync(resolve(repoRoot, 'supabase/migrations/0122_photographer_uploads.sql'), 'utf8');
  check('the Drive token is never in an answer, nothing is deleted, and the new table grants explicitly', [
    /jsonResponse\([^)]*(token|access)\b/i.test(fn), /'DELETE'|trashed: true/.test(fn), /grant select, insert, update, delete on public\.photographer_uploads to service_role/.test(sql), /grant select on public\.photographer_uploads to authenticated/.test(sql),
  ], [false, false, true, true]);
}

{
  section('the price list text goes without the link card; every other bot message keeps it (2026-12-26)');
  const bs = await loadModule('supabase/functions/_shared/whatsappBotSend.ts', 'botsendcard');
  const rows = {
    app_settings: [{ key: 'whatsapp_gateway_url', value: 'https://green.test' }, { key: 'whatsapp_instance_id', value: '1' }],
    tenant_secrets: [{ key: 'whatsapp_api_key', value: 'k' }],
  };
  const db = { from: (table) => {
    const q = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? (ok) => ok({ data: rows[table] ?? [], error: null }) : () => q) });
    return q;
  } };
  const realFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, opts = {}) => {
    sent.push({ method: String(url).match(/waInstance1\/(\w+)\//)?.[1], body: JSON.parse(opts.body) });
    return new Response(JSON.stringify({ idMessage: `m${sent.length}` }), { status: 200 });
  };
  const text = 'מחירון 2027\nhttps://www.instagram.com/avira_weddings/';
  const who = { tenantId: 't', conversationId: 'c', phone: '0500000000' };
  const run = async (fn) => {
    sent.length = 0;
    const r = await fn();
    return [r.sent, sent.map((x) => [x.method, x.body.linkPreview, x.body.message ?? x.body.fileName])];
  };
  try {
    const list = { pricelistUrl: 'https://x.test/list.pdf', pricelistText: text, pricelistFileName: 'מחירון' };
    const expected = [true, [['sendFileByUrl', undefined, 'מחירון.pdf'], ['sendMessage', false, text]]];
    check('the live answer: the PDF, then the same text with no card', await run(() => bs.sendPricelist(db, { ...who, ...list })), expected);
    check('the same when it waited for the morning, or was sent from the chat button', await run(() => bs.executeSends(db, { ...who, kind: 'pricelist', sends: bs.composeSends('pricelist', list) })), expected);
    check('a greeting and a question keep the card', [
      await run(() => bs.sendBotMessage(db, { ...who, kind: 'greeting', text: 'שלום' })),
      await run(() => bs.executeSends(db, { ...who, kind: 'question', sends: bs.composeSends('question', { text: 'מתי?' }) })),
    ], [[true, [['sendMessage', true, 'שלום']]], [true, [['sendMessage', true, 'מתי?']]]]);
  } finally {
    globalThis.fetch = realFetch;
  }
}

{
  section('the link card on the couple\'s message: only the studio\'s own gallery (2026-12-26)');
  const gl = await loadModule('supabase/functions/_shared/galleryLinkMessage.ts', 'gl170');
  const base = 'https://gallery.avira-studio.com';
  const own = `${base}/avira/abc123`;
  const guide = 'https://new.avira-studio.com/album-guide/t?v=gallery';
  const vars = { names: 'א', link: own, expires: '1.1.2027', album_guide_link: guide };
  check('the gallery message, default and own words (the guide after it)', [
    gl.hasGalleryCard(gl.renderGalleryLink('', vars), base), gl.hasGalleryCard(gl.renderGalleryLink('היי\n{{link}}\n{{album_guide_link}}', vars), `${base}/`),
  ], [true, true]);
  check('no card: Pixieset, another link first, a look-alike address, no link, no base', [
    gl.hasGalleryCard('https://aviramedia.pixieset.com/x/', base), gl.hasGalleryCard(`${guide}\n${own}`, base),
    gl.hasGalleryCard('https://gallery.avira-studio.com.evil.test/a', base), gl.hasGalleryCard('שלום', base), gl.hasGalleryCard(own, ''),
  ], [false, false, false, false, false]);
  const { readFileSync } = await import('node:fs');
  const fn = readFileSync(resolve(repoRoot, 'supabase/functions/send-to-couple/index.ts'), 'utf8');
  check('send-to-couple asks it on its only send', [fn.match(/sendWhatsApp\(/g).length, fn.includes('linkPreview: hasGalleryCard(message, GALLERY_BASE)')], [1, true]);
}

{
  section('photographers\' pages: sample weddings and who is free on the couple\'s date (2026-12-26, 0123)');
  const pc = await loadModule('src/lib/photographerChoice.js', 'pc171');
  const pages = [{ id: 1, staff_name: 'אני (דניאל)' }, { id: 2, staff_name: 'יריב' }, { id: 3, staff_name: 'ג׳וני' }];
  const ids = (x) => [x.free.map((p) => p.id), x.busy.map((p) => p.id), x.known, pc.firstChoice(x)?.id ?? null];
  check('the free ones first; the first free one is chosen', ids(pc.splitByAvailability(pages, ['אני (דניאל) ', 'ג׳וני', 'סלבה'])), [[2], [1, 3], true, 2]);
  check('all booked: still sendable; nobody booked', [ids(pc.splitByAvailability(pages, pages.map((p) => p.staff_name))), ids(pc.splitByAvailability(pages, []))], [[[], [1, 2, 3], true, 1], [[1, 2, 3], [], true, 1]]);
  check('no date or no answer: one list, never called free', [ids(pc.splitByAvailability(pages, null)), ids(pc.splitByAvailability(null, undefined))], [[[1, 2, 3], [], false, 1], [[], [], false, null]]);
  const du = await loadModule('src/lib/driveUploadPlan.js', 'du171');
  check('a sample\'s Drive folder is never the couple\'s own', [du.sampleFolderName('אביהו', 'נועה ואיתי', '2026-06-12'), du.sampleFolderName('אביהו', 'נועה ואיתי', '') !== du.galleryFolderName('נועה ואיתי', '')], ['אביהו · נועה ואיתי 12/6/26', true]);
}

{
  section('who the couple asked for: "הזוג ביקש" (2027-01-01, 0133)');
  const rs = await loadModule('src/lib/requestedStaff.js', 'rs172');
  const sp = await loadModule('src/lib/staffPicker.js', 'sp172');
  const me = { id: 'd', name: 'אני (דניאל)', role: 'photographer', phoneNumber: '1', orderIndex: 2 };
  const joni = { id: 'j', name: 'ג׳וני', role: 'photographer', phoneNumber: '2', isFavorite: true, orderIndex: 3 };
  const slava = { id: 's', name: 'סלבה', role: 'photographer', phoneNumber: '3', isFavorite: true, orderIndex: 1 };
  const yariv = { id: 'y', name: 'יריב', role: 'photographer', phoneNumber: '4', orderIndex: 0 };
  const rudi = { id: 'r', name: 'רודי', role: 'videographer', phoneNumber: '5', isFavorite: true, orderIndex: 0 };
  const staff = [rudi, slava, yariv, joni, me, { id: 'e', name: 'דרור', role: 'editor' }, { id: 'n', name: 'אין סטילס', role: 'photographer', isFavorite: true }];
  const names = (l) => l.map((x) => x.name);
  let list = rs.toggleRequest(null, me);
  list = rs.toggleRequest(list, joni);
  list = rs.setRequestLevel(list, rs.requestFor(joni, list), 'prefer');
  check('a click marks as "חייב"; the level changes for that person only', list, [
    { staffMemberId: 'd', name: 'אני (דניאל)', level: 'must' }, { staffMemberId: 'j', name: 'ג׳וני', level: 'prefer' }]);
  check('a second click takes the mark off', [names(rs.toggleRequest(list, me)), rs.toggleRequest(rs.toggleRequest([], me), me)], [['ג׳וני'], []]);
  check('what was saved is cleaned: no name, twice, an unknown level, not a list', [
    rs.cleanRequests([{ name: ' ' }, { name: 'א', level: 'x' }, { name: 'א ' }, null]), rs.cleanRequests(null), rs.cleanRequests({})],
  [[{ staffMemberId: null, name: 'א', level: 'must' }], [], []]);
  const ev = (team, requestedStaff = list, date = '2027-06-09') => ({ id: 'ev', date, requestedStaff, team });
  const team = [{ role: 'photographer1', staffMemberName: 'אביהו' }, { role: 'photographer2', staffMemberName: 'ג׳וני ' }];
  check('booked in a slot, or not yet', rs.requestStatus(ev(team), staff).map((r) => [r.name, r.slot]), [['אני (דניאל)', null], ['ג׳וני', 'photographer2']]);
  check('a person renamed since is still found; the editor slot does not count', [
    rs.requestStatus(ev([{ role: 'photographer1', staffMemberName: 'ג׳וני כהן' }], [list[1]]), [{ ...joni, name: 'ג׳וני כהן' }])[0].slot,
    rs.requestStatus(ev([{ role: 'editor', staffMemberName: 'ג׳וני' }], [list[1]]), staff)[0].slot], ['photographer1', null]);
  check('the filters: asked for me · asked and not booked', [
    rs.matchesRequestFilter(ev(team), 'self', staff), rs.matchesRequestFilter(ev(team, [list[1]]), 'self', staff),
    rs.matchesRequestFilter(ev(team), 'unmet', staff), rs.matchesRequestFilter(ev(team, [list[1]]), 'unmet', staff), rs.matchesRequestFilter(ev(team, null), 'unmet', staff), rs.matchesRequestFilter(ev(team, null), 'all', staff)],
  [true, false, true, false, false, true]);
  check('the owner\'s own row, and a name that only starts alike', [rs.isSelf('אני (דניאל)'), rs.isSelf('אני'), rs.isSelf('אניטה'), rs.isSelf(null)], [true, true, false, false]);
  check('who is offered first: me, the favourites, whoever is marked; never an editor or "אין סטילס"', (() => {
    const a = rs.requestChoices(staff, []); const b = rs.requestChoices(staff, rs.toggleRequest([], yariv));
    return [names(a.main), names(a.more), names(b.main), names(rs.requestChoices([yariv], []).main)];
  })(), [['אני (דניאל)', 'סלבה', 'ג׳וני', 'רודי'], ['יריב'], ['אני (דניאל)', 'יריב', 'סלבה', 'ג׳וני', 'רודי'], ['יריב']]);
  check('asked for first, "חייב" before "אם אפשר", the rest as they were', names(rs.requestedFirst([yariv, joni, slava, me], list)), ['אני (דניאל)', 'ג׳וני', 'יריב', 'סלבה']);
  const all = [me, joni, slava, yariv].reduce((l, s) => rs.toggleRequest(l, s), []);
  const pre = (o) => rs.pretickRequested({ staffList: staff, requests: all, ...o });
  check('ticked in advance: not the owner, on this event, booked that day, already asked, without a phone', [
    pre({}), pre({ team: [{ staffMemberName: 'סלבה' }], bookings: new Map([['יריב', [{}]]]), askedIds: ['j'] }),
    rs.pretickRequested({ staffList: [{ ...joni, phoneNumber: '' }], requests: all }), rs.pretickRequested({ staffList: staff, requests: [] })], [['s', 'y', 'j'], [], [], []]);
  check('the picker: asked for before the favourites, but never before who is free', names(sp.pickerRows({
    staffList: [slava, yariv, joni], event: ev([], rs.toggleRequest([], yariv)), events: [], roleKey: 'photographer1' }).map((r) => r.staff)), ['יריב', 'ג׳וני', 'סלבה']);
  check('the picker: asked for and booked that day stays last and blocked', sp.pickerRows({
    staffList: [slava, yariv], event: ev([], rs.toggleRequest([], yariv)), events: [{ id: 'o', date: '2027-06-09', coupleNames: 'א', team: [{ role: 'photographer1', staffMemberName: 'יריב' }] }], roleKey: 'photographer1',
  }).map((r) => [r.staff.name, r.isBooked, !!r.request]), [['סלבה', false, false], ['יריב', true, true]]);
  check('several events, one person: only the couples who asked for him', rs.eventsAskingFor(joni, [ev([]), ev([], null)]).length, 1);
}

{
  section('couples who asked not to publish (2027-01-01, 0134)');
  const pl = await loadModule('src/lib/publishLimit.js', 'pl173');
  check('what was saved is cleaned', [pl.cleanLimit(null), pl.cleanLimit({ level: 'x' }), pl.cleanLimit([]), pl.cleanLimit({ level: 'no', note: '  ' }), pl.cleanLimit({ level: 'ask', note: ' א ', other: 1 })],
    [null, null, null, { level: 'no' }, { level: 'ask', note: 'א' }]);
  check('the level changes and the note stays; "מותר" clears both', [pl.withChoice({ level: 'no', note: 'א' }, 'ask'), pl.withChoice(null, 'no'), pl.withChoice({ level: 'no', note: 'א' }, 'ok')],
    [{ level: 'ask', note: 'א' }, { level: 'no' }, null]);
  check('a star on such a gallery is answered with a warning; on any other, nothing', [!!pl.starWarning({ level: 'no' }), !!pl.starWarning({ level: 'ask' }), pl.starWarning(null)], [true, true, '']);
  const eb = await loadModule('supabase/functions/_shared/eventBrief.ts', 'eb173');
  const a = { couple_names: 'נועה ותומר', publish_limit: { level: 'no', note: 'סוד של הזוג' } };
  const b = { couple_names: 'מאי וצח', publish_limit: { level: 'ask' } };
  check('the crew message: a line at the end, without what the couple wrote', eb.withPublishLines('שלום', [a]), 'שלום\n\n🚫 הזוג ביקש לא לפרסם: לא להעלות שום חומר מהאירוע.');
  check('two events that day: each by its couple; the one with no limit is not mentioned', eb.withPublishLines('שלום', [a, b, { couple_names: 'ג' }]),
    'שלום\n\n🚫 נועה ותומר: הזוג ביקש לא לפרסם: לא להעלות שום חומר מהאירוע.\n🚫 מאי וצח: לא להעלות חומרים מהאירוע בלי אישור של הסטודיו.');
  check('nobody limited: the message word for word', [eb.withPublishLines('שלום', [{ couple_names: 'ג' }]), eb.withPublishLines('שלום', [{ publish_limit: null }])], ['שלום', 'שלום']);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
