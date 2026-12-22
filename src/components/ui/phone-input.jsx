import React, { useState } from "react";
import { Input } from "@/components/ui/input";
import { phoneErrorMessage, validateIsraeliPhone } from "@/lib/phoneValidation";

/**
 * Israeli phone field with its own inline error.
 * Extra digits / illegal characters show at once; "too short" waits for blur or
 * `showError` (failed submit) so it does not flash while the user is typing.
 */
export function PhoneInput({
  id,
  value,
  onChange,
  showError = false,
  mobileOnly = false,
  as: Component = Input,
  ...props
}) {
  const [touched, setTouched] = useState(false);
  const { error } = validateIsraeliPhone(value, { mobileOnly });
  const immediate = error === "phone_too_long" || error === "phone_invalid_chars";
  const hasValue = Boolean(String(value ?? "").trim());
  const visible = Boolean(error) && (showError || immediate || (touched && hasValue));
  const errorId = `${id}-error`;

  return (
    <>
      <Component
        id={id}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        dir="ltr"
        placeholder="0501234567"
        {...props}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={() => setTouched(true)}
        aria-invalid={visible}
        aria-describedby={visible ? errorId : undefined}
      />
      {visible ? (
        <p id={errorId} dir="rtl" className="mt-1 text-sm text-destructive" role="alert">
          {phoneErrorMessage(error)}
        </p>
      ) : null}
    </>
  );
}
