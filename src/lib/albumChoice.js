// "שינוי בחירה" in an album order (2026-12-08) — the couple's page side of supabase/functions/_shared/albumChoice.ts.
// Kept in sync by hand (Edge Functions can't import from src/); test:whatsapp checks the two agree. Change both.
import { normalizeIsraeliPhone } from "./whatsappLeadParser.js";

export const PURCHASE_STATUSES = ["approved", "product_selected", "awaiting_payment"];

export const CHOICE_LOCKED = "ההזמנה כבר בשלב התשלום, אז אי אפשר לשנות את הבחירה מכאן — כתבו לנו ונעדכן עבורכם";
export const ENGRAVING_TEXT_MISSING = "כתבו את הטקסט לחריטה — או כבו את החריטה אם לא רוצים אותה";
export const ENGRAVING_LINE2_MISSING = "כתבו גם את השורה השנייה — או בחרו \"שורה אחת\"";
export const PHONE_MISSING = "נא למלא מספר טלפון למשלוח";
export const PHONE_INVALID = "מספר הטלפון לא תקין — כתבו מספר, למשל 050-1234567";

const pick = (o, snake, camel) => o?.[snake] ?? o?.[camel];

export function canCoupleChangeChoice(order) {
  const status = pick(order, "workflow_status", "workflowStatus");
  if (status === "approved") return true;
  if (!PURCHASE_STATUSES.includes(status)) return false;
  const payment = pick(order, "payment_status", "paymentStatus");
  const proof = pick(order, "transfer_proof_file_key", "transferProofFileKey");
  const invoices = pick(order, "invoices_list", "invoicesList");
  return (!payment || payment === "unpaid") && !proof && !(Array.isArray(invoices) && invoices.length > 0);
}

/** The other ways to pay the couple may ask for on the payment page (2026-12-29, 0129); null = bank transfer. */
export const PAYMENT_CHOICES = { bit: "בביט", cash: "במזומן" };

export function canChoosePayment(order) {
  return pick(order, "workflow_status", "workflowStatus") === "awaiting_payment" && canCoupleChangeChoice(order);
}

/** "ביקשו לשלם בביט" for the studio, while the order isn't paid; "" = nothing asked. */
export function paymentChoiceText(order) {
  const how = PAYMENT_CHOICES[order?.paymentChoice];
  return how && (!order.paymentStatus || order.paymentStatus === "unpaid") ? `ביקשו לשלם ${how}` : "";
}

export function engravingProblem(enabled, text) {
  return enabled && !String(text ?? "").trim() ? ENGRAVING_TEXT_MISSING : null;
}

/** The page also asks for the second line when the couple picked two lines (the server keeps line 2 optional). */
export function engravingLinesProblem({ enabled, lines, text, textLine2 }) {
  return engravingProblem(enabled, text) || (enabled && lines === 2 && !String(textLine2 ?? "").trim() ? ENGRAVING_LINE2_MISSING : null);
}

export function shippingPhoneProblem(phone) {
  if (!String(phone ?? "").trim()) return PHONE_MISSING;
  return normalizeIsraeliPhone(phone) ? null : PHONE_INVALID;
}

/** The shipping fields as the wizard holds them, from the order the portal loaded (an old order has only the joined address). */
export function shippingFromOrder(order) {
  const city = order?.shippingCity || "";
  const street = order?.shippingStreet || (city ? "" : order?.shippingAddress || "");
  return {
    name: order?.shippingName || "",
    phone: order?.shippingPhone || "",
    city,
    street,
    notes: order?.shippingNotes || "",
  };
}
