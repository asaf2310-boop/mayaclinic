// Local preview with synthetic data: Vite + the real API handlers + in-memory Postgres.
//   node scripts/treatment-history/dev-server.mjs [path-to-pglite/dist/index.js]
// Then open http://localhost:5199/__test-login (a shared-password admin session). Test-only: binds to 127.0.0.1 and never reaches a real service.
import { randomUUID } from "node:crypto";
import { FAKE_SUPABASE_URL, createFakePostgrest, startPostgres } from "./pgHarness.mjs";
import { OTHER_PATIENT, PATIENT_KEY, insertAppointment, jerusalem } from "./fixtures.mjs";
import { startLocalApp } from "./localApi.mjs";

if (process.argv[2]) process.env.PGLITE_MODULE = process.argv[2];

const ACTOR = "shared-admin-password";
Object.assign(process.env, {
  SUPABASE_URL: FAKE_SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: "local-test-key",
  ADMIN_ACCESS_PASSWORD: "local-shared-admin-password",
  ADMIN_SESSION_SECRET: randomUUID(),
  VITE_SUPABASE_URL: FAKE_SUPABASE_URL,
  VITE_SUPABASE_ANON_KEY: "local-test-anon",
  VITE_CLINIC_TENANT_ID: "maya",
});

const db = await startPostgres();
const postgrest = createFakePostgrest(db.sql);
const realFetch = globalThis.fetch;
globalThis.fetch = (url, options) => {
  const target = String(url);
  if (target.startsWith(`${FAKE_SUPABASE_URL}/`)) return postgrest(target, options);
  if (/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(target)) return realFetch(url, options);
  return Promise.reject(new Error("external calls are disabled in the local preview"));
};

const { default: adminHandler } = await import("../../api/admin.js");
const { setAdminSessionCookie } = await import("../../server/adminSession.js");
const { createTreatmentService } = await import("../../server/treatmentSessions.js");

// Fictional patient matching the specification's mock-up.
const service = createTreatmentService();
const seed = async (date, time, treatment_name, doc) => {
  const appointmentId = await insertAppointment(db.sql, { date, time, treatment_name });
  if (!doc) return appointmentId;
  const { finalize = true, ...fields } = doc;
  await service.save({
    tenantId: "maya",
    actor: ACTOR,
    body: { patientKey: PATIENT_KEY, appointmentId, finalize, fields, requestId: randomUUID() },
  });
  return appointmentId;
};
await seed("2026-10-07", "17:00", "עיסוי שוודי", {
  treatedAreas: ["upper_back", "shoulders"],
  therapistFeedback: "ראיון ראשון, שרירים מכווצים בגב ובכתפיים. מטרה: להקלה בכאבים",
  patientFeedback: "מגיעה מהמלצה של חברה, מצפה להקלה",
});
await seed("2026-10-14", "17:00", "עיסוי שוודי");
await seed("2026-10-21", "17:00", "עיסוי שוודי", {
  treatedAreas: ["upper_back", "shoulders"], pressure: "medium", patientResponse: "relief",
  patientFeedback: "קצת כאב בבוקר אחרי הטיפול, אחר כך שיפור",
});
await seed("2026-11-04", "17:00", "עיסוי שוודי", {
  treatedAreas: ["lower_back"], pressure: "firm",
  therapistFeedback: "גב תחתון, לחץ חזק. המטופלת נרגעה בסוף",
});
const later = await seed("2026-11-18", "17:00", "עיסוי שוודי", {
  treatedAreas: ["shoulders", "neck"], pressure: "medium",
  therapistFeedback: "כתפיים וצוואר, לחץ בינוני. שיפור בטווח התנועה. לבדוק כאב בכתף ימנית",
  nextTimeNote: "לשאול על הכאב בכתף ימנית בבוקר",
  patientFeedback: "הכתף הימנית פחות קשוחה, ישנתי טוב",
});
await db.sql(`update appointments set status = 'cancelled' where id = '${later}';`);
await seed("2026-11-25", "10:30", "עיסוי רקמות עמוק", { finalize: false, treatedAreas: ["legs"] });
await insertAppointment(db.sql, { ...jerusalem(60 * 24 * 3), treatment_name: "עיסוי שוודי" });
await insertAppointment(db.sql, { ...OTHER_PATIENT, date: "2026-11-01", time: "09:00" });

// More fictional patients, for trying the customer search.
for (const [patient_name, patient_phone, patient_email] of [
  ["יעל בדויה-לדוגמה", "050-0000003", "yael@example.test"],
  ["נועם פיקטיבי", "050-0000004", "noam@example.test"],
]) {
  await insertAppointment(db.sql, {
    patient_name, patient_phone, patient_email, date: "2026-11-10", time: "12:00",
  });
}

await startLocalApp({
  adminHandler,
  intercept(url, res) {
    if (url.pathname !== "/__test-login") return false;
    setAdminSessionCookie(res, { method: "password" });
    res.statusCode = 302;
    res.setHeader("Location", `/admin/patient/${encodeURIComponent(PATIENT_KEY)}`);
    res.end();
    return true;
  },
});
console.log("Local treatment-history preview: http://localhost:5199/__test-login");
