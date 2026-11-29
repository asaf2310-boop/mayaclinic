// Access to treatment documentation is narrower than admin access. The admin
// password is shared, so it never opens health notes by itself: on top of an admin
// session, the holder of a dedicated password (TREATMENT_ACCESS_PASSWORD) unlocks
// them. There is deliberately no default: unset means nobody has access.
import crypto from "node:crypto";
import { getAdminCookiePath, getAdminSession, isAdminPasswordValid } from "./adminSession.js";
import { resolveClinicTenantFromHost } from "./clinicTenant.js";

const TREATMENT_TENANTS = new Set(["maya"]);
const COOKIE = "treatment_unlock";
export const UNLOCK_IDLE_SECONDS = 30 * 60;
export const MIN_PASSWORD_LENGTH = 12;
/** Recorded as the author of every write made with this credential. */
export const TREATMENT_CREDENTIAL = "maya-treatment-password";

/** "" when unset, too short, or equal to a shared admin password. */
function getTreatmentPassword() {
  const password = String(process.env.TREATMENT_ACCESS_PASSWORD || "").trim();
  if (password.length < MIN_PASSWORD_LENGTH || isAdminPasswordValid(password)) return "";
  return password;
}

function getSigningSecret() {
  return String(
    process.env.ADMIN_SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || ""
  ).trim();
}

export function isTreatmentPasswordConfigured() {
  return Boolean(getTreatmentPassword() && getSigningSecret());
}

const digest = (value) => crypto.createHash("sha256").update(value).digest();

export function isTreatmentPasswordValid(input) {
  if (!isTreatmentPasswordConfigured()) return false;
  return crypto.timingSafeEqual(digest(String(input || "").trim()), digest(getTreatmentPassword()));
}

function readCookie(req, name) {
  const prefix = `${name}=`;
  const found = String(req?.headers?.cookie || "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  return found ? found.slice(prefix.length) : "";
}

// The password is part of the key, so changing it ends every unlock.
const sign = (payload) =>
  crypto
    .createHmac("sha256", digest(`treatment|${getSigningSecret()}|${getTreatmentPassword()}`))
    .update(payload)
    .digest("base64url");

// Ties an unlock to one admin login: it dies on logout or a different login.
const adminBinding = (req) => digest(readCookie(req, "admin_session")).toString("base64url");

function hasValidUnlock(req) {
  const [payload, signature] = readCookie(req, COOKIE).split(".");
  if (!payload || !signature) return false;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return Number(data.exp) > Math.floor(Date.now() / 1000) && data.admin === adminBinding(req);
  } catch {
    return false;
  }
}

function writeCookie(req, res, value, maxAge) {
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=${value}; Path=${getAdminCookiePath(req)}; HttpOnly; SameSite=Strict; Secure; Max-Age=${maxAge}`
  );
}

/** Starts, or extends, the unlock for the caller's admin session. */
export function setUnlockCookie(req, res) {
  const payload = Buffer.from(
    JSON.stringify({
      exp: Math.floor(Date.now() / 1000) + UNLOCK_IDLE_SECONDS,
      admin: adminBinding(req),
    })
  ).toString("base64url");
  writeCookie(req, res, `${payload}.${sign(payload)}`, UNLOCK_IDLE_SECONDS);
}

export function clearUnlockCookie(req, res) {
  writeCookie(req, res, "", 0);
}

/** Admin session for this clinic: enough to try unlocking, not to read anything. */
export function checkTreatmentAdmin(req) {
  let session = null;
  try {
    session = getAdminSession(req);
  } catch {
    session = null;
  }
  if (!session) return { ok: false, status: 401, code: "no_session" };
  const tenantId = resolveClinicTenantFromHost(req);
  if (!TREATMENT_TENANTS.has(tenantId)) return { ok: false, status: 403, code: "forbidden" };
  return { ok: true, session, tenantId };
}

/** -> { ok: true, actor, tenantId } or { ok: false, status: 401 | 403, code } */
export function checkTreatmentAccess(req) {
  const admin = checkTreatmentAdmin(req);
  if (!admin.ok) return admin;
  if (!isTreatmentPasswordConfigured()) return { ok: false, status: 403, code: "not_configured" };
  if (!hasValidUnlock(req)) return { ok: false, status: 403, code: "locked" };
  const { email } = admin.session;
  return {
    ok: true,
    tenantId: admin.tenantId,
    actor: email ? `${TREATMENT_CREDENTIAL} (${email})` : TREATMENT_CREDENTIAL,
  };
}
