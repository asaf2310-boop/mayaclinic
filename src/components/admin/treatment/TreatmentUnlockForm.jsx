import React, { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { unlockTreatment } from "@/lib/treatmentApi";
import { clinicFormInput, clinicFormLabel, clinicPrimaryBtn } from "@/lib/clinicUi";

/** The dedicated treatment password, asked on top of the normal admin login. */
export default function TreatmentUnlockForm({ onUnlocked }) {
  const [password, setPassword] = useState("");
  const mutation = useMutation({
    mutationFn: unlockTreatment,
    onSuccess: () => {
      setPassword("");
      onUnlocked();
    },
  });

  return (
    <form
      className="mt-3 max-w-sm space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (password && !mutation.isPending) mutation.mutate(password);
      }}
    >
      <label htmlFor="treatment-password" className={clinicFormLabel}>
        סיסמת תיעוד טיפולים
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id="treatment-password"
          type="password"
          dir="ltr"
          autoComplete="off"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          className={`min-w-0 flex-1 ${clinicFormInput}`}
        />
        <Button type="submit" disabled={!password || mutation.isPending} className={clinicPrimaryBtn}>
          {mutation.isPending ? <Loader2 className="ms-2 h-4 w-4 animate-spin" /> : null}
          פתיחה
        </Button>
      </div>
      {mutation.error ? (
        <p role="alert" className="text-sm text-red-700">
          {mutation.error.message}
        </p>
      ) : null}
    </form>
  );
}
