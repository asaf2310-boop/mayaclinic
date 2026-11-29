// Access to treatment documentation is narrower than admin access: a Google sign-in
// (verified at login) of a personal Gmail address listed in TREATMENT_NOTES_EMAILS.
// There is deliberately no default list: unset means nobody has access.
import { getAdminSession } from "./adminSession.js";
import { isGoogleAdminAuthConfigured } from "./googleAdminAuth.js";
import { resolveClinicTenantFromHost } from "./clinicTenant.js";

const TREATMENT_TENANTS = new Set(["maya"]);

export function getTreatmentNotesEmails() {
  return String(process.env.TREATMENT_NOTES_EMAILS || "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter((email) => /^[^@\s]+@gmail\.com$/.test(email));
}

/** -> { ok: true, email, tenantId } or { ok: false, status: 401 | 403 } */
export function checkTreatmentAccess(req) {
  let session = null;
  try {
    session = getAdminSession(req);
  } catch {
    session = null;
  }
  if (!session) return { ok: false, status: 401 };

  const email = String(session.email || "").toLowerCase();
  if (
    session.method !== "google" ||
    !isGoogleAdminAuthConfigured() ||
    !email ||
    !getTreatmentNotesEmails().includes(email)
  ) {
    return { ok: false, status: 403 };
  }

  const tenantId = resolveClinicTenantFromHost(req);
  if (!TREATMENT_TENANTS.has(tenantId)) return { ok: false, status: 403 };

  return { ok: true, email, tenantId };
}
