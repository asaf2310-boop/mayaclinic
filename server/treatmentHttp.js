// HTTP layer for the treatment-* actions of api/admin.js. Authorization comes
// before anything is read. Only unlock and lock work without an unlocked session.
import {
  checkTreatmentAccess,
  checkTreatmentAdmin,
  clearUnlockCookie,
  isTreatmentPasswordConfigured,
  isTreatmentPasswordValid,
  setUnlockCookie,
} from "./treatmentAccess.js";
import {
  clearAdminLoginFailures,
  getAdminLoginThrottle,
  recordAdminLoginFailure,
} from "./adminRateLimit.js";
import { TreatmentError, createTreatmentService } from "./treatmentSessions.js";

const ROUTES = {
  "treatment-history": "GET",
  "treatment-save": "POST",
  "treatment-void": "POST",
  "treatment-unlock": "POST",
  "treatment-lock": "POST",
};
const THROTTLE = "treatment:";

const DENIED = {
  no_session: "Admin session required",
  forbidden: "אין הרשאה לתיעוד הטיפולים",
  locked: "תיעוד הטיפולים נעול. הזינו את סיסמת התיעוד.",
  not_configured: "סיסמת תיעוד הטיפולים לא הוגדרה בשרת",
};

function parseBody(req) {
  if (typeof req.body !== "string") return req.body || {};
  try {
    return JSON.parse(req.body);
  } catch {
    return {};
  }
}

function deny(res, { status, code }) {
  res.status(status).json({ error: DENIED[code], code });
}

function unlock(req, res) {
  if (!isTreatmentPasswordConfigured()) {
    deny(res, { status: 403, code: "not_configured" });
    return;
  }
  if (!getAdminLoginThrottle(req, THROTTLE).allowed) {
    res.status(429).json({
      error: "יותר מדי ניסיונות כושלים. נסו שוב מאוחר יותר.",
      code: "throttled",
    });
    return;
  }
  if (!isTreatmentPasswordValid(parseBody(req)?.password)) {
    recordAdminLoginFailure(req, THROTTLE);
    res.status(403).json({ error: "סיסמת התיעוד שגויה", code: "wrong_password" });
    return;
  }
  clearAdminLoginFailures(req, THROTTLE);
  setUnlockCookie(req, res);
  res.status(200).json({ ok: true });
}

export async function handleTreatmentRequest(req, res, action, service = createTreatmentService()) {
  res.setHeader("Cache-Control", "no-store");

  const isDoor = action === "treatment-unlock" || action === "treatment-lock";
  const access = isDoor ? checkTreatmentAdmin(req) : checkTreatmentAccess(req);
  if (!access.ok) {
    deny(res, access);
    return;
  }

  if (!Object.prototype.hasOwnProperty.call(ROUTES, action)) {
    res.status(404).json({ error: "Unknown action" });
    return;
  }
  if (req.method !== ROUTES[action]) {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  if (action === "treatment-unlock") {
    unlock(req, res);
    return;
  }
  if (action === "treatment-lock") {
    clearUnlockCookie(req, res);
    res.status(200).json({ ok: true });
    return;
  }

  // Every use restarts the idle timer.
  setUnlockCookie(req, res);

  const { tenantId, actor } = access;
  try {
    // The tenant comes from the host; a tenant sent by the browser is refused.
    if (req.query?.tenant_id !== undefined || req.query?.tenantId !== undefined) {
      throw new TreatmentError(400, "invalid_request", "tenant cannot be chosen by the client");
    }
    if (action === "treatment-history") {
      res
        .status(200)
        .json(await service.history({ tenantId, patientKey: req.query?.patientKey }));
      return;
    }
    const body = parseBody(req);
    const row =
      action === "treatment-save"
        ? await service.save({ tenantId, actor, body })
        : await service.voidSession({ tenantId, actor, body });
    res.status(200).json({ ok: true, id: row.id, version: row.version, status: row.status });
  } catch (error) {
    if (error instanceof TreatmentError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    const message = String(error?.message || "");
    if (/treatment_sessions/.test(message) && /PGRST205|42P01|does not exist/.test(message)) {
      res.status(503).json({
        error: "טבלת התיעוד עדיין לא הוקמה במסד הנתונים",
        code: "not_migrated",
      });
      return;
    }
    // Database messages can quote row values (health data): log the code only.
    const code = /"code"\s*:\s*"([A-Z0-9]+)"/.exec(message)?.[1] || error?.name || "unknown";
    console.error(`[treatment] ${action} failed (${code})`);
    res.status(500).json({ error: "הפעולה נכשלה. נסו שוב.", code: "server_error" });
  }
}
