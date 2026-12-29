// "שינוי בחירה" in an album order (Avira, 2026-12-08, the owner approved). A couple confirmed their choice (product,
// cover, engraving, add-ons, shipping) and asked to go back; there was no way to. Now:
//   - the couple: "שינוי בחירה" on the payment screen, their choice pre-selected, until they upload the transfer proof;
//   - the studio: "פתח לזוג בחירה מחדש" on the order (AlbumOrderDetail) → workflow_status 'approved', any time before paid;
//   - a new choice replaces the old rows (album-portal submitPurchase), never adds to them.
// Two holes the same couple fell into are closed on both sides: engraving switched on with no text, and a shipping
// phone that isn't a phone number ("טובול").
// Mirrored for the couple's page in src/lib/albumChoice.js — change both (test:whatsapp checks they agree).
import { normalizeIsraeliPhone } from './phone.ts';

/** The statuses the purchase wizard runs in (AlbumPortal.jsx PURCHASE_STATUSES). */
export const PURCHASE_STATUSES = ['approved', 'product_selected', 'awaiting_payment'];

export const CHOICE_LOCKED = 'ההזמנה כבר בשלב התשלום, אז אי אפשר לשנות את הבחירה מכאן — כתבו לנו ונעדכן עבורכם';
export const ENGRAVING_TEXT_MISSING = 'כתבו את הטקסט לחריטה — או כבו את החריטה אם לא רוצים אותה';
export const PHONE_MISSING = 'נא למלא מספר טלפון למשלוח';
export const PHONE_INVALID = 'מספר הטלפון לא תקין — כתבו מספר, למשל 050-1234567';

const pick = (o: any, snake: string, camel: string) => o?.[snake] ?? o?.[camel];

/**
 * May the couple submit (or re-submit) their choice now? 'approved' = not chosen yet, or the studio reopened it.
 * After the first choice: only while nothing was paid, no transfer proof was uploaded and no invoice was issued.
 * Takes a DB row (snake_case) or the portal's order (camelCase).
 */
export function canCoupleChangeChoice(order: any): boolean {
  const status = pick(order, 'workflow_status', 'workflowStatus');
  if (status === 'approved') return true;
  if (!PURCHASE_STATUSES.includes(status)) return false;
  const payment = pick(order, 'payment_status', 'paymentStatus');
  const proof = pick(order, 'transfer_proof_file_key', 'transferProofFileKey');
  const invoices = pick(order, 'invoices_list', 'invoicesList');
  return (!payment || payment === 'unpaid') && !proof && !(Array.isArray(invoices) && invoices.length > 0);
}

/** The other ways to pay the couple may ask for on the payment page (2026-12-29, 0129); null = bank transfer. */
export const PAYMENT_CHOICES: Record<string, string> = { bit: 'בביט', cash: 'במזומן' };

/** May the couple ask to pay another way now? On the payment page, until money or a proof is in. */
export function canChoosePayment(order: any): boolean {
  return pick(order, 'workflow_status', 'workflowStatus') === 'awaiting_payment' && canCoupleChangeChoice(order);
}

/** Engraving switched on needs its (first line's) text. */
export function engravingProblem(enabled: boolean, text: unknown): string | null {
  return enabled && !String(text ?? '').trim() ? ENGRAVING_TEXT_MISSING : null;
}

/** The shipping phone is required and must be an Israeli number. */
export function shippingPhoneProblem(phone: unknown): string | null {
  if (!String(phone ?? '').trim()) return PHONE_MISSING;
  return normalizeIsraeliPhone(phone) ? null : PHONE_INVALID;
}
