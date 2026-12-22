/**
 * Recurring event expansion.
 *
 * Given a parent event and a date range, returns virtual instances within
 * that range, including ones already in progress when it starts. For
 * non-recurring events, returns the parent iff it falls in range. Virtual
 * instances reuse the parent _id so all routing/details point back to the
 * same event row — Plan 7 ships single-series edit only; per-instance
 * overrides are a Plan 10 polish task.
 *
 * Rules repeat on the wall clock of the event's own time zone, so "the 1st
 * at 7pm" stays the 1st at 7pm there, whatever UTC says and across clock
 * changes. UNTIL is read as wall-clock time too: the client writes it from
 * a local date.
 *
 * The `rrule` package is pure JS, runs fine in Convex's V8 isolate.
 */
import { RRule } from "rrule";
import type { Doc } from "../_generated/dataModel";
import { isValidTimeZone, utcToWall, wallToUtc } from "./timezone";

const DAY = 86_400_000;

// End of the search for "any occurrence from now on". `rrule` itself stops
// at the year 9999.
const FAR_FUTURE = Date.UTC(9999, 0, 1);

// Earliest series start that is expanded. `rrule` walks every repeat from the
// start, so a very old one is slow.
const MIN_SERIES_START = Date.UTC(1970, 0, 1);

// A long event that repeats is in progress many times over, and every one of
// those instances would be returned.
export const MAX_REPEATING_DAYS = 31;
export const MAX_REPEATING_DURATION = MAX_REPEATING_DAYS * DAY;

const ALLOWED_RULE =
  /^(?:RRULE:)?FREQ=(?:DAILY|WEEKLY|MONTHLY|YEARLY)(?:;UNTIL=(\d{4})(\d{2})(\d{2})T235959Z)?$/;

/**
 * Whether a rule is one the app's repeat picker can produce. Other valid
 * RRULEs can take `rrule` seconds or longer to expand, which would break
 * every query that reads the event.
 */
export function isAllowedRecurrenceRule(rule: string): boolean {
  const match = ALLOWED_RULE.exec(rule);
  if (!match) return false;
  const [, year, month, day] = match;
  if (year === undefined) return true;
  // An impossible date either fails to parse or rolls over to another day.
  const iso = `${year}-${month}-${day}`;
  const until = new Date(`${iso}T00:00:00Z`);
  return !isNaN(until.getTime()) && until.toISOString().startsWith(iso);
}

/** Instances in range, sorted by start; at most the first `maxOccurrences`. */
export function expandOccurrences(
  event: Doc<"events">,
  rangeStart: number,
  rangeEnd: number,
  maxOccurrences = Infinity,
): Doc<"events">[] {
  if (maxOccurrences <= 0) return [];

  const duration = event.endUtc - event.startUtc;
  // Starts within the range, or began earlier and is still going.
  const inRange = (start: number) =>
    start <= rangeEnd && (start >= rangeStart || start + duration > rangeStart);
  const oneOff = () => (inRange(event.startUtc) ? [event] : []);

  // Rows stored before createEvent checked these may hold anything.
  if (
    event.recurrenceRule === undefined ||
    !isAllowedRecurrenceRule(event.recurrenceRule) ||
    event.startUtc < MIN_SERIES_START ||
    duration > MAX_REPEATING_DURATION
  ) {
    return oneOff();
  }

  // Older rows were only checked against a regex, so the zone may not exist.
  const tz = isValidTimeZone(event.eventTimezone) ? event.eventTimezone : "UTC";

  try {
    const ruleStr = event.recurrenceRule.startsWith("RRULE:")
      ? event.recurrenceRule
      : `RRULE:${event.recurrenceRule}`;
    const parsed = RRule.fromString(ruleStr);
    const wallStart = utcToWall(event.startUtc, tz);
    // A day of slack either side covers any clock change; inRange decides.
    const searchStart = utcToWall(rangeStart - duration, tz) - DAY;
    const searchEnd = utcToWall(rangeEnd, tz) + DAY;

    // `rrule` walks every repeat from dtstart, so begin just before the
    // search. Whole days or weeks on the wall clock keep the time of day and
    // the weekday. Monthly and yearly rules have few repeats, and which months
    // have one can depend on the real start (the 31st, Feb 29).
    const { freq } = parsed.origOptions;
    const step =
      freq === RRule.DAILY ? DAY : freq === RRule.WEEKLY ? 7 * DAY : undefined;
    const skipped =
      step === undefined
        ? 0
        : Math.max(0, Math.floor((searchStart - wallStart) / step)) * step;

    // Re-construct with dtstart attached. Any zone in the rule is dropped,
    // since the dates here are already wall-clock time.
    const rule = new RRule({
      ...parsed.origOptions,
      dtstart: new Date(wallStart + skipped),
      tzid: undefined,
    });

    const starts: number[] = [];
    rule.between(
      new Date(searchStart),
      new Date(searchEnd),
      true, // inclusive
      (wall) => {
        // The first occurrence keeps its stored start, which may be the
        // second of two repeated times.
        const start =
          wall.getTime() === wallStart
            ? event.startUtc
            : wallToUtc(wall.getTime(), tz);
        // A skipped time moves forward, so where a zone skipped a whole day
        // it lands on the next one. Keep starts strictly increasing.
        if (start > (starts.at(-1) ?? -Infinity) && inRange(start)) {
          starts.push(start);
        }
        return starts.length < maxOccurrences; // false stops the search
      },
    );

    return starts.map((start) => ({
      ...event,
      startUtc: start,
      endUtc: start + duration,
    }));
  } catch {
    // Malformed date — silently treat as one-off so the calendar
    // doesn't crash.
    return oneOff();
  }
}

/** Whether the event, or any repeat of it, is in progress or still to come. */
export function hasUpcomingOccurrence(
  event: Doc<"events">,
  now: number,
): boolean {
  return expandOccurrences(event, now, FAR_FUTURE, 1).length > 0;
}
