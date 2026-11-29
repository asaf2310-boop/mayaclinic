// Validates the treatment feature against a Supabase TEST project (synthetic data).
//   node --env-file=.env.treatment-test scripts/treatment-history/validate-supabase.mjs
//   node scripts/treatment-history/validate-supabase.mjs --selftest   (PGlite; checks the script)
// Apply supabase/treatment-sessions.sql to the project first. Admin sessions are
// signed locally, and the passwords are random values generated for each run.
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { guardNetwork, isolateProcessEnv, loadTestEnvironment } from "./testEnv.mjs";

const selftest = process.argv.includes("--selftest");
let env;
let transport = globalThis.fetch;
let stop = () => {};
if (selftest) {
  const { FAKE_SUPABASE_URL, createFakePostgrest, startPostgres } = await import("./pgHarness.mjs");
  const db = await startPostgres();
  env = { url: FAKE_SUPABASE_URL, anonKey: "selftest-anon", serviceKey: "selftest-service" };
  isolateProcessEnv(env);
  transport = createFakePostgrest(db.sql, { anonKey: env.anonKey });
  stop = db.stop;
} else {
  env = loadTestEnvironment();
}

const ACTOR = "maya-treatment-password";
const treatmentPassword = randomUUID();
Object.assign(process.env, {
  ADMIN_SESSION_SECRET: randomUUID(),
  ADMIN_ACCESS_PASSWORD: randomUUID(),
  TREATMENT_ACCESS_PASSWORD: treatmentPassword,
});
const calls = guardNetwork(env.url, { transport });

const { default: adminHandler } = await import("../../api/admin.js");
const { setAdminSessionCookie } = await import("../../server/adminSession.js");
const { getCustomerKey } = await import("../../src/lib/customers.js");

function cookie(session) {
  let header = "";
  setAdminSessionCookie({ setHeader: (_name, value) => (header = value) }, session);
  return header.split(";")[0];
}
const SESSIONS = {
  password: cookie({ method: "password" }),
  google: cookie({ email: "admin.synthetic@gmail.com", method: "google" }),
};

async function api(action, { method = "GET", query = {}, body, as = "maya" } = {}) {
  const out = { status: 200, body: null, cookie: "" };
  const res = {
    setHeader(name, value) {
      if (name === "Set-Cookie") out.cookie = value.split(";")[0];
    },
    getHeader() {},
    end() { return this; },
    status(code) { out.status = code; return this; },
    json(data) { out.body = data; return this; },
  };
  const headers = { host: "ofirbaby.vercel.app", ...(as ? { cookie: SESSIONS[as] } : {}) };
  await adminHandler({ method, query: { action, ...query }, body, headers, socket: {} }, res);
  return out;
}

// Maya: an ordinary password session, unlocked with the treatment password.
const unlocked = await api("treatment-unlock", {
  method: "POST",
  body: { password: treatmentPassword },
  as: "password",
});
assert.equal(unlocked.status, 200, "unlock failed");
SESSIONS.maya = `${SESSIONS.password}; ${unlocked.cookie}`;

/** Direct REST call with the given database key. */
async function rest(path, { key = env.serviceKey, ...options } = {}) {
  const response = await fetch(`${env.url}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { ok: response.ok, status: response.status, data };
}
const rows = async (path) => {
  const res = await rest(path);
  assert.ok(res.ok, `read ${path.split("?")[0]} -> ${res.status} ${res.data?.code || ""}`);
  return res.data;
};

const run = randomUUID().slice(0, 8);
const patient = {
  patient_name: `בדיקה ${run}`,
  patient_phone: `050-1${randomInt(100000, 999999)}`,
  patient_email: `synthetic-${run}@example.test`,
};
const patientKey = getCustomerKey(patient);
let day = Date.UTC(2001 + randomInt(0, 18), randomInt(0, 12), 1);
const appointmentIds = [];

async function appointment(overrides = {}) {
  day += 86400000; // one per date, so the seed itself does not collide with slot rules
  const res = await rest("appointments", {
    method: "POST",
    body: JSON.stringify({
      ...patient,
      tenant_id: "maya",
      treatment_name: "בדיקה סינתטית",
      date: new Date(day).toISOString().slice(0, 10),
      time: "10:00",
      status: "confirmed",
      paid: false,
      ...overrides,
    }),
  });
  if (!res.ok) {
    const reason = String(res.data?.message || "").split("\n")[0];
    const error = new Error(`appointment insert failed (${res.data?.code}) ${reason}`);
    error.blocked = true;
    throw error;
  }
  appointmentIds.push(res.data[0].id);
  return res.data[0].id;
}
const save = (body, options) =>
  api("treatment-save", {
    method: "POST",
    body: { patientKey, requestId: randomUUID(), ...body },
    ...options,
  });
const voidIt = (body, options) =>
  api("treatment-void", {
    method: "POST",
    body: { patientKey, requestId: randomUUID(), ...body },
    ...options,
  });
const history = (options) => api("treatment-history", { query: { patientKey }, ...options });
const auditOf = (id) =>
  rows(`treatment_session_audit?session_id=eq.${id}&select=action,actor,before,after&order=id.asc`);
const activeFor = (id) =>
  rows(`treatment_sessions?appointment_id=eq.${id}&voided_at=is.null&select=id,version,status`);
const AREAS = { treatedAreas: ["neck"], pressure: "light" };
const statusesOf = (out) => out.map((r) => r.status).sort().join();
const parallel = (make) => Promise.all(Array.from({ length: 8 }, (_value, i) => make(i)));

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push(["PASS", name]);
  } catch (error) {
    const detail = String(error.message).split("\n")[0];
    results.push([error.blocked ? "BLOCKED" : "FAIL", name, detail]);
  }
}

await check("migration present; server key can read both tables", async () => {
  await rows("treatment_sessions?select=id&limit=1");
  await rows("treatment_session_audit?select=id&limit=1");
});

await check("public anon key is refused on both tables", async () => {
  for (const table of ["treatment_sessions", "treatment_session_audit"]) {
    for (const [path, options] of [[`${table}?select=*`, {}], [table, { method: "POST", body: JSON.stringify({ tenant_id: "maya" }) }]]) {
      const res = await rest(path, { key: env.anonKey, ...options });
      assert.ok(
        [401, 403].includes(res.status) || res.data?.code === "42501",
        `${table} -> ${res.status} ${res.data?.code}`
      );
    }
  }
});

await check("draft, save, finalize, edit and void each leave one audit row", async () => {
  const appointmentId = await appointment();
  const draft = await save({ appointmentId, fields: {} });
  assert.equal(draft.status, 200, JSON.stringify(draft.body));
  const { id } = draft.body;
  assert.equal((await history()).body.sessions.length, 0);
  assert.equal((await save({ sessionId: id, version: 1, fields: AREAS })).status, 200);
  assert.equal((await save({ sessionId: id, version: 2, finalize: true, fields: {} })).status, 200);
  assert.equal((await history()).body.sessions.find((s) => s.id === id)?.number, 1);
  assert.equal((await save({ sessionId: id, version: 3, fields: { patientFeedback: "בדיקה" } })).status, 200);
  assert.equal((await voidIt({ sessionId: id, version: 4 })).status, 200);
  assert.equal((await history()).body.sessions.length, 0);
  const audit = await auditOf(id);
  assert.deepEqual(
    audit.map((a) => a.action),
    ["create_draft", "save_draft", "finalize", "edit_final", "void"]
  );
  assert.ok(audit.every((a) => a.actor === ACTOR && a.after));
});

await check("concurrent creates with different requests: one record, others 409", async () => {
  for (let round = 0; round < 5; round += 1) {
    const appointmentId = await appointment();
    const out = await parallel(() => save({ appointmentId, finalize: true, fields: AREAS }));
    assert.equal(statusesOf(out), "200,409,409,409,409,409,409,409", `round ${round}`);
    const active = await activeFor(appointmentId);
    assert.equal(active.length, 1);
    assert.equal((await auditOf(active[0].id)).length, 1);
  }
});

await check("concurrent identical retries: all succeed, one record, one audit row", async () => {
  const appointmentId = await appointment();
  const requestId = randomUUID();
  const out = await parallel(() => save({ appointmentId, requestId, finalize: true, fields: AREAS }));
  assert.ok(out.every((r) => r.status === 200), statusesOf(out));
  assert.equal(new Set(out.map((r) => r.body.id)).size, 1);
  assert.equal((await activeFor(appointmentId)).length, 1);
  assert.equal((await auditOf(out[0].body.id)).length, 1);
});

await check("concurrent edits of one version: exactly one wins", async () => {
  const appointmentId = await appointment();
  const { body } = await save({ appointmentId, finalize: true, fields: AREAS });
  const out = await parallel((i) =>
    save({ sessionId: body.id, version: 1, fields: { patientFeedback: `עריכה ${i}` } })
  );
  assert.equal(statusesOf(out), "200,409,409,409,409,409,409,409");
  assert.equal((await activeFor(appointmentId))[0].version, 2);
  assert.equal((await auditOf(body.id)).length, 2);
});

await check("database refuses deletes and audit changes with the server key", async () => {
  const appointmentId = await appointment();
  const { body } = await save({ appointmentId, fields: {} });
  assert.equal((await rest(`treatment_sessions?id=eq.${body.id}`, { method: "DELETE" })).ok, false);
  for (const options of [{ method: "PATCH", body: JSON.stringify({ actor: "x" }) }, { method: "DELETE" }]) {
    const res = await rest(`treatment_session_audit?session_id=eq.${body.id}`, options);
    assert.equal(res.ok, false, `audit ${options.method} -> ${res.status}`);
  }
  assert.equal((await activeFor(appointmentId)).length, 1);
});

await check("admin sessions without the treatment unlock get 403; no session 401", async () => {
  const appointmentId = await appointment();
  const { body } = await save({ appointmentId, finalize: true, fields: AREAS });
  const other = await appointment();
  for (const [as, status] of [["password", 403], ["google", 403], [null, 401]]) {
    const out = [
      await history({ as }),
      await save({ appointmentId: other, fields: {} }, { as }),
      await save({ appointmentId: other, finalize: true, fields: AREAS }, { as }),
      await save({ sessionId: body.id, version: 1, fields: {} }, { as }),
      await voidIt({ sessionId: body.id, version: 1 }, { as }),
    ];
    for (const res of out) {
      assert.equal(res.status, status, String(as));
      assert.deepEqual(Object.keys(res.body).sort(), ["code", "error"]);
    }
  }
  assert.equal((await activeFor(other)).length, 0);
});

await check("documentation leaves the appointment unchanged and only calls the database", async () => {
  const appointmentId = await appointment({ paid: true });
  const read = async () => JSON.stringify(await rows(`appointments?id=eq.${appointmentId}&select=*`));
  const before = await read();
  const from = calls.length;
  const { body } = await save({ appointmentId, fields: {} });
  await save({ sessionId: body.id, version: 1, finalize: true, fields: AREAS });
  await save({ sessionId: body.id, version: 2, fields: { patientFeedback: "בדיקה" } });
  await history();
  await voidIt({ sessionId: body.id, version: 3 });
  for (const call of calls.slice(from)) {
    assert.ok(call.allowed, "an outside call was attempted");
    if (call.method !== "GET") assert.match(new URL(call.url).pathname, /\/treatment_sessions$/);
  }
  assert.equal(await read(), before);
  const events = await rows(`appointment_change_events?appointment_id=eq.${appointmentId}&select=id`);
  assert.equal(events.length, 0);
});

await check("admin list/update/delete work; a finalized record survives deletion", async () => {
  const appointmentId = await appointment();
  const { body } = await save({ appointmentId, finalize: true, fields: AREAS });
  // Each table with the order the admin screens use.
  const lists = [
    ["appointments", "date"], ["treatments", "-created_at"], ["availability", "date"],
    ["patient_profiles", "-updated_at"], ["weekly_schedule", "day_of_week"],
    ...(selftest ? [] : [["gift_vouchers", "-created_at"]]), // not in the self-test schema
  ];
  for (const [entity, order] of lists) {
    const res = await api("list", { query: { entity, order, limit: "5" }, as: "password" });
    assert.equal(res.status, 200, `list ${entity}: ${res.status}`);
  }
  const blocked = await api("list", { query: { entity: "treatment_sessions" }, as: "password" });
  assert.equal(blocked.status, 400);
  const target = { entity: "appointments", id: appointmentId };
  const updated = await api("update", { method: "PATCH", query: target, body: { row: { status: "cancelled" } }, as: "password" });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  const removed = await api("delete", { method: "DELETE", query: target, as: "password" });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  const kept = (await history()).body.sessions.find((s) => s.id === body.id);
  assert.equal(kept?.appointment_id, null);
  assert.equal(kept.appointment_cancelled, true);
  assert.ok((await auditOf(body.id)).some((a) => a.actor === "system"));
});

// Synthetic appointments are removed. Treatment rows stay: the database forbids deleting them.
for (const id of appointmentIds) await rest(`appointments?id=eq.${id}`, { method: "DELETE" });
await stop();

console.log("");
for (const [state, name, detail] of results) {
  console.log(`${state.padEnd(8)}${name}${detail ? `\n        ${detail}` : ""}`);
}
const passed = results.filter(([state]) => state === "PASS").length;
const label = selftest ? "SELF-TEST (PGlite, not real Supabase)" : "Supabase test project";
console.log(`\n${label} run ${run}: ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
