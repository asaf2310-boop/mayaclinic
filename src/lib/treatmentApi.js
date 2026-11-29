import { bookingFetch } from "@/lib/bookingMount";

async function treatmentRequest(url, options) {
  const response = await bookingFetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.error || "הפעולה נכשלה. נסו שוב.");
    error.status = response.status;
    error.code = data?.code || null;
    throw error;
  }
  return data;
}

const post = (action, body) =>
  treatmentRequest(`/api/admin?action=${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export const fetchTreatmentHistory = (patientKey) =>
  treatmentRequest(
    `/api/admin?${new URLSearchParams({ action: "treatment-history", patientKey })}`
  );

export const saveTreatment = (body) => post("treatment-save", body);
export const voidTreatment = (body) => post("treatment-void", body);
export const unlockTreatment = (password) => post("treatment-unlock", { password });
export const lockTreatment = () => post("treatment-lock", {});
