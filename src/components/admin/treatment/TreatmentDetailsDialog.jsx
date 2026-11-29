import React, { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { voidTreatment } from "@/lib/treatmentApi";
import TreatmentUnlockForm from "./TreatmentUnlockForm";
import { clinicOutlineBtn, clinicPrimaryBtn } from "@/lib/clinicUi";
import {
  CANCELLED_AFTER_DOCUMENTATION_MESSAGE,
  FEEDBACK_SOURCE_LABELS,
  PATIENT_RESPONSE_OPTIONS,
  PRESSURE_OPTIONS,
  areaLabels,
  formatActor,
  formatTreatmentDate,
  tagLabel,
} from "@/lib/treatmentNotes";

const stampFormat = new Intl.DateTimeFormat("he-IL", {
  timeZone: "Asia/Jerusalem",
  dateStyle: "short",
  timeStyle: "short",
});

const formatStamp = (value) => (value ? stampFormat.format(new Date(value)) : "-");

function Detail({ label, children }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 whitespace-pre-wrap break-words text-sm">{children || "—"}</dd>
    </div>
  );
}

export default function TreatmentDetailsDialog({ patientKey, session, onClose, onEdit, onVoided }) {
  const [confirming, setConfirming] = useState(false);
  const requestId = useRef(crypto.randomUUID());
  const isDraft = session.status === "draft";
  const snapshot = session.appointment_snapshot || {};

  const mutation = useMutation({ mutationFn: voidTreatment, onSuccess: onVoided });

  return (
    <Dialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
      <DialogContent dir="rtl" className="max-h-[92dvh] max-w-2xl overflow-y-auto">
        <DialogHeader className="text-right sm:text-right">
          <DialogTitle>
            {isDraft ? "טיוטת תיעוד" : `טיפול ${session.number}`} ·{" "}
            {formatTreatmentDate(session.treatment_date)}
          </DialogTitle>
          <DialogDescription>{session.treatment_name}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap gap-2">
          <Badge variant={isDraft ? "secondary" : "default"}>{isDraft ? "טיוטה" : "מאושר"}</Badge>
        </div>

        {session.appointment_cancelled && !isDraft ? (
          <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm font-medium text-amber-800">
            {CANCELLED_AFTER_DOCUMENTATION_MESSAGE}
          </p>
        ) : null}

        <dl className="grid gap-4 sm:grid-cols-2">
          <Detail label="התור שממנו נוצר התיעוד">
            {formatTreatmentDate(snapshot.date)} {snapshot.time}
          </Detail>
          <Detail label="אזורים שטופלו">{areaLabels(session.treated_areas).join(", ")}</Detail>
          <Detail label="עוצמת לחץ">{tagLabel(PRESSURE_OPTIONS, session.pressure)}</Detail>
          <Detail label="תגובת המטופל/ת">
            {tagLabel(PATIENT_RESPONSE_OPTIONS, session.patient_response)}
          </Detail>
          <div className="sm:col-span-2">
            <Detail label="לבדוק בפעם הבאה">{session.next_time_note}</Detail>
          </div>
          <div className="sm:col-span-2">
            <Detail label="משוב המטפל/ת">{session.therapist_feedback}</Detail>
          </div>
          <div className="sm:col-span-2">
            <Detail label="משוב המטופל/ת">{session.patient_feedback || "לא נרשם משוב"}</Detail>
            {session.patient_feedback ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {FEEDBACK_SOURCE_LABELS[session.patient_feedback_source]} ·{" "}
                <bdi>{formatActor(session.patient_feedback_by)}</bdi> · {formatStamp(session.patient_feedback_at)}
              </p>
            ) : null}
          </div>
        </dl>

        <p className="text-xs text-muted-foreground">
          נערך על ידי <bdi>{formatActor(session.updated_by)}</bdi> ב-{formatStamp(session.updated_at)}
        </p>

        {mutation.error ? (
          <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">
            {mutation.error.message}
          </p>
        ) : null}
        {mutation.error?.code === "locked" ? (
          <TreatmentUnlockForm onUnlocked={() => mutation.reset()} />
        ) : null}

        {confirming ? (
          <div className="space-y-3 rounded-xl border border-red-200 p-3">
            <p className="text-sm">
              ביטול התיעוד יסיר אותו מההיסטוריה והמספור יחושב מחדש. התור עצמו לא ישתנה, והפעולה
              נרשמת ביומן.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="destructive"
                disabled={mutation.isPending}
                onClick={() =>
                  mutation.mutate({
                    patientKey,
                    sessionId: session.id,
                    version: session.version,
                    requestId: requestId.current,
                  })
                }
              >
                {mutation.isPending ? <Loader2 className="ms-2 h-4 w-4 animate-spin" /> : null}
                אישור ביטול התיעוד
              </Button>
              <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>
                חזרה
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2 border-t pt-4">
            <Button type="button" className={clinicPrimaryBtn} onClick={() => onEdit(session)}>
              {isDraft ? "המשך תיעוד" : "עריכה"}
            </Button>
            <Button
              type="button"
              variant="outline"
              className={`${clinicOutlineBtn} !px-4 !py-2`}
              onClick={() => setConfirming(true)}
            >
              ביטול תיעוד
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
