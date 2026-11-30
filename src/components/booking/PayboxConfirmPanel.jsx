import React from "react";
import { CheckCircle2, Loader2 } from "lucide-react";

/** Shown after the PayBox link was opened. The appointment is booked from here. */
export default function PayboxConfirmPanel({
  amount,
  url,
  paid,
  onPaidChange,
  onConfirm,
  onCancel,
  confirming,
  error,
  ctaClass,
  valueClass,
  mutedClass,
}) {
  return (
    <div className="space-y-4">
      <div
        role="status"
        className="rounded-2xl border border-[#E5C98F] bg-[#FFF8EA] p-4 text-center text-sm leading-6 text-[#6B4E16]"
      >
        <p className="text-base font-bold">התור עדיין לא נקבע</p>
        <p>שלמו {amount} בקבוצת PayBox, חזרו לכאן ואשרו את התשלום.</p>
      </div>

      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className={`block text-center text-sm font-medium underline underline-offset-4 ${valueClass}`}
      >
        פתיחת PayBox שוב
      </a>

      <label className={`flex cursor-pointer items-center gap-3 rounded-2xl border border-[#D5E0D8] bg-white p-4 text-[15px] font-medium ${valueClass}`}>
        <input
          type="checkbox"
          checked={paid}
          disabled={confirming}
          onChange={(event) => onPaidChange(event.target.checked)}
          className="h-5 w-5 shrink-0 accent-[#5D7F6D]"
        />
        <span>אני מאשר/ת ששילמתי {amount} בפייבוקס</span>
      </label>

      {error ? (
        <div role="alert" className="space-y-1 text-center text-sm text-[#9B2C2C]">
          <p>{error}</p>
          <p>אם כבר שילמתם, אין צורך לשלם שוב — אם לא מצליחים לקבוע, צרו קשר עם הקליניקה.</p>
        </div>
      ) : null}

      <button
        type="button"
        onClick={onConfirm}
        disabled={!paid || confirming}
        className={`flex w-full items-center justify-center gap-2.5 px-4 py-3.5 text-[15px] font-semibold transition-transform active:scale-[0.99] disabled:opacity-50 sm:py-4 sm:text-base ${ctaClass}`}
      >
        {confirming ? (
          <Loader2 className="h-5 w-5 shrink-0 animate-spin" />
        ) : (
          <CheckCircle2 className="h-5 w-5 shrink-0" />
        )}
        <span className="leading-none">{confirming ? "קובעים את התור…" : "אישור התשלום וקביעת התור"}</span>
      </button>

      <button
        type="button"
        onClick={onCancel}
        disabled={confirming}
        className={`w-full py-1 text-sm underline underline-offset-4 disabled:opacity-50 ${mutedClass}`}
      >
        לא שילמתי — בחירת אמצעי תשלום אחר
      </button>
    </div>
  );
}
