/**
 * Conversion between UTC instants and the wall clock of a named time zone.
 *
 * A "wall" value is what a clock in that zone shows, encoded as if it were
 * UTC. Date arithmetic on it (add a day, repeat weekly) then ignores clock
 * changes, and `wallToUtc` turns the result back into a real instant.
 *
 * Uses only `Intl`, so there is no time zone data to ship.
 */

const DAY = 86_400_000;

// Building a formatter is slow compared to using one, so keep one per zone.
const formatters = new Map<string, Intl.DateTimeFormat>();

/** Throws a RangeError for a zone the runtime doesn't know. */
function formatterFor(tz: string): Intl.DateTimeFormat {
  let formatter = formatters.get(tz);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(tz, formatter);
  }
  return formatter;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    formatterFor(tz);
    return true;
  } catch {
    return false;
  }
}

/** UTC instant -> the zone's wall clock, encoded as if it were UTC. */
export function utcToWall(utcMs: number, tz: string): number {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  for (const { type, value } of formatterFor(tz).formatToParts(utcMs)) {
    parts[type] = Number(value);
  }
  // The formatter stops at seconds. Zone offsets are whole seconds, so the
  // milliseconds carry over unchanged (the double % covers pre-1970 values).
  const ms = ((utcMs % 1000) + 1000) % 1000;
  return Date.UTC(
    parts.year!,
    parts.month! - 1,
    parts.day!,
    parts.hour!,
    parts.minute!,
    parts.second!,
    ms,
  );
}

/** Inverse. Skipped times move forward; repeated times use the first. */
export function wallToUtc(wallMs: number, tz: string): number {
  // Try the offsets in force a day either side, which brackets a clock change.
  const offset = (utc: number) => utcToWall(utc, tz) - utc;
  const before = wallMs - offset(wallMs - DAY);
  const after = wallMs - offset(wallMs + DAY);
  if (utcToWall(before, tz) === wallMs) return before;
  if (utcToWall(after, tz) === wallMs) return after;
  return before; // skipped time
}
