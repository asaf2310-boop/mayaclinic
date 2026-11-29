// Acceptance tests for treatment history. Run: node --test scripts/test-treatment-history.mjs
// Uses a temporary local PostgreSQL cluster and synthetic data. All other network
// calls are recorded and fail.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, test } from "node:test";
import { FAKE_SUPABASE_URL, createFakePostgrest, literal, startPostgres } from "./treatment-history/pgHarness.mjs";
import {
  OTHER_KEY, OTHER_PATIENT, PATIENT_KEY, insertAppointment, jerusalem,
} from "./treatment-history/fixtures.mjs";

const ACTOR = "maya-treatment-password";
const ADMIN_GMAIL = "admin.synthetic@gmail.com";
const SHARED = "test-shared-admin-password";
const SECOND_SHARED = "test-second-admin-password";
const TREATMENT = "test-treatment-only-password";

Object.assign(process.env, {
  SUPABASE_URL: FAKE_SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
  GOOGLE_CLIENT_ID: "test-client",
  GOOGLE_CLIENT_SECRET: "test-secret",
  ADMIN_SESSION_SECRET: "test-session-secret",
  ADMIN_ACCESS_PASSWORD: SHARED,
  ADMIN_ACCESS_PASSWORD_2: SECOND_SHARED,
  ADMIN_EMAILS: ADMIN_GMAIL,
  TREATMENT_ACCESS_PASSWORD: TREATMENT,
});

const { default: adminHandler } = await import("../api/admin.js");
const { default: publicHandler } = await import("../api/public-data.js");
const { setAdminSessionCookie } = await import("../server/adminSession.js");
const { appointmentStartInstant, hasAppointmentStarted, parseAppointmentTime } = await import(
  "../server/treatmentTime.js"
);

let db;
let calls = [];
let maya; // shared-password admin session, unlocked for treatment notes
const realFetch = globalThis.fetch;

before(async () => {
  db = await startPostgres();
  const postgrest = createFakePostgrest(db.sql);
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    calls.push({ method: (options.method || "GET").toUpperCase(), url: target });
    if (target.startsWith(`${FAKE_SUPABASE_URL}/rest/v1/`)) return postgrest(target, options);
    throw new Error("external call is forbidden in tests");
  };
});
after(() => {
  globalThis.fetch = realFetch;
  db?.stop();
});
beforeEach(async () => {
  // truncate skips the row triggers that forbid deletes
  await db.sql(
    "truncate treatment_session_audit, treatment_sessions, appointment_change_events, appointments cascade;"
  );
  maya = await unlocked();
  calls = [];
});

function cookie(session) {
  let header = "";
  setAdminSessionCookie({ setHeader: (_name, value) => (header = value) }, session);
  return header.split(";")[0];
}
const passwordCookie = () => cookie({ method: "password" });

async function call(handler, { method = "GET", query = {}, body, session = maya, host = "ofirbaby.vercel.app", headers = {} } = {}) {
  const result = { status: 200, body: null, headers: {} };
  const res = {
    setHeader: (name, value) => (result.headers[name.toLowerCase()] = value),
    getHeader: (name) => result.headers[name.toLowerCase()],
    status(code) { result.status = code; return this; },
    json(data) { result.body = data; return this; },
    end() { return this; },
    send(data) { result.body = data; return this; },
  };
  await handler(
    { method, query, body, headers: { host, ...(session ? { cookie: session } : {}), ...headers }, socket: {} },
    res
  );
  return result;
}
let attempt = 0;
/** Calls treatment-unlock; each call comes from its own address unless one is given. */
const unlock = (password, { session = passwordCookie(), ip, ...extra } = {}) =>
  call(adminHandler, {
    method: "POST",
    query: { action: "treatment-unlock" },
    body: { password },
    session,
    headers: { "x-forwarded-for": ip || `198.51.100.${(attempt += 1)}` },
    ...extra,
  });
const unlockCookieOf = (res) => String(res.headers["set-cookie"] || "").split(";")[0];
async function unlocked(session = passwordCookie()) {
  const res = await unlock(TREATMENT, { session });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return `${session}; ${unlockCookieOf(res)}`;
}
const history = (patientKey = PATIENT_KEY, extra = {}) =>
  call(adminHandler, { query: { action: "treatment-history", patientKey }, ...extra });
const save = (body, extra = {}) =>
  call(adminHandler, {
    method: "POST",
    query: { action: "treatment-save" },
    body: { patientKey: PATIENT_KEY, requestId: randomUUID(), ...body },
    ...extra,
  });
const voidIt = (body, extra = {}) =>
  call(adminHandler, {
    method: "POST",
    query: { action: "treatment-void" },
    body: { patientKey: PATIENT_KEY, requestId: randomUUID(), ...body },
    ...extra,
  });

const AREAS = { treatedAreas: ["neck", "shoulders"], pressure: "medium" };
const appt = (overrides) => insertAppointment(db.sql, overrides);
const finalize = async (overrides, fields = AREAS) => {
  const appointmentId = await appt(overrides);
  const res = await save({ appointmentId, finalize: true, fields });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return { appointmentId, ...res.body };
};
const count = async (table, where = "true") =>
  Number(await db.sql(`select count(*) from ${table} where ${where};`));
const appointmentJson = (id) =>
  db.sql(`select to_jsonb(a) from appointments a where id = ${literal(id)};`);
const numbered = async () =>
  (await history()).body.sessions.map((s) => `${s.number}:${s.treatment_date} ${s.appointment_snapshot.time}`);

describe("access control", () => {
  test("every treatment endpoint refuses callers without the treatment unlock", async () => {
    const { id, version } = await finalize({}, { ...AREAS, patientFeedback: "סוד" });
    const draftAppointment = await appt({ date: "2026-10-14" });
    const auditBefore = await count("treatment_session_audit");

    const endpoints = {
      read: (x) => history(PATIENT_KEY, x),
      create: (x) => save({ appointmentId: draftAppointment, fields: {} }, x),
      finalize: (x) => save({ appointmentId: draftAppointment, finalize: true, fields: AREAS }, x),
      edit: (x) => save({ sessionId: id, version, fields: { patientFeedback: "x" } }, x),
      void: (x) => voidIt({ sessionId: id, version }, x),
    };
    const [adminPart, unlockPart] = maya.split("; ");
    const [payload, signature] = unlockPart.split("=")[1].split(".");
    const adminPayload = adminPart.split("=")[1].split(".")[0];
    const google = cookie({ email: ADMIN_GMAIL, method: "google" });
    const otherLogin = cookie({ email: "second.admin@gmail.com", method: "google" });
    const callers = [
      ["no session", { session: null }, 401],
      ["anon key only", { session: null, headers: { apikey: "anon", authorization: "Bearer anon" } }, 401],
      ["unlock cookie without admin login", { session: unlockPart }, 401],
      ["forged admin cookie", { session: `admin_session=${adminPayload}.AAAA; ${unlockPart}` }, 401],
      ["shared-password admin", { session: adminPart }, 403],
      ["Google admin", { session: google }, 403],
      ["unlock copied to another login", { session: `${otherLogin}; ${unlockPart}` }, 403],
      ["forged unlock signature", { session: `${adminPart}; treatment_unlock=${payload}.${"A".repeat(signature.length)}` }, 403],
      ["treatment password sent as a header", { session: adminPart, headers: { authorization: `Bearer ${TREATMENT}` } }, 403],
      ["another domain", { host: "holistic.example.test" }, 403],
    ];
    for (const [who, extra, status] of callers) {
      for (const [name, endpoint] of Object.entries(endpoints)) {
        const res = await endpoint(extra);
        assert.equal(res.status, status, `${who} / ${name}`);
        assert.deepEqual(Object.keys(res.body).sort(), ["code", "error"], `${who} / ${name} leaked fields`);
        assert.equal(res.headers["cache-control"], "no-store");
        assert.equal(res.headers["set-cookie"], undefined, `${who} / ${name} issued a cookie`);
      }
    }
    assert.equal(await count("treatment_sessions"), 1);
    assert.equal(await count("treatment_session_audit"), auditBefore);
  });

  test("only the dedicated password unlocks, and only for a logged-in clinic admin", async () => {
    for (const wrong of [SHARED, SECOND_SHARED, "wrong-password-value", "", undefined]) {
      const res = await unlock(wrong);
      assert.equal(res.status, 403, String(wrong));
      assert.equal(res.body.code, "wrong_password");
      assert.equal(res.headers["set-cookie"], undefined);
    }
    assert.equal((await unlock(TREATMENT, { session: null })).status, 401);
    assert.equal((await unlock(TREATMENT, { host: "holistic.example.test" })).status, 403);
    assert.equal((await unlock(TREATMENT, { method: "GET" })).status, 405);

    for (const session of [passwordCookie(), cookie({ email: ADMIN_GMAIL, method: "google" })]) {
      const res = await unlock(TREATMENT, { session });
      assert.equal(res.status, 200);
      assert.match(res.headers["set-cookie"], /HttpOnly; SameSite=Strict; Secure; Max-Age=1800$/);
      assert.doesNotMatch(res.headers["set-cookie"], new RegExp(TREATMENT));
    }
  });

  test("the regular admin login is unchanged and does not open treatment history", async () => {
    const login = (password) =>
      call(adminHandler, {
        method: "POST", query: { action: "login" }, body: { password }, session: null,
        headers: { "x-forwarded-for": "203.0.113.9" },
      });
    for (const password of [SHARED, SECOND_SHARED]) {
      const res = await login(password);
      assert.equal(res.status, 200);
      const session = res.headers["set-cookie"].split(";")[0];
      assert.match(session, /^admin_session=/);
      assert.equal((await history(PATIENT_KEY, { session })).status, 403);
    }
    assert.equal((await login(TREATMENT)).status, 401);
  });

  test("an unset, short or shared treatment password disables access", async () => {
    try {
      for (const value of ["", "short-pass", SHARED, SECOND_SHARED]) {
        process.env.TREATMENT_ACCESS_PASSWORD = value;
        const res = await history();
        assert.equal(res.status, 403, value);
        assert.equal(res.body.code, "not_configured");
        assert.equal((await unlock(value)).status, 403);
      }
    } finally {
      process.env.TREATMENT_ACCESS_PASSWORD = TREATMENT;
    }
  });

  test("unlocks expire when idle, can be locked, and end on password change", async () => {
    const realNow = Date.now;
    try {
      const start = realNow();
      Date.now = () => start + 20 * 60000;
      const used = await history();
      assert.equal(used.status, 200);
      const extended = `${maya.split("; ")[0]}; ${unlockCookieOf(used)}`;
      Date.now = () => start + 31 * 60000;
      assert.equal((await history()).body.code, "locked");
      assert.equal((await history(PATIENT_KEY, { session: extended })).status, 200);
    } finally {
      Date.now = realNow;
    }

    const locked = await call(adminHandler, { method: "POST", query: { action: "treatment-lock" } });
    assert.equal(locked.status, 200);
    assert.match(locked.headers["set-cookie"], /^treatment_unlock=; .*Max-Age=0$/);

    try {
      process.env.TREATMENT_ACCESS_PASSWORD = "rotated-treatment-password";
      assert.equal((await history()).body.code, "locked");
    } finally {
      process.env.TREATMENT_ACCESS_PASSWORD = TREATMENT;
    }
  });

  test("repeated wrong passwords are throttled without blocking the admin login", async () => {
    const ip = "203.0.113.77";
    for (let i = 0; i < 8; i += 1) {
      assert.equal((await unlock("wrong-password-value", { ip })).status, 403);
    }
    assert.equal((await unlock(TREATMENT, { ip })).status, 429);
    const login = await call(adminHandler, {
      method: "POST", query: { action: "login" }, body: { password: SHARED }, session: null,
      headers: { "x-forwarded-for": ip },
    });
    assert.equal(login.status, 200);
  });

  test("writes are attributed to the credential, plus the Google account when present", async () => {
    const done = await finalize();
    const google = await unlocked(cookie({ email: ADMIN_GMAIL, method: "google" }));
    await save({ sessionId: done.id, version: 1, fields: { patientFeedback: "טוב" } }, { session: google });
    const actors = JSON.parse(await db.sql("select json_agg(actor order by id) from treatment_session_audit;"));
    assert.deepEqual(actors, [ACTOR, `${ACTOR} (${ADMIN_GMAIL})`]);
  });

  test("generic admin CRUD and public data cannot reach treatment tables", async () => {
    await finalize({}, { ...AREAS, therapistFeedback: "SECRET-NOTE" });
    const shared = passwordCookie();
    for (const entity of [
      "treatment_sessions", "treatment_session_audit",
      "appointments?select=*,treatment_sessions(*)&x=",
    ]) {
      for (const [method, action] of [["GET", "list"], ["GET", "filter"], ["POST", "create"], ["PATCH", "update"], ["DELETE", "delete"]]) {
        const res = await call(adminHandler, {
          method, session: shared, body: { row: {} },
          query: { action, entity, id: randomUUID() },
        });
        assert.equal(res.status, 400, `${action} ${entity}`);
      }
    }
    const injected = await call(adminHandler, {
      session: shared,
      query: { action: "list", entity: "appointments", order: "date.asc&select=*,treatment_sessions(*)&x=" },
    });
    assert.equal(injected.status, 400);

    const normal = await call(adminHandler, {
      session: shared,
      query: { action: "list", entity: "appointments", order: "-created_at" },
    });
    assert.equal(normal.status, 200);
    assert.doesNotMatch(JSON.stringify(normal.body), /SECRET-NOTE/);

    for (const entity of ["treatment_sessions", "appointments"]) {
      const res = await call(publicHandler, { session: null, query: { entity } });
      assert.doesNotMatch(JSON.stringify(res.body), /SECRET-NOTE/);
    }
  });

  test("anon and authenticated database roles have no access; the server cannot delete", async () => {
    await finalize();
    for (const role of ["anon", "authenticated"]) {
      for (const table of ["treatment_sessions", "treatment_session_audit"]) {
        await assert.rejects(db.sql(`select * from ${table};`, { role }), /permission denied/);
      }
    }
    await assert.rejects(db.sql("delete from treatment_sessions;", { role: "service_role" }), /permission denied/);
    await assert.rejects(db.sql("update treatment_session_audit set actor = 'x';", { role: "service_role" }), /permission denied/);
    await assert.rejects(db.sql("delete from treatment_sessions;"), /treatment_sessions_no_delete/);
    await assert.rejects(db.sql("delete from treatment_session_audit;"), /append_only/);
    assert.equal(await count("pg_policies", "tablename like 'treatment_session%'"), 0);
  });

  test("clinic and patient scoping is enforced on the server", async () => {
    const foreign = await appt({ tenant_id: "holistic" });
    const others = await appt({ ...OTHER_PATIENT, date: "2026-10-08" });
    for (const appointmentId of [foreign, others, randomUUID()]) {
      const res = await save({ appointmentId, finalize: true, fields: AREAS });
      assert.equal(res.status, 422);
    }
    const mine = await finalize({ date: "2026-10-09" });

    // A record of the same patient key in another clinic never shows up here.
    await db.sql(`insert into treatment_sessions (tenant_id, patient_key, appointment_id, appointment_snapshot,
      treatment_date, treatment_name, last_request_id, created_by, updated_by)
      values ('holistic', ${literal(PATIENT_KEY)}, ${literal(foreign)}, '{}', '2026-10-07', 'x', gen_random_uuid(), 'x', 'x');`);
    const res = await history();
    assert.deepEqual(res.body.sessions.map((s) => s.id), [mine.id]);
    assert.equal(res.body.drafts.length, 0);
    assert.ok(!res.body.appointments.some((a) => a.id === foreign || a.id === others));

    // Another patient's key cannot be used to change this record.
    assert.equal((await save({ patientKey: OTHER_KEY, sessionId: mine.id, version: 1, fields: {} })).status, 404);
    assert.equal((await voidIt({ patientKey: OTHER_KEY, sessionId: mine.id, version: 1 })).status, 404);
  });

  test("client-chosen tenant, authorship and unknown fields are rejected", async () => {
    const appointmentId = await appt();
    for (const extra of [{ tenant_id: "holistic" }, { created_by: "x" }, { status: "final" }]) {
      assert.equal((await save({ appointmentId, fields: {}, ...extra })).status, 400);
    }
    for (const fields of [
      { tenant_id: "holistic" }, { patient_feedback_source: "patient_self" },
      { treatedAreas: ["knee"] }, { pressure: "extreme" },
      { therapistFeedback: "א".repeat(601) }, { nextTimeNote: "א".repeat(141) },
    ]) {
      assert.equal((await save({ appointmentId, fields })).status, 400, JSON.stringify(Object.keys(fields)));
    }
    assert.equal((await history(PATIENT_KEY, { query: { action: "treatment-history", patientKey: PATIENT_KEY, tenant_id: "holistic" } })).status, 400);
    assert.equal((await history("no-phone|no-email")).status, 400);
    assert.equal(await count("treatment_sessions"), 0);
  });
});

describe("eligibility", () => {
  test("pending, cancelled, future and unparseable appointments are rejected and not listed", async () => {
    const bad = [
      await appt({ status: "pending" }),
      await appt({ status: "cancelled", date: "2026-10-08" }),
      await appt(jerusalem(1)),
      await appt({ date: "2099-01-01" }),
      await appt({ date: "2026-10-09", time: "בבוקר" }),
      await appt({ date: "2026-10-10", time: "24:00" }),
      await appt({ date: "2026-10-11", time: "09:00-10:00" }),
    ];
    for (const appointmentId of bad) {
      for (const finalizeNow of [false, true]) {
        const res = await save({ appointmentId, finalize: finalizeNow, fields: AREAS });
        assert.equal(res.status, 422);
      }
    }
    assert.deepEqual((await history()).body.appointments, []);
    assert.equal(await count("treatment_sessions"), 0);
  });

  test("an appointment that started a minute ago, or long ago, is accepted", async () => {
    const justStarted = await appt(jerusalem(-1));
    const old = await appt({ date: "2019-03-01", time: "9:00", status: "completed" });
    const listed = (await history()).body.appointments.map((a) => a.id);
    assert.deepEqual(listed, [justStarted, old]);
    for (const appointmentId of listed) {
      assert.equal((await save({ appointmentId, finalize: true, fields: AREAS })).status, 200);
    }
  });

  test("finalizing a draft re-checks eligibility; editing a final record does not", async () => {
    const appointmentId = await appt();
    const draft = await save({ appointmentId, fields: {} });
    await db.sql(`update appointments set status = 'cancelled' where id = ${literal(appointmentId)};`);
    const rejected = await save({ sessionId: draft.body.id, version: 1, finalize: true, fields: AREAS });
    assert.equal(rejected.status, 422);

    const done = await finalize({ date: "2026-10-08" });
    await db.sql(`update appointments set status = 'cancelled' where id = ${literal(done.appointmentId)};`);
    const edit = await save({ sessionId: done.id, version: 1, fields: { patientFeedback: "תיקון" } });
    assert.equal(edit.status, 200);
  });

  test("Jerusalem time, midnight and both DST transitions", () => {
    const at = (date, time) => new Date(appointmentStartInstant(date, time)).toISOString();
    assert.equal(at("2026-01-15", "10:00"), "2026-01-15T08:00:00.000Z");
    assert.equal(at("2026-07-15", "10:00"), "2026-07-15T07:00:00.000Z");
    assert.equal(at("2026-11-29", "00:00"), "2026-11-28T22:00:00.000Z");
    assert.equal(at("2026-11-29", "23:59"), "2026-11-29T21:59:00.000Z");
    // Spring forward: Fri 27.3.2026, 02:00 -> 03:00
    assert.equal(at("2026-03-27", "01:59"), "2026-03-26T23:59:00.000Z");
    assert.equal(at("2026-03-27", "02:30"), "2026-03-27T00:30:00.000Z"); // 03:30 local
    assert.equal(at("2026-03-27", "03:00"), "2026-03-27T00:00:00.000Z");
    // Fall back: Sun 25.10.2026, 02:00 -> 01:00 (01:30 happens twice; later one wins)
    assert.equal(at("2026-10-25", "00:30"), "2026-10-24T21:30:00.000Z");
    assert.equal(at("2026-10-25", "01:30"), "2026-10-24T23:30:00.000Z");
    assert.equal(at("2026-10-25", "02:00"), "2026-10-25T00:00:00.000Z");

    const start = appointmentStartInstant("2026-11-29", "10:00");
    assert.equal(hasAppointmentStarted("2026-11-29", "10:00", start - 1), false);
    assert.equal(hasAppointmentStarted("2026-11-29", "10:00", start), true);
    for (const [date, time] of [["2026-02-30", "10:00"], ["29.11.2026", "10:00"], ["2026-11-29", ""], ["2026-11-29", "10"], ["2026-11-29", "10:60"], [null, null]]) {
      assert.equal(appointmentStartInstant(date, time), null, `${date} ${time}`);
    }
    assert.equal(parseAppointmentTime("9:05:00"), "09:05");
  });
});

describe("drafts, numbering, retries and audit", () => {
  test("a draft has no row and no number; finalizing needs an area and adds exactly one", async () => {
    const appointmentId = await appt();
    const draft = await save({ appointmentId, fields: {} });
    assert.equal(draft.body.status, "draft");
    let view = (await history()).body;
    assert.equal(view.sessions.length, 0);
    assert.equal(view.drafts.length, 1);
    assert.equal(view.appointments[0].documentation.state, "draft");

    const noArea = await save({ sessionId: draft.body.id, version: 1, finalize: true, fields: { treatedAreas: [] } });
    assert.equal(noArea.status, 400);

    const done = await save({ sessionId: draft.body.id, version: 1, finalize: true, fields: AREAS });
    assert.equal(done.status, 200);
    view = (await history()).body;
    assert.equal(view.drafts.length, 0);
    assert.equal(view.sessions.length, 1);
    assert.equal(view.sessions[0].number, 1);
    assert.equal(view.sessions[0].therapist_feedback, "צוואר, כתפיים. לחץ: בינונית");
    const emptied = await save({ sessionId: draft.body.id, version: 2, fields: { treatedAreas: [] } });
    assert.equal(emptied.status, 400);
  });

  test("numbers follow date then time; backdating shifts them and voiding restores them", async () => {
    await finalize({ date: "2026-11-04", time: "10:00" });
    await finalize({ date: "2026-11-04", time: "9:00" });
    await finalize({ date: "2026-11-18", time: "08:00" });
    assert.deepEqual(await numbered(), ["3:2026-11-18 08:00", "2:2026-11-04 10:00", "1:2026-11-04 09:00"]);

    const old = await finalize({ date: "2026-10-14" });
    assert.deepEqual(await numbered(), ["4:2026-11-18 08:00", "3:2026-11-04 10:00", "2:2026-11-04 09:00", "1:2026-10-14 17:00"]);

    assert.equal((await voidIt({ sessionId: old.id, version: 1 })).status, 200);
    assert.deepEqual(await numbered(), ["3:2026-11-18 08:00", "2:2026-11-04 10:00", "1:2026-11-04 09:00"]);

    // The appointment is eligible again, and the voided record stays voided.
    assert.equal((await save({ sessionId: old.id, version: 2, fields: {} })).status, 409);
    assert.equal((await save({ appointmentId: old.appointmentId, finalize: true, fields: AREAS })).status, 200);
    assert.equal(await count("treatment_sessions"), 5);
  });

  test("identical retries are harmless; concurrent saves keep one record", async () => {
    const appointmentId = await appt();
    const body = { appointmentId, requestId: randomUUID(), finalize: true, fields: AREAS };
    const both = await Promise.all([save(body), save(body)]);
    assert.deepEqual(both.map((r) => r.status), [200, 200]);
    assert.equal(both[0].body.id, both[1].body.id);
    assert.equal((await save(body)).status, 200);
    assert.equal(await count("treatment_sessions"), 1);
    assert.equal(await count("treatment_session_audit"), 1);

    // A different window creating the same appointment is told, not overwritten.
    const second = await save({ appointmentId, finalize: true, fields: AREAS });
    assert.equal(second.status, 409);
    assert.equal(second.body.code, "already_documented");

    const race = await appt({ date: "2026-10-08" });
    const raced = await Promise.all([1, 2].map(() => save({ appointmentId: race, fields: {} })));
    assert.deepEqual(raced.map((r) => r.status).sort(), [200, 409]);
    assert.equal(await count("treatment_sessions"), 2);
  });

  test("version checks stop one window overwriting another", async () => {
    const { id } = await finalize();
    const edit = { sessionId: id, version: 1, requestId: randomUUID(), fields: { patientFeedback: "ראשון" } };
    assert.equal((await save(edit)).body.version, 2);
    assert.equal((await save(edit)).body.version, 2); // retry
    const stale = await save({ sessionId: id, version: 1, fields: { patientFeedback: "שני" } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "version_conflict");
    assert.equal((await voidIt({ sessionId: id, version: 1 })).status, 409);
    assert.equal((await history()).body.sessions[0].patient_feedback, "ראשון");

    const parallel = await Promise.all(
      ["א", "ב"].map((text) => save({ sessionId: id, version: 2, fields: { patientFeedback: text } }))
    );
    assert.deepEqual(parallel.map((r) => r.status).sort(), [200, 409]);
    assert.equal(await count("treatment_session_audit", "action = 'edit_final'"), 2);

    const voidBody = { sessionId: id, version: 3, requestId: randomUUID() };
    assert.equal((await voidIt(voidBody)).status, 200);
    assert.equal((await voidIt(voidBody)).status, 200);
    assert.equal(await count("treatment_session_audit", "action = 'void'"), 1);
  });

  test("patient feedback is attributed; every write leaves an audit row", async () => {
    const appointmentId = await appt();
    const draft = await save({ appointmentId, fields: {} });
    await save({ sessionId: draft.body.id, version: 1, fields: AREAS });
    await save({ sessionId: draft.body.id, version: 2, finalize: true, fields: {} });
    await save({ sessionId: draft.body.id, version: 3, fields: { patientFeedback: "ישנתי טוב" } });
    let row = (await history()).body.sessions[0];
    assert.equal(row.patient_feedback_source, "therapist_on_behalf");
    assert.equal(row.patient_feedback_by, ACTOR);
    assert.ok(row.patient_feedback_at);
    assert.equal(row.updated_by, ACTOR);
    assert.equal("last_request_id" in row, false);
    await save({ sessionId: draft.body.id, version: 4, fields: { patientFeedback: "" } });
    row = (await history()).body.sessions[0];
    assert.equal(row.patient_feedback, null);
    assert.equal(row.patient_feedback_source, null);
    await voidIt({ sessionId: draft.body.id, version: 5 });

    const audit = JSON.parse(await db.sql(`select json_agg(a order by id) from treatment_session_audit a;`));
    assert.deepEqual(audit.map((a) => a.action), ["create_draft", "save_draft", "finalize", "edit_final", "edit_final", "void"]);
    assert.ok(audit.every((a) => a.actor === ACTOR && a.at && a.after));
    assert.equal(audit[0].before, null);
    assert.equal(audit[3].before.patient_feedback, null);
    assert.equal(audit[3].after.patient_feedback, "ישנתי טוב");
  });
});

describe("independence from appointments, payments, messages and calendar", () => {
  test("documentation writes only the treatment table and calls nothing else", async () => {
    const appointmentId = await appt({ paid: true });
    const before = await appointmentJson(appointmentId);
    calls = [];
    const draft = await save({ appointmentId, fields: {} });
    await save({ sessionId: draft.body.id, version: 1, finalize: true, fields: AREAS });
    await save({ sessionId: draft.body.id, version: 2, fields: { patientFeedback: "טוב" } });
    await history();
    await voidIt({ sessionId: draft.body.id, version: 3 });

    assert.equal(await appointmentJson(appointmentId), before);
    assert.equal(await count("appointment_change_events"), 0);
    for (const { method, url } of calls) {
      assert.ok(url.startsWith(`${FAKE_SUPABASE_URL}/rest/v1/`), "external call");
      const table = new URL(url).pathname.split("/").pop();
      if (method === "GET") assert.match(table, /^(appointments|treatment_sessions)$/);
      else assert.equal(table, "treatment_sessions", `${method} ${table}`);
    }
  });

  test("the treatment modules import no booking, payment, messaging or calendar code", () => {
    const allowed = new Set([
      "./supabaseServer.js", "./treatmentTime.js", "./treatmentAccess.js", "./treatmentSessions.js",
      "./adminSession.js", "./adminRateLimit.js", "./clinicTenant.js", "node:crypto",
      "../src/lib/customers.js", "../src/lib/treatmentNotes.js",
    ]);
    for (const name of ["treatmentHttp", "treatmentSessions", "treatmentAccess", "treatmentTime"]) {
      const source = readFileSync(new URL(`../server/${name}.js`, import.meta.url), "utf8");
      for (const [, specifier] of source.matchAll(/from\s+"([^"]+)"/g)) {
        assert.ok(allowed.has(specifier), `${name} imports ${specifier}`);
      }
      assert.doesNotMatch(source, /import\(/);
    }
  });

  for (const scenario of ["cancel", "delete"]) {
    test(`a finalized record survives an admin ${scenario} of its appointment`, async () => {
      const done = await finalize({ date: "2026-11-18" });
      const draftAppointment = await appt({ date: "2026-11-25" });
      const draft = await save({ appointmentId: draftAppointment, fields: {} });
      for (const id of [done.appointmentId, draftAppointment]) {
        const res = await call(adminHandler, {
          method: scenario === "delete" ? "DELETE" : "PATCH",
          query: { action: scenario === "delete" ? "delete" : "update", entity: "appointments", id },
          body: { row: { status: "cancelled" } },
          session: passwordCookie(), // existing admin behaviour is unchanged
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));
      }
      if (scenario === "delete") assert.equal(await count("appointments"), 0);

      const view = (await history()).body;
      assert.equal(view.sessions.length, 1);
      assert.equal(view.sessions[0].number, 1);
      assert.equal(view.sessions[0].treatment_date, "2026-11-18");
      assert.equal(view.sessions[0].treatment_name, "עיסוי שוודי");
      assert.equal(view.sessions[0].appointment_cancelled, true);
      assert.equal(view.sessions[0].appointment_id === null, scenario === "delete");
      assert.equal(view.patientName, "נועה דוגמה");

      const cannot = await save({ sessionId: draft.body.id, version: 1, finalize: true, fields: AREAS });
      assert.equal(cannot.status, 422);
      assert.equal((await save({ sessionId: done.id, version: 1, fields: { patientFeedback: "תיקון" } })).status, 200);
      assert.equal((await voidIt({ sessionId: done.id, version: 2 })).status, 200);
      assert.equal((await history()).body.sessions.length, 0);
      assert.ok((await count("treatment_session_audit", `session_id = ${literal(done.id)}`)) >= 3);
      if (scenario === "delete") {
        assert.equal(await count("treatment_session_audit", "action = 'appointment_deleted' and actor = 'system'"), 2);
      }
    });
  }
});
