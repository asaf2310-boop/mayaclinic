// Access to treatment documentation: the clinic's existing admin session, on the
// clinic's own host. The admin password is shared, so a password session identifies
// the credential and not a person.
import { getAdminSession } from "./adminSession.js";
import { resolveClinicTenantFromHost } from "./clinicTenant.js";

const TREATMENT_TENANTS = new Set(["maya"]);
/** Recorded as the author of writes made from a password login. */
export const SHARED_PASSWORD_ACTOR = "shared-admin-password";

/** -> { ok: true, actor, tenantId } or { ok: false, status: 401 | 403, code } */
export function checkTreatmentAccess(req) {
  let session = null;
  try {
    session = getAdminSession(req);
  } catch {
    session = null;
  }
  if (!session) return { ok: false, status: 401, code: "no_session" };

  const tenantId = resolveClinicTenantFromHost(req);
  if (!TREATMENT_TENANTS.has(tenantId)) return { ok: false, status: 403, code: "forbidden" };

  const actor =
    session.method === "google" && session.email
      ? `google-admin:${session.email}`
      : SHARED_PASSWORD_ACTOR;
  return { ok: true, tenantId, actor };
}
