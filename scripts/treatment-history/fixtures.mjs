// Synthetic data only. Nobody here is a real patient.
import { literal } from "./pgHarness.mjs";
import { getCustomerKey } from "../../src/lib/customers.js";

export const PATIENT = {
  patient_name: "נועה דוגמה",
  patient_phone: "050-0000001",
  patient_email: "noa@example.test",
};
export const OTHER_PATIENT = {
  patient_name: "דנה בדיקה",
  patient_phone: "050-0000002",
  patient_email: "dana@example.test",
};
export const PATIENT_KEY = getCustomerKey(PATIENT);
export const OTHER_KEY = getCustomerKey(OTHER_PATIENT);

/** Jerusalem wall clock `offsetMinutes` from now, as { date, time }. */
export function jerusalem(offsetMinutes = 0) {
  const text = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Jerusalem",
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(Date.now() + offsetMinutes * 60000));
  const [date, time] = text.split(" ");
  return { date, time };
}

export async function insertAppointment(sql, overrides = {}) {
  const row = {
    ...PATIENT,
    tenant_id: "maya",
    treatment_name: "עיסוי שוודי",
    treatment_price: 250,
    date: "2026-10-07",
    time: "17:00",
    status: "confirmed",
    paid: false,
    ...overrides,
  };
  const columns = Object.keys(row);
  return sql(
    `insert into appointments (${columns.join(",")}) values (${columns
      .map((c) => literal(row[c]))
      .join(",")}) returning id;`
  );
}
