// The four-column history: a table from 641px up, cards at 640px and below.
import React, { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { FEEDBACK_SOURCE_LABELS, formatTreatmentDate } from "@/lib/treatmentNotes";

function ClampedText({ text }) {
  const [open, setOpen] = useState(false);
  const long = String(text || "").length > 90 || String(text || "").includes("\n");
  return (
    <div>
      <p className={`whitespace-pre-wrap break-words ${open ? "" : "line-clamp-2"}`}>{text}</p>
      {long ? (
        <button
          type="button"
          className="text-xs font-medium text-[#5D7F6D] underline"
          aria-expanded={open}
          onClick={(event) => {
            event.stopPropagation();
            setOpen(!open);
          }}
        >
          {open ? "פחות" : "עוד"}
        </button>
      ) : null}
    </div>
  );
}

function PatientFeedback({ session, onAdd }) {
  if (!session.patient_feedback) {
    return (
      <p className="text-muted-foreground">
        לא נרשם משוב{" "}
        <button
          type="button"
          className="font-medium text-[#5D7F6D] underline"
          onClick={(event) => {
            event.stopPropagation();
            onAdd(session);
          }}
        >
          הוספת משוב
        </button>
      </p>
    );
  }
  return (
    <div className="space-y-1">
      <ClampedText text={session.patient_feedback} />
      <span className="inline-block rounded-full bg-[#F0F4F1] px-2 py-0.5 text-xs text-[#5D7F6D]">
        {FEEDBACK_SOURCE_LABELS[session.patient_feedback_source]}
      </span>
    </div>
  );
}

function MobileCard({ session, latest, onOpen, onAddFeedback }) {
  const [expanded, setExpanded] = useState(latest);
  return (
    <li
      className={`rounded-2xl border bg-white p-4 text-sm ${
        latest ? "border-[#5D7F6D] shadow-sm" : "border-border/60"
      }`}
    >
      <button
        type="button"
        className="flex w-full flex-col items-start gap-1 text-right"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <span className="font-semibold tabular-nums">
          {formatTreatmentDate(session.treatment_date)} · טיפול {session.number}
        </span>
        {!expanded ? (
          <span className="line-clamp-2 break-words text-muted-foreground">
            משוב מטופל/ת: {session.patient_feedback || "לא נרשם"} · מטפל/ת:{" "}
            {session.therapist_feedback}
          </span>
        ) : null}
      </button>
      {expanded ? (
        <div className="mt-3 space-y-3">
          {latest && session.next_time_note ? (
            <p className="break-words font-bold">לבדוק בפעם הבאה: {session.next_time_note}</p>
          ) : null}
          <div>
            <p className="text-xs text-muted-foreground">משוב המטופל/ת</p>
            <PatientFeedback session={session} onAdd={onAddFeedback} />
          </div>
          <div>
            <p className="text-xs text-muted-foreground">משוב המטפל/ת</p>
            <ClampedText text={session.therapist_feedback} />
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpen(session)}>
            פתיחת פרטים
          </Button>
        </div>
      ) : null}
    </li>
  );
}

export default function TreatmentHistoryList({ sessions, onOpen, onAddFeedback }) {
  return (
    <>
      <div className="hidden min-[641px]:block">
        <Table className="table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead className="w-32 text-right">תאריך טיפול</TableHead>
              <TableHead className="w-24 text-right">מס&apos; טיפול</TableHead>
              <TableHead className="text-right">משוב המטופל/ת</TableHead>
              <TableHead className="text-right">משוב המטפל/ת</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sessions.map((session) => (
              <TableRow key={session.id} className="cursor-pointer" onClick={() => onOpen(session)}>
                <TableCell className="align-top tabular-nums">
                  <button
                    type="button"
                    className="font-medium underline-offset-4 hover:underline focus-visible:underline"
                    aria-label={`פרטי טיפול ${session.number} מתאריך ${formatTreatmentDate(session.treatment_date)}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpen(session);
                    }}
                  >
                    {formatTreatmentDate(session.treatment_date)}
                  </button>
                </TableCell>
                <TableCell className="align-top tabular-nums">{session.number}</TableCell>
                <TableCell className="align-top">
                  <PatientFeedback session={session} onAdd={onAddFeedback} />
                </TableCell>
                <TableCell className="align-top">
                  <ClampedText text={session.therapist_feedback} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <ul className="space-y-3 min-[641px]:hidden">
        {sessions.map((session, index) => (
          <MobileCard
            key={`${session.id}-${index === 0}`}
            session={session}
            latest={index === 0}
            onOpen={onOpen}
            onAddFeedback={onAddFeedback}
          />
        ))}
      </ul>
    </>
  );
}
