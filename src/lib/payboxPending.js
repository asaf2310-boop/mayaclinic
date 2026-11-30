/**
 * A PayBox payment that was started but not yet confirmed by the customer.
 *
 * Nothing is booked at this point. The details are kept in this tab only, so the
 * customer still finds the confirmation step if the phone reloads the page while
 * they are in the PayBox app.
 */

const STORAGE_KEY = "ofirbaby:paybox-pending:v1";
export const PAYBOX_PENDING_TTL_MS = 2 * 60 * 60 * 1000;

function defaultStorage() {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function savePendingPaybox({ formData, treatment }, { storage = defaultStorage(), now = Date.now() } = {}) {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify({ formData, treatment, savedAt: now }));
  } catch {
    // Storage can be full or blocked; the open page still holds the state.
  }
}

export function readPendingPaybox({ storage = defaultStorage(), now = Date.now() } = {}) {
  try {
    const record = JSON.parse(storage?.getItem(STORAGE_KEY) || "null");
    const fresh = record && now - record.savedAt < PAYBOX_PENDING_TTL_MS;
    if (fresh && record.formData?.appointments?.length && record.treatment) return record;
    if (record) storage.removeItem(STORAGE_KEY);
  } catch {
    // Unreadable record: treat as none.
  }
  return null;
}

export function clearPendingPaybox({ storage = defaultStorage() } = {}) {
  try {
    storage?.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to clean up.
  }
}
