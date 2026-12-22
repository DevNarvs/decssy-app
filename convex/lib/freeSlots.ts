/**
 * Candidate slots for Find Free Day.
 *
 * Days and time-of-day windows are read on the searcher's own clock, so
 * "evening" means 5pm to 10pm where they are, whatever UTC says and across
 * clock changes.
 */
import { utcToWall, wallToUtc } from "./timezone";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const SLOT_GRANULARITY = 30 * MINUTE;

export type TimeOfDay = "morning" | "afternoon" | "evening";

// Hours of the day, in chronological order.
const WINDOWS: Array<{ name: TimeOfDay; start: number; end: number }> = [
  { name: "morning", start: 8, end: 12 },
  { name: "afternoon", start: 12, end: 17 },
  { name: "evening", start: 17, end: 22 },
];

/**
 * Slots starting within the range, sorted by start. A duration of 0 gives one
 * slot per day, from local midnight to the next. Otherwise slots start every
 * 30 minutes and fit inside a single window. `timezone` must be a valid zone.
 */
export function buildCandidateSlots({
  rangeStart,
  rangeEnd,
  durationMinutes,
  timeOfDayFilters,
  timezone,
}: {
  rangeStart: number;
  rangeEnd: number;
  durationMinutes: number; // 0 = all-day search
  timeOfDayFilters: TimeOfDay[];
  timezone: string;
}): Array<{ start: number; end: number }> {
  const slots: Array<{ start: number; end: number }> = [];
  const addSlot = (start: number, end: number) => {
    if (start >= rangeStart && start < rangeEnd) slots.push({ start, end });
  };

  const duration = durationMinutes * MINUTE;
  const windows = WINDOWS.filter((w) => timeOfDayFilters.includes(w.name));

  // Step through the days on the wall clock, where each is 24 hours long.
  const firstDay = Math.floor(utcToWall(rangeStart, timezone) / DAY) * DAY;
  const lastWall = utcToWall(rangeEnd, timezone);
  for (let day = firstDay; day <= lastWall; day += DAY) {
    if (duration === 0) {
      // Ends at the next midnight, so it's 23 or 25 hours if clocks change.
      addSlot(wallToUtc(day, timezone), wallToUtc(day + DAY, timezone));
      continue;
    }
    for (const w of windows) {
      const windowEnd = day + w.end * HOUR;
      for (
        let wall = day + w.start * HOUR;
        wall + duration <= windowEnd;
        wall += SLOT_GRANULARITY
      ) {
        const start = wallToUtc(wall, timezone);
        addSlot(start, start + duration);
      }
    }
  }
  return slots;
}
