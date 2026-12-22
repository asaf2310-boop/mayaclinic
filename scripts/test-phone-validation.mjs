import assert from "node:assert/strict";
import { validateIsraeliPhone } from "../src/lib/phoneValidation.js";
import { assertBookingPhone, normalizeBookingPayload } from "../server/pelecardPayments.js";

for (const raw of ["0501234567", "050-123-4567", " 050 1234567 ", "+972501234567", "+972 (0)50-123-4567", "00972501234567", "\u200e050-1234567"]) {
  assert.deepEqual(validateIsraeliPhone(raw), { ok: true, normalized: "0501234567" }, raw);
}
assert.equal(validateIsraeliPhone("0771234567").ok, true);

const invalid = {
  "": "phone_required",
  "050123456": "phone_too_short",
  "501234567": "phone_too_short",
  "031234567": "phone_too_short",
  "05012345678": "phone_too_long",
  "+9725012345678": "phone_too_long",
  "1234567890": "phone_invalid_prefix",
  "050123456a": "phone_invalid_chars",
};
for (const [raw, error] of Object.entries(invalid)) {
  assert.equal(validateIsraeliPhone(raw).error, error, raw);
}
assert.equal(validateIsraeliPhone("0771234567", { mobileOnly: true }).error, "phone_not_mobile");

assert.equal(normalizeBookingPayload({ patient_phone: "+972-50-1234567" }).patient_phone, "0501234567");
assert.throws(() => assertBookingPhone({ patient_phone: "050123" }), { status: 400 });

console.log("phone validation tests passed");
