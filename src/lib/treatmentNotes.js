// Shared vocabulary and pure rules for treatment documentation.
// Imported by both the browser and api/admin.js, so it must stay dependency-free.
// The tags are a documentation dictionary, not a medical recommendation.

export const TREATED_AREA_OPTIONS = [
  { value: "neck", label: "צוואר" },
  { value: "shoulders", label: "כתפיים" },
  { value: "upper_back", label: "גב עליון" },
  { value: "lower_back", label: "גב תחתון" },
  { value: "pelvis_hips", label: "אגן/ירכיים" },
  { value: "legs", label: "רגליים" },
  { value: "arms", label: "ידיים" },
  { value: "head_face", label: "ראש/פנים" },
];

export const PRESSURE_OPTIONS = [
  { value: "light", label: "עדינה" },
  { value: "medium", label: "בינונית" },
  { value: "firm", label: "חזקה" },
];

export const PATIENT_RESPONSE_OPTIONS = [
  { value: "relief", label: "הקלה" },
  { value: "no_change", label: "אין שינוי" },
  { value: "sensitivity", label: "רגישות" },
  { value: "relaxed", label: "התרגעות" },
  { value: "fatigue", label: "עייפות" },
];

export const NEXT_TIME_TAGS = [
  "לשאול על הכאב",
  "להתאים לחץ",
  "להימנע מאזור רגיש",
  "להמשיך באותו אופן",
];

export const FEEDBACK_SOURCE_LABELS = {
  therapist_on_behalf: "נרשם על ידי המטפל/ת",
  patient_self: "נשלח על ידי המטופל/ת",
};

export const TEXT_LIMITS = {
  therapistFeedback: 600,
  nextTimeNote: 140,
  patientFeedback: 600,
};

export const CANCELLED_AFTER_DOCUMENTATION_MESSAGE = "התור בוטל לאחר התיעוד";

/** Stored author -> display text. A password login is shared, so it names no person. */
export function formatActor(actor) {
  const text = String(actor || "");
  if (text === "shared-admin-password") return "כניסת ניהול בסיסמה משותפת";
  return text.replace(/^google-admin:/, "");
}

export function tagLabel(options, value) {
  return options.find((option) => option.value === value)?.label || "";
}

export function areaLabels(areas = []) {
  return TREATED_AREA_OPTIONS.filter((option) => areas.includes(option.value)).map(
    (option) => option.label
  );
}

/** Default therapist feedback line, built from the selected tags. */
export function composeTherapistFeedback({ treatedAreas = [], pressure, patientResponse } = {}) {
  const parts = [];
  const areas = areaLabels(treatedAreas);
  if (areas.length) parts.push(areas.join(", "));
  const pressureLabel = tagLabel(PRESSURE_OPTIONS, pressure);
  if (pressureLabel) parts.push(`לחץ: ${pressureLabel}`);
  const responseLabel = tagLabel(PATIENT_RESPONSE_OPTIONS, patientResponse);
  if (responseLabel) parts.push(`תגובה: ${responseLabel}`);
  return parts.join(". ");
}

/** "2026-11-18" -> "18.11.2026" without any timezone conversion. */
export function formatTreatmentDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ""));
  return match ? `${match[3]}.${match[2]}.${match[1]}` : "-";
}
