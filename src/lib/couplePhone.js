// The phone the studio types on a gallery with no event (0132, 2026-12-29). Pure, tested in gallery-worker/test/couple-phone.test.ts.

/** As typed or pasted, without the invisible marks WhatsApp and Contacts copy along with a number. */
export const cleanPhone = (text) =>
  String(text || "")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

/** The full international digits: 050-1234567 → 972501234567; a number written with + or 00 keeps its own country. */
function digitsOf(text) {
  const s = cleanPhone(text).replace(/\(\s*0\s*\)/g, "");
  let d = s.replace(/\D/g, "");
  if (s.startsWith("00")) d = d.slice(2);
  if (d.startsWith("972")) return `972${d.slice(3).replace(/^0/, "")}`;
  if (s.startsWith("+") || s.startsWith("00")) return d;
  return `972${d.replace(/^0/, "")}`;
}

/** '' when the number is good, else what is wrong with it. */
export function phoneProblem(text) {
  const s = cleanPhone(text);
  if (!s) return "צריך לכתוב מספר טלפון";
  const d = digitsOf(s);
  const good = /^[+\d][\d\-\s().]*$/.test(s) && (d.startsWith("972") ? /^972(5\d{8}|7\d{8}|[23489]\d{7})$/.test(d) : /^[1-9]\d{8,14}$/.test(d));
  return good ? "" : "מספר הטלפון לא תקין";
}

/** The WhatsApp chat to send to. A chat id, not the bare number: the sender puts 972 before any number it is given. */
export const chatIdOf = (text) => `${digitsOf(text)}@c.us`;
