import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Input } from "@/components/ui/input";
import { PhoneInput } from "@/components/ui/phone-input";
import { validateIsraeliPhone } from "@/lib/phoneValidation";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { CalendarPlus, CalendarCheck, Loader2 } from "lucide-react";
import { format, isBefore, isValid, parseISO, startOfDay } from "date-fns";
import {
  filterAppointmentsForClinic,
  filterByClinicTenant,
  getClinicSite,
} from "@/lib/clinicSite";
import {
  clinicCheckboxPanel,
  clinicFormHint,
  clinicFormInput,
  clinicFormLabel,
  clinicPrimaryBtn,
  clinicSelectionBanner,
  clinicTextPrimary,
} from "@/lib/clinicUi";
import { buildWhatsAppUrl } from "@/lib/customers";
import BookingCalendar from "@/components/booking/BookingCalendar";
import TimeSlotSelector from "@/components/booking/TimeSlotSelector";
import {
  countAvailableSlotsByDate,
  filterAvailableSlots,
} from "@/lib/bookingSlots";
import { emitBookingFunnelEvent } from "@/lib/ofirbabyAnalytics";
import {
  bookingEmailErrorMessage,
  validateBookingEmail,
} from "@/lib/bookingEmailValidation";

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function safeDateLabel(isoDate) {
  if (!isoDate) return "";
  try {
    const parsed = parseISO(String(isoDate));
    if (!isValid(parsed)) return String(isoDate);
    return format(parsed, "dd/MM/yyyy");
  } catch {
    return String(isoDate);
  }
}

export default function BookingForm({
  selectedTreatment,
  onSubmit,
  isSubmitting,
  requireEmail = false,
  step = "all",
  onStepChange,
  initialData,
}) {
  const clinicSite = getClinicSite();
  const timeSlotsRef = useRef(null);
  const scrolledForDateRef = useRef(initialData?.appointments?.[0]?.date || "");
  const [form, setForm] = useState({
    patient_name: "",
    patient_phone: "",
    patient_email: "",
    notes: "",
    marketing_consent: false,
    ...initialData,
    date: initialData?.appointments?.[0]?.date || "",
    time: initialData?.appointments?.[0]?.time || "",
  });
  const [showPhoneError, setShowPhoneError] = useState(false);
  const [emailError, setEmailError] = useState("");
  const [emailSuggestion, setEmailSuggestion] = useState(null);
  const [keepSuggestedEmailOriginal, setKeepSuggestedEmailOriginal] = useState(false);

  const {
    data: availabilityRecordsRaw = [],
    isError: availabilityLoadError,
    isSuccess: availabilityLoaded,
  } = useQuery({
    queryKey: ["availability"],
    queryFn: () => base44.entities.Availability.listAll("date"),
    staleTime: 60_000,
  });

  const { data: allAppointmentsRaw = [], isLoading: loadingAppointments } = useQuery({
    queryKey: ["appointments-for-booking"],
    queryFn: () => base44.entities.Appointment.list("date", 1000),
    staleTime: 30_000,
  });

  // Soft refresh for the selected day only — never block the UI on this request.
  const { data: freshAppointmentsRaw, isSuccess: hasFreshAppointments } = useQuery({
    queryKey: ["appointments-for-date", form.date],
    queryFn: () => base44.entities.Appointment.filter({ date: form.date }),
    enabled: !!form.date,
    staleTime: 15_000,
  });

  const availabilityRecords = asArray(availabilityRecordsRaw);
  const allAppointments = asArray(allAppointmentsRaw);

  const bookingDurationMinutes = selectedTreatment?.duration_minutes ?? 60;

  const clinicAvailability = useMemo(
    () => filterByClinicTenant(availabilityRecords, clinicSite),
    [availabilityRecords, clinicSite]
  );

  const clinicAppointments = useMemo(
    () => filterAppointmentsForClinic(allAppointments, clinicSite),
    [allAppointments, clinicSite]
  );

  const appointmentsByDate = useMemo(() => {
    const byDate = {};
    for (const appointment of clinicAppointments) {
      if (!appointment.date) continue;
      if (!byDate[appointment.date]) byDate[appointment.date] = [];
      byDate[appointment.date].push(appointment);
    }
    return byDate;
  }, [clinicAppointments]);

  // Show times immediately from the preloaded list; swap in fresh day data when it arrives.
  const clinicAppointmentsForDate = useMemo(() => {
    if (!form.date) return [];
    if (hasFreshAppointments) {
      return filterAppointmentsForClinic(asArray(freshAppointmentsRaw), clinicSite);
    }
    return appointmentsByDate[form.date] || [];
  }, [
    form.date,
    hasFreshAppointments,
    freshAppointmentsRaw,
    appointmentsByDate,
    clinicSite,
  ]);

  const activeDates = useMemo(() => {
    return new Set(
      clinicAvailability
        .filter((r) => r.is_active && Array.isArray(r.slots) && r.slots.length > 0)
        .map((r) => r.date)
    );
  }, [clinicAvailability]);

  const slotCountByDate = useMemo(
    () =>
      countAvailableSlotsByDate(clinicAvailability, appointmentsByDate, {
        bookingDurationMinutes,
      }),
    [clinicAvailability, appointmentsByDate, bookingDurationMinutes]
  );

  const availableSlots = useMemo(() => {
    if (!form.date) return [];
    const rec = clinicAvailability.find((r) => r.date === form.date && r.is_active);
    if (!rec) return [];
    return filterAvailableSlots(rec.slots, clinicAppointmentsForDate, {
      bookingDurationMinutes,
      date: form.date,
    });
  }, [form.date, clinicAvailability, clinicAppointmentsForDate, bookingDurationMinutes]);

  const handleChange = (field, value) => {
    setForm((prev) => {
      const next = { ...prev, [field]: value };
      if (field === "date") next.time = "";
      return next;
    });
  };

  useEffect(() => {
    if (form.time && !availableSlots.includes(form.time)) {
      handleChange("time", "");
    }
  }, [form.time, availableSlots]);

  // On phones, times sit below the fold after tapping a date — scroll them into view.
  useEffect(() => {
    // Only after an actual tap — a restored date must not pull the page down on open.
    if (!form.date || form.date === scrolledForDateRef.current) return;
    scrolledForDateRef.current = form.date;
    if (!timeSlotsRef.current) return;
    const node = timeSlotsRef.current;
    const id = window.requestAnimationFrame(() => {
      const rect = node.getBoundingClientRect();
      const fullyVisible = rect.top >= 0 && rect.bottom <= window.innerHeight;
      if (fullyVisible) return;
      node.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    return () => window.cancelAnimationFrame(id);
  }, [form.date]);

  const hasCompleteSelection = Boolean(form.date && form.time);

  useEffect(() => {
    if (!hasCompleteSelection) return;
    emitBookingFunnelEvent("timeslot_selected");
  }, [hasCompleteSelection, form.date, form.time]);

  const evaluateEmail = (raw, { keepOriginal = keepSuggestedEmailOriginal } = {}) => {
    const result = validateBookingEmail(raw, { required: requireEmail });
    setEmailSuggestion(result.suggestion || null);
    if (!result.ok) {
      setEmailError(bookingEmailErrorMessage(result.error));
      return result;
    }
    if (result.suggestion && !keepOriginal) {
      setEmailError("");
      return { ...result, needsConfirmation: true };
    }
    setEmailError("");
    return result;
  };

  const handleEmailChange = (value) => {
    setKeepSuggestedEmailOriginal(false);
    setForm((prev) => ({ ...prev, patient_email: value }));
    evaluateEmail(value, { keepOriginal: false });
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (step !== "all" && step !== "details") return;
    if (!selectedTreatment || !form.patient_name || !form.patient_phone || !hasCompleteSelection) return;

    const phoneResult = validateIsraeliPhone(form.patient_phone);
    setShowPhoneError(!phoneResult.ok);
    const emailResult = evaluateEmail(form.patient_email);
    if (!phoneResult.ok) {
      document.getElementById("phone")?.focus();
      return;
    }
    if (!emailResult.ok) return;
    if (emailResult.needsConfirmation) return;

    onSubmit({
      patient_name: form.patient_name,
      patient_phone: phoneResult.normalized,
      patient_email: emailResult.normalized || form.patient_email,
      notes: form.notes,
      marketing_consent: form.marketing_consent,
      treatment_id: selectedTreatment.id,
      treatment_name: selectedTreatment.name,
      appointments: [{ date: form.date, time: form.time }],
    });
  };

  const today = startOfDay(new Date());
  const [viewMonth, setViewMonth] = useState(() => new Date());
  const calendarMonth =
    viewMonth instanceof Date && Number.isFinite(viewMonth.getTime()) ? viewMonth : new Date();

  const isDateAvailable = (date) => {
    if (isBefore(date, today)) return false;
    const dateStr = format(date, "yyyy-MM-dd");
    if (!activeDates.has(dateStr)) return false;
    return (slotCountByDate[dateStr] ?? 0) > 0;
  };

  const handleDateSelect = (date) => {
    if (!isDateAvailable(date)) return;
    handleChange("date", format(date, "yyyy-MM-dd"));
  };

  const selectedDate = useMemo(() => {
    if (!form.date) return null;
    try {
      const parsed = parseISO(String(form.date));
      return isValid(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }, [form.date]);
  const formattedSelectedDate = form.date ? safeDateLabel(form.date) : null;

  const labelClass = clinicSite ? clinicFormLabel : undefined;
  const inputClass = clinicSite ? clinicFormInput : undefined;

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <div hidden={step !== "all" && step !== "date"} className="space-y-5">
      <div className="space-y-2">
        <Label className={labelClass}>בחרו תאריך *</Label>
        {availabilityLoadError ? (
          <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            לא הצלחנו לטעון תורים פנויים כרגע. רעננו את העמוד או נסו שוב בעוד רגע.
          </p>
        ) : null}
        <BookingCalendar
          viewMonth={calendarMonth}
          onViewMonthChange={setViewMonth}
          selectedDate={selectedDate}
          onDateSelect={handleDateSelect}
          slotCountByDate={slotCountByDate}
          isDateAvailable={isDateAvailable}
          selectedDaySlotCount={form.date ? availableSlots.length : 0}
          isLoaded={availabilityLoaded && !loadingAppointments}
          whatsappUrl={buildWhatsAppUrl(clinicSite?.clinicPhone)}
        />
      </div>

      {form.date ? (
        <div ref={timeSlotsRef} className="scroll-mt-24">
          <TimeSlotSelector
            slots={availableSlots}
            selectedSlot={form.time}
            onSelect={(slot) => handleChange("time", slot)}
            isLoading={loadingAppointments && availableSlots.length === 0}
            durationMinutes={selectedTreatment?.duration_minutes}
            hoursHint={clinicSite?.bookingHoursHint}
          />
        </div>
      ) : null}

      {form.date && (
        <div
          className={`flex items-center gap-3 rounded-xl border px-4 py-3 text-sm ${
            hasCompleteSelection
              ? clinicSelectionBanner
              : clinicSite
                ? "border-[var(--ofir-e8ece8,#E8ECE8)] bg-[var(--ofir-fafbfa,#FAFBFA)] text-[var(--ofir-6b746f,#6B746F)]"
                : "border-border bg-muted/30 text-muted-foreground"
          }`}
          role="status"
          aria-live="polite"
        >
          <CalendarCheck
            className={`h-5 w-5 shrink-0 ${hasCompleteSelection ? clinicTextPrimary : "text-muted-foreground"}`}
            aria-hidden
          />
          <p className="font-medium">
            {hasCompleteSelection ? (
              <>נבחר: {formattedSelectedDate} בשעה {form.time}</>
            ) : (
              <>נבחר תאריך: {formattedSelectedDate} — בחרו שעה מהרשימה למעלה</>
            )}
          </p>
        </div>
      )}

      {step !== "all" && <div className="flex gap-3">
        <Button type="button" variant="outline" onClick={() => onStepChange("treatment")}>חזרה לטיפולים</Button>
        <Button type="button" className="ofir-next flex-1" disabled={!hasCompleteSelection} onClick={() => onStepChange("details")}>המשך לפרטים</Button>
      </div>}
      </div>
      <div hidden={step !== "all" && step !== "details"} className="space-y-5">
      {step !== "all" && <div className="flex items-center justify-between gap-3 text-sm">
        <p>{formattedSelectedDate} · {form.time}</p>
        <Button type="button" variant="outline" onClick={() => onStepChange("date")}>שינוי מועד</Button>
      </div>}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="name" className={labelClass}>שם מלא *</Label>
          <Input
            id="name"
            placeholder="הכניסו את שמכם"
            value={form.patient_name}
            onChange={(e) => handleChange("patient_name", e.target.value)}
            required={step === "all" || step === "details"}
            className={inputClass}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="phone" className={labelClass}>טלפון *</Label>
          <PhoneInput
            id="phone"
            value={form.patient_phone}
            onChange={(value) => handleChange("patient_phone", value)}
            showError={showPhoneError}
            required={step === "all" || step === "details"}
            className={inputClass ? `${inputClass} text-left` : "text-left"}
          />
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="email" className={labelClass}>
          {requireEmail ? "אימייל *" : "אימייל"}
        </Label>
        <Input
          id="email"
          type="email"
          placeholder="your@email.com"
          value={form.patient_email}
          onChange={(e) => handleEmailChange(e.target.value)}
          required={requireEmail && (step === "all" || step === "details")}
          dir="ltr"
          className={inputClass ? `${inputClass} text-left` : "text-left"}
          aria-invalid={Boolean(emailError)}
        />
        {requireEmail ? (
          <p className={clinicSite ? clinicFormHint : "text-xs text-muted-foreground"}>
            נשלח לכאן אישור הזמנת התור
          </p>
        ) : null}
        {emailError ? (
          <p className="text-sm text-destructive" role="alert">
            {emailError}
          </p>
        ) : null}
        {emailSuggestion && !keepSuggestedEmailOriginal ? (
          <div className="rounded-lg border border-amber-300/70 bg-amber-50 px-3 py-2 text-sm text-amber-950 space-y-2">
            <p>
              ייתכן שיש טעות בכתובת המייל. התכוונת ל־
              <button
                type="button"
                className="mx-1 font-semibold underline underline-offset-2"
                onClick={() => {
                  setForm((prev) => ({
                    ...prev,
                    patient_email: emailSuggestion.suggestedEmail,
                  }));
                  setKeepSuggestedEmailOriginal(false);
                  setEmailSuggestion(null);
                  setEmailError("");
                }}
              >
                {emailSuggestion.suggestedEmail}
              </button>
              ?
            </p>
            <button
              type="button"
              className="text-xs font-medium text-amber-900/80 underline underline-offset-2"
              onClick={() => {
                setKeepSuggestedEmailOriginal(true);
                setEmailError("");
              }}
            >
              להשאיר את הכתובת המקורית
            </button>
          </div>
        ) : null}
      </div>

      <div className="space-y-2">
        <Label htmlFor="notes" className={labelClass}>הערות נוספות</Label>
        <Textarea
          id="notes"
          placeholder="האם יש משהו שחשוב שנדע?"
          value={form.notes}
          onChange={(e) => handleChange("notes", e.target.value)}
          rows={3}
          className={inputClass}
        />
      </div>

      <label
        className={
          clinicSite
            ? clinicCheckboxPanel
            : "flex items-start gap-3 rounded-xl border border-border bg-muted/20 p-4 text-sm leading-6"
        }
      >
        <Checkbox
          checked={form.marketing_consent}
          onCheckedChange={(checked) => handleChange("marketing_consent", Boolean(checked))}
          className="mt-1 border-[var(--ofir-dde4dd,#DDE4DD)] data-[state=checked]:border-[var(--ofir-5d7f6d,#5D7F6D)] data-[state=checked]:bg-[var(--ofir-5d7f6d,#5D7F6D)]"
        />
        <span className={clinicSite ? undefined : "text-muted-foreground"}>
          {`אני מאשר/ת קבלת עדכונים, מבצעים ותזכורות שיווקיות מ${clinicSite?.clinicTitle ?? "הקליניקה"}.`}
        </span>
      </label>

      {selectedTreatment && !hasCompleteSelection && (
        <p className={clinicSite ? clinicFormHint : "text-center text-sm text-amber-600"}>
          יש לבחור תאריך ושעה לתור
        </p>
      )}
      <Button
        type="submit"
        size="lg"
        className={`w-full gap-2 text-lg ${clinicSite ? clinicPrimaryBtn : "rounded-xl py-6"}`}
        disabled={
          !selectedTreatment ||
          !form.patient_name ||
          !form.patient_phone ||
          !hasCompleteSelection ||
          isSubmitting
        }
      >
        {isSubmitting ? (
          <Loader2 className="w-5 h-5 animate-spin" />
        ) : (
          <CalendarPlus className="w-5 h-5" />
        )}
        {isSubmitting ? "שולח..." : "אישור הזמנה"}
      </Button>
      </div>
    </form>
  );
}
