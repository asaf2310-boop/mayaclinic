import React, { useState } from "react";
import { groupSlotsByHour } from "@/lib/slotRanges";

/** Above this many start times, the customer picks an hour first. */
const FLAT_LIMIT = 12;

/**
 * Start-time buttons. Long lists are split into an hour row and the
 * times of the chosen hour, so 5-minute steps stay easy to scan.
 */
export default function HourGroupedSlots({
  slots = [],
  selectedSlot,
  onSelect,
  buttonClass,
  recommended = [],
}) {
  const [pickedHour, setPickedHour] = useState("");
  const [showAll, setShowAll] = useState(false);

  const renderSlot = (slot) => (
    <button
      key={slot}
      type="button"
      onClick={() => onSelect(slot)}
      aria-pressed={selectedSlot === slot}
      className={buttonClass(selectedSlot === slot)}
    >
      {slot}
    </button>
  );

  const hasRecommended = recommended.length > 0 && slots.length > recommended.length;
  // A time chosen outside the suggestions keeps the full list open.
  const allOpen = showAll || (selectedSlot && !recommended.includes(selectedSlot));

  if (hasRecommended && !allOpen) {
    return (
      <div className="space-y-3">
        <p className="text-sm font-medium text-[var(--ofir-2f3b34,#2F3B34)]/70">שעות מומלצות</p>
        <div className="grid grid-cols-2 gap-3">{recommended.map(renderSlot)}</div>
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="w-full rounded-full border border-[var(--ofir-5d7f6d,#5D7F6D)] bg-white py-2.5 text-sm font-semibold text-[var(--ofir-5d7f6d,#5D7F6D)]"
        >
          כל השעות הפנויות
        </button>
      </div>
    );
  }

  if (slots.length <= FLAT_LIMIT) {
    return <div className="grid grid-cols-3 gap-3">{slots.map(renderSlot)}</div>;
  }

  const groups = groupSlotsByHour(slots);
  const selectedHour = String(selectedSlot || "").slice(0, 2);
  const activeGroup =
    groups.find((group) => group.hour === pickedHour) ||
    groups.find((group) => group.hour === selectedHour) ||
    groups[0];

  return (
    <div className="space-y-4">
      <div role="group" aria-label="בחירת שעה" className="grid grid-cols-4 gap-2">
        {groups.map((group) => {
          const active = group.hour === activeGroup.hour;
          return (
            <button
              key={group.hour}
              type="button"
              onClick={() => setPickedHour(group.hour)}
              aria-expanded={active}
              className={`rounded-full border py-2 text-sm font-semibold transition-colors ${
                active
                  ? "border-[var(--ofir-5d7f6d,#5D7F6D)] bg-[#E4EDE7] text-[var(--ofir-2f3b34,#2F3B34)] ring-1 ring-[var(--ofir-5d7f6d,#5D7F6D)]"
                  : "border-[var(--ofir-e8ece8,#E8ECE8)] bg-white text-[var(--ofir-2f3b34,#2F3B34)]/70"
              }`}
            >
              <span dir="ltr">{group.hour}:__</span>
            </button>
          );
        })}
      </div>
      <div className="grid grid-cols-3 gap-3">{activeGroup.slots.map(renderSlot)}</div>
    </div>
  );
}
