import { describe, expect, test } from "vitest";
import {
  buildCandidateSlots,
  type TimeOfDay,
} from "../../convex/lib/freeSlots";

const HOUR = 60 * 60 * 1000;

/** Instant for an ISO string with an explicit offset. */
const at = (iso: string) => Date.parse(iso);

const manilaEvening = {
  rangeStart: at("2027-01-03T00:00+08:00"),
  rangeEnd: at("2027-01-04T00:00+08:00") - 1,
  durationMinutes: 60,
  timeOfDayFilters: ["evening"] as TimeOfDay[],
  timezone: "Asia/Manila",
};

describe("timed slots", () => {
  test("cover the evening on the searcher's clock", () => {
    const slots = buildCandidateSlots(manilaEvening);
    expect(slots).toHaveLength(9);
    expect(slots[0]).toEqual({
      start: at("2027-01-03T17:00+08:00"),
      end: at("2027-01-03T18:00+08:00"),
    });
    expect(slots.at(-1)).toEqual({
      start: at("2027-01-03T21:00+08:00"),
      end: at("2027-01-03T22:00+08:00"),
    });
  });

  test("keep their local hours across a clock change", () => {
    const slots = buildCandidateSlots({
      rangeStart: at("2027-03-13T00:00-05:00"),
      rangeEnd: at("2027-03-16T00:00-04:00") - 1,
      durationMinutes: 60,
      timeOfDayFilters: ["evening"],
      timezone: "America/New_York",
    });
    expect(slots).toHaveLength(27);
    expect([0, 9, 18].map((i) => slots[i]?.start)).toEqual([
      at("2027-03-13T17:00-05:00"),
      at("2027-03-14T17:00-04:00"),
      at("2027-03-15T17:00-04:00"),
    ]);
  });

  test("skip times already past when the range starts", () => {
    const slots = buildCandidateSlots({
      ...manilaEvening,
      rangeStart: at("2027-01-03T19:10+08:00"),
    });
    expect(slots[0]?.start).toBe(at("2027-01-03T19:30+08:00"));
  });

  test("don't repeat, whatever order the filters come in", () => {
    const starts = (timeOfDayFilters: TimeOfDay[]) =>
      buildCandidateSlots({ ...manilaEvening, timeOfDayFilters }).map(
        (s) => s.start,
      );
    const expected = starts(["afternoon", "evening"]);
    // 12:00 to 16:00 and 17:00 to 21:00, every 30 minutes.
    expect(expected).toHaveLength(18);
    expect(new Set(expected).size).toBe(18);
    expect(starts(["evening", "afternoon"])).toEqual(expected);
    expect(starts(["evening", "afternoon", "evening"])).toEqual(expected);
  });
});

describe("all-day slots", () => {
  test("run from midnight to midnight on the searcher's clock", () => {
    const slots = buildCandidateSlots({
      ...manilaEvening,
      rangeEnd: at("2027-01-05T00:00+08:00") - 1,
      durationMinutes: 0,
      timeOfDayFilters: [],
    });
    expect(slots).toEqual([
      {
        start: at("2027-01-03T00:00+08:00"),
        end: at("2027-01-04T00:00+08:00"),
      },
      {
        start: at("2027-01-04T00:00+08:00"),
        end: at("2027-01-05T00:00+08:00"),
      },
    ]);
  });

  test("are 23 hours long when the clock skips an hour", () => {
    const slots = buildCandidateSlots({
      rangeStart: at("2027-03-14T00:00-05:00"),
      rangeEnd: at("2027-03-15T00:00-04:00") - 1,
      durationMinutes: 0,
      timeOfDayFilters: [],
      timezone: "America/New_York",
    });
    expect(slots.map((s) => s.end - s.start)).toEqual([23 * HOUR]);
  });
});
