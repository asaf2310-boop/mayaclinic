import {
  BLOCK_AFTER_MINUTES,
  getActiveAppointments,
  timeToMinutes,
} from "./bookingSlots.js";

export const RECOMMENDED_COUNT = 4;
const MIN_GAP_BETWEEN_PICKS = 30;

const toTime = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/**
 * Suggest start times that keep the day tight: right after an existing appointment
 * (once its treatment + buffer ends), right before the next one, or at the start of the day.
 * `slots` must already be filtered (blocked / past times removed).
 * Picks are at least 30 minutes apart so the options are really different.
 */
export function recommendSlots(slots, appointments = [], count = RECOMMENDED_COUNT) {
  const times = [...new Set((Array.isArray(slots) ? slots : []).map(timeToMinutes))]
    .filter((value) => value !== null)
    .sort((a, b) => a - b);
  if (times.length === 0) return [];

  const booked = getActiveAppointments(appointments)
    .map((appointment) => timeToMinutes(appointment.time))
    .filter((value) => value !== null);

  const dayStart = times[0];
  const waste = (minute) => {
    let best = minute - dayStart;
    for (const start of booked) {
      if (minute >= start + BLOCK_AFTER_MINUTES) best = Math.min(best, minute - (start + BLOCK_AFTER_MINUTES));
      if (minute <= start - BLOCK_AFTER_MINUTES) best = Math.min(best, start - BLOCK_AFTER_MINUTES - minute);
    }
    return best;
  };

  const ranked = times
    .map((minute) => ({ minute, waste: waste(minute) }))
    .sort((a, b) => a.waste - b.waste || a.minute - b.minute);

  const picked = [];
  for (const candidate of ranked) {
    if (picked.length >= count) break;
    if (picked.every((minute) => Math.abs(minute - candidate.minute) >= MIN_GAP_BETWEEN_PICKS)) {
      picked.push(candidate.minute);
    }
  }
  return picked.sort((a, b) => a - b).map(toTime);
}
