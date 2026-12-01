/**
 * Availability is stored as a flat list of start times ("HH:MM").
 * The admin edits it as ranges: first start time → last start time, every SLOT_STEP_MINUTES.
 */
export const SLOT_STEP_MINUTES = 5;

const FIRST_PICKER_HOUR = 6;
const LAST_PICKER_HOUR = 23;

const pad = (value) => String(value).padStart(2, "0");

const toMinutes = (time) => {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(time || ""));
  if (!match) return null;
  const total = Number(match[1]) * 60 + Number(match[2]);
  return Number(match[2]) < 60 && total < 24 * 60 ? total : null;
};

const fromMinutes = (total) => `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;

const sortUnique = (slots) =>
  [...new Set((slots || []).map(toMinutes).filter((value) => value !== null))]
    .sort((a, b) => a - b)
    .map(fromMinutes);

/** Every start time from `from` to `to`, both included. */
export function expandRange(from, to) {
  const start = toMinutes(from);
  const end = toMinutes(to);
  if (start === null || end === null || end < start) return [];
  const slots = [];
  for (let minute = start; minute <= end; minute += SLOT_STEP_MINUTES) {
    slots.push(fromMinutes(minute));
  }
  return slots;
}

export const rangesToSlots = (ranges) =>
  sortUnique((ranges || []).flatMap((range) => expandRange(range.from, range.to)));

/**
 * Group consecutive start times. Times that are not SLOT_STEP_MINUTES apart
 * (e.g. older half-hour schedules) stay as single times: { from, to: from }.
 */
export function slotsToRanges(slots) {
  const ranges = [];
  for (const slot of sortUnique(slots)) {
    const last = ranges[ranges.length - 1];
    if (last && toMinutes(slot) - toMinutes(last.to) === SLOT_STEP_MINUTES) {
      last.to = slot;
    } else {
      ranges.push({ from: slot, to: slot });
    }
  }
  return ranges;
}

/** "09:00–13:00, 16:00". Each range is isolated so it reads left-to-right in Hebrew text. */
export const formatSlotRanges = (slots) =>
  slotsToRanges(slots)
    .map(({ from, to }) => (from === to ? from : `\u2066${from}–${to}\u2069`))
    .join(", ");

/** Options for the hour / minute pickers, always including the current value. */
export function hourOptions(current) {
  const hours = [];
  for (let hour = FIRST_PICKER_HOUR; hour <= LAST_PICKER_HOUR; hour += 1) hours.push(pad(hour));
  const selected = String(current || "").slice(0, 2);
  return selected && !hours.includes(selected) ? [...hours, selected].sort() : hours;
}

export function minuteOptions(current) {
  const minutes = [];
  for (let minute = 0; minute < 60; minute += SLOT_STEP_MINUTES) minutes.push(pad(minute));
  const selected = String(current || "").slice(3, 5);
  return selected && !minutes.includes(selected) ? [...minutes, selected].sort() : minutes;
}

/** [{ hour: "09", slots: ["09:00", ...] }] in time order. */
export function groupSlotsByHour(slots) {
  const groups = [];
  for (const slot of sortUnique(slots)) {
    const hour = slot.slice(0, 2);
    const last = groups[groups.length - 1];
    if (last?.hour === hour) last.slots.push(slot);
    else groups.push({ hour, slots: [slot] });
  }
  return groups;
}
