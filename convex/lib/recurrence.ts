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

  if (event.recurrenceRule === undefined) return oneOff();

  // Older rows were only checked against a regex, so the zone may not exist.
  const tz = isValidTimeZone(event.eventTimezone) ? event.eventTimezone : "UTC";

  try {
    const ruleStr = event.recurrenceRule.startsWith("RRULE:")
      ? event.recurrenceRule
      : `RRULE:${event.recurrenceRule}`;
    const parsed = RRule.fromString(ruleStr);
    const wallStart = utcToWall(event.startUtc, tz);
    // Re-construct with dtstart attached. Any zone in the rule is dropped,
    // since the dates here are already wall-clock time.
    const rule = new RRule({
      ...parsed.origOptions,
      dtstart: new Date(wallStart),
      tzid: undefined,
    });

    const starts: number[] = [];
    rule.between(
      // A day of slack either side covers any clock change; inRange decides.
      new Date(utcToWall(rangeStart - duration, tz) - DAY),
      new Date(utcToWall(rangeEnd, tz) + DAY),
      true, // inclusive
      (wall) => {
        // The first occurrence keeps its stored start, which may be the
        // second of two repeated times.
        const start =
          wall.getTime() === wallStart
            ? event.startUtc
            : wallToUtc(wall.getTime(), tz);
        // A skipped time moves forward, so in an hourly rule it can land on
        // or after the next one. Keep starts strictly increasing.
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
    // Malformed RRULE or date — silently treat as one-off so the calendar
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
