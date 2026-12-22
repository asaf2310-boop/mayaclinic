import { supabaseRequest, claimConfirmationSend, markConfirmationOutcome } from "./supabaseServer.js";
import { pickAnalyticsContext, recordBookingCompleted } from "./websiteAnalytics.js";
import { getPelecardTransaction, validatePelecardPayment } from "./pelecard.js";
import {
  buildClinicBookingNotifyEmail,
  buildConfirmationEmail,
  buildGiftVoucherEmail,
  buildClinicGiftVoucherNotifyEmail,
} from "./emailTemplates.js";
import { getClinicName, isEmailConfigured, sendEmail } from "./gmail.js";
import { sendPatientEmail } from "./emailDelivery.js";
import { getBookingNotifyEmails } from "./bookingNotify.js";
import {
  applyMeridianVerifiedNotes,
  findMeridianTreatmentEmail,
  isValidMeridianTreatmentId,
  normalizeMeridianTreatmentId,
} from "./meridianEmail.js";
import {
  createMeridianVerificationToken,
  verifyMeridianVerificationToken,
} from "./paymentSessionToken.js";
import {
  hasAppointmentTimeConflict,
  isSlotInThePast,
} from "../src/lib/bookingSlots.js";
import { activateGiftVoucher, appendVoucherAppointments, redeemVoucherAtomic, restoreVoucherBalance } from "./giftVouchers.js";
import { isCalendarMutationConfigured } from "./googleCalendarMutation.js";
import { syncClinicCalendarForAppointments } from "./syncClinicCalendar.js";
import { recordAppointmentChangeEvent } from "./appointmentChangeNotify.js";
import { syncCalendarForChangeEvent } from "./calendarChangeSync.js";
import { resolveCustomerManageAppointmentUrl } from "./bookingMount.js";
import { normalizeIsraeliMobile } from "./israeliPhone.js";
import {
  hasSuccessfulInvoice4u,
  isInvoice4uIssuing,
  maybeIssueBookingInvoiceReceipt,
  mergePaymentResultPayload,
} from "./invoice4u.js";
import {
  bookingEmailErrorMessage,
  normalizeBookingEmail,
  validateBookingEmail,
} from "../src/lib/bookingEmailValidation.js";
import { phoneErrorMessage, validateIsraeliPhone } from "../src/lib/phoneValidation.js";
import { maybeSendBookingConfirmSms } from "./smsReminders.js";

function nowIso() {
  return new Date().toISOString();
}

export function normalizeBookingPayload(raw = {}) {
  const appointments = Array.isArray(raw.appointments) ? raw.appointments : [];
  const emailRaw = String(raw.patient_email || "").trim();
  const { normalized: patientEmail } = normalizeBookingEmail(emailRaw);
  const phoneRaw = String(raw.patient_phone || "").trim();
  const phoneResult = validateIsraeliPhone(phoneRaw);
  return {
    patient_name: String(raw.patient_name || "").trim(),
    patient_phone: phoneResult.ok ? phoneResult.normalized : phoneRaw,
    // Domain lowercased only; local-part preserved. Never auto-correct typos.
    patient_email: patientEmail || emailRaw,
    notes: String(raw.notes || "").trim(),
    marketing_consent: Boolean(raw.marketing_consent),
    treatment_id: raw.treatment_id || null,
    treatment_name: String(raw.treatment_name || "").trim(),
    treatment_price: Number(raw.treatment_price) || null,
    tenant_id: String(raw.tenant_id || process.env.VITE_CLINIC_TENANT_ID || "maya").trim(),
    appointments: appointments
      .map((item) => ({
        date: String(item?.date || "").trim(),
        time: String(item?.time || "").trim(),
      }))
      .filter((item) => item.date && item.time),
  };
}

export function isBookingPayloadValid(booking) {
  return Boolean(
    booking?.patient_name &&
      booking?.patient_phone &&
      booking?.treatment_name &&
      booking?.appointments?.length
  );
}

/** Reject anything but a 10-digit Israeli number. Call before money changes hands. */
export function assertBookingPhone(booking) {
  const result = validateIsraeliPhone(booking?.patient_phone);
  if (!result.ok) {
    const error = new Error(phoneErrorMessage(result.error));
    error.status = 400;
    error.code = result.error;
    throw error;
  }
  return result;
}

/** When email is present or required, enforce shared booking email rules. */
export function assertBookingEmail(booking, { required = false } = {}) {
  const result = validateBookingEmail(booking?.patient_email, { required });
  if (!result.ok) {
    const error = new Error(bookingEmailErrorMessage(result.error));
    error.status = 400;
    error.code = result.error;
    throw error;
  }
  if (result.normalized) {
    booking.patient_email = result.normalized;
  }
  return result;
}

export async function createPaymentSession({
  bookingRef,
  totalAgorot,
  confirmationKey = "",
  bookingPayload,
  tenantId = "",
}) {
  const row = {
    booking_ref: bookingRef,
    tenant_id: tenantId || bookingPayload?.tenant_id || null,
    status: "pending",
    total_agorot: Math.round(Number(totalAgorot) || 0),
    confirmation_key: confirmationKey || null,
    booking_payload: bookingPayload || {},
    updated_at: nowIso(),
  };

  const created = await supabaseRequest("pelecard_payments", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(row),
  });

  return Array.isArray(created) ? created[0] : created;
}

export async function getPaymentSessionByRef(bookingRef) {
  const ref = encodeURIComponent(String(bookingRef || "").trim());
  if (!ref) return null;
  const rows = await supabaseRequest(
    `pelecard_payments?booking_ref=eq.${ref}&select=*&limit=1`
  );
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

export async function updatePaymentSession(bookingRef, patch) {
  const ref = encodeURIComponent(String(bookingRef || "").trim());
  const rows = await supabaseRequest(`pelecard_payments?booking_ref=eq.${ref}`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ ...patch, updated_at: nowIso() }),
  });
  return Array.isArray(rows) ? rows[0] : rows;
}

/**
 * Optimistic claim before Invoice4U CreateDocument so concurrent Pelecard
 * feedback cannot both mint invoices. Uses updated_at compare-and-swap.
 * Returns { claimed, session, reason }.
 */
export async function claimInvoiceIssuance(bookingRef, claimSummary) {
  const session = await getPaymentSessionByRef(bookingRef);
  if (!session) {
    return { claimed: false, reason: "missing_session", session: null };
  }

  const existing = session.result_payload?.invoice4u;
  if (hasSuccessfulInvoice4u(existing)) {
    return { claimed: false, reason: "already_issued", session };
  }
  if (isInvoice4uIssuing(existing)) {
    return { claimed: false, reason: "issuing_in_progress", session };
  }

  const basePayload =
    session.result_payload &&
    typeof session.result_payload === "object" &&
    !Array.isArray(session.result_payload)
      ? { ...session.result_payload }
      : {};
  const nextPayload = {
    ...basePayload,
    invoice4u: claimSummary,
  };

  const ref = encodeURIComponent(String(bookingRef || "").trim());
  const updatedAt = encodeURIComponent(String(session.updated_at || "").trim());
  const filter = updatedAt
    ? `pelecard_payments?booking_ref=eq.${ref}&updated_at=eq.${updatedAt}`
    : `pelecard_payments?booking_ref=eq.${ref}`;

  try {
    const rows = await supabaseRequest(filter, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        result_payload: nextPayload,
        updated_at: nowIso(),
      }),
    });
    const updated = Array.isArray(rows) && rows[0] ? rows[0] : null;
    if (updated) {
      return { claimed: true, reason: "claimed", session: updated };
    }
  } catch (error) {
    console.error(
      "Invoice4U issuance claim failed:",
      error?.message || error
    );
  }

  const latest = await getPaymentSessionByRef(bookingRef);
  if (hasSuccessfulInvoice4u(latest?.result_payload?.invoice4u)) {
    return { claimed: false, reason: "already_issued", session: latest };
  }
  if (isInvoice4uIssuing(latest?.result_payload?.invoice4u)) {
    return { claimed: false, reason: "issuing_in_progress", session: latest };
  }
  return { claimed: false, reason: "lost_race", session: latest };
}

/**
 * Atomically claim a payment session so concurrent Pelecard feedback
 * callbacks cannot both create appointments / send confirmation emails.
 * Claims from `pending` or `failed` (failed allows ServerSideGoodFeedback retries).
 * Returns the claimed row, or null if another worker already claimed it.
 */
export async function claimPaymentSessionForFinalize(bookingRef) {
  const ref = encodeURIComponent(String(bookingRef || "").trim());
  if (!ref) return null;

  try {
    const rows = await supabaseRequest(
      `pelecard_payments?booking_ref=eq.${ref}&status=in.(pending,failed)`,
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({ status: "processing", updated_at: nowIso() }),
      }
    );
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  } catch (error) {
    // DB without 'processing' in the status check — fall back to non-atomic path.
    if (String(error?.message || "").toLowerCase().includes("processing")) {
      console.warn(
        "pelecard_payments status check missing 'processing' — run supabase/pelecard-payments-processing-status.sql before deploy is fully effective"
      );
      const session = await getPaymentSessionByRef(bookingRef);
      if (session?.status === "pending" || session?.status === "failed") {
        return session;
      }
      return null;
    }
    throw error;
  }
}

async function fetchActiveAppointmentsForDates(dates = [], tenantId = "") {
  const uniqueDates = [...new Set((dates || []).map((d) => String(d || "").trim()).filter(Boolean))];
  if (!uniqueDates.length) return [];

  const dateList = uniqueDates.map((d) => encodeURIComponent(d)).join(",");
  const tenant = String(tenantId || "").trim();
  const tenantFilter = tenant ? `&tenant_id=eq.${encodeURIComponent(tenant)}` : "";

  try {
    return (
      (await supabaseRequest(
        `appointments?date=in.(${dateList})${tenantFilter}&status=neq.cancelled&select=id,date,time,status,tenant_id&limit=500`
      )) || []
    );
  } catch (error) {
    // Older DBs without tenant_id — retry without tenant filter.
    if (String(error?.message || "").includes("tenant_id")) {
      return (
        (await supabaseRequest(
          `appointments?date=in.(${dateList})&status=neq.cancelled&select=id,date,time,status&limit=500`
        )) || []
      );
    }
    throw error;
  }
}

export async function assertBookingSlotsAvailable(booking, { bookingDurationMinutes = 60 } = {}) {
  const dates = (booking.appointments || []).map((item) => item.date);
  const existing = await fetchActiveAppointmentsForDates(dates, booking.tenant_id);

  for (const appointment of booking.appointments || []) {
    if (isSlotInThePast(appointment.time, appointment.date)) {
      const error = new Error(
        `השעה ${appointment.time} בתאריך ${appointment.date} כבר עברה. בחרו מועד אחר.`
      );
      error.status = 409;
      throw error;
    }
    if (
      hasAppointmentTimeConflict(
        { date: appointment.date, time: appointment.time },
        existing,
        { bookingDurationMinutes }
      )
    ) {
      const error = new Error(
        `השעה ${appointment.time} בתאריך ${appointment.date} כבר תפוסה. בחרו מועד אחר.`
      );
      error.status = 409;
      throw error;
    }
  }
}

/** Require every requested slot to come back with a persisted appointment id. */
export function assertPersistedAppointmentResult({
  expectedCount = 0,
  createdIds = [],
  createdRows = [],
} = {}) {
  const ids = [...new Set(
    (Array.isArray(createdIds) ? createdIds : [])
      .map((id) => String(id || "").trim())
      .filter(Boolean)
  )];
  const rows = (Array.isArray(createdRows) ? createdRows : []).filter((row) =>
    String(row?.id || "").trim()
  );
  const expected = Number(expectedCount) || 0;

  if (!expected || ids.length !== expected || rows.length !== expected) {
    const error = new Error("לא ניתן לשמור את התור במערכת");
    error.status = 500;
    error.code = "appointments_not_persisted";
    throw error;
  }

  return { createdIds: ids, createdRows: rows };
}

async function deleteAppointmentsByIds(ids = []) {
  for (const id of ids) {
    const encoded = encodeURIComponent(String(id || "").trim());
    if (!encoded) continue;
    try {
      await supabaseRequest(`appointments?id=eq.${encoded}`, { method: "DELETE" });
    } catch (error) {
      console.error(
        "rollback appointment delete failed:",
        encoded,
        String(error?.message || error).slice(0, 200)
      );
    }
  }
}

export async function createAppointmentsFromBooking(
  booking,
  {
    paymentNote = "",
    paid = true,
    status = "confirmed",
    bookingDurationMinutes = 60,
    analytics,
    requireCalendarSync = false,
    actor = "customer",
  } = {}
) {
  await assertBookingSlotsAvailable(booking, { bookingDurationMinutes });

  const notes = [String(booking.notes || "").trim(), paymentNote].filter(Boolean).join("\n");
  const createdIds = [];
  const createdRows = [];
  const expectedCount = (booking.appointments || []).length;

  for (const appointment of booking.appointments) {
    const row = {
      patient_name: booking.patient_name,
      patient_phone: booking.patient_phone,
      patient_email: booking.patient_email || null,
      notes: notes || null,
      marketing_consent: Boolean(booking.marketing_consent),
      treatment_id: booking.treatment_id || null,
      treatment_name: booking.treatment_name,
      treatment_price: booking.treatment_price,
      date: appointment.date,
      time: appointment.time,
      paid: Boolean(paid),
      status: status || "confirmed",
      tenant_id: booking.tenant_id || "maya",
    };

    let created;
    try {
      created = await supabaseRequest("appointments", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(row),
      });
    } catch (error) {
      // Older DBs without tenant_id / marketing_consent — retry without optional cols.
      const message = String(error?.message || "");
      const stripped = { ...row };
      if (message.includes("tenant_id")) delete stripped.tenant_id;
      if (message.includes("marketing_consent")) delete stripped.marketing_consent;
      created = await supabaseRequest("appointments", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(stripped),
      });
    }

    const record = Array.isArray(created) ? created[0] : created;
    if (record?.id) {
      createdIds.push(record.id);
      createdRows.push(record);
    }
  }

  try {
    assertPersistedAppointmentResult({ expectedCount, createdIds, createdRows });
  } catch (error) {
    await deleteAppointmentsByIds(createdIds);
    throw error;
  }

  if (createdRows.length) {
    // Durable create jobs on appointment_change_events — cron retries via
    // retryFailedCalendarSyncs without duplicating events or restoring cancels.
    const syncResults = [];
    for (const row of createdRows) {
      const appointment = { ...row, duration_minutes: bookingDurationMinutes };
      const phoneNormalized =
        normalizeIsraeliMobile(appointment.patient_phone || booking.patient_phone || "") ||
        null;
      let event = null;
      try {
        event = await recordAppointmentChangeEvent({
          appointmentId: appointment.id,
          tenantId: appointment.tenant_id || booking.tenant_id || null,
          eventType: "create",
          actor: actor === "admin" ? "admin" : "customer",
          phoneNormalized,
          beforeSnapshot: null,
          afterSnapshot: {
            date: appointment.date,
            time: appointment.time,
            status: appointment.status || "confirmed",
            patient_name: appointment.patient_name,
            patient_phone: appointment.patient_phone,
            patient_email: appointment.patient_email,
            treatment_name: appointment.treatment_name,
            treatment_id: appointment.treatment_id,
            duration_minutes: bookingDurationMinutes,
            google_event_id: appointment.google_event_id || null,
            notes: appointment.notes || null,
          },
          calendarOnly: true,
        });
      } catch (error) {
        console.warn(
          "[booking] calendar create job insert failed:",
          String(error?.message || error).slice(0, 200)
        );
      }

      if (event?.id) {
        syncResults.push(
          await syncCalendarForChangeEvent({
            event,
            appointment,
            action: "create",
          })
        );
      } else {
        // Pre-migration / constraint rejection — fall back to best-effort sync.
        syncResults.push(
          ...(await syncClinicCalendarForAppointments([appointment], { action: "create" }))
        );
      }
    }

    if (requireCalendarSync && isCalendarMutationConfigured()) {
      const syncFailed = (Array.isArray(syncResults) ? syncResults : []).some(
        (result) => result?.error || result?.ok === false
      );
      if (syncFailed) {
        await syncClinicCalendarForAppointments(createdRows, { action: "delete" });
        await deleteAppointmentsByIds(createdIds);
        const error = new Error("לא ניתן לשמור את התור ביומן. נסו שוב.");
        error.status = 502;
        error.code = "calendar_sync_failed";
        throw error;
      }
    }
  }

  await recordConversion(analytics, createdIds);
  return { createdIds, createdRows };
}

async function recordConversion(rawAnalytics, createdIds) {
  if (!createdIds?.length) return;
  try {
    await recordBookingCompleted(rawAnalytics, createdIds);
  } catch (error) {
    console.error("booking conversion analytics failed:", error?.message || error);
  }
}

/**
 * IMAP-only check that a Meridian treatment ID exists in the clinic inbox.
 * Returns a short-lived signed token so createMeridianBooking can skip a second IMAP hit.
 */
export async function checkMeridianTreatmentId({ treatmentId = "" } = {}) {
  const meridianId = normalizeMeridianTreatmentId(treatmentId);
  if (!isValidMeridianTreatmentId(meridianId)) {
    const error = new Error("מזהה טיפול לא תקין");
    error.status = 400;
    throw error;
  }

  const match = await findMeridianTreatmentEmail(meridianId);
  if (!match) {
    return {
      ok: false,
      found: false,
      treatmentId: meridianId,
      message:
        "מזהה הטיפול לא אושר. בדקו את המספר ונסו שוב בעוד רגע.",
    };
  }

  let verificationToken = "";
  try {
    verificationToken = createMeridianVerificationToken(meridianId);
  } catch (error) {
    console.error("Meridian verification token create failed:", error?.message || error);
  }

  return {
    ok: true,
    found: true,
    treatmentId: meridianId,
    verificationToken: verificationToken || undefined,
    email: {
      from: match.from,
      subject: match.subject,
      date: match.date,
    },
  };
}

async function assertMeridianTreatmentVerified({
  treatmentId = "",
  verificationToken = "",
} = {}) {
  const meridianId = normalizeMeridianTreatmentId(treatmentId);
  if (!isValidMeridianTreatmentId(meridianId)) {
    const error = new Error("מזהה טיפול לא תקין");
    error.status = 400;
    throw error;
  }

  if (verifyMeridianVerificationToken(meridianId, verificationToken)) {
    return { meridianId, via: "token" };
  }

  const match = await findMeridianTreatmentEmail(meridianId);
  if (!match) {
    const error = new Error(
      "מזהה הטיפול לא אושר. בדקו את המספר ונסו שוב בעוד רגע."
    );
    error.status = 404;
    throw error;
  }

  return { meridianId, via: "imap", match };
}

/**
 * Create appointments for Meridian benefit flow after treatment-ID verification.
 * Appointments are marked paid; patient + clinic emails are sent immediately.
 */
export async function createMeridianBooking(rawBooking = {}) {
  const booking = normalizeBookingPayload(rawBooking);
  if (!isBookingPayloadValid(booking)) {
    const error = new Error("booking payload is required (patient, treatment, appointments)");
    error.status = 400;
    throw error;
  }

  assertBookingPhone(booking);
  assertBookingEmail(booking, { required: true });

  const meridianTreatmentId =
    rawBooking.meridian_treatment_id ||
    rawBooking.meridianTreatmentId ||
    rawBooking.treatmentId ||
    "";
  const meridianVerificationToken =
    rawBooking.meridian_verification_token ||
    rawBooking.meridianVerificationToken ||
    rawBooking.verificationToken ||
    "";

  const { meridianId } = await assertMeridianTreatmentVerified({
    treatmentId: meridianTreatmentId,
    verificationToken: meridianVerificationToken,
  });

  const verifiedNotes = applyMeridianVerifiedNotes(booking.notes, meridianId);
  const bookingWithNotes = { ...booking, notes: verifiedNotes };

  const { createdIds, createdRows } = await createAppointmentsFromBooking(bookingWithNotes, {
    paymentNote: "",
    paid: true,
    status: "confirmed",
    analytics: rawBooking,
  });

  await maybeSendConfirmationEmail(createdRows);
  await maybeSendBookingConfirmSms(createdRows);
  await maybeSendClinicBookingNotify(createdRows, {
    sourceLabel: "מרידיאן",
    extraNote: `מזהה טיפול מרידיאן שאומת: ${meridianId}`,
  });

  return {
    createdIds,
    appointments: createdRows,
    treatmentId: meridianId,
  };
}

/**
 * Create appointments for Movement (מובמנט) clients.
 * 60-minute sessions, no price, no credit payment — emails patient + clinic immediately.
 */
export async function createMovementBooking(rawBooking = {}) {
  const booking = normalizeBookingPayload(rawBooking);
  if (!isBookingPayloadValid(booking)) {
    const error = new Error("booking payload is required (patient, treatment, appointments)");
    error.status = 400;
    throw error;
  }

  assertBookingPhone(booking);
  assertBookingEmail(booking, { required: true });

  const baseName = String(booking.treatment_name || "")
    .replace(/\s*\(מובמנט[^)]*\)\s*$/u, "")
    .trim();
  booking.treatment_name = `${baseName} (מובמנט · 60 דק׳)`;
  booking.treatment_price = null;

  const { createdIds, createdRows } = await createAppointmentsFromBooking(booking, {
    paymentNote: "ערוץ: לקוחת מובמנט · 60 דק׳ · ללא תשלום באשראי באתר",
    paid: false,
    status: "confirmed",
    bookingDurationMinutes: 60,
    analytics: rawBooking,
  });

  await maybeSendConfirmationEmail(createdRows);
  await maybeSendBookingConfirmSms(createdRows);
  await maybeSendClinicBookingNotify(createdRows, {
    sourceLabel: "מובמנט / Movement",
    extraNote: "תור ללקוחות מובמנט · 60 דקות · ללא תשלום באשראי באתר",
  });

  return { createdIds, appointments: createdRows };
}

/**
 * Admin manual create from /admin appointments tab.
 * Same side-effects as customer booking: calendar sync, patient email + SMS
 * confirmation, clinic notify, and cron reminders for tomorrow.
 */
export async function createAdminBooking(rawBooking = {}) {
  const booking = normalizeBookingPayload(rawBooking);
  if (!isBookingPayloadValid(booking)) {
    const error = new Error("booking payload is required (patient, treatment, appointments)");
    error.status = 400;
    throw error;
  }

  assertBookingPhone(booking);
  assertBookingEmail(booking, { required: true });

  const paid = Boolean(rawBooking.paid);
  const status = String(rawBooking.status || "confirmed").trim() || "confirmed";
  const bookingDurationMinutes =
    Number(rawBooking.duration_minutes || rawBooking.bookingDurationMinutes) || 60;

  const { createdIds, createdRows } = await createAppointmentsFromBooking(booking, {
    paymentNote: "תור שנוצר ידנית מממשק הניהול",
    paid,
    status,
    bookingDurationMinutes,
    analytics: rawBooking,
    requireCalendarSync: true,
    actor: "admin",
  });

  const persisted = assertPersistedAppointmentResult({
    expectedCount: booking.appointments.length,
    createdIds,
    createdRows,
  });

  await maybeSendConfirmationEmail(persisted.createdRows);
  await maybeSendBookingConfirmSms(persisted.createdRows);
  await maybeSendClinicBookingNotify(persisted.createdRows, {
    sourceLabel: "ניהול / תור ידני",
    extraNote: "התור נוצר ידנית מממשק הניהול — אישור נשלח למטופל",
  });

  return { createdIds: persisted.createdIds, appointments: persisted.createdRows };
}

/**
 * Cash on arrival — reserve the appointment now; payment at the clinic.
 * Sends patient confirmation + clinic notify immediately (paid remains false).
 */
export async function createCashBooking(rawBooking = {}) {
  const booking = normalizeBookingPayload(rawBooking);
  if (!isBookingPayloadValid(booking)) {
    const error = new Error("booking payload is required (patient, treatment, appointments)");
    error.status = 400;
    throw error;
  }

  assertBookingPhone(booking);
  assertBookingEmail(booking, { required: true });

  const { createdIds, createdRows } = await createAppointmentsFromBooking(booking, {
    paymentNote: "תשלום במזומן בהגעה לקליניקה",
    paid: false,
    status: "confirmed",
    analytics: rawBooking,
    // Cash confirmations must not fire if clinic calendar write failed.
    requireCalendarSync: true,
  });

  // Confirmations only after every slot is persisted with an id.
  const persisted = assertPersistedAppointmentResult({
    expectedCount: booking.appointments.length,
    createdIds,
    createdRows,
  });

  await maybeSendConfirmationEmail(persisted.createdRows);
  await maybeSendBookingConfirmSms(persisted.createdRows);
  await maybeSendClinicBookingNotify(persisted.createdRows, {
    sourceLabel: "מזומן בהגעה",
    extraNote: "התשלום יתבצע במזומן בהגעה לקליניקה",
  });

  return { createdIds: persisted.createdIds, appointments: persisted.createdRows };
}

/**
 * PayBox external payment link — the client opens the clinic's PayBox URL,
 * pays, and confirms on the site; only then is the appointment created here. There is no PayBox webhook/return for these
 * static links.payboxapp.com URLs, so payment is NOT verified server-side
 * (paid remains false; no Invoice4U). Patient + clinic emails still fire after
 * persistence, same as cash-on-arrival.
 */
export async function createPayboxBooking(rawBooking = {}) {
  const booking = normalizeBookingPayload(rawBooking);
  if (!isBookingPayloadValid(booking)) {
    const error = new Error("booking payload is required (patient, treatment, appointments)");
    error.status = 400;
    throw error;
  }

  // Phone is not enforced here: the customer has already paid in PayBox.
  assertBookingEmail(booking, { required: true });

  const { createdIds, createdRows } = await createAppointmentsFromBooking(booking, {
    paymentNote: "תשלום ב-PayBox (קישור חיצוני — לא אומת בשרת)",
    paid: false,
    status: "confirmed",
    analytics: rawBooking,
    requireCalendarSync: true,
  });

  const persisted = assertPersistedAppointmentResult({
    expectedCount: booking.appointments.length,
    createdIds,
    createdRows,
  });

  await maybeSendConfirmationEmail(persisted.createdRows);
  await maybeSendBookingConfirmSms(persisted.createdRows);
  await maybeSendClinicBookingNotify(persisted.createdRows, {
    sourceLabel: "PayBox",
    extraNote:
      "הלקוח אישר באתר ששילם ב-PayBox. הקישור חיצוני — אין webhook; יש לוודא שהתשלום התקבל באפליקציית PayBox.",
  });

  return { createdIds: persisted.createdIds, appointments: persisted.createdRows };
}

export async function redeemGiftVoucher({ rawBooking, code, tenantId }) {
  const booking = normalizeBookingPayload({ ...rawBooking, tenant_id: tenantId });
  if (!isBookingPayloadValid(booking)) throw Object.assign(new Error("פרטי ההזמנה אינם תקינים"), { status: 400 });
  assertBookingPhone(booking);
  await assertBookingSlotsAvailable(booking);
  const redeemed = await redeemVoucherAtomic({ code, count: booking.appointments.length, tenantId });
  const voucher = Array.isArray(redeemed) ? redeemed[0] : redeemed;
  try {
    const { createdIds, createdRows } = await createAppointmentsFromBooking(booking, { paymentNote: `שולם בשובר מתנה ${voucher.code}`, paid: true, status: "confirmed", analytics: rawBooking });
    await appendVoucherAppointments(voucher.id, createdIds);
    await maybeSendConfirmationEmail(createdRows);
    await maybeSendBookingConfirmSms(createdRows);
    await maybeSendClinicBookingNotify(createdRows, { sourceLabel: "שובר מתנה", extraNote: `שובר: ${voucher.code}` });
    return { createdIds, appointments: createdRows, voucher };
  } catch (error) {
    // Compensation is deliberately explicit; the SQL RPC guarantees the debit itself is atomic.
    await restoreVoucherBalance(voucher.id, booking.appointments.length).catch(() => {});
    throw error;
  }
}

function normalizeAppointmentIds(rawIds = []) {
  return [...new Set(
    (Array.isArray(rawIds) ? rawIds : [])
      .map((id) => String(id || "").trim())
      .filter(Boolean)
  )].slice(0, 10);
}

async function fetchAppointmentsByIds(ids = []) {
  if (!ids.length) return [];
  const idList = ids.map((id) => encodeURIComponent(id)).join(",");
  return (
    (await supabaseRequest(
      `appointments?id=in.(${idList})&select=id,patient_name,patient_email,patient_phone,treatment_name,treatment_price,date,time,status,paid,notes,tenant_id,created_at`
    )) || []
  );
}

/**
 * Verify a Meridian treatment ID against Maya's inbox, then mark appointments paid.
 */
export async function verifyMeridianTreatmentId({
  appointmentIds = [],
  treatmentId = "",
  tenantId = "",
} = {}) {
  const ids = normalizeAppointmentIds(appointmentIds);
  const meridianId = normalizeMeridianTreatmentId(treatmentId);

  if (!ids.length) {
    const error = new Error("חסרים מזהי תורים לאימות");
    error.status = 400;
    throw error;
  }
  if (!isValidMeridianTreatmentId(meridianId)) {
    const error = new Error("מזהה טיפול לא תקין");
    error.status = 400;
    throw error;
  }

  const rows = await fetchAppointmentsByIds(ids);
  if (!rows.length) {
    const error = new Error("התורים לא נמצאו");
    error.status = 404;
    throw error;
  }

  const tenant = String(tenantId || "").trim();
  const scoped = tenant
    ? rows.filter((row) => !row.tenant_id || String(row.tenant_id) === tenant)
    : rows;

  if (!scoped.length) {
    const error = new Error("התורים לא שייכים לקליניקה זו");
    error.status = 403;
    throw error;
  }

  const active = scoped.filter((row) => String(row.status || "") !== "cancelled");
  if (!active.length) {
    const error = new Error("התורים בוטלו ולא ניתן לאמת אותם");
    error.status = 400;
    throw error;
  }

  const alreadyVerified = active.every((row) => {
    const notes = String(row.notes || "");
    return (
      Boolean(row.paid) &&
      notes.includes(meridianId) &&
      notes.includes("מזהה טיפול מרידיאן")
    );
  });
  if (alreadyVerified) {
    const cleaned = [];
    for (const row of active) {
      const notes = applyMeridianVerifiedNotes(row.notes, meridianId);
      if (notes === String(row.notes || "").trim()) {
        cleaned.push(row);
        continue;
      }
      const patched = await supabaseRequest(`appointments?id=eq.${encodeURIComponent(row.id)}`, {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({ notes }),
      });
      const record = Array.isArray(patched) ? patched[0] : patched;
      cleaned.push(record || { ...row, notes });
    }
    return {
      ok: true,
      found: true,
      alreadyVerified: true,
      treatmentId: meridianId,
      appointments: cleaned,
    };
  }

  const match = await findMeridianTreatmentEmail(meridianId);
  if (!match) {
    return {
      ok: false,
      found: false,
      treatmentId: meridianId,
      message:
        "מזהה הטיפול לא אושר. בדקו את המספר ונסו שוב בעוד רגע.",
    };
  }

  const updated = [];

  for (const row of active) {
    const notes = applyMeridianVerifiedNotes(row.notes, meridianId);

    const patched = await supabaseRequest(`appointments?id=eq.${encodeURIComponent(row.id)}`, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        paid: true,
        notes: notes || null,
      }),
    });
    const record = Array.isArray(patched) ? patched[0] : patched;
    updated.push(record || { ...row, paid: true, notes });
  }

  await maybeSendConfirmationEmail(updated);
  await maybeSendBookingConfirmSms(updated);
  await maybeSendClinicBookingNotify(updated, {
    sourceLabel: "מרידיאן",
    extraNote: `מזהה טיפול מרידיאן שאומת: ${meridianId}`,
  });

  return {
    ok: true,
    found: true,
    alreadyVerified: false,
    treatmentId: meridianId,
    email: {
      from: match.from,
      subject: match.subject,
      date: match.date,
    },
    appointments: updated,
  };
}

async function maybeSendConfirmationEmail(appointments) {
  if (!isEmailConfigured() || !appointments?.length) return;
  const patientEmail = String(appointments[0].patient_email || "").trim();
  if (!patientEmail) return;

  const validation = validateBookingEmail(patientEmail, { required: true });
  if (!validation.ok) {
    console.error("Patient confirmation skipped: invalid email");
    return;
  }

  const clinicName = getClinicName();
  const { subject, html, text } = buildConfirmationEmail({
    patientName: appointments[0].patient_name || "",
    appointments,
    clinicName,
    manageUrl: resolveCustomerManageAppointmentUrl(),
  });

  for (const appointment of appointments) {
    if (!appointment?.id) continue;
    let claimed = null;
    let smtpAccepted = false;
    let nextAttempts = 0;
    let priorAttempts = 0;
    try {
      claimed = await claimConfirmationSend(appointment.id);
      if (!claimed) {
        // Already accepted / in-flight / permanently failed — idempotent skip.
        continue;
      }

      priorAttempts = Number(claimed.confirmation_email_attempts || 0);
      nextAttempts = priorAttempts + 1;
      const result = await sendPatientEmail({
        to: validation.normalized,
        subject,
        html,
        text,
        appointmentId: appointment.id,
        requireValid: true,
      });

      if (result.ok) {
        smtpAccepted = true;
        await markConfirmationOutcome(appointment.id, {
          status: "accepted",
          attempts: nextAttempts,
          error: null,
        });
      } else if (result.status === "permanent_failure" || result.status === "suppressed") {
        await markConfirmationOutcome(appointment.id, {
          status: result.status,
          attempts: nextAttempts,
          error: result.error,
        });
      } else {
        await markConfirmationOutcome(appointment.id, {
          status:
            nextAttempts >= 3 ? "permanent_failure" : result.status || "temporary_failure",
          attempts: nextAttempts,
          error: result.error,
        });
      }
    } catch (error) {
      console.error(
        "Patient confirmation email failed:",
        String(error?.message || error).slice(0, 200)
      );
      if (claimed?.id) {
        try {
          if (smtpAccepted) {
            await markConfirmationOutcome(appointment.id, {
              status: "accepted",
              attempts: nextAttempts,
              error: "outcome_write_failed_after_accept",
            });
          } else {
            // Do not consume an attempt when SMTP outcome is unknown/interrupted.
            await markConfirmationOutcome(appointment.id, {
              status: "temporary_failure",
              attempts: priorAttempts,
              error: "send_interrupted",
            });
          }
        } catch {
          // Stale-claim reclaim after STALE_EMAIL_CLAIM_MS.
        }
      }
    }
  }
}

async function maybeSendClinicBookingNotify(
  appointments,
  { sourceLabel = "האתר", extraNote = "" } = {}
) {
  if (!isEmailConfigured() || !appointments?.length) return;

  const patientEmail = String(appointments[0]?.patient_email || "")
    .trim()
    .toLowerCase();
  // Avoid a second "booking confirmation"-looking mail when the patient address
  // is also listed in BOOKING_NOTIFY_EMAILS / ADMIN_EMAILS (case-insensitive).
  const recipients = getBookingNotifyEmails().filter(
    (email) => String(email || "").trim().toLowerCase() !== patientEmail
  );
  if (!recipients.length) return;

  try {
    const clinicName = getClinicName();
    const first = appointments[0] || {};
    const { subject, html } = buildClinicBookingNotifyEmail({
      patientName: first.patient_name || "",
      patientPhone: first.patient_phone || "",
      patientEmail: first.patient_email || "",
      appointments,
      clinicName,
      sourceLabel,
      extraNote,
    });

    await Promise.all(
      recipients.map((to) => sendEmail({ to, subject, html }))
    );
  } catch (error) {
    console.error("Clinic booking notify email failed:", error?.message || error);
  }
}

/**
 * Authoritative server-side finalization after Pelecard callback.
 */
export async function finalizePaymentFromPelecard({
  bookingRef,
  outcome,
  confirmationKey,
  pelecardTransactionId,
  pelecardStatusCode,
  approvalNo,
  resultPayload,
}) {
  const session = await getPaymentSessionByRef(bookingRef);
  if (!session) {
    const error = new Error("Payment session not found");
    error.status = 404;
    throw error;
  }

  if (session.status === "paid" || session.status === "processing") {
    // Retries / concurrent callbacks must still attempt Invoice4U when the
    // first finalize path skipped or failed before a document was stored.
    // Never re-issue when result_payload.invoice4u is already ok — a fresh
    // Pelecard resultPayload must not wipe / ignore the stored summary.
    let invoice = null;
    if (
      session.status === "paid" &&
      session.booking_payload?.kind !== "gift_voucher"
    ) {
      const mergedPayload = mergePaymentResultPayload(
        session.result_payload,
        resultPayload
      );
      if (!hasSuccessfulInvoice4u(mergedPayload?.invoice4u)) {
        try {
          const booking = normalizeBookingPayload(session.booking_payload || {});
          invoice = await maybeIssueBookingInvoiceReceipt({
            bookingRef,
            booking,
            totalAgorot: session.total_agorot,
            resultPayload: mergedPayload,
            pelecardTransactionId:
              pelecardTransactionId || session.pelecard_transaction_id,
            approvalNo: approvalNo || session.approval_no,
            paymentHint: "credit card",
            loadSession: () => getPaymentSessionByRef(bookingRef),
            claimIssuance: (claimSummary) =>
              claimInvoiceIssuance(bookingRef, claimSummary),
            updateSession: (patch) => updatePaymentSession(bookingRef, patch),
          });
        } catch (error) {
          console.error(
            "Invoice4U retry on already-paid session failed:",
            error?.message || error
          );
        }
      } else {
        invoice = {
          ok: true,
          skipped: true,
          reason: "already_issued",
          summary: mergedPayload.invoice4u,
        };
      }
    }
    if (session.booking_payload?.kind !== "gift_voucher") {
      await recordConversion(session.booking_payload, []);
    }
    return { session, alreadyProcessed: true, invoice };
  }

  const isGoodOutcome = outcome === "good";
  const statusOk = !pelecardStatusCode || pelecardStatusCode === "000";

  if (!isGoodOutcome || !statusOk) {
    const updated = await updatePaymentSession(bookingRef, {
      status: "failed",
      pelecard_transaction_id: pelecardTransactionId || session.pelecard_transaction_id,
      approval_no: approvalNo || null,
      result_payload: resultPayload || null,
      error_message: `Payment failed (${pelecardStatusCode || outcome || "error"})`,
    });
    return { session: updated, alreadyProcessed: false, valid: false };
  }

  // Claim before validate/create so concurrent Pelecard retries cannot double-send.
  const claimed = await claimPaymentSessionForFinalize(bookingRef);
  if (!claimed) {
    const latest = await getPaymentSessionByRef(bookingRef);
    if ((latest || session)?.booking_payload?.kind !== "gift_voucher") {
      await recordConversion((latest || session)?.booking_payload, []);
    }
    return { session: latest || session, alreadyProcessed: true };
  }

  const totalAgorot = claimed.total_agorot ?? session.total_agorot;
  // Prefer the ConfirmationKey from init (stored on the session). Callback keys
  // can differ; Pelecard binds the init key to UserKey + Total.
  const confirmationCandidates = [
    ...new Set(
      [session.confirmation_key, confirmationKey]
        .map((value) => String(value || "").trim())
        .filter(Boolean)
    ),
  ];
  // UniqueKey = UserKey from init (bookingRef). If UserKey was empty Pelecard
  // accepts PelecardTransactionId instead — try both.
  const uniqueCandidates = [
    ...new Set(
      [bookingRef, pelecardTransactionId, resultPayload?.ParamX, resultPayload?.UserKey]
        .map((value) => String(value || "").trim())
        .filter(Boolean)
    ),
  ];

  let valid = false;
  let key = confirmationCandidates[0] || "";
  for (const candidateKey of confirmationCandidates) {
    valid = await validatePelecardPayment({
      confirmationKey: candidateKey,
      uniqueKeys: uniqueCandidates,
      totalAgorot,
    });
    if (valid) {
      key = candidateKey;
      break;
    }
  }

  // Fallback: authenticated GetTransaction when status is already 000.
  if (!valid && pelecardTransactionId && statusOk) {
    try {
      const txn = await getPelecardTransaction(pelecardTransactionId);
      const status =
        String(txn?.StatusCode || txn?.ResultData?.StatusCode || txn?.statusCode || "").trim();
      const debitTotal = Number(
        txn?.ResultData?.DebitTotal ?? txn?.DebitTotal ?? txn?.ResultData?.Total ?? NaN
      );
      const amountMatches =
        !Number.isFinite(debitTotal) ||
        Math.round(debitTotal) === Math.round(Number(totalAgorot) || 0) ||
        // Some payloads return shekels rather than agorot.
        Math.round(debitTotal * 100) === Math.round(Number(totalAgorot) || 0);
      if ((status === "000" || status === "") && amountMatches && txn) {
        valid = true;
        key =
          String(txn?.ResultData?.ConfirmationKey || txn?.ConfirmationKey || "").trim() || key;
      }
    } catch (error) {
      console.error("Pelecard GetTransaction fallback failed:", error?.message || error);
    }
  }

  if (!valid) {
    const updated = await updatePaymentSession(bookingRef, {
      status: "failed",
      pelecard_transaction_id: pelecardTransactionId || null,
      result_payload: resultPayload || null,
      error_message: "ValidateByUniqueKey failed",
    });
    return { session: updated, alreadyProcessed: false, valid: false };
  }

  if (session.booking_payload?.kind === "gift_voucher") {
    const activation = await activateGiftVoucher(bookingRef);
    const voucher = activation.voucher;
    const updated = await updatePaymentSession(bookingRef, { status: "paid", confirmation_key: key || session.confirmation_key, pelecard_transaction_id: pelecardTransactionId || null, approval_no: approvalNo || null, result_payload: resultPayload || null, error_message: null });
    if (!activation.alreadyActive && isEmailConfigured()) {
      const clinicName = getClinicName(); const amountIls = voucher.amount_agorot / 100;
      const publicOrigin = String(process.env.PUBLIC_ORIGIN || process.env.PELECARD_PUBLIC_ORIGIN || "").replace(/\/$/, "");
      const voucherUrl = publicOrigin ? `${publicOrigin}/gift/card?${new URLSearchParams({ code: voucher.code, name: voucher.recipient_name || "", greeting: voucher.greeting || "", quantity: String(voucher.treatments_total) })}` : "";
      const customerMail = buildGiftVoucherEmail({ purchaserName: voucher.purchaser_name, recipientName: voucher.recipient_name, greeting: voucher.greeting, code: voucher.code, quantity: voucher.treatments_total, amountIls, clinicName, bookingUrl: voucherUrl || (publicOrigin ? `${publicOrigin}/book` : "") });
      await sendEmail({ to: voucher.purchaser_email, ...customerMail }).catch((error) => console.error("Gift voucher email failed:", error?.message || error));
      if (voucher.send_to_recipient && voucher.recipient_email) {
        const recipientMail = buildGiftVoucherEmail({ purchaserName: voucher.recipient_name || "", recipientName: voucher.recipient_name, greeting: voucher.greeting, code: voucher.code, quantity: voucher.treatments_total, amountIls, clinicName, bookingUrl: voucherUrl || (publicOrigin ? `${publicOrigin}/book` : "") });
        await sendEmail({ to: voucher.recipient_email, ...recipientMail }).catch((error) => console.error("Recipient gift voucher email failed:", error?.message || error));
      }
      const clinicMail = buildClinicGiftVoucherNotifyEmail({ purchaserName: voucher.purchaser_name, purchaserPhone: voucher.purchaser_phone, purchaserEmail: voucher.purchaser_email, recipientName: voucher.recipient_name, recipientEmail: voucher.send_to_recipient ? voucher.recipient_email : "", greeting: voucher.greeting, code: voucher.code, quantity: voucher.treatments_total, amountIls, clinicName });
      await Promise.all(getBookingNotifyEmails().map((to) => sendEmail({ to, ...clinicMail }).catch((error) => console.error("Clinic gift email failed:", error?.message || error))));
    }
    return { session: updated, voucher, alreadyProcessed: false, valid: true };
  }

  const booking = normalizeBookingPayload(session.booking_payload || {});
  if (!isBookingPayloadValid(booking)) {
    const updated = await updatePaymentSession(bookingRef, {
      status: "failed",
      error_message: "Invalid booking payload on payment session",
      result_payload: resultPayload || null,
    });
    return { session: updated, alreadyProcessed: false, valid: false };
  }

  const paymentNote = pelecardTransactionId
    ? `Pelecard: ${pelecardTransactionId}`
    : `Pelecard: ${bookingRef}`;

  const { createdIds, createdRows } = await createAppointmentsFromBooking(booking, {
    paymentNote,
    paid: true,
    status: "confirmed",
    analytics: session.booking_payload,
  });

  const updated = await updatePaymentSession(bookingRef, {
    status: "paid",
    confirmation_key: key || session.confirmation_key,
    pelecard_transaction_id: pelecardTransactionId || null,
    approval_no: approvalNo || null,
    appointment_ids: createdIds,
    result_payload: resultPayload || null,
    error_message: null,
  });

  await maybeSendConfirmationEmail(createdRows);
  await maybeSendBookingConfirmSms(createdRows);
  await maybeSendClinicBookingNotify(createdRows, {
    sourceLabel: "תשלום באשראי",
    extraNote: paymentNote,
  });

  // חשבונית מס קבלה (Invoice4U) — לא חוסם את סיום ההזמנה אם נכשל.
  let invoice = null;
  try {
    invoice = await maybeIssueBookingInvoiceReceipt({
      bookingRef,
      booking,
      totalAgorot: totalAgorot,
      resultPayload: mergePaymentResultPayload(updated?.result_payload, resultPayload),
      pelecardTransactionId,
      approvalNo,
      paymentHint: "credit card",
      loadSession: () => getPaymentSessionByRef(bookingRef),
      claimIssuance: (claimSummary) =>
        claimInvoiceIssuance(bookingRef, claimSummary),
      updateSession: (patch) => updatePaymentSession(bookingRef, patch),
    });
  } catch (error) {
    console.error("Invoice4U booking receipt failed:", error?.message || error);
  }

  return {
    session: updated,
    appointments: createdRows,
    invoice,
    alreadyProcessed: false,
    valid: true,
  };
}

export function collectPelecardParams(req) {
  const query = req.query || {};
  const body =
    typeof req.body === "string"
      ? (() => {
          try {
            return JSON.parse(req.body);
          } catch {
            return {};
          }
        })()
      : req.body || {};

  // Pelecard may send form-urlencoded; Vercel usually parses into body object.
  const merged = { ...query, ...body };
  const params = {};
  for (const [key, value] of Object.entries(merged)) {
    if (Array.isArray(value)) params[key] = value[0];
    else if (value != null) params[key] = String(value);
  }
  return params;
}
