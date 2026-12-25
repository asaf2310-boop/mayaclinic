import { bookingBasePath } from "@/lib/bookingMount";
import {
  createFreshBookingSessionState,
  extractReusableBookingContact,
  readBookAgainContactFromLocationState,
} from "@/lib/bookAgain";
import { emitBookingFunnelEvent } from "@/lib/ofirbabyAnalytics";
import { readPendingPaybox } from "@/lib/payboxPending";
import { Button } from "@/components/ui/button";
import React, { useState, useEffect, useLayoutEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { CalendarClock } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { scrollPageToTop } from "@/components/ScrollToTop";
import AllInCenterAttribution from "@/components/AllInCenterAttribution";
import Navbar from "../components/layout/Navbar";
import TreatmentSelector from "../components/booking/TreatmentSelector";
import BookingForm from "../components/booking/BookingForm";
import BookingErrorBoundary from "../components/booking/BookingErrorBoundary";
import BookingContact from "../components/booking/BookingContact";
import PaymentStep from "../components/booking/PaymentStep";
import MeridianVerifyStep from "../components/booking/MeridianVerifyStep";
import { Skeleton } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";
import {
  filterTreatmentsForClinic,
  getClinicSite,
  getTreatmentsForBookingChannel,
  isBookableTreatment,
  isMomentBookingChannel,
  pickPublicBookingTreatment,
  sortTreatmentsForPublicBooking,
} from "@/lib/clinicSite";
import {
  clinicBookPageSubtitle,
  clinicBookPageTitle,
  clinicFadeIn,
  clinicGlassCard,
  clinicGlassPanel,
  clinicPageGradient,
  clinicTextHeading,
  clinicTextMuted,
} from "@/lib/clinicUi";

function resolvePaymentMethod(searchParams) {
  const channel = String(searchParams.get("channel") || "").trim();
  const payment = String(searchParams.get("payment") || "").trim().toLowerCase();

  if (isMomentBookingChannel(channel) || payment === "movement" || payment === "moment") {
    return "movement";
  }
  if (payment === "meridian") return "meridian";
  return "credit";
}

export default function Book() {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const paymentMethod = resolvePaymentMethod(searchParams);
  const isMoment = paymentMethod === "movement";
  const isMeridian = paymentMethod === "meridian";
  const bookingChannel = isMoment
    ? getClinicSite()?.momentBooking?.channel || "movement"
    : "";

  const requestedTreatmentId = String(searchParams.get("treatment") || "").trim();
  const [selectedTreatment, setSelectedTreatment] = useState(null);
  const [pendingFormData, setPendingFormData] = useState(null);
  const [meridianVerified, setMeridianVerified] = useState(null);
  const [savedFormData, setSavedFormData] = useState(() =>
    readBookAgainContactFromLocationState(location.state)
  );
  const [stage, setStage] = useState("treatment");
  const [bookingEpoch, setBookingEpoch] = useState(0);
  const clinicSite = getClinicSite();
  const isPaymentStep = Boolean(pendingFormData);

  // Steps swap inside the same route, so the router's scroll reset never runs.
  useLayoutEffect(() => {
    scrollPageToTop();
  }, [stage, isPaymentStep]);

  useEffect(() => {
    emitBookingFunnelEvent("booking_started");
  }, []);

  useEffect(() => {
    if (!selectedTreatment?.id) return;
    emitBookingFunnelEvent("treatment_selected", { contentKey: `/booking/book` });
  }, [selectedTreatment?.id]);

  // Consume one-shot contact reuse from /payment/success → /book navigation.
  useEffect(() => {
    const contact = readBookAgainContactFromLocationState(location.state);
    if (!contact) return;
    setSavedFormData(contact);
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [location.pathname, location.search, location.state, navigate]);

  const { data: treatments = [], isLoading } = useQuery({
    queryKey: ["treatments"],
    queryFn: () => base44.entities.Treatment.list(),
  });

  const visibleTreatments = useMemo(() => {
    const catalog = isMoment
      ? getTreatmentsForBookingChannel(treatments, bookingChannel, clinicSite)
      : filterTreatmentsForClinic(treatments, clinicSite);
    return sortTreatmentsForPublicBooking(catalog, clinicSite);
  }, [treatments, clinicSite, isMoment, bookingChannel]);

  useEffect(() => {
    setSelectedTreatment(null);
    setPendingFormData(null);
    setMeridianVerified(null);
    setSavedFormData((prev) => extractReusableBookingContact(prev));
    setStage("treatment");
  }, [paymentMethod]);

  useEffect(() => {
    if (!visibleTreatments.length || selectedTreatment) return;
    if (isMeridian && !meridianVerified) return;
    if (isMoment && visibleTreatments.length !== 1) return;

    const nextTreatment = pickPublicBookingTreatment(
      visibleTreatments,
      clinicSite,
      requestedTreatmentId,
    );
    if (nextTreatment) setSelectedTreatment(nextTreatment);
  }, [
    clinicSite,
    isMoment,
    isMeridian,
    meridianVerified,
    requestedTreatmentId,
    selectedTreatment,
    visibleTreatments,
  ]);

  // Back from PayBox after a page reload: return to the confirmation step.
  // Keep this after the effects above, which reset or preselect booking state.
  useEffect(() => {
    if (paymentMethod !== "credit") return;
    const pending = readPendingPaybox();
    if (!pending) return;
    setSelectedTreatment(pending.treatment);
    setSavedFormData(pending.formData);
    setPendingFormData(pending.formData);
  }, [paymentMethod]);

  const handleFormSubmit = (formData) => {
    setSavedFormData(formData);
    setPendingFormData({
      ...formData,
      hide_price: isMoment || isMeridian,
      booking_channel: isMoment ? bookingChannel : isMeridian ? "meridian" : "standard",
      treatment_price: isMoment ? null : formData.treatment_price,
      meridianTreatmentId: meridianVerified?.treatmentId || "",
      meridianVerificationToken: meridianVerified?.verificationToken || "",
    });
  };

  /** Leave success UI and start a new booking at treatment selection. */
  const handleBookAgain = () => {
    const previous = pendingFormData || savedFormData;
    const next = createFreshBookingSessionState(previous);
    setSelectedTreatment(next.selectedTreatment);
    setPendingFormData(next.pendingFormData);
    setMeridianVerified(next.meridianVerified);
    setSavedFormData(next.savedFormData);
    setStage(next.stage);
    setBookingEpoch((value) => value + 1);

    // Confirmed appointment stays in DB; refresh slot caches for the new flow.
    void queryClient.invalidateQueries({ queryKey: ["appointments-for-booking"] });
    void queryClient.invalidateQueries({ queryKey: ["appointments-for-date"] });
    void queryClient.invalidateQueries({ queryKey: ["availability"] });

    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const pageTitle = isMoment
    ? clinicSite?.momentBooking?.pageTitle || "קביעת תור — Movement/שיקומי"
    : isMeridian
      ? "קביעת תור — מרידיאן"
      : "קביעת תור";
  const pageSubtitle = isMoment
    ? clinicSite?.momentBooking?.pageSubtitle || ""
    : isMeridian
      ? meridianVerified
        ? "בחרו תאריך ושעה · מזהה מרידיאן אומת"
        : "תחילה אמתו את מזהה הטיפול ממרידיאן, ואז בחרו מועד"
      : clinicSite
        ? "בחרו תאריך ושעה נוחים לטיפול"
        : "בחרו טיפול, תאריך ושעה נוחים";

  const hidePrices = isMoment || isMeridian;
  const showMeridianGate = isMeridian && !meridianVerified;
  const showBookingForm = !pendingFormData && !showMeridianGate;
  const currentStep = pendingFormData
    ? 3
    : stage === "treatment"
      ? 0
      : stage === "date"
        ? 1
        : 2;

  return (
    <div
      className={`min-h-screen ${pendingFormData ? "overflow-visible" : "overflow-x-hidden"} ${clinicSite ? `page-background ${clinicPageGradient} clinic-page-enter font-sans` : "bg-background"}`}
    >
      <Navbar />
      <main className="relative px-4 pb-12 pt-20 sm:px-6 sm:pb-16 sm:pt-24" dir="rtl">
        <div className={`relative mx-auto w-full max-w-2xl ${pendingFormData ? "overflow-visible" : "overflow-x-hidden"} ${clinicSite ? clinicFadeIn : ""}`}>
          {bookingBasePath ? (
            <ol className="ofir-booking-steps" aria-label="שלבי קביעת טיפול">
              {["טיפול", "תאריך ושעה", "פרטים", "אישור"].map((label, index) => (
                <li key={label} aria-current={index === currentStep ? "step" : undefined}>
                  {index + 1}. {label}
                </li>
              ))}
            </ol>
          ) : null}
          {pendingFormData ? (
            <PaymentStep
              key={`payment-${bookingEpoch}`}
              formData={pendingFormData}
              treatment={selectedTreatment}
              paymentMethod={paymentMethod}
              onBack={() => setPendingFormData(null)}
              onBookAgain={handleBookAgain}
            />
          ) : (
            <>
              <div className="mb-10 text-center">
                <h1 className={clinicSite ? clinicBookPageTitle : "mb-3 text-3xl font-bold tracking-tight text-foreground md:text-4xl"}>
                  {pageTitle}
                </h1>
                {pageSubtitle ? (
                  <p className={clinicSite ? clinicBookPageSubtitle : "text-lg text-muted-foreground"}>
                    {pageSubtitle}
                  </p>
                ) : null}
                <div className="mt-4">
                  <Button asChild variant="outline" className="gap-2 rounded-xl">
                    <Link to="/manage">
                      <CalendarClock className="h-4 w-4" />
                      עדכון או ביטול תור
                    </Link>
                  </Button>
                </div>
              </div>

              {showMeridianGate ? (
                <MeridianVerifyStep onVerified={setMeridianVerified} />
              ) : null}

              {showBookingForm ? (
                <div className={`space-y-8 ${clinicSite ? clinicGlassPanel : ""}`}>
                  {isMeridian && meridianVerified ? (
                    <div
                      className={`rounded-2xl border px-4 py-3 text-center text-sm ${
                        clinicSite
                          ? "border-[#D5E0D8] bg-[#F7FAF8]/90 text-[#2F3E35]"
                          : "border-border bg-muted/40 text-foreground"
                      }`}
                    >
                      מזהה מרידיאן אומת · ניתן לבחור מועד
                    </div>
                  ) : null}

                  {isLoading ? (
                    <div className="space-y-3">
                      {[1, 2, 3].map((i) => (
                        <Skeleton key={i} className="h-20 rounded-2xl" />
                      ))}
                    </div>
                  ) : visibleTreatments.length === 0 ? (
                    <div className={`py-12 text-center ${clinicSite ? clinicTextMuted : "text-muted-foreground"}`}>
                      אין טיפולים זמינים כרגע
                    </div>
                  ) : (
                    <>
                      <div hidden={Boolean(bookingBasePath && stage !== "treatment")}>
                        {clinicSite?.therapistName ? (
                          <p className={`mb-4 text-sm font-medium ${clinicTextHeading}`}>
                            המטפלת: {clinicSite.therapistName}
                          </p>
                        ) : null}
                        {visibleTreatments.length === 1 ? (
                          <Card className={`p-5 ${clinicSite ? clinicGlassCard : ""}`}>
                            <p className={`text-sm ${clinicTextMuted}`}>הטיפול שלך</p>
                            <p className={`mt-1 text-xl font-bold ${clinicTextHeading}`}>{visibleTreatments[0].name}</p>
                            <p className={`mt-2 text-sm ${clinicTextMuted}`}>
                              {hidePrices
                                ? `${visibleTreatments[0].duration_minutes} דקות`
                                : `${visibleTreatments[0].duration_minutes} דקות · ₪${visibleTreatments[0].price}`}
                            </p>
                            {visibleTreatments[0].description ? (
                              <p className={`mt-3 text-sm leading-relaxed ${clinicTextMuted}`}>
                                {visibleTreatments[0].description}
                              </p>
                            ) : null}
                          </Card>
                        ) : (
                          <TreatmentSelector
                            treatments={visibleTreatments}
                            selectedId={selectedTreatment?.id}
                            onSelect={setSelectedTreatment}
                            hidePrices={hidePrices}
                          />
                        )}
                        {bookingBasePath ? (
                          <Button
                            className="ofir-next mt-6 w-full bg-[var(--ofir-5d7f6d)] text-white"
                            disabled={!isBookableTreatment(selectedTreatment)}
                            onClick={() => setStage("date")}
                          >
                            המשך לבחירת מועד
                          </Button>
                        ) : null}
                      </div>

                      {(!bookingBasePath || stage !== "treatment") && isBookableTreatment(selectedTreatment) ? (
                      <div>
                        <div className={`h-px ${clinicSite ? "bg-[#E8ECE8]" : "bg-border"}`} />

                        <BookingErrorBoundary
                          key={`${bookingEpoch}-${selectedTreatment.id}`}
                          onReset={() => {
                            setPendingFormData(null);
                            setStage("treatment");
                          }}
                        >
                          <BookingForm
                            key={`form-${bookingEpoch}-${selectedTreatment.id}`}
                            step={bookingBasePath ? stage : "all"}
                            onStepChange={setStage}
                            initialData={savedFormData}
                            selectedTreatment={selectedTreatment}
                            onSubmit={handleFormSubmit}
                            isSubmitting={false}
                            requireEmail
                          />
                        </BookingErrorBoundary>
                      </div>
                      ) : null}
                    </>
                  )}

                  {!isLoading && <BookingContact />}
                </div>
              ) : null}
            </>
          )}
        </div>
      </main>
      {/* Standalone clinic Book; /booking mount uses OfirBookingShell footer */}
      {clinicSite && !bookingBasePath ? (
        <footer className="overflow-x-hidden px-4 pb-8 pt-2 sm:pb-10" dir="rtl">
          <AllInCenterAttribution />
        </footer>
      ) : null}
    </div>
  );
}
