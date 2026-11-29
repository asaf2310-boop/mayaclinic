// Local preview with synthetic data: Vite + the real API handlers + in-memory Postgres.
//   node scripts/treatment-history/dev-server.mjs [path-to-pglite/dist/index.js]
// Then open http://localhost:5199/__test-login (or ?as=password for a shared-password
// session). Test-only: binds to 127.0.0.1 and never reaches a real service.
import { randomUUID } from "node:crypto";
import { FAKE_SUPABASE_URL, createFakePostgrest, startPostgres } from "./pgHarness.mjs";
import { OTHER_PATIENT, PATIENT_KEY, insertAppointment, jerusalem } from "./fixtures.mjs";

if (process.argv[2]) process.env.PGLITE_MODULE = process.argv[2];

const MAYA = "maya.synthetic@gmail.com";
Object.assign(process.env, {
  SUPABASE_URL: FAKE_SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: "local-test-key",
  GOOGLE_CLIENT_ID: "local-test-client",
  GOOGLE_CLIENT_SECRET: "local-test-secret",
  ADMIN_SESSION_SECRET: randomUUID(),
  ADMIN_EMAILS: MAYA,
  TREATMENT_NOTES_EMAILS: MAYA,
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
    email: MAYA,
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

const { createServer } = await import("vite");

function apiPlugin() {
  return {
    name: "local-test-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url, "http://localhost");
        if (url.pathname === "/__test-login") {
          const password = url.searchParams.get("as") === "password";
          setAdminSessionCookie(res, password ? { method: "password" } : { email: MAYA, method: "google" });
          res.statusCode = 302;
          res.setHeader("Location", `/admin/patient/${encodeURIComponent(PATIENT_KEY)}`);
          res.end();
          return;
        }
        if (url.pathname !== "/api/admin") return next();
        let raw = "";
        for await (const chunk of req) raw += chunk;
        req.query = Object.fromEntries(url.searchParams);
        req.body = raw;
        req.headers.host = "localhost"; // the tenant map lists hosts without a port
        res.status = (code) => ((res.statusCode = code), res);
        res.json = (data) => {
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(data));
        };
        await adminHandler(req, res);
      });
    },
  };
}

const vite = await createServer({
  server: { host: "127.0.0.1", port: 5199, strictPort: true },
  plugins: [apiPlugin()],
});
await vite.listen();
console.log("Local treatment-history preview: http://localhost:5199/__test-login");
