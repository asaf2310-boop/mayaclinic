/**
 * Shared Israeli phone validation (client + server).
 * Valid = exactly 10 digits starting with 05 (mobile) or 07 (e.g. 077/072).
 * Separators ("050-123-4567") and a +972 prefix are accepted and normalized away.
 */

/** Local digits only: "+972 50-123-4567" → "0501234567". Does not validate. */
function toLocalDigits(raw) {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (!/^(00)?972/.test(digits)) return digits;
  const local = digits.replace(/^(00)?972/, "");
  return local.startsWith("0") ? local : `0${local}`;
}

/**
 * @param {string} raw
 * @param {{ mobileOnly?: boolean }} [options] mobileOnly: number must receive SMS (05X).
 * @returns {{ ok: boolean, normalized: string, error?: string }}
 */
export function validateIsraeliPhone(raw, { mobileOnly = false } = {}) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return { ok: false, normalized: "", error: "phone_required" };

  const normalized = toLocalDigits(trimmed);
  const fail = (error) => ({ ok: false, normalized, error });

  // Digits, common separators and bidi marks that come along with copy-paste.
  if (!/^[\d\s()+.\-\u2010-\u2015\u200e\u200f\u202a-\u202e\u2066-\u2069]+$/.test(trimmed)) {
    return fail("phone_invalid_chars");
  }
  if (normalized.length > 10) return fail("phone_too_long");
  if (normalized.length < 10) return fail("phone_too_short");
  if (!(mobileOnly ? /^05/ : /^0[57]/).test(normalized)) {
    return fail(mobileOnly ? "phone_not_mobile" : "phone_invalid_prefix");
  }
  return { ok: true, normalized };
}

export function phoneErrorMessage(code) {
  switch (code) {
    case "phone_required":
      return "נא להזין מספר טלפון";
    case "phone_invalid_chars":
      return "מספר הטלפון יכול להכיל ספרות בלבד";
    case "phone_too_long":
      return "מספר הטלפון ארוך מדי — יש להזין 10 ספרות";
    case "phone_too_short":
      return "מספר הטלפון קצר מדי — יש להזין 10 ספרות";
    case "phone_not_mobile":
      return "יש להזין מספר נייד ישראלי שמתחיל ב־05";
    default:
      return "יש להזין מספר טלפון ישראלי תקין בן 10 ספרות (לדוגמה 0501234567)";
  }
}
