// "מרכז הוצאות" (2026-11-23, the owner approved the mockup and the plan; 0117) — the screen's pure parts: which tab a
// document is in, what its chip says, where it came from, the month's ZIP for Morning and its summary. The server's
// decisions are supabase/functions/_shared/expenses.ts. Tested in scripts/test-whatsapp-bot.mjs ("expenses").

export const EXPENSES_BUCKET = "expense-docs";
export const EXPENSES_TRACK_SINCE = "2026-11-01";
export const GROUP_KEY = "expenses_group_chat_id";
export const GROUP_CONFIRM_KEY = "expenses_group_confirm";
export const MORNING_SYNCED_KEY = "expenses_morning_synced_at";

export const ENTITY_INFO = {
  company: { key: "company", label: "החברה", short: "חברה", tone: "purple" },
  sole_prop: { key: "sole_prop", label: "עוסק מורשה", short: "עוסק", tone: "emerald" },
  home: { key: "home", label: "בית", short: "בית", tone: "amber" },
};
export const ENTITY_ORDER = ["company", "sole_prop", "home"];

export const TABS = [
  { key: "all", label: "הכל" },
  { key: "company", label: "החברה" },
  { key: "sole_prop", label: "עוסק" },
  { key: "home", label: "בית" },
  { key: "missing", label: "חסר במורנינג" },
  { key: "decide", label: "צריך החלטה" },
  { key: "skip", label: "לא הוצאה" },
];

/** The month a document belongs to: its date, else the day it came. "2026-11". */
export const docMonth = (d) => String(d?.doc_date || d?.received_at || d?.created_at || "").slice(0, 7);

const WAITING = ["waiting_upload", "pending"];

/** The tab a document is in (besides "הכל"): skip — not an expense / a duplicate; decide — the owner's turn; else its business.
 * A staff invoice is decided on "חשבוניות מהצוות": its business, or "staff" while that is not known. */
export function tabOf(d) {
  if (d.kind === "staff") return ENTITY_INFO[d.entity] ? d.entity : "staff";
  if (d.read_status === "not_expense" || d.read_status === "duplicate") return "skip";
  if (WAITING.includes(d.read_status)) return "reading";
  if (d.read_status !== "done" || !ENTITY_INFO[d.entity]) return "decide";
  return d.entity;
}

/** The month's documents in a tab. "הכל" leaves out what is not an expense; "חסר במורנינג" is both businesses' missing. */
export function inTab(docs, tab) {
  if (tab === "missing") return docs.filter(isMissing);
  return docs.filter((d) => {
    const t = tabOf(d);
    if (tab === "all") return t !== "skip";
    return t === tab;
  });
}

export function tabCounts(docs) {
  const out = Object.fromEntries(TABS.map((t) => [t.key, 0]));
  for (const d of docs) {
    const t = tabOf(d);
    if (t !== "skip") out.all++;
    if (out[t] !== undefined) out[t]++;
    if (isMissing(d)) out.missing++;
  }
  return out;
}

/** The chip at the end of a row: what is left to do with it, in the owner's words. { text, tone } */
export function chipOf(d) {
  if (WAITING.includes(d.read_status)) return { text: "בקריאה…", tone: "sky" };
  if (d.read_status === "duplicate") return { text: d.staff_invoice_id ? "כבר בחשבוניות מהצוות" : "כפילות", tone: "gray" };
  if (d.read_status === "not_expense") return { text: "לא הוצאה", tone: "gray" };
  if (d.read_status === "manual") return { text: "קישור — לשמור ידנית", tone: "orange" };
  if (d.read_status === "failed") return { text: "לא נקרא", tone: "orange" };
  if (!ENTITY_INFO[d.entity]) return d.kind === "staff" ? { text: "עסק לא ידוע — בחשבוניות מהצוות", tone: "orange" } : { text: "צריך החלטה שלך", tone: "orange" };
  const who = ENTITY_INFO[d.entity].short;
  if (d.entity === "home") return { text: `${who} · לרואה החשבון`, tone: "amber" };
  return d.morning_expense_id ? { text: `${who} · כבר במורנינג ✓`, tone: ENTITY_INFO[d.entity].tone } : { text: `${who} · עוד לא במורנינג`, tone: ENTITY_INFO[d.entity].tone };
}

/** "avira.media1" for avira.media1@gmail.com */
export const mailboxShort = (label) => String(label ?? "").split("@")[0].trim();

/** Where it came from, for the row's second line. */
export function sourceText(d, mailboxes = []) {
  if (d.kind === "staff") return `מחשבוניות מהצוות${d.staff_name ? ` (${d.staff_name})` : ""}`;
  if (d.source === "whatsapp") return `מהקבוצה${d.sender_name ? ` (${d.sender_name})` : ""}`;
  if (d.source === "email") {
    const box = mailboxes.find((b) => b.id === d.mailbox_id);
    return `מהמייל${box ? ` ${mailboxShort(box.label)}` : ""}`;
  }
  return "הועלה במסך";
}

/** Why the document is in its business (the expanded row). */
export function reasonText(d) {
  if (d.kind === "staff") {
    if (d.entity_by === "transfer") return "לפי העסק שממנו יצאה ההעברה";
    if (d.entity_by === "morning") return "נמצא במורנינג של העסק הזה";
    if (d.entity_by === "issued_to") return `הונפק ל"${d.issued_to || ENTITY_INFO[d.entity]?.label || ""}"${d.issued_to_id ? `, ${d.issued_to_id}` : ""}`;
    return "לא ידוע לאיזה עסק — לבדוק במסך \"חשבוניות מהצוות\"";
  }
  if (d.entity_by === "issued_to") return `הונפק ל"${d.issued_to || "החברה"}"${d.issued_to_id ? `, ${d.issued_to_id}` : ""}`;
  if (d.entity_by === "supplier") return "לפי מה שבחרת לספק הזה";
  if (d.entity_by === "morning") return "נמצא במורנינג של העסק הזה";
  if (d.entity_by === "manual") return "בחרת לבד";
  if (d.read_status === "done" && d.suggested_entity) return `הצעה: ${ENTITY_INFO[d.suggested_entity]?.label || ""} — בחירה אחת לספק, ואחר כך זה לבד`;
  return "";
}

const fmtNum = (n) => Number(n || 0).toLocaleString("he-IL", { maximumFractionDigits: 2 });
export const fmtMoney = (n) => (n === null || n === undefined || n === "" ? "—" : `₪${fmtNum(n)}`);

/** The documents of a month and business that go into the ZIP: read, with a file; by default only what Morning lacks. */
export function zipList(docs, month, entity, { onlyMissing = true } = {}) {
  return docs.filter(
    (d) =>
      d.read_status === "done" &&
      d.file_path &&
      d.entity === entity &&
      docMonth(d) === month &&
      (!onlyMissing || !d.morning_expense_id),
  );
}

/** "2026-11-16 הראל ביטוח חשבונית מס 88123 ₪3,860.pdf" — safe for every file system. */
export function docFileName(d) {
  const ext = d.file_mime === "application/pdf" ? "pdf" : d.file_mime === "image/png" ? "png" : d.file_mime === "image/webp" ? "webp" : "jpg";
  const parts = [d.doc_date || String(d.received_at || "").slice(0, 10), d.issuer, d.doc_type, d.doc_number, d.amount !== null && d.amount !== undefined ? `${fmtNum(d.amount)}₪` : "", String(d.id).slice(0, 6)];
  return `${parts.filter(Boolean).join(" ").replace(/[\\/:*?"<>|]/g, "-").slice(0, 180)}.${ext}`;
}

const csvCell = (v) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** The ZIP's summary (opens in Excel with Hebrew: a BOM first). */
export function summaryCsv(list) {
  const rows = [["תאריך", "ספק", "סוג מסמך", "מספר", "סכום", "מע״מ", "קובץ", "מקור"]];
  for (const d of list) rows.push([d.doc_date || "", d.issuer || "", d.doc_type || "", d.doc_number || "", d.amount ?? "", d.vat ?? "", docFileName(d), d.kind === "staff" ? `חשבוניות מהצוות${d.staff_name ? ` (${d.staff_name})` : ""}` : ""]);
  return "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\n");
}

/** "הוצאות 2026-11 חברה.zip" */
export const zipName = (month, entity) => `הוצאות ${month} ${ENTITY_INFO[entity]?.short || ""}.zip`.replace(/\s+\.zip$/, ".zip");

/** The months to choose from: from the start of the collection to this month, newest first. */
export function monthsSince(start, today = new Date()) {
  const out = [];
  let [y, m] = [Number(start.slice(0, 4)), Number(start.slice(5, 7))];
  const end = today.getFullYear() * 12 + today.getMonth() + 1;
  while (y * 12 + m <= end) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) [y, m] = [y + 1, 1];
  }
  return out.reverse();
}

/** A dropped file's path in the bucket: <tenant>/<doc id>.<ext> (the same as the server's). */
export function uploadPath(tenantId, id, mime) {
  const ext = mime === "application/pdf" ? "pdf" : mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  return `${tenantId}/${id}.${ext}`;
}

export const READABLE = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

// ---------------------------------------------------------------- "חסר במורנינג", with the staff's invoices (2026-12-02)
// The owner asked: what is missing in Morning, per business — the staff's invoices too ("חשבוניות מהצוות" were left out:
// a copy that came by mail was hidden as a duplicate, and the invoice itself was never checked against Morning), with no
// document counted twice, and the month's ZIP with all of it. The staff's invoices join the list here, in the screen,
// matched against the same read-only copy of Morning the server uses (matchAllMorning below: the server's rules and more).

export const STAFF_BUCKET = "staff-invoices";

const digitsOf = (s) => String(s ?? "").replace(/\D/g, "");
const near = (a, b, tol = 1) => {
  const [x, y] = [Number(a), Number(b)];
  return a !== null && b !== null && a !== undefined && b !== undefined && a !== "" && b !== "" && Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= tol;
};
const sameNumber = (a, b) => digitsOf(a) !== "" && digitsOf(a) === digitsOf(b);
// As _shared/staffInvoices.ts: "בע"מ" = "בעמ", ו/י dropped, every word of the shorter name in the other.
const normWords = (s) =>
  String(s ?? "").replace(/["״׳'`]/g, "").replace(/[.,\-–()]/g, " ").replace(/\s+/g, " ").trim().replace(/[וי]/g, "").split(" ").filter((w) => w.length >= 2);
export function sameName(a, b) {
  const [x, y] = [normWords(a), normWords(b)];
  if (!x.length || !y.length) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.every((w) => long.includes(w));
}
const dayDiff = (a, b) => {
  const [x, y] = [Date.parse(`${a}T00:00:00Z`), Date.parse(`${b}T00:00:00Z`)];
  return Number.isFinite(x) && Number.isFinite(y) ? Math.abs(x - y) / 86400000 : Infinity;
};

/** The Morning expense that is this document (the server's matchMorning): the same number and amount, else the same supplier, amount and week. */
export function matchMorning(doc, rows) {
  if (doc.entity === "home") return null;
  const accounts = doc.entity === "company" || doc.entity === "sole_prop" ? [doc.entity] : ["company", "sole_prop"];
  const pool = (rows || []).filter((r) => accounts.includes(r.account) && near(r.amount, doc.amount));
  const exact = pool.filter((r) => sameNumber(r.number, doc.doc_number));
  const loose = exact.length ? exact : pool.filter((r) => doc.issuer && r.supplier_name && sameName(doc.issuer, r.supplier_name) && dayDiff(r.doc_date, doc.doc_date) <= 7);
  if (!loose.length) return null;
  if (!doc.entity && new Set(loose.map((r) => r.account)).size > 1) return null;
  return loose[0];
}

/** The business a staff invoice is for: issued to one of the two businesses' numbers, else the business its transfers came from. */
export function staffEntityOf(inv, payers, transferEntities = []) {
  const id = digitsOf(inv.issued_to_id).replace(/^0+/, "");
  if (id) {
    for (const k of ["company", "sole_prop"]) {
      if (digitsOf(payers?.[k]?.id).replace(/^0+/, "") === id) return { entity: k, by: "issued_to" };
    }
  }
  const ents = [...new Set(transferEntities.filter((e) => e === "company" || e === "sole_prop"))];
  return ents.length === 1 ? { entity: ents[0], by: "transfer" } : { entity: null, by: null };
}

/** The staff's read invoices as rows of this screen (kind "staff"), with their business. Morning: matchAllMorning. */
export function staffDocs(invoices, { payers = {}, links = [], transfers = [] } = {}) {
  const entityOfTransfer = new Map(transfers.map((t) => [t.id, t.entity]));
  const transfersOf = new Map();
  for (const l of links) transfersOf.set(l.invoice_id, [...(transfersOf.get(l.invoice_id) || []), entityOfTransfer.get(l.transfer_id)]);
  return (invoices || [])
    .filter((i) => i.read_status === "done")
    .map((i) => {
      const { entity, by } = staffEntityOf(i, payers, transfersOf.get(i.id) || []);
      const row = {
        id: i.id, kind: "staff", source: "staff", bucket: STAFF_BUCKET, staff_name: i.staff_member_name, read_status: "done",
        entity, entity_by: by, issuer: i.issuer || i.staff_member_name, issued_to: i.issued_to, issued_to_id: i.issued_to_id,
        doc_type: i.doc_type, doc_number: i.doc_number, doc_date: i.issued_on, amount: i.amount === null || i.amount === undefined ? null : Number(i.amount),
        vat: i.vat ?? null, file_path: i.file_path || null, file_mime: i.file_mime || null, link_url: i.link_url || null,
        received_at: i.created_at, created_at: i.created_at, warnings: [],
      };
      return { ...row, morning_account: null, morning_expense_id: null };
    });
}

/**
 * The screen's one list: the expense documents and the staff's invoices, no document twice. A document that is also a
 * staff invoice (the same number and amount, or supplier when no amount was read; it came by mail before the invoice was registered there) shows as
 * "כבר בחשבוניות מהצוות", and the staff invoice takes its business / Morning match when it has none of its own.
 */
export function withStaff(docs, staff) {
  const twinOf = new Map();
  const merged = (docs || []).map((d) => {
    if (d.read_status !== "done" || !d.doc_number) return d;
    // The same number and amount; a mail with no amount read (a receipt's link only) — the same number and supplier.
    const noAmount = d.amount === null || d.amount === undefined || d.amount === "";
    const s = staff.find(
      (x) =>
        sameNumber(d.doc_number, x.doc_number) &&
        (noAmount ? !!d.issuer && !!x.issuer && nameLike(d.issuer, x.issuer) : near(d.amount, x.amount) && (!x.issuer || !d.issuer || sameName(d.issuer, x.issuer))),
    );
    if (!s) return d;
    twinOf.set(s.id, d);
    return { ...d, read_status: "duplicate", staff_invoice_id: s.id, twin: true, note: 'כבר במסך "חשבוניות מהצוות"' };
  });
  const staffRows = staff.map((s) => {
    const d = twinOf.get(s.id);
    if (!d) return s;
    const out = { ...s };
    if (!out.entity && ENTITY_INFO[d.entity] && d.entity !== "home") Object.assign(out, { entity: d.entity, entity_by: d.entity_by });
    if (!out.morning_expense_id && d.morning_expense_id && (!out.entity || d.morning_account === out.entity)) Object.assign(out, { morning_expense_id: d.morning_expense_id, morning_account: d.morning_account });
    return out;
  });
  const at = (d) => String(d.received_at || d.created_at || "");
  return [...merged, ...staffRows].sort((a, b) => (at(a) < at(b) ? 1 : at(a) > at(b) ? -1 : 0));
}

// ---------------------------------------------------------------- Morning, matched the way the owner reads it (2026-12-02)
// The real copy showed documents that ARE in Morning as missing: Morning keeps "6447" for Laser Link's "02/006447",
// "4" for Supabase's "CFPFPW-00004", "לייזר לינק" with a space, and its own reading typos ("350623" for "350523").
// So the screen matches in steps, strictest first, and every Morning row stands for ONE document only.

const zeroless = (s) => digitsOf(s).replace(/^0+/, "");
const compactName = (s) => normWords(s).join("");
const nameLike = (a, b) => {
  if (sameName(a, b)) return true;
  const [x, y] = [compactName(a), compactName(b)];
  return x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x));
};
const oneDigitOff = (a, b) => {
  const [x, y] = [digitsOf(a), digitsOf(b)];
  if (x.length < 4 || x.length !== y.length) return false;
  let n = 0;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) n++;
  return n === 1;
};
// The last group of digits, no leading zeros: "QAEIP3SP-0012" → "12", "2350-2125" → "2125".
const tailNumber = (s) => (String(s ?? "").match(/\d+(?=\D*$)/)?.[0] || "").replace(/^0+/, "");
const MATCH_STEPS = [
  // the same number ("0001" = "1"; a number shorter than 3 digits within 10 days)
  (d, r) => {
    if (sameNumber(r.number, d.doc_number)) return true;
    const n = zeroless(r.number);
    return n !== "" && n === zeroless(d.doc_number) && (n.length >= 3 || dayDiff(r.doc_date, d.doc_date) <= 10);
  },
  // the number's last part ("QAEIP3SP-0012" ↔ "12"), or one is the end of the other, 3 digits at least ("02/006447" ↔
  // "6447"); within 10 days
  (d, r) => {
    if (dayDiff(r.doc_date, d.doc_date) > 10) return false;
    const [x, y] = [zeroless(d.doc_number), zeroless(r.number)];
    const [tx, ty] = [tailNumber(d.doc_number), tailNumber(r.number)];
    if (tx !== "" && (tx === y || tx === ty)) return true;
    if (ty !== "" && ty === x) return true;
    const [short, long] = x.length <= y.length ? [x, y] : [y, x];
    return short.length >= 3 && long.endsWith(short);
  },
  // the same supplier (a space or "בע"מ" apart), within a week
  (d, r) => !!d.issuer && !!r.supplier_name && nameLike(d.issuer, r.supplier_name) && dayDiff(r.doc_date, d.doc_date) <= 7,
  // one digit off (a reading typo), within 3 days
  (d, r) => oneDigitOff(d.doc_number, r.number) && dayDiff(r.doc_date, d.doc_date) <= 3,
  // what the server matched (its rules are the steps above, but it does not keep one row per document)
  (d, r) => !!d.server_morning_id && r.morning_id === d.server_morning_id && r.account === (d.server_morning_account || r.account),
];

/**
 * Morning's rows as of its last copy: a row the latest copy of its account did not bring again was deleted in Morning
 * (the copy only adds and updates). Not when that copy may have stopped at its page limit (500 rows) — then all stay.
 */
export function freshMorning(rows) {
  const all = rows || [];
  const last = {};
  for (const r of all) if (r.synced_at && (!last[r.account] || r.synced_at > last[r.account])) last[r.account] = r.synced_at;
  const recent = (r) => !r.synced_at || !last[r.account] || Date.parse(last[r.account]) - Date.parse(r.synced_at) <= 30 * 60_000;
  const full = {};
  for (const r of all) if (recent(r)) full[r.account] = (full[r.account] || 0) + 1;
  return all.filter((r) => recent(r) || (full[r.account] || 0) >= 480);
}

/**
 * Every document (the staff's too) matched to Morning, one Morning row per document, the strictest step first for all
 * of them (so an invoice and its receipt each find their own row). A staff invoice with no known business takes the one
 * Morning has it in. The row found is kept on the document (morning_row) so the screen can show how Morning wrote it.
 */
export function matchAllMorning(docs, rows) {
  const fresh = freshMorning(rows);
  const key = (r) => `${r.account}:${r.morning_id}`;
  const used = new Set();
  const counted = (d) => d.read_status === "done" && d.entity !== "home" && d.amount !== null && d.amount !== undefined && d.amount !== "";
  // Only the documents that count are matched again; the others (a duplicate, the home's) stay as the server left them.
  const out = (docs || []).map((d) =>
    counted(d)
      ? { ...d, server_morning_id: d.morning_expense_id || null, server_morning_account: d.morning_account || null, morning_expense_id: null, morning_account: null, morning_row: null }
      : { ...d },
  );
  const open = out.filter(counted).sort((a, b) => String(a.doc_date || "").localeCompare(String(b.doc_date || "")));
  for (const step of MATCH_STEPS) {
    for (const d of open) {
      if (d.morning_expense_id) continue;
      const accounts = d.entity === "company" || d.entity === "sole_prop" ? [d.entity] : ["company", "sole_prop"];
      const found = fresh
        .filter((r) => accounts.includes(r.account) && !used.has(key(r)) && near(r.amount, d.amount) && step(d, r))
        .sort((a, b) => dayDiff(a.doc_date, d.doc_date) - dayDiff(b.doc_date, d.doc_date));
      if (!found.length || (!d.entity && new Set(found.map((r) => r.account)).size > 1)) continue;
      const r = found[0];
      used.add(key(r));
      Object.assign(d, { morning_expense_id: r.morning_id, morning_account: r.account, morning_row: r });
      if (d.kind === "staff" && !d.entity) Object.assign(d, { entity: r.account, entity_by: "morning" });
    }
  }
  return out;
}

/**
 * Expenses Morning seems to hold twice, for the owner to delete the extra one in Morning himself (nothing is written
 * there): "same" — the same business, amount and number (a number shorter than 3 digits only on the same day); "pair" —
 * two documents of the same day and amount, one of them a receipt (400), the other not: an invoice and its receipt for
 * one payment, both entered as expenses.
 */
export function morningDuplicates(rows) {
  const fresh = freshMorning(rows).filter((r) => Number.isFinite(Number(r.amount)) && r.amount !== null && r.amount !== "");
  const groups = new Map();
  for (const r of fresh) {
    const n = zeroless(r.number);
    if (!n) continue;
    const k = `${r.account}|${n}|${Number(r.amount).toFixed(2)}${n.length < 3 ? `|${r.doc_date}` : ""}`;
    groups.set(k, [...(groups.get(k) || []), r]);
  }
  const same = [...groups.values()].filter((g) => g.length > 1);
  const inSame = new Set(same.flat());
  const days = new Map();
  for (const r of fresh) {
    if (inSame.has(r) || !r.doc_date) continue;
    const k = `${r.account}|${r.doc_date}|${Number(r.amount).toFixed(2)}`;
    days.set(k, [...(days.get(k) || []), r]);
  }
  const pairs = [...days.values()].filter(
    (g) => g.length === 2 && zeroless(g[0].number) !== zeroless(g[1].number) && g.filter((r) => Number(r.document_type) === 400).length === 1,
  );
  const item = (kind, g) => ({
    kind, account: g[0].account, doc_date: g[0].doc_date, amount: Number(g[0].amount), count: g.length,
    number: g[0].number, supplier_name: g[0].supplier_name,
    rows: g.map((r) => ({ morning_id: r.morning_id, number: r.number, supplier_name: r.supplier_name, document_type: r.document_type ?? null })),
  });
  return [...same.map((g) => item("same", g)), ...pairs.map((g) => item("pair", g))]
    .sort((a, b) => String(b.doc_date || "").localeCompare(String(a.doc_date || "")));
}

/** Read, sorted to one of the two businesses, and not (yet) in its Morning. */
export const isMissing = (d) => d.read_status === "done" && (d.entity === "company" || d.entity === "sole_prop") && !d.morning_expense_id;
