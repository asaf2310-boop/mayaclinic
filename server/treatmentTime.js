// "Has this appointment started?" in Asia/Jerusalem. appointments.time is free text,
// so anything that is not a plain wall-clock time is rejected.

const TIME_ZONE = "Asia/Jerusalem";
const HOUR_MS = 60 * 60 * 1000;

const wallClockFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** Jerusalem wall clock at `instantMs`, expressed as if it were UTC. */
function wallClockAsUtc(instantMs) {
  const parts = Object.fromEntries(
    wallClockFormat.formatToParts(new Date(instantMs)).map((part) => [part.type, part.value])
  );
  return Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );
}

/** "9:00" / "09:00" / "09:00:00" -> "09:00". Anything else -> null. */
export function parseAppointmentTime(value) {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?$/.exec(
    String(value ?? "").trim()
  );
  return match ? `${match[1].padStart(2, "0")}:${match[2]}` : null;
}

function parseDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? "").trim());
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return { year, month, day };
}

/**
 * Instant (epoch ms) at which a Jerusalem wall-clock appointment starts, or null
 * when the date/time cannot be parsed.
 * - Autumn (the hour repeats): the later occurrence, so nothing is accepted early.
 * - Spring (the hour does not exist): read with the pre-transition offset, which
 *   lands one hour later on the wall clock, after the gap.
 */
export function appointmentStartInstant(date, time) {
  const day = parseDate(date);
  const clock = parseAppointmentTime(time);
  if (!day || !clock) return null;
  const [hour, minute] = clock.split(":").map(Number);
  const wall = Date.UTC(day.year, day.month - 1, day.day, hour, minute);

  const offsets = [wall - 24 * HOUR_MS, wall + 24 * HOUR_MS].map(
    (probe) => wallClockAsUtc(probe) - probe
  );
  const matches = offsets
    .map((offset) => wall - offset)
    .filter((instant) => wallClockAsUtc(instant) === wall);

  return matches.length ? Math.max(...matches) : wall - Math.min(...offsets);
}

export function hasAppointmentStarted(date, time, nowMs = Date.now()) {
  const start = appointmentStartInstant(date, time);
  return start !== null && start <= nowMs;
}
