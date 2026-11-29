import React, { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { saveTreatment } from "@/lib/treatmentApi";
import TreatmentUnlockForm from "./TreatmentUnlockForm";
import { clinicFormInput, clinicFormLabel, clinicOutlineBtn, clinicPrimaryBtn } from "@/lib/clinicUi";
import {
  NEXT_TIME_TAGS,
  PATIENT_RESPONSE_OPTIONS,
  PRESSURE_OPTIONS,
  TEXT_LIMITS,
  TREATED_AREA_OPTIONS,
  composeTherapistFeedback,
  formatTreatmentDate,
} from "@/lib/treatmentNotes";

function initialValues(session, previous) {
  const source = session || {};
  const values = {
    // A new record starts from the previous treatment's areas and pressure.
    treatedAreas: source.treated_areas || previous?.treated_areas || [],
    pressure: (session ? source.pressure : previous?.pressure) || null,
    patientResponse: source.patient_response || null,
    therapistFeedback: source.therapist_feedback || "",
    nextTimeNote: source.next_time_note || "",
    patientFeedback: source.patient_feedback || "",
  };
  const composed = composeTherapistFeedback(values);
  const edited = Boolean(values.therapistFeedback) && values.therapistFeedback !== composed;
  return {
    values: { ...values, therapistFeedback: edited ? values.therapistFeedback : composed },
    edited,
  };
}

function Chip({ selected, onClick, children }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={`min-h-10 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        selected
          ? "border-[#5D7F6D] bg-[#5D7F6D] text-white"
          : "border-border bg-white text-foreground hover:bg-muted"
      }`}
    >
      {children}
    </button>
  );
}

function ChipGroup({ label, options, isSelected, onToggle }) {
  return (
    <fieldset className="space-y-2">
      <legend className={`mb-2 ${clinicFormLabel}`}>{label}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <Chip
            key={option.value}
            selected={isSelected(option.value)}
            onClick={() => onToggle(option.value)}
          >
            {option.label}
          </Chip>
        ))}
      </div>
    </fieldset>
  );
}

function TextField({ id, label, value, limit, onChange, rows = 3, hint, autoFocus }) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className={clinicFormLabel}>
        {label}
      </label>
      <Textarea
        id={id}
        value={value}
        maxLength={limit}
        rows={rows}
        autoFocus={autoFocus}
        onChange={(event) => onChange(event.target.value)}
        className={clinicFormInput}
      />
      <p className="flex justify-between gap-2 text-xs text-muted-foreground">
        <span>{hint}</span>
        <span className="tabular-nums">
          {value.length}/{limit}
        </span>
      </p>
    </div>
  );
}

/**
 * target: { appointment } for a new record, or { session } to continue/correct one.
 * Mounted per target (keyed by the parent), so local state starts fresh each time.
 */
export default function TreatmentFormDialog({
  patientKey,
  target,
  previous,
  onClose,
  onSaved,
  onReload,
}) {
  const { session, appointment, focusPatientFeedback } = target;
  const [initial] = useState(() => initialValues(session, previous));
  const [values, setValues] = useState(initial.values);
  const [therapistEdited, setTherapistEdited] = useState(initial.edited);
  const [dirty, setDirty] = useState(false);
  const [localError, setLocalError] = useState("");
  const lastRequest = useRef({ signature: "", id: "" });
  const isFinal = session?.status === "final";

  const update = (patch) => {
    setDirty(true);
    setLocalError("");
    setValues((current) => {
      const next = { ...current, ...patch };
      if (!therapistEdited && !("therapistFeedback" in patch)) {
        next.therapistFeedback = composeTherapistFeedback(next);
      }
      return next;
    });
  };

  const mutation = useMutation({
    mutationFn: saveTreatment,
    onSuccess: (_data, body) => onSaved({ finalized: body.finalize || isFinal }),
  });

  const submit = (finalize) => {
    if (mutation.isPending) return;
    if ((finalize || isFinal) && values.treatedAreas.length === 0) {
      setLocalError("לסיום תיעוד צריך לבחור לפחות אזור אחד");
      return;
    }
    const body = {
      patientKey,
      ...(session
        ? { sessionId: session.id, version: session.version }
        : { appointmentId: appointment.id }),
      finalize,
      fields: values,
    };
    // An identical retry reuses the request id, so the server can recognise it.
    const signature = JSON.stringify(body);
    if (lastRequest.current.signature !== signature) {
      lastRequest.current = { signature, id: crypto.randomUUID() };
    }
    mutation.mutate({ ...body, requestId: lastRequest.current.id });
  };

  const close = () => {
    if (mutation.isPending) return;
    if (dirty && !window.confirm("לסגור בלי לשמור את השינויים?")) return;
    onClose();
  };

  const date = session?.treatment_date || appointment?.date;
  const treatmentName = session?.treatment_name || appointment?.treatment_name;
  const error = localError || mutation.error?.message;
  const stale = mutation.error?.status === 409;

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent dir="rtl" className="max-h-[92dvh] max-w-2xl overflow-y-auto">
        <DialogHeader className="text-right sm:text-right">
          <DialogTitle>{isFinal ? "עריכת תיעוד" : "תיעוד טיפול"}</DialogTitle>
          <DialogDescription>
            {formatTreatmentDate(date)} · {treatmentName}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <ChipGroup
            label="אזורים שטופלו (חובה לסיום)"
            options={TREATED_AREA_OPTIONS}
            isSelected={(value) => values.treatedAreas.includes(value)}
            onToggle={(value) =>
              update({
                treatedAreas: values.treatedAreas.includes(value)
                  ? values.treatedAreas.filter((area) => area !== value)
                  : [...values.treatedAreas, value],
              })
            }
          />
          <ChipGroup
            label="עוצמת לחץ"
            options={PRESSURE_OPTIONS}
            isSelected={(value) => values.pressure === value}
            onToggle={(value) => update({ pressure: values.pressure === value ? null : value })}
          />
          <ChipGroup
            label="תגובת המטופל/ת"
            options={PATIENT_RESPONSE_OPTIONS}
            isSelected={(value) => values.patientResponse === value}
            onToggle={(value) =>
              update({ patientResponse: values.patientResponse === value ? null : value })
            }
          />

          <TextField
            id="treatment-therapist-feedback"
            label="משוב המטפל/ת"
            value={values.therapistFeedback}
            limit={TEXT_LIMITS.therapistFeedback}
            hint={therapistEdited ? "" : "מורכב מהתגיות, אפשר לערוך"}
            onChange={(text) => {
              setTherapistEdited(text !== "");
              update({ therapistFeedback: text });
            }}
          />

          <div className="space-y-2">
            <div className="flex flex-wrap gap-2" aria-label="תגיות לפעם הבאה">
              {NEXT_TIME_TAGS.map((tag) => (
                <Chip
                  key={tag}
                  selected={values.nextTimeNote.includes(tag)}
                  onClick={() => {
                    const parts = values.nextTimeNote.split("; ").filter(Boolean);
                    const next = parts.includes(tag)
                      ? parts.filter((part) => part !== tag)
                      : [...parts, tag];
                    update({
                      nextTimeNote: next.join("; ").slice(0, TEXT_LIMITS.nextTimeNote),
                    });
                  }}
                >
                  {tag}
                </Chip>
              ))}
            </div>
            <TextField
              id="treatment-next-time"
              label="לבדוק בפעם הבאה"
              rows={2}
              value={values.nextTimeNote}
              limit={TEXT_LIMITS.nextTimeNote}
              onChange={(text) => update({ nextTimeNote: text })}
            />
          </div>

          <TextField
            id="treatment-patient-feedback"
            label="משוב המטופל/ת"
            value={values.patientFeedback}
            limit={TEXT_LIMITS.patientFeedback}
            autoFocus={focusPatientFeedback}
            hint='יוצג עם התגית "נרשם על ידי המטפל/ת"'
            onChange={(text) => update({ patientFeedback: text })}
          />
        </div>

        {error ? (
          <div role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">
            <p>{error}</p>
            {stale ? (
              <Button type="button" variant="link" className="h-auto p-0" onClick={onReload}>
                סגירה וטעינה מחדש
              </Button>
            ) : null}
          </div>
        ) : null}

        {/* If the unlock expired while writing, the text stays: unlock, then save. */}
        {mutation.error?.code === "locked" ? (
          <TreatmentUnlockForm onUnlocked={() => mutation.reset()} />
        ) : null}

        <div className="flex flex-wrap items-center gap-2 border-t pt-4">
          <Button
            type="button"
            disabled={mutation.isPending}
            onClick={() => submit(!isFinal)}
            className={clinicPrimaryBtn}
          >
            {mutation.isPending ? <Loader2 className="ms-2 h-4 w-4 animate-spin" /> : null}
            {isFinal ? "שמירת שינויים" : "סיום תיעוד"}
          </Button>
          {!isFinal ? (
            <Button
              type="button"
              variant="outline"
              disabled={mutation.isPending}
              onClick={() => submit(false)}
              className={`${clinicOutlineBtn} !px-4 !py-2`}
            >
              שמירת טיוטה
            </Button>
          ) : null}
          <Button type="button" variant="ghost" disabled={mutation.isPending} onClick={close}>
            ביטול
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
