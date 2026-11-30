import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertPersistedAppointmentResult } from "../server/pelecardPayments.js";

const root = dirname(fileURLToPath(import.meta.url));

assert.throws(
  () =>
    assertPersistedAppointmentResult({
      expectedCount: 1,
      createdIds: [],
      createdRows: [],
    }),
  (error) => error?.code === "appointments_not_persisted"
);

const paymentStepSrc = readFileSync(
  join(root, "../src/components/booking/PaymentStep.jsx"),
  "utf8"
);
assert.match(
  paymentStepSrc,
  /createPayboxBooking/,
  "PaymentStep must create the PayBox booking"
);
const startHandler = paymentStepSrc.slice(
  paymentStepSrc.indexOf("const handleStartPayboxPayment"),
  paymentStepSrc.indexOf("const handleCancelPayboxPayment")
);
assert.ok(startHandler.includes("savePendingPaybox"), "start handler not found");
assert.doesNotMatch(
  startHandler,
  /createPayboxBooking/,
  "opening PayBox must not book an appointment"
);
assert.match(
  paymentStepSrc,
  /if \(!payboxPaid \|\| payboxBookingInFlight\.current\) return;[\s\S]*await createPayboxBooking/,
  "booking must require the customer's payment confirmation"
);
assert.equal(
  paymentStepSrc.match(/createPayboxBooking\(/g).length,
  1,
  "only the confirmation handler may book"
);
assert.match(
  paymentStepSrc,
  /payboxSuccess/,
  "PayBox success UI must require persisted appointments"
);

const clientSrc = readFileSync(join(root, "../src/lib/payboxBooking.js"), "utf8");
assert.match(
  clientSrc,
  /action:\s*"createPayboxBooking"/,
  "client must POST createPayboxBooking"
);
assert.match(
  clientSrc,
  /countPersistedAppointments/,
  "client createPayboxBooking must reject empty persistence"
);

const serverSrc = readFileSync(join(root, "../server/pelecardPayments.js"), "utf8");
assert.match(
  serverSrc,
  /export async function createPayboxBooking/,
  "server must export createPayboxBooking"
);
assert.match(
  serverSrc,
  /paymentNote:\s*"תשלום ב-PayBox/,
  "PayBox booking must record external PayBox payment note"
);
assert.match(
  serverSrc,
  /paid:\s*false/,
  "PayBox must not mark paid without server verification"
);
assert.match(
  serverSrc,
  /sourceLabel:\s*"PayBox"/,
  "clinic notify must label PayBox source"
);
assert.match(
  serverSrc,
  /requireCalendarSync:\s*true/,
  "PayBox booking must require clinic calendar sync before confirmations"
);
assert.match(
  serverSrc,
  /eventType:\s*"create"/,
  "PayBox booking must persist durable calendar sync job"
);
assert.match(
  serverSrc,
  /syncCalendarForChangeEvent/,
  "PayBox booking must sync via durable calendar change path"
);
assert.match(
  serverSrc,
  /await maybeSendConfirmationEmail\(persisted\.createdRows\);[\s\S]*await maybeSendClinicBookingNotify\(persisted\.createdRows,\s*\{\s*sourceLabel:\s*"PayBox"/,
  "PayBox must send patient + clinic emails after persistence"
);

const apiSrc = readFileSync(join(root, "../api/public-data.js"), "utf8");
assert.match(
  apiSrc,
  /action === "createPayboxBooking"/,
  "public-data API must expose createPayboxBooking"
);

const paymentLinksSrc = readFileSync(join(root, "../src/lib/paymentLinks.js"), "utf8");
assert.match(
  paymentLinksSrc,
  /getPayboxPaymentDetails/,
  "PayBox still opens external links.payboxapp.com (no webhook)"
);

const { savePendingPaybox, readPendingPaybox, clearPendingPaybox, PAYBOX_PENDING_TTL_MS } =
  await import("../src/lib/payboxPending.js");
const items = new Map();
const storage = {
  getItem: (key) => items.get(key) ?? null,
  setItem: (key, value) => items.set(key, value),
  removeItem: (key) => items.delete(key),
};
const pending = {
  formData: { patient_name: "בדיקה", appointments: [{ date: "2030-01-01", time: "10:00" }] },
  treatment: { id: "t1", name: "טיפול", price: 250 },
};
savePendingPaybox(pending, { storage, now: 1000 });
assert.deepEqual(readPendingPaybox({ storage, now: 2000 }).formData, pending.formData);
assert.equal(readPendingPaybox({ storage, now: 1000 + PAYBOX_PENDING_TTL_MS }), null);
assert.equal(items.size, 0, "expired pending payment must be removed");
savePendingPaybox(pending, { storage });
clearPendingPaybox({ storage });
assert.equal(readPendingPaybox({ storage }), null);

console.log("paybox booking confirm email path: ok");
