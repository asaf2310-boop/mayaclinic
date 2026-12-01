import React from "react";
import { Loader2 } from "lucide-react";
import { Label } from "@/components/ui/label";
import HourGroupedSlots from "@/components/booking/HourGroupedSlots";
import { recommendSlots } from "@/lib/recommendedSlots";
import {
  clinicTextHeading,
  clinicTextMuted,
  clinicTimeSlotBtn,
  clinicTimeSlotBtnSelected,
} from "@/lib/clinicUi";

export default function TimeSlotSelector({
  slots = [],
  selectedSlot,
  onSelect,
  isLoading = false,
  appointments = [],
}) {
  const slotList = Array.isArray(slots) ? slots : [];
  const recommended = React.useMemo(
    () => recommendSlots(slotList, appointments),
    [slotList, appointments]
  );

  return (
    <div className="space-y-3">
      <Label className={`text-base font-bold ${clinicTextHeading}`}>בחרו שעה *</Label>

      {isLoading ? (
        <div className={`flex items-center gap-2 text-sm ${clinicTextMuted}`}>
          <Loader2 className="h-4 w-4 animate-spin" />
          בודק שעות זמינות...
        </div>
      ) : slotList.length > 0 ? (
        <HourGroupedSlots
          slots={slotList}
          selectedSlot={selectedSlot}
          onSelect={onSelect}
          recommended={recommended}
          buttonClass={(selected) => (selected ? clinicTimeSlotBtnSelected : clinicTimeSlotBtn)}
        />
      ) : (
        <p className="text-sm text-[#B85C5C]">אין שעות פנויות בתאריך זה, בחרו תאריך אחר.</p>
      )}
    </div>
  );
}
