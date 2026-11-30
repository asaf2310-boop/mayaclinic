import { bookingUrl } from "@/lib/bookingMount";
import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, Banknote, CheckCircle2, CreditCard, Gift, Loader2, Lock, ShieldCheck, Wallet } from "lucide-react";
import { format } from "date-fns";
import { motion } from "framer-motion";
import { getClinicSite } from "@/lib/clinicSite";
import {
  clinicTextHeading,
  clinicTextMuted,
  clinicTextPrimary,
} from "@/lib/clinicUi";
import {
  createBookingRef,
  fetchPelecardStatus,
  getStoredPelecardSessionToken,
  initPelecardSession,
  isPelecardReturnMessage,
} from "@/lib/pelecard";
import {
  getPayboxPaymentDetails,
  resolvePayboxLink,
} from "@/lib/paymentLinks";
import {
  clearPendingPaybox,
  readPendingPaybox,
  savePendingPaybox,
} from "@/lib/payboxPending";
import {
  createMeridianBooking,
} from "@/lib/meridianBooking";
import { createMovementBooking } from "@/lib/movementBooking";
import { createCashBooking } from "@/lib/cashBooking";
import { createPayboxBooking } from "@/lib/payboxBooking";
import { useToast } from "@/components/ui/use-toast";
import { useNavigate } from "react-router-dom";
import {
  bookingEmailErrorMessage,
  validateBookingEmail,
} from "@/lib/bookingEmailValidation";
import { getClinicTenantId } from "@/lib/tenant";
import BookingSuccess from "./BookingSuccess";
import PayboxConfirmPanel from "./PayboxConfirmPanel";
import { redeemGiftVoucher } from "@/lib/giftVoucher";
import { getBookingAnalyticsContext } from "@/lib/ofirbabyAnalytics";

const VISA_LOGO = bookingUrl("/payment/visa-logo.svg");
const MASTERCARD_LOGO = bookingUrl("/payment/mastercard-logo.svg");

/**
 * Always embed Pelecard in an iframe (not a top-level redirect).
 * Mobile: viewport-tall scrollable frame. Desktop: taller fixed frame.
 */
const PELECARD_IFRAME_HEIGHT_CLASS =
  "h-[min(920px,calc(100dvh-9rem))] min-h-[640px] sm:h-[min(1100px,calc(100dvh-8rem))] md:min-h-[1100px] md:h-[max(1100px,calc(100dvh-6rem))]";
const PELECARD_IFRAME_STYLE = {
  overflow: "auto",
  display: "block",
  width: "100%",
  WebkitOverflowScrolling: "touch",
};

function SummaryRow({ label, value, mutedClass, valueClass, emphasize = false }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className={`shrink-0 ${mutedClass}`}>{label}</span>
      <span
        className={`min-w-0 break-words text-left font-medium ${valueClass} ${
          emphasize ? "text-base font-bold sm:text-lg" : ""
        }`}
      >
        {value}
      </span>
    </div>
  );
}

export default function PaymentStep({
  formData,
  treatment,
  onBack,
  onBookAgain,
  paymentMethod = "credit",
}) {
  const isMeridian = paymentMethod === "meridian";
  const isMovement = paymentMethod === "movement";
  const hidePrices = isMeridian || isMovement || Boolean(formData?.hide_price);
  const appointments = formData.appointments || [];
  const unitPrice = treatment?.price ?? 250;
  const totalPrice = unitPrice * appointments.length;
  const [showCheckout, setShowCheckout] = useState(false);
  const [pelecardConfigured, setPelecardConfigured] = useState(null);
  const [iframeUrl, setIframeUrl] = useState("");
  const [bookingRef, setBookingRef] = useState("");
  const [initError, setInitError] = useState("");
  const [isInitLoading, setIsInitLoading] = useState(false);
  const [paymentDone, setPaymentDone] = useState(false);
  const [isMeridianConfirming, setIsMeridianConfirming] = useState(false);
  const [meridianConfirmError, setMeridianConfirmError] = useState("");
  const [meridianSuccess, setMeridianSuccess] = useState(null);
  const [isMovementConfirming, setIsMovementConfirming] = useState(false);
  const [movementError, setMovementError] = useState("");
  const [movementSuccess, setMovementSuccess] = useState(null);
  const [isCashConfirming, setIsCashConfirming] = useState(false);
  const [cashError, setCashError] = useState("");
  const [cashSuccess, setCashSuccess] = useState(null);
  const [isPayboxConfirming, setIsPayboxConfirming] = useState(false);
  const [payboxError, setPayboxError] = useState("");
  const [payboxSuccess, setPayboxSuccess] = useState(null);
  // True once the PayBox link was opened and the booking still awaits confirmation.
  const [payboxStarted, setPayboxStarted] = useState(
    () => paymentMethod === "credit" && Boolean(readPendingPaybox())
  );
  const [payboxPaid, setPayboxPaid] = useState(false);
  // Blocks a second tap that lands before the button re-renders as disabled.
  const payboxBookingInFlight = useRef(false);
  const [voucherCode, setVoucherCode] = useState("");
  const [voucherLoading, setVoucherLoading] = useState(false);
  const [voucherError, setVoucherError] = useState("");
  const [voucherSuccess, setVoucherSuccess] = useState(null);
  const clinicSite = getClinicSite();
  const { toast } = useToast();
  const navigate = useNavigate();

  const mutedClass = clinicSite ? clinicTextMuted : "text-muted-foreground";
  const valueClass = clinicSite ? clinicTextHeading : "text-foreground";
  const primaryClass = clinicSite ? clinicTextPrimary : "text-foreground";
  const ctaClass = clinicSite
    ? "rounded-2xl bg-[var(--ofir-5d7f6d,#5D7F6D)] text-white shadow-[0_8px_24px_rgba(93,127,109,0.22)] hover:bg-[var(--ofir-4f6f5f,#4F6F5F)]"
    : "rounded-xl bg-primary text-primary-foreground";
  const payboxDetails = getPayboxPaymentDetails(
    resolvePayboxLink(treatment, clinicSite),
    totalPrice
  );

  useEffect(() => {
    if (isMeridian || isMovement) {
      setPelecardConfigured(false);
      return;
    }
    let cancelled = false;
    (async () => {
      const status = await fetchPelecardStatus();
      if (cancelled) return;
      setPelecardConfigured(Boolean(status?.configured));
    })();
    return () => {
      cancelled = true;
    };
  }, [isMeridian, isMovement]);

  useEffect(() => {
    if (isMeridian || isMovement || !showCheckout || pelecardConfigured !== true || paymentDone) return;

    let cancelled = false;
    (async () => {
      setIsInitLoading(true);
      setInitError("");
      setIframeUrl("");
      try {
        const ref = createBookingRef();
        const session = await initPelecardSession({
          amount: totalPrice,
          bookingRef: ref,
          treatmentName: treatment?.name || formData.treatment_name || "",
          booking: {
            patient_name: formData.patient_name,
            patient_phone: formData.patient_phone,
            patient_email: formData.patient_email,
            notes: formData.notes,
            marketing_consent: formData.marketing_consent,
            treatment_id: formData.treatment_id || treatment?.id,
            treatment_name: formData.treatment_name || treatment?.name,
            treatment_price: treatment?.price ?? formData.treatment_price ?? null,
            tenant_id: getClinicTenantId() || clinicSite?.id || "maya",
            appointments: formData.appointments || [],
            analytics: getBookingAnalyticsContext(),
          },
        });
        if (cancelled) return;
        setBookingRef(session.bookingRef || ref);
        setIframeUrl(String(session.url || "").trim());
        if (typeof console !== "undefined" && session?.cssUrl) {
          console.info("[pelecard] CssURL", session.cssUrl, "LogoURL", session.logoUrl || "");
        }
      } catch (error) {
        if (cancelled) return;
        setInitError(error?.message || "לא ניתן לפתוח את דף הסליקה");
        toast({
          title: "סליקת אשראי לא זמינה כרגע",
          description: error?.message || "נסו שוב בעוד רגע או צרו קשר עם הקליניקה.",
          variant: "destructive",
        });
      } finally {
        if (!cancelled) setIsInitLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    isMeridian,
    isMovement,
    showCheckout,
    pelecardConfigured,
    paymentDone,
    totalPrice,
    treatment?.name,
    treatment?.id,
    treatment?.price,
    formData,
    clinicSite?.id,
    toast,
  ]);

  useEffect(() => {
    if (isMeridian || isMovement || !showCheckout || paymentDone) return;

    function onMessage(event) {
      if (!isPelecardReturnMessage(event)) return;
      const data = event.data;
      const ref = data.bookingRef || data.paramX || data.userKey || bookingRef;
      const sessionToken =
        String(data.sessionToken || "").trim() || getStoredPelecardSessionToken(ref);
      setPaymentDone(true);

      if (data.redirectUrl) {
        let redirectUrl = String(data.redirectUrl);
        if (sessionToken && redirectUrl.indexOf("token=") === -1) {
          redirectUrl +=
            (redirectUrl.indexOf("?") >= 0 ? "&" : "?") +
            `token=${encodeURIComponent(sessionToken)}`;
        }
        window.location.assign(redirectUrl);
        return;
      }

      if (data.ok) {
        const redirect = sessionToken
          ? `/payment/success?ref=${encodeURIComponent(ref || "")}&token=${encodeURIComponent(sessionToken)}`
          : `/payment/success?ref=${encodeURIComponent(ref || "")}`;
        navigate(redirect, { replace: true });
      } else {
        const tokenQuery = sessionToken
          ? `&token=${encodeURIComponent(sessionToken)}`
          : "";
        navigate(
          `/payment/failure?ref=${encodeURIComponent(ref || "")}${tokenQuery}&code=${encodeURIComponent(data.pelecardStatusCode || "error")}`,
          { replace: true }
        );
      }
    }

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [isMeridian, isMovement, showCheckout, paymentDone, bookingRef, navigate]);

  const handleStartCreditPayment = () => {
    if (pelecardConfigured === false) {
      toast({
        title: "סליקת אשראי לא מוגדרת",
        description: "יש להגדיר פרטי Pelecard בשרת לפני תשלום באשראי.",
        variant: "destructive",
      });
      return;
    }
    setShowCheckout(true);
  };

  /** Runs on the PayBox link tap. Opens the group only; nothing is booked yet. */
  const handleStartPayboxPayment = (event) => {
    const emailCheck = validateBookingEmail(formData.patient_email, { required: true });
    if (!emailCheck.ok) {
      event.preventDefault();
      setPayboxError(bookingEmailErrorMessage(emailCheck.error));
      toast({
        title: "נדרש אימייל תקין",
        description: "חזרו לשלב הפרטים והשלימו כתובת אימייל לקבלת אישור התור.",
        variant: "destructive",
      });
      return;
    }

    savePendingPaybox({ formData, treatment });
    setPayboxError("");
    setPayboxStarted(true);
  };

  const handleCancelPayboxPayment = () => {
    clearPendingPaybox();
    setPayboxStarted(false);
    setPayboxPaid(false);
    setPayboxError("");
  };

  /** The only place a PayBox appointment is created: after the customer confirms. */
  const handleConfirmPayboxBooking = async () => {
    if (!payboxPaid || payboxBookingInFlight.current) return;
    const emailCheck = validateBookingEmail(formData.patient_email, { required: true });
    if (!emailCheck.ok) {
      setPayboxError(bookingEmailErrorMessage(emailCheck.error));
      return;
    }

    payboxBookingInFlight.current = true;
    setIsPayboxConfirming(true);
    setPayboxError("");
    try {
      const created = await createPayboxBooking({
        patient_name: formData.patient_name,
        patient_phone: formData.patient_phone,
        patient_email: emailCheck.normalized,
        notes: formData.notes,
        marketing_consent: formData.marketing_consent,
        treatment_id: formData.treatment_id || treatment?.id,
        treatment_name: formData.treatment_name || treatment?.name,
        treatment_price: treatment?.price ?? formData.treatment_price ?? null,
        tenant_id: getClinicTenantId() || clinicSite?.id || "maya",
        appointments: formData.appointments || [],
      });

      const persistedAppointments = (created.appointments || []).filter((row) =>
        String(row?.id || "").trim()
      );
      if (!persistedAppointments.length) {
        throw new Error("לא ניתן לשמור את התור");
      }

      clearPendingPaybox();
      setPayboxSuccess({
        appointments: persistedAppointments,
        treatment_name:
          persistedAppointments[0]?.treatment_name ||
          treatment?.name ||
          formData.treatment_name,
        treatment_price:
          persistedAppointments[0]?.treatment_price ??
          treatment?.price ??
          formData.treatment_price ??
          null,
        patient_email: emailCheck.normalized,
        payment_note: "תשלום ב-PayBox (לפי אישורכם)",
      });
    } catch (error) {
      const raw = String(error?.message || "").trim();
      const looksLikeJsError =
        /is not defined|ReferenceError|TypeError|Cannot read propert/i.test(raw);
      setPayboxError(
        looksLikeJsError || !raw ? "לא ניתן לאשר את התור. נסו שוב." : raw
      );
    } finally {
      payboxBookingInFlight.current = false;
      setIsPayboxConfirming(false);
    }
  };

  const handleConfirmMeridianBooking = async (event) => {
    event?.preventDefault?.();

    const meridianTreatmentId = String(
      formData.meridianTreatmentId || formData.meridian_treatment_id || ""
    ).replace(/\D/g, "");
    if (meridianTreatmentId.length < 6) {
      setMeridianConfirmError("חסר מזהה מרידיאן מאומת. חזרו לשלב האימות.");
      return;
    }

    setIsMeridianConfirming(true);
    setMeridianConfirmError("");
    try {
      const created = await createMeridianBooking({
        patient_name: formData.patient_name,
        patient_phone: formData.patient_phone,
        patient_email: formData.patient_email,
        notes: formData.notes,
        marketing_consent: formData.marketing_consent,
        treatment_id: formData.treatment_id || treatment?.id,
        treatment_name: formData.treatment_name || treatment?.name,
        treatment_price: treatment?.price ?? formData.treatment_price ?? null,
        tenant_id: getClinicTenantId() || clinicSite?.id || "maya",
        appointments: formData.appointments || [],
        meridianTreatmentId,
        meridianVerificationToken:
          formData.meridianVerificationToken ||
          formData.meridian_verification_token ||
          "",
      });

      setMeridianSuccess({
        appointments: created.appointments || [],
        treatment_name: treatment?.name || formData.treatment_name,
        treatment_price: treatment?.price ?? formData.treatment_price ?? null,
        hide_price: true,
        patient_email: formData.patient_email,
      });
    } catch (error) {
      setMeridianConfirmError(
        error?.message || "לא ניתן לאשר את התור. נסו שוב."
      );
    } finally {
      setIsMeridianConfirming(false);
    }
  };

  const handleConfirmMovementBooking = async (event) => {
    event?.preventDefault?.();
    setIsMovementConfirming(true);
    setMovementError("");
    try {
      const created = await createMovementBooking({
        patient_name: formData.patient_name,
        patient_phone: formData.patient_phone,
        patient_email: formData.patient_email,
        notes: formData.notes,
        marketing_consent: formData.marketing_consent,
        treatment_id: formData.treatment_id || treatment?.id,
        treatment_name: formData.treatment_name || treatment?.name,
        treatment_price: null,
        tenant_id: getClinicTenantId() || clinicSite?.id || "maya",
        appointments: formData.appointments || [],
      });

      setMovementSuccess({
        appointments: created.appointments || [],
        treatment_name:
          created.appointments?.[0]?.treatment_name ||
          `${treatment?.name || formData.treatment_name || ""} (Movement/שיקומי · 60 דק׳)`,
        treatment_price: null,
        hide_price: true,
        patient_email: formData.patient_email,
      });
    } catch (error) {
      setMovementError(error?.message || "לא ניתן לאשר את התור. נסו שוב.");
    } finally {
      setIsMovementConfirming(false);
    }
  };

  const handleConfirmCashBooking = async (event) => {
    event?.preventDefault?.();
    const emailCheck = validateBookingEmail(formData.patient_email, { required: true });
    if (!emailCheck.ok) {
      setCashError(bookingEmailErrorMessage(emailCheck.error));
      toast({
        title: "נדרש אימייל תקין",
        description: "חזרו לשלב הפרטים והשלימו כתובת אימייל לקבלת אישור התור.",
        variant: "destructive",
      });
      return;
    }

    setIsCashConfirming(true);
    setCashError("");
    try {
      const created = await createCashBooking({
        patient_name: formData.patient_name,
        patient_phone: formData.patient_phone,
        patient_email: emailCheck.normalized,
        notes: formData.notes,
        marketing_consent: formData.marketing_consent,
        treatment_id: formData.treatment_id || treatment?.id,
        treatment_name: formData.treatment_name || treatment?.name,
        treatment_price: treatment?.price ?? formData.treatment_price ?? null,
        tenant_id: getClinicTenantId() || clinicSite?.id || "maya",
        appointments: formData.appointments || [],
      });

      const persistedAppointments = (created.appointments || []).filter((row) =>
        String(row?.id || "").trim()
      );
      if (!persistedAppointments.length) {
        throw new Error("לא ניתן לשמור את התור");
      }

      setCashSuccess({
        appointments: persistedAppointments,
        treatment_name:
          persistedAppointments[0]?.treatment_name ||
          treatment?.name ||
          formData.treatment_name,
        treatment_price:
          persistedAppointments[0]?.treatment_price ??
          treatment?.price ??
          formData.treatment_price ??
          null,
        patient_email: emailCheck.normalized,
        payment_note: "תשלום במזומן בהגעה לקליניקה",
      });
    } catch (error) {
      const raw = String(error?.message || "").trim();
      const looksLikeJsError =
        /is not defined|ReferenceError|TypeError|Cannot read propert/i.test(raw);
      setCashError(
        looksLikeJsError || !raw ? "לא ניתן לאשר את התור. נסו שוב." : raw
      );
    } finally {
      setIsCashConfirming(false);
    }
  };

  const handleRedeemVoucher = async (event) => {
    event.preventDefault(); setVoucherLoading(true); setVoucherError("");
    try {
      const result = await redeemGiftVoucher({ code: voucherCode, booking: { patient_name: formData.patient_name, patient_phone: formData.patient_phone, patient_email: formData.patient_email, notes: formData.notes, marketing_consent: formData.marketing_consent, treatment_id: formData.treatment_id || treatment?.id, treatment_name: formData.treatment_name || treatment?.name, treatment_price: treatment?.price ?? formData.treatment_price ?? null, appointments: formData.appointments || [] } });
      setVoucherSuccess({ appointments: result.appointments || [], treatment_name: treatment?.name || formData.treatment_name, treatment_price: treatment?.price ?? formData.treatment_price ?? null });
    } catch (error) { setVoucherError(error?.message || "לא ניתן לממש את השובר"); }
    finally { setVoucherLoading(false); }
  };

  const handleBookAgain = () => {
    // Prefer parent reset: clears pendingFormData so this PaymentStep unmounts,
    // dropping success/payment/idempotency state without a same-route navigate.
    if (typeof onBookAgain === "function") {
      onBookAgain();
      return;
    }
    navigate("/book", { replace: true });
  };

  if (meridianSuccess) {
    return (
      <BookingSuccess
        appointment={meridianSuccess}
        hidePrices
        onReset={handleBookAgain}
      />
    );
  }

  if (movementSuccess) {
    return (
      <BookingSuccess
        appointment={movementSuccess}
        hidePrices
        onReset={() => {
          if (typeof onBookAgain === "function") {
            onBookAgain();
            return;
          }
          navigate(
            `/book?channel=${clinicSite?.momentBooking?.channel || "movement"}`,
            { replace: true }
          );
        }}
      />
    );
  }

  if (cashSuccess) {
    return (
      <BookingSuccess
        appointment={cashSuccess}
        onReset={handleBookAgain}
      />
    );
  }

  if (payboxSuccess) {
    return (
      <BookingSuccess
        appointment={payboxSuccess}
        onReset={handleBookAgain}
      />
    );
  }

  if (voucherSuccess) {
    return <BookingSuccess appointment={voucherSuccess} onReset={handleBookAgain} />;
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      className={`relative w-full max-w-full ${
        showCheckout
          ? "overflow-visible p-0"
          : clinicSite
            ? "overflow-hidden rounded-2xl border border-[#D5E0D8]/80 bg-gradient-to-b from-[#F3F7F4]/95 via-[#EAF1EC]/90 to-[var(--ofir-f7f8f6,#F7F8F6)]/95 p-4 shadow-[0_12px_36px_rgba(93,127,109,0.1)] backdrop-blur-[18px] sm:rounded-[28px] sm:p-6 md:p-8"
            : "overflow-hidden py-4"
      }`}
      dir="rtl"
    >
      {clinicSite && !showCheckout && (
        <>
          <div
            aria-hidden
            className="pointer-events-none absolute -left-20 top-6 hidden h-40 w-40 rounded-full bg-[var(--ofir-5d7f6d,#5D7F6D)]/10 blur-3xl sm:block"
          />
          <div
            aria-hidden
            className="pointer-events-none absolute -right-16 bottom-16 hidden h-48 w-48 rounded-full bg-[#A8C4B4]/20 blur-3xl sm:block"
          />
        </>
      )}

      {!showCheckout && (
        <div className="relative mb-5 text-center sm:mb-7">
          <div
            className={`mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl sm:mb-4 sm:h-16 sm:w-16 ${
              clinicSite
                ? "border border-[#D5E0D8] bg-[var(--ofir-f0f4f1,#F0F4F1)]/90 shadow-[0_8px_24px_rgba(93,127,109,0.1)]"
                : "bg-primary/10"
            }`}
          >
            {isMeridian ? (
              <ShieldCheck className={`h-6 w-6 sm:h-8 sm:w-8 ${clinicSite ? clinicTextPrimary : "text-primary"}`} />
            ) : isMovement ? (
              <CheckCircle2 className={`h-6 w-6 sm:h-8 sm:w-8 ${clinicSite ? clinicTextPrimary : "text-primary"}`} />
            ) : (
              <CreditCard className={`h-6 w-6 sm:h-8 sm:w-8 ${clinicSite ? clinicTextPrimary : "text-primary"}`} />
            )}
          </div>
          <h2
            className={`mb-1.5 text-xl font-bold tracking-tight sm:mb-2 sm:text-2xl ${
              clinicSite ? clinicTextHeading : "text-foreground"
            }`}
          >
            {isMeridian
              ? "אישור תור — מרידיאן"
              : isMovement
                ? "אישור תור — Movement/שיקומי"
                : "תשלום על התור"}
          </h2>
          {!isMovement && (
            <p className={`mx-auto max-w-sm text-sm leading-relaxed sm:text-base ${mutedClass}`}>
              {isMeridian
                ? "אשרו את פרטי התור. מזהה מרידיאן כבר אומת."
                : payboxStarted
                  ? "אשרו את התשלום כדי לקבוע את התור"
                  : "לפני אישור התור, יש לשלם את עלות הטיפול בכרטיס אשראי"}
            </p>
          )}
        </div>
      )}

      {!showCheckout && (
        <div
          className={`relative mb-5 space-y-3 rounded-2xl p-4 text-sm sm:mb-6 sm:p-5 ${
            clinicSite
              ? "border border-[#D5E0D8]/90 bg-[var(--ofir-f7faf8,#F7FAF8)]/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.65)]"
              : "bg-muted/50"
          }`}
        >
          <SummaryRow
            label="טיפול"
            value={treatment?.name || "—"}
            mutedClass={mutedClass}
            valueClass={valueClass}
          />

          <div className="space-y-2">
            <span className={mutedClass}>תורים</span>
            <div className="space-y-1.5">
              {appointments.map((appointment) => (
                <div
                  key={`${appointment.date}-${appointment.time}`}
                  className="flex items-center justify-between gap-3 rounded-xl bg-white/70 px-3 py-2"
                >
                  <span className={`font-medium ${valueClass}`}>
                    {format(new Date(appointment.date + "T00:00:00"), "dd/MM/yyyy")}
                  </span>
                  <span className={`tabular-nums font-semibold ${primaryClass}`}>
                    {appointment.time}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {appointments.length > 1 && (
            <SummaryRow
              label="כמות תורים"
              value={appointments.length}
              mutedClass={mutedClass}
              valueClass={valueClass}
            />
          )}

          {!hidePrices && (
            <div
              className={`flex items-center justify-between gap-3 border-t pt-3 ${
                clinicSite ? "border-[var(--ofir-e8ece8,#E8ECE8)]" : "border-border"
              }`}
            >
              <span className={mutedClass}>לתשלום</span>
              <span className={`text-xl font-bold tabular-nums ${primaryClass}`}>
                ₪{totalPrice}
              </span>
            </div>
          )}
          {isMovement && (
            <div
              className={`border-t pt-3 text-sm ${
                clinicSite ? "border-[var(--ofir-e8ece8,#E8ECE8)]" : "border-border"
              } ${mutedClass}`}
            >
              Movement/שיקומי — ללא הצגת מחיר באתר · כל תור 60 דקות
            </div>
          )}
        </div>
      )}

      {!showCheckout ? (
        <div className="mb-4 sm:mb-6">
          {isMeridian ? (
            <div className="space-y-4">
              <div
                className={`rounded-2xl border p-4 text-center text-sm leading-6 ${
                  clinicSite
                    ? "border-[#D5E0D8] bg-[#F7FAF8]/90 text-[#2F3E35]"
                    : "border-border bg-muted/40 text-foreground"
                }`}
              >
                מזהה מרידיאן אומת. לאחר אישור התור יישלח סיכום למייל שלכם ולקליניקה.
              </div>

              {meridianConfirmError && (
                <p className="text-center text-sm text-[#9B2C2C]">{meridianConfirmError}</p>
              )}

              <button
                type="button"
                onClick={handleConfirmMeridianBooking}
                disabled={isMeridianConfirming}
                className={`flex w-full items-center justify-center gap-2.5 px-4 py-3.5 text-[15px] font-semibold transition-transform active:scale-[0.99] disabled:opacity-60 sm:gap-3 sm:px-6 sm:py-4 sm:text-base ${ctaClass}`}
                aria-label="אשר את התור"
              >
                {isMeridianConfirming ? (
                  <Loader2 className="h-5 w-5 shrink-0 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-5 w-5 shrink-0" />
                )}
                <span className="leading-none">
                  {isMeridianConfirming ? "מאשרים תור..." : "אשר את התור"}
                </span>
              </button>
            </div>
          ) : isMovement ? (
            <div className="space-y-4">
              <div
                className={`rounded-2xl border p-4 text-center text-sm leading-6 ${
                  clinicSite
                    ? "border-[#D5E0D8] bg-[var(--ofir-f7faf8,#F7FAF8)]/90 text-[#2F3E35]"
                    : "border-border bg-muted/40 text-foreground"
                }`}
              >
                לאחר אישור התור יישלח סיכום למייל שלכם ולקליניקה. הטיפול מיועד ללקוחות Movement/שיקומי.
              </div>

              {movementError && (
                <p className="text-center text-sm text-[#9B2C2C]">{movementError}</p>
              )}

              <button
                type="button"
                onClick={handleConfirmMovementBooking}
                disabled={isMovementConfirming}
                className={`flex w-full items-center justify-center gap-2.5 px-4 py-3.5 text-[15px] font-semibold transition-transform active:scale-[0.99] disabled:opacity-60 sm:gap-3 sm:px-6 sm:py-4 sm:text-base ${ctaClass}`}
                aria-label="אשר את התור"
              >
                {isMovementConfirming ? (
                  <Loader2 className="h-5 w-5 shrink-0 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-5 w-5 shrink-0" />
                )}
                <span className="leading-none">
                  {isMovementConfirming ? "מאשרים תור..." : "אשר את התור"}
                </span>
              </button>
            </div>
          ) : payboxStarted ? (
            <PayboxConfirmPanel
              amount={payboxDetails.amountDisplay}
              url={payboxDetails.url}
              paid={payboxPaid}
              onPaidChange={setPayboxPaid}
              onConfirm={handleConfirmPayboxBooking}
              onCancel={handleCancelPayboxPayment}
              confirming={isPayboxConfirming}
              error={payboxError}
              ctaClass={ctaClass}
              valueClass={valueClass}
              mutedClass={mutedClass}
            />
          ) : (
            <>
              <button
                type="button"
                onClick={handleStartCreditPayment}
                disabled={pelecardConfigured === null}
                className={`mb-2.5 flex w-full flex-col items-center justify-center gap-2 px-4 py-3.5 text-[15px] font-semibold transition-transform active:scale-[0.99] disabled:opacity-60 sm:gap-2.5 sm:px-6 sm:py-4 sm:text-base ${ctaClass}`}
                aria-label={`תשלום באשראי על סך ₪${totalPrice}`}
              >
                <span className="inline-flex items-center justify-center gap-2 leading-none">
                  <Lock className="h-4 w-4 shrink-0" />
                  <span>תשלום באשראי · ₪{totalPrice}</span>
                </span>
                <span className="inline-flex items-center justify-center gap-2 leading-none">
                  <img
                    src={VISA_LOGO}
                    alt="Visa"
                    className="h-5 w-auto rounded-[4px] bg-white shadow-sm sm:h-6"
                    width={42}
                    height={28}
                  />
                  <img
                    src={MASTERCARD_LOGO}
                    alt="Mastercard"
                    className="h-5 w-auto rounded-[4px] bg-white shadow-sm sm:h-6"
                    width={42}
                    height={28}
                  />
                </span>
              </button>
              {payboxDetails.isConfigured ? (
                // A real link, so phones hand it to the PayBox app and keep this page open.
                <a
                  href={payboxDetails.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={handleStartPayboxPayment}
                  className={`mb-2.5 flex w-full items-center justify-center gap-2.5 border px-4 py-3.5 text-[15px] font-semibold transition-transform active:scale-[0.99] disabled:opacity-60 sm:gap-3 sm:px-6 sm:py-4 sm:text-base ${
                  clinicSite
                    ? "rounded-2xl border-[#D5E0D8] bg-white/90 text-[#2F3E35] hover:bg-[var(--ofir-f7faf8,#F7FAF8)]"
                    : "rounded-xl border-border bg-background text-foreground"
                }`}
                  aria-label={`תשלום בפייבוקס על סך ${payboxDetails.amountDisplay}`}
                >
                  <Wallet className="h-5 w-5 shrink-0" />
                  <span className="leading-none">
                    תשלום בפייבוקס · {payboxDetails.amountDisplay}
                  </span>
                </a>
              ) : null}
              {payboxError && (
                <p className="mb-2 text-center text-sm text-[#9B2C2C]">{payboxError}</p>
              )}
              <button
                type="button"
                onClick={handleConfirmCashBooking}
                disabled={isCashConfirming}
                className={`mb-2.5 flex w-full items-center justify-center gap-2.5 border px-4 py-3.5 text-[15px] font-semibold transition-transform active:scale-[0.99] disabled:opacity-60 sm:gap-3 sm:px-6 sm:py-4 sm:text-base ${
                  clinicSite
                    ? "rounded-2xl border-[#D5E0D8] bg-white/90 text-[#2F3E35] hover:bg-[#F7FAF8]"
                    : "rounded-xl border-border bg-background text-foreground"
                }`}
                aria-label={`תשלום במזומן בהגעה על סך ₪${totalPrice}`}
              >
                {isCashConfirming ? (
                  <Loader2 className="h-5 w-5 shrink-0 animate-spin" />
                ) : (
                  <Banknote className="h-5 w-5 shrink-0" />
                )}
                <span className="leading-none">
                  {isCashConfirming
                    ? "מאשרים תור…"
                    : `תשלום במזומן בהגעה · ₪${totalPrice}`}
                </span>
              </button>
              {cashError && (
                <p className="mb-2 text-center text-sm text-[#9B2C2C]">{cashError}</p>
              )}
              <p className={`text-center text-xs sm:text-[13px] ${mutedClass}`}>
                תשלום מאובטח בדף סליקה · Visa ו־Mastercard
              </p>
              {payboxDetails.isConfigured && (
                <p className={`text-center text-xs sm:text-[13px] ${mutedClass}`}>
                  בפייבוקס: משלמים בקבוצה, חוזרים לאתר ומאשרים — ורק אז התור נקבע
                </p>
              )}
              <p className={`text-center text-xs sm:text-[13px] ${mutedClass}`}>
                או אישור תור ותשלום במזומן בהגעה לקליניקה
              </p>
              {pelecardConfigured === false && (
                <p className="mt-2 text-center text-sm text-[#9B2C2C]">
                  סליקת אשראי עדיין לא הוגדרה בשרת.
                </p>
              )}
              {!payboxDetails.isConfigured && (
                <p className="mt-2 text-center text-sm text-[#9B2C2C]">
                  קישור PayBox עדיין לא הוגדר לטיפול זה.
                </p>
              )}
              <div className="my-5 flex items-center gap-3"><div className="h-px flex-1 bg-[#D5E0D8]"/><span className={mutedClass}>או</span><div className="h-px flex-1 bg-[#D5E0D8]"/></div>
              <form onSubmit={handleRedeemVoucher} className="space-y-3">
                <label className="block text-right"><span className={`mb-2 block text-sm font-medium ${valueClass}`}>מספר שובר מתנה</span><input value={voucherCode} onChange={(event)=>{setVoucherCode(event.target.value.toUpperCase());setVoucherError("");}} placeholder="OFIR-XXXXXX" autoComplete="off" className="w-full rounded-2xl border border-[#D5E0D8] bg-white px-4 py-3 text-left font-mono uppercase tracking-wider outline-none focus:ring-2 focus:ring-[var(--ofir-5d7f6d,#5D7F6D)]/25" dir="ltr" /></label>
                {voucherError && <p className="text-center text-sm text-[#9B2C2C]">{voucherError}</p>}
                <button type="submit" disabled={voucherLoading || voucherCode.replace(/[\s-]/g, "").length < 10} className={`flex w-full items-center justify-center gap-2 px-4 py-3.5 font-semibold disabled:opacity-50 ${ctaClass}`}>{voucherLoading?<Loader2 className="h-5 w-5 animate-spin"/>:<Gift className="h-5 w-5"/>}מימוש שובר ואישור התור</button>
              </form>
            </>
          )}
        </div>
      ) : (
        <div className="mb-3 w-full max-w-full sm:mb-4">
          {isInitLoading || paymentDone ? (
            <div
              className={`flex min-h-[220px] flex-col items-center justify-center gap-3 rounded-2xl border p-6 text-center ${
                clinicSite
                  ? "border-[#D5E0D8] bg-gradient-to-b from-[#F3F7F4]/90 to-[#EAF1EC]/80"
                  : "border-border bg-muted/30"
              }`}
            >
              <Loader2
                className={`h-7 w-7 animate-spin ${
                  clinicSite ? clinicTextPrimary : "text-primary"
                }`}
              />
              <p className={`text-sm ${mutedClass}`}>
                {paymentDone ? "מעבירים לדף האישור…" : "טוענים את דף הסליקה המאובטח…"}
              </p>
            </div>
          ) : iframeUrl ? (
            <div
              className={`w-full max-w-full overflow-hidden rounded-xl border sm:rounded-2xl ${
                clinicSite
                  ? "border-[#D5E0D8] bg-white"
                  : "border-border bg-background"
              }`}
            >
              <iframe
                title="סליקת אשראי Pelecard"
                src={iframeUrl}
                scrolling="yes"
                className={`w-full max-w-full border-0 ${PELECARD_IFRAME_HEIGHT_CLASS} ${
                  clinicSite ? "bg-white" : "bg-background"
                }`}
                style={PELECARD_IFRAME_STYLE}
                allow="payment *"
              />
            </div>
          ) : (
            <p className={`text-center text-sm ${mutedClass}`}>
              {initError || "דף הסליקה לא זמין כרגע."}
            </p>
          )}
        </div>
      )}

      <button
        type="button"
        onClick={() => {
          if (showCheckout && !paymentDone) {
            setShowCheckout(false);
            setIframeUrl("");
            setInitError("");
            return;
          }
          clearPendingPaybox();
          onBack?.();
        }}
        disabled={isPayboxConfirming}
        className={`relative flex w-full items-center justify-center gap-1 py-2.5 text-sm transition-colors ${
          clinicSite
            ? `${clinicTextMuted} hover:text-[var(--ofir-5d7f6d,#5D7F6D)]`
            : "text-muted-foreground hover:text-foreground"
        }`}
      >
        <ArrowRight className="h-4 w-4" />
        {showCheckout && !paymentDone ? "חזרה לסיכום התשלום" : "חזרה לטופס"}
      </button>
    </motion.div>
  );
}
