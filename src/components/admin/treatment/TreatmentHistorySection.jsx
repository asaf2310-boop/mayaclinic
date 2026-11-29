import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/use-toast";
import { fetchTreatmentHistory, lockTreatment } from "@/lib/treatmentApi";
import { formatTreatmentDate } from "@/lib/treatmentNotes";
import { clinicOutlineBtn, clinicPrimaryBtn } from "@/lib/clinicUi";
import TreatmentDetailsDialog from "./TreatmentDetailsDialog";
import TreatmentFormDialog from "./TreatmentFormDialog";
import TreatmentHistoryList from "./TreatmentHistoryList";
import TreatmentUnlockForm from "./TreatmentUnlockForm";

function AppointmentPicker({ appointments, onPick, onClose }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent dir="rtl" className="max-h-[85dvh] max-w-xl overflow-y-auto">
        <DialogHeader className="text-right sm:text-right">
          <DialogTitle>בחירת תור לתיעוד</DialogTitle>
          <DialogDescription>
            תורים מאושרים או שהושלמו, שכבר התחילו. תור אחד בכל פעם.
          </DialogDescription>
        </DialogHeader>
        {appointments.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">אין תורים שאפשר לתעד.</p>
        ) : (
          <ul className="space-y-2">
            {appointments.map((appointment) => {
              const { state, number } = appointment.documentation;
              return (
                <li
                  key={appointment.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-sm"
                >
                  <div>
                    <p className="font-medium tabular-nums">
                      {formatTreatmentDate(appointment.date)} {appointment.time}
                    </p>
                    <p className="text-muted-foreground">{appointment.treatment_name}</p>
                  </div>
                  {state === "final" ? (
                    <span className="text-muted-foreground">מתועד · טיפול {number}</span>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant={state === "draft" ? "outline" : "default"}
                      onClick={() => onPick(appointment)}
                    >
                      {state === "draft" ? "המשך טיוטה" : "תיעוד"}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function TreatmentHistorySection({ patientKey, patientName, medicalBackground, cardClass = "" }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [dialog, setDialog] = useState(null);
  const queryKey = ["treatment-history", patientKey];

  const { data, error, isLoading, refetch } = useQuery({
    queryKey,
    queryFn: () => fetchTreatmentHistory(patientKey),
    enabled: Boolean(patientKey),
    retry: false,
    // Health notes are not kept in memory once the page is left.
    gcTime: 0,
  });

  const close = () => setDialog(null);
  const reload = () => {
    close();
    queryClient.invalidateQueries({ queryKey });
  };
  const done = (title) => {
    reload();
    toast({ title });
  };

  const frame = `p-4 sm:p-6 ${cardClass}`;

  if (isLoading) {
    return <Skeleton className="h-48 rounded-xl" />;
  }

  const lock = async () => {
    try {
      await lockTreatment();
      close();
      // Drops the notes from memory, then refetches into the locked state.
      await queryClient.resetQueries({ queryKey });
    } catch {
      toast({ title: "הנעילה נכשלה. נסו שוב.", variant: "destructive" });
    }
  };

  if (error) {
    const locked = error.code === "locked";
    const denied = error.status === 401 || error.status === 403;
    return (
      <Card className={frame} dir="rtl">
        <h2 className="text-lg font-bold">היסטוריית טיפולים</h2>
        <p className="mt-2 text-sm text-muted-foreground">{error.message}</p>
        {locked ? (
          <TreatmentUnlockForm onUnlocked={() => queryClient.resetQueries({ queryKey })} />
        ) : null}
        {!denied ? (
          <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => refetch()}>
            ניסיון נוסף
          </Button>
        ) : null}
      </Card>
    );
  }

  const { sessions = [], drafts = [], appointments = [] } = data || {};
  const latest = sessions[0];
  const name = patientName || data?.patientName || "";

  const findSession = (id) => [...sessions, ...drafts].find((session) => session.id === id);
  const edit = (session, extra = {}) => setDialog({ type: "form", target: { session, ...extra } });
  const pick = (appointment) => {
    const draft = findSession(appointment.documentation.sessionId);
    setDialog({ type: "form", target: draft ? { session: draft } : { appointment } });
  };

  const documentButton = (className) => (
    <Button
      type="button"
      className={`${clinicPrimaryBtn} ${className}`}
      onClick={() => setDialog({ type: "picker" })}
    >
      <Plus className="ms-2 h-4 w-4" />
      תיעוד טיפול
    </Button>
  );

  return (
    <Card className={`${frame} pb-24 min-[641px]:pb-6`} dir="rtl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-bold">
            היסטוריית טיפולים{name ? ` — ${name}` : ""}
          </h2>
          {medicalBackground ? (
            <p className="mt-1 break-words text-sm text-muted-foreground">
              רקע רפואי: {medicalBackground}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={lock}>
            <Lock className="ms-2 h-4 w-4" />
            נעילת התיעוד
          </Button>
          {documentButton("hidden min-[641px]:inline-flex")}
        </div>
      </div>

      {drafts.length ? (
        <div className="mt-4 rounded-xl border border-dashed border-amber-300 bg-amber-50/60 p-3">
          <p className="text-sm font-semibold">טיוטות פתוחות ({drafts.length})</p>
          <ul className="mt-2 space-y-2">
            {drafts.map((draft) => (
              <li key={draft.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <button
                  type="button"
                  className="text-right underline-offset-4 hover:underline"
                  onClick={() => setDialog({ type: "details", id: draft.id })}
                >
                  {formatTreatmentDate(draft.treatment_date)} · {draft.treatment_name}
                </button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className={`${clinicOutlineBtn} !px-3 !py-1`}
                  onClick={() => edit(draft)}
                >
                  המשך תיעוד
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {latest ? (
        <div className="mt-4 hidden rounded-xl border bg-[#F0F4F1]/70 p-3 text-sm min-[641px]:block">
          <p className="text-muted-foreground">
            הטיפול הקודם · {formatTreatmentDate(latest.treatment_date)} · טיפול {latest.number}
          </p>
          <p className="mt-1 break-words font-bold">
            לבדוק בפעם הבאה: {latest.next_time_note || "לא נרשם"}
          </p>
        </div>
      ) : null}

      <div className="mt-4">
        {sessions.length ? (
          <TreatmentHistoryList
            sessions={sessions}
            onOpen={(session) => setDialog({ type: "details", id: session.id })}
            onAddFeedback={(session) => edit(session, { focusPatientFeedback: true })}
          />
        ) : (
          <p className="py-6 text-center text-sm text-muted-foreground">
            עדיין אין טיפולים מתועדים.
          </p>
        )}
      </div>

      <div className="fixed inset-x-0 bottom-0 z-40 border-t bg-white/95 p-3 min-[641px]:hidden">
        {documentButton("w-full")}
      </div>

      {dialog?.type === "picker" ? (
        <AppointmentPicker appointments={appointments} onPick={pick} onClose={close} />
      ) : null}
      {dialog?.type === "form" ? (
        <TreatmentFormDialog
          key={dialog.target.session?.id || dialog.target.appointment.id}
          patientKey={patientKey}
          target={dialog.target}
          previous={latest}
          onClose={close}
          onReload={reload}
          onSaved={({ finalized }) => done(finalized ? "התיעוד נשמר" : "הטיוטה נשמרה")}
        />
      ) : null}
      {dialog?.type === "details" && findSession(dialog.id) ? (
        <TreatmentDetailsDialog
          key={dialog.id}
          patientKey={patientKey}
          session={findSession(dialog.id)}
          onClose={close}
          onEdit={edit}
          onVoided={() => done("התיעוד בוטל")}
        />
      ) : null}
    </Card>
  );
}
