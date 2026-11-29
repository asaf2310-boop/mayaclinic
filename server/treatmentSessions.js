// Treatment documentation.
//
// Boundary: this module READS appointments and WRITES only treatment_sessions
// (the database writes the audit row). It must never import booking, payment,
// notification, or calendar code. scripts/test-treatment-history.mjs checks this.
import { supabaseRequest } from "./supabaseServer.js";
import { hasAppointmentStarted, parseAppointmentTime } from "./treatmentTime.js";
import { getCustomerKey } from "../src/lib/customers.js";
import {
  PATIENT_RESPONSE_OPTIONS,
  PRESSURE_OPTIONS,
  TEXT_LIMITS,
  TREATED_AREA_OPTIONS,
  composeTherapistFeedback,
} from "../src/lib/treatmentNotes.js";

const ELIGIBLE_STATUSES = new Set(["confirmed", "completed"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_SIZE = 1000;
const APPOINTMENT_COLUMNS =
  "id,tenant_id,patient_name,patient_phone,patient_email,treatment_name,date,time,status";

const SAVE_KEYS = new Set([
  "patientKey",
  "appointmentId",
  "sessionId",
  "version",
  "finalize",
  "requestId",
  "fields",
]);
const VOID_KEYS = new Set(["patientKey", "sessionId", "version", "requestId"]);
const FIELD_COLUMNS = {
  treatedAreas: "treated_areas",
  pressure: "pressure",
  patientResponse: "patient_response",
  therapistFeedback: "therapist_feedback",
  nextTimeNote: "next_time_note",
  patientFeedback: "patient_feedback",
};

export class TreatmentError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const invalid = (message) => new TreatmentError(400, "invalid_request", message);
const notFound = () => new TreatmentError(404, "not_found", "התיעוד לא נמצא");
const conflict = () =>
  new TreatmentError(
    409,
    "version_conflict",
    "התיעוד עודכן בחלון או במכשיר אחר. טענו מחדש לפני שמירה."
  );
const alreadyDocumented = () =>
  new TreatmentError(
    409,
    "already_documented",
    "כבר קיים תיעוד לתור הזה. טענו מחדש והמשיכו ממנו."
  );
const voided = () => new TreatmentError(409, "voided", "התיעוד בוטל ולא ניתן לעריכה");
const notEligible = (message) => new TreatmentError(422, "not_eligible", message);

const enc = encodeURIComponent;

function assertPlainObject(value, allowed, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid(`${label} חסר`);
  const unknown = Object.keys(value).filter((key) => !allowed.has(key));
  if (unknown.length) throw invalid(`שדה לא מוכר: ${unknown.join(", ")}`);
}

function requirePatientKey(value) {
  const key = typeof value === "string" ? value : "";
  if (!key.includes("|") || key.length > 320 || key === "no-phone|no-email") {
    throw invalid("מזהה מטופל/ת לא תקין");
  }
  return key;
}

function requireUuid(value, label) {
  if (typeof value !== "string" || !UUID.test(value)) throw invalid(`${label} לא תקין`);
  return value.toLowerCase();
}

function requireVersion(value) {
  if (!Number.isInteger(value) || value < 1) throw invalid("גרסה חסרה");
  return value;
}

function optionValue(value, options, label) {
  if (value === null || value === "") return null;
  if (!options.some((option) => option.value === value)) throw invalid(`${label} לא תקין`);
  return value;
}

function textValue(value, limit, label) {
  if (value === null) return null;
  if (typeof value !== "string") throw invalid(`${label} לא תקין`);
  const text = value.replace(/\r\n/g, "\n").trim();
  if ([...text].length > limit) throw invalid(`${label}: עד ${limit} תווים`);
  return text || null;
}

/** Only the fields the caller sent, validated and mapped to columns. */
function parseFields(fields = {}) {
  assertPlainObject(fields, new Set(Object.keys(FIELD_COLUMNS)), "פרטי התיעוד");
  const row = {};
  for (const [key, value] of Object.entries(fields)) {
    const column = FIELD_COLUMNS[key];
    if (key === "treatedAreas") {
      if (!Array.isArray(value)) throw invalid("אזורים לא תקינים");
      value.forEach((area) => {
        if (!TREATED_AREA_OPTIONS.some((option) => option.value === area)) {
          throw invalid("אזור לא מוכר");
        }
      });
      row[column] = TREATED_AREA_OPTIONS.map((o) => o.value).filter((v) => value.includes(v));
    } else if (key === "pressure") {
      row[column] = optionValue(value, PRESSURE_OPTIONS, "עוצמת לחץ");
    } else if (key === "patientResponse") {
      row[column] = optionValue(value, PATIENT_RESPONSE_OPTIONS, "תגובה");
    } else {
      row[column] = textValue(value, TEXT_LIMITS[key], key);
    }
  }
  return row;
}

export function createTreatmentService({ request = supabaseRequest, now = () => Date.now() } = {}) {
  const first = async (path) => {
    const rows = await request(path);
    return Array.isArray(rows) ? rows[0] || null : null;
  };

  async function listAll(path) {
    const all = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const rows = (await request(`${path}&limit=${PAGE_SIZE}&offset=${offset}`)) || [];
      all.push(...rows);
      if (rows.length < PAGE_SIZE) return all;
    }
  }

  const findSession = (tenantId, patientKey, filter) =>
    first(
      `treatment_sessions?tenant_id=eq.${enc(tenantId)}&patient_key=eq.${enc(patientKey)}` +
        `&${filter}&select=*&limit=1`
    );

  async function requireEligibleAppointment(tenantId, patientKey, appointmentId) {
    const appointment = appointmentId
      ? await first(
          `appointments?id=eq.${enc(appointmentId)}&tenant_id=eq.${enc(tenantId)}` +
            `&select=${APPOINTMENT_COLUMNS}&limit=1`
        )
      : null;
    // Same answer for "missing" and "someone else's", so ids cannot be probed.
    if (!appointment || getCustomerKey(appointment) !== patientKey) {
      throw notEligible("התור לא נמצא אצל המטופל/ת");
    }
    if (!ELIGIBLE_STATUSES.has(appointment.status)) {
      throw notEligible("אפשר לתעד רק תור מאושר או הושלם");
    }
    if (!hasAppointmentStarted(appointment.date, appointment.time, now())) {
      throw notEligible("התור טרם התחיל, או ששעת התור אינה תקינה");
    }
    return appointment;
  }

  const appointmentColumns = (appointment) => ({
    treatment_date: appointment.date,
    treatment_name: appointment.treatment_name,
    appointment_snapshot: {
      date: appointment.date,
      time: parseAppointmentTime(appointment.time),
      treatment_name: appointment.treatment_name,
      status: appointment.status,
      patient_name: appointment.patient_name || null,
    },
  });

  /** Validates the merged row and fills the columns that depend on it. */
  function completeRow(next, previous, actor, stamp) {
    const row = { ...next };
    if (row.status === "final") {
      if (!row.treated_areas?.length) {
        throw invalid("לסיום תיעוד צריך לבחור לפחות אזור אחד");
      }
      if (!row.therapist_feedback) {
        row.therapist_feedback = composeTherapistFeedback({
          treatedAreas: row.treated_areas,
          pressure: row.pressure,
          patientResponse: row.patient_response,
        });
      }
    }
    if ((row.patient_feedback ?? null) !== (previous?.patient_feedback ?? null)) {
      const present = Boolean(row.patient_feedback);
      row.patient_feedback_source = present ? "therapist_on_behalf" : null;
      row.patient_feedback_by = present ? actor : null;
      row.patient_feedback_at = present ? stamp : null;
    }
    return row;
  }

  async function write(path, method, body) {
    const rows = await request(path, {
      method,
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(body),
    });
    return Array.isArray(rows) ? rows[0] || null : rows;
  }

  /** Version-checked update. A lost race on our own retry still counts as success. */
  async function patchSession(session, changes) {
    const updated = await write(
      `treatment_sessions?id=eq.${enc(session.id)}&tenant_id=eq.${enc(session.tenant_id)}` +
        `&version=eq.${session.version}&voided_at=is.null&select=*`,
      "PATCH",
      { ...changes, version: session.version + 1 }
    );
    if (updated) return updated;
    const current = await findSession(session.tenant_id, session.patient_key, `id=eq.${session.id}`);
    if (current && current.last_request_id === changes.last_request_id) return current;
    throw conflict();
  }

  async function createSession({ tenantId, actor, patientKey, appointmentId, input, finalize, requestId }) {
    const activeFilter = `appointment_id=eq.${enc(appointmentId)}&voided_at=is.null`;
    const replayOrReject = (existing) => {
      if (existing.last_request_id === requestId) return existing;
      throw alreadyDocumented();
    };

    const existing = await findSession(tenantId, patientKey, activeFilter);
    // A replay must succeed even if the appointment has changed since.
    if (existing?.last_request_id === requestId) return existing;

    const appointment = await requireEligibleAppointment(tenantId, patientKey, appointmentId);
    if (existing) return replayOrReject(existing);

    const stamp = new Date(now()).toISOString();
    const row = completeRow(
      {
        treated_areas: [],
        ...input,
        tenant_id: tenantId,
        patient_key: patientKey,
        appointment_id: appointment.id,
        ...appointmentColumns(appointment),
        status: finalize ? "final" : "draft",
        finalized_at: finalize ? stamp : null,
        finalized_by: finalize ? actor : null,
        version: 1,
        last_request_id: requestId,
        created_by: actor,
        created_at: stamp,
        updated_by: actor,
        updated_at: stamp,
      },
      null,
      actor,
      stamp
    );

    try {
      return await write("treatment_sessions?select=*", "POST", row);
    } catch (error) {
      if (!/treatment_sessions_one_per_appointment/.test(String(error?.message))) throw error;
      // Another save for the same appointment won the race.
      const winner = await findSession(tenantId, patientKey, activeFilter);
      if (winner) return replayOrReject(winner);
      // The active record belongs to a different patient key.
      throw alreadyDocumented();
    }
  }

  return {
    async history({ tenantId, patientKey: rawKey }) {
      const patientKey = requirePatientKey(rawKey);
      const appointments = (
        await listAll(
          `appointments?tenant_id=eq.${enc(tenantId)}&select=${APPOINTMENT_COLUMNS}&order=date.desc,id.asc`
        )
      ).filter((appointment) => getCustomerKey(appointment) === patientKey);

      const rows = await listAll(
        `treatment_sessions?tenant_id=eq.${enc(tenantId)}&patient_key=eq.${enc(patientKey)}` +
          `&voided_at=is.null&select=*&order=treatment_date.asc,id.asc`
      );

      // Current status of linked appointments, even if their contact details changed.
      const linkedIds = [...new Set(rows.map((row) => row.appointment_id).filter(Boolean))];
      const statusById = new Map();
      for (let i = 0; i < linkedIds.length; i += 100) {
        const found =
          (await request(
            `appointments?tenant_id=eq.${enc(tenantId)}` +
              `&id=in.(${linkedIds.slice(i, i + 100).map(enc).join(",")})&select=id,status`
          )) || [];
        found.forEach((row) => statusById.set(row.id, row.status));
      }

      const decorate = (row) => {
        const { last_request_id: _ignored, ...rest } = row;
        const status = row.appointment_id ? statusById.get(row.appointment_id) : undefined;
        return { ...rest, appointment_cancelled: !status || status === "cancelled" };
      };

      const sortKey = (row) =>
        [
          row.treatment_date,
          parseAppointmentTime(row.appointment_snapshot?.time) || "",
          new Date(row.finalized_at).toISOString(),
          row.id,
        ].join(" ");

      // Numbers are computed on every read, never stored.
      const sessions = rows
        .filter((row) => row.status === "final")
        .sort((a, b) => sortKey(a).localeCompare(sortKey(b)))
        .map((row, index) => ({ ...decorate(row), number: index + 1 }))
        .reverse();

      const drafts = rows
        .filter((row) => row.status === "draft")
        .map(decorate)
        .sort((a, b) => b.treatment_date.localeCompare(a.treatment_date));

      const byAppointment = new Map(
        [...sessions, ...drafts]
          .filter((row) => row.appointment_id)
          .map((row) => [row.appointment_id, row])
      );
      const eligible = appointments
        .filter(
          (appointment) =>
            ELIGIBLE_STATUSES.has(appointment.status) &&
            hasAppointmentStarted(appointment.date, appointment.time, now())
        )
        .map((appointment) => {
          const doc = byAppointment.get(appointment.id);
          return {
            id: appointment.id,
            date: appointment.date,
            time: parseAppointmentTime(appointment.time),
            treatment_name: appointment.treatment_name,
            status: appointment.status,
            documentation: doc
              ? { state: doc.status, sessionId: doc.id, number: doc.number || null }
              : { state: "none", sessionId: null, number: null },
          };
        })
        .sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));

      const patientName =
        appointments[0]?.patient_name || rows.at(-1)?.appointment_snapshot?.patient_name || null;

      return { patientName, sessions, drafts, appointments: eligible };
    },

    async save({ tenantId, actor, body }) {
      assertPlainObject(body, SAVE_KEYS, "בקשה");
      const patientKey = requirePatientKey(body.patientKey);
      const requestId = requireUuid(body.requestId, "מזהה בקשה");
      if (body.finalize !== undefined && typeof body.finalize !== "boolean") {
        throw invalid("finalize לא תקין");
      }
      const finalize = body.finalize === true;
      const input = parseFields(body.fields ?? {});

      if (body.sessionId === undefined || body.sessionId === null) {
        const appointmentId = requireUuid(body.appointmentId, "מזהה תור");
        return createSession({
          tenantId, actor, patientKey, appointmentId, input, finalize, requestId,
        });
      }

      const sessionId = requireUuid(body.sessionId, "מזהה תיעוד");
      const version = requireVersion(body.version);
      const session = await findSession(tenantId, patientKey, `id=eq.${sessionId}`);
      if (!session) throw notFound();
      if (session.last_request_id === requestId) return session;
      if (session.voided_at) throw voided();
      if (session.version !== version) throw conflict();
      if (body.appointmentId && body.appointmentId !== session.appointment_id) {
        throw invalid("לא ניתן להעביר תיעוד לתור אחר");
      }

      const finalizingDraft = finalize && session.status === "draft";
      // Eligibility is checked when a draft is finalized, not when a final record is corrected.
      const appointment = finalizingDraft
        ? await requireEligibleAppointment(tenantId, patientKey, session.appointment_id)
        : null;

      const stamp = new Date(now()).toISOString();
      const changes = {
        ...input,
        ...(finalizingDraft
          ? {
              ...appointmentColumns(appointment),
              status: "final",
              finalized_at: stamp,
              finalized_by: actor,
            }
          : {}),
        last_request_id: requestId,
        updated_by: actor,
        updated_at: stamp,
      };
      const complete = completeRow({ ...session, ...changes }, session, actor, stamp);
      for (const column of [
        "therapist_feedback",
        "patient_feedback_source",
        "patient_feedback_by",
        "patient_feedback_at",
      ]) {
        if (complete[column] !== session[column]) changes[column] = complete[column];
      }
      return patchSession(session, changes);
    },

    async voidSession({ tenantId, actor, body }) {
      assertPlainObject(body, VOID_KEYS, "בקשה");
      const patientKey = requirePatientKey(body.patientKey);
      const requestId = requireUuid(body.requestId, "מזהה בקשה");
      const sessionId = requireUuid(body.sessionId, "מזהה תיעוד");
      const version = requireVersion(body.version);
      const session = await findSession(tenantId, patientKey, `id=eq.${sessionId}`);
      if (!session) throw notFound();
      if (session.voided_at) {
        if (session.last_request_id === requestId) return session;
        throw voided();
      }
      if (session.version !== version) throw conflict();
      const stamp = new Date(now()).toISOString();
      return patchSession(session, {
        voided_at: stamp,
        voided_by: actor,
        last_request_id: requestId,
        updated_by: actor,
        updated_at: stamp,
      });
    },
  };
}
