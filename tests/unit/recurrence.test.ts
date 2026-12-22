import { describe, expect, test } from "vitest";
import type { Doc } from "../../convex/_generated/dataModel";
import {
  expandOccurrences,
  hasUpcomingOccurrence,
} from "../../convex/lib/recurrence";
import { utcToWall } from "../../convex/lib/timezone";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MANILA = "Asia/Manila";
const NEW_YORK = "America/New_York";

const at = (iso: string) => Date.parse(iso);

/** An event with only the fields that expansion reads. */
function ev(
  start: string,
  durationMs: number,
  eventTimezone: string,
  recurrenceRule?: string,
): Doc<"events"> {
  return {
    title: "Event",
    startUtc: at(start),
    endUtc: at(start) + durationMs,
    eventTimezone,
    recurrenceRule,
  } as Doc<"events">;
}

/** Start times as ISO strings with the zone's own offset. */
function starts(events: Doc<"events">[], tz = events[0]?.eventTimezone ?? "UTC") {
  return events.map(({ startUtc }) => {
    const wall = utcToWall(startUtc, tz);
    const offset = (wall - startUtc) / MINUTE;
    const hhmm = new Date(Math.abs(offset) * MINUTE).toISOString().slice(11, 16);
    const local = new Date(wall).toISOString().slice(0, 19);
    return `${local}${offset < 0 ? "-" : "+"}${hhmm}`;
  });
}

describe("recurring events repeat in their own time zone", () => {
  test("monthly on the 1st in Manila", () => {
    const e = ev("2027-01-01T00:00:00+08:00", DAY, MANILA, "FREQ=MONTHLY");
    const got = expandOccurrences(e, e.startUtc, at("2027-12-31T23:59:59+08:00"));
    expect(starts(got)).toEqual([
      "2027-01-01T00:00:00+08:00",
      "2027-02-01T00:00:00+08:00",
      "2027-03-01T00:00:00+08:00",
      "2027-04-01T00:00:00+08:00",
      "2027-05-01T00:00:00+08:00",
      "2027-06-01T00:00:00+08:00",
      "2027-07-01T00:00:00+08:00",
      "2027-08-01T00:00:00+08:00",
      "2027-09-01T00:00:00+08:00",
      "2027-10-01T00:00:00+08:00",
      "2027-11-01T00:00:00+08:00",
      "2027-12-01T00:00:00+08:00",
    ]);
  });

  test("weekly across a clock change keeps its local time and duration", () => {
    const e = ev("2027-03-01T19:00:00-05:00", 90 * MINUTE, NEW_YORK, "FREQ=WEEKLY");
    const got = expandOccurrences(e, e.startUtc, e.startUtc + 28 * DAY);
    expect(starts(got)).toEqual([
      "2027-03-01T19:00:00-05:00",
      "2027-03-08T19:00:00-05:00",
      "2027-03-15T19:00:00-04:00",
      "2027-03-22T19:00:00-04:00",
      "2027-03-29T19:00:00-04:00",
    ]);
    expect(got.map((o) => o.endUtc - o.startUtc)).toEqual(
      Array(5).fill(90 * MINUTE),
    );
  });

  test.each(["", "RRULE:"])("UNTIL is a local date (prefix %j)", (prefix) => {
    const e = ev(
      "2027-01-01T00:00:00+08:00",
      DAY,
      MANILA,
      `${prefix}FREQ=DAILY;UNTIL=20270103T235959Z`,
    );
    const got = expandOccurrences(e, e.startUtc, at("2027-01-31T00:00:00+08:00"));
    expect(starts(got)).toEqual([
      "2027-01-01T00:00:00+08:00",
      "2027-01-02T00:00:00+08:00",
      "2027-01-03T00:00:00+08:00",
    ]);
  });

  test("daily across the fall clock change is sorted without duplicates", () => {
    const e = ev("2027-11-05T01:30:00-04:00", HOUR, NEW_YORK, "FREQ=DAILY");
    const got = expandOccurrences(e, e.startUtc, at("2027-11-09T23:00:00-05:00"));
    expect(starts(got)).toEqual([
      "2027-11-05T01:30:00-04:00",
      "2027-11-06T01:30:00-04:00",
      "2027-11-07T01:30:00-04:00",
      "2027-11-08T01:30:00-05:00",
      "2027-11-09T01:30:00-05:00",
    ]);
  });

  test("daily at a skipped time moves forward on that day only", () => {
    const e = ev("2027-03-12T02:30:00-05:00", HOUR, NEW_YORK, "FREQ=DAILY");
    const got = expandOccurrences(e, e.startUtc, at("2027-03-16T12:00:00-04:00"));
    expect(starts(got)).toEqual([
      "2027-03-12T02:30:00-05:00",
      "2027-03-13T02:30:00-05:00",
      "2027-03-14T03:30:00-04:00",
      "2027-03-15T02:30:00-04:00",
      "2027-03-16T02:30:00-04:00",
    ]);
    expect(got.map((o) => o.endUtc - o.startUtc)).toEqual(Array(5).fill(HOUR));
  });

  test("two times that land on the same instant count once", () => {
    // 02:30 does not exist on the 14th, so it moves onto the 03:30 one.
    const e = ev("2027-03-14T00:30:00-05:00", HOUR, NEW_YORK, "FREQ=HOURLY");
    const got = expandOccurrences(e, e.startUtc, at("2027-03-14T05:00:00-04:00"));
    expect(starts(got)).toEqual([
      "2027-03-14T00:30:00-05:00",
      "2027-03-14T01:30:00-05:00",
      "2027-03-14T03:30:00-04:00",
      "2027-03-14T04:30:00-04:00",
    ]);
  });

  test("a series that starts in the second repeated hour keeps its start", () => {
    const e = ev("2027-11-07T01:30:00-05:00", HOUR, NEW_YORK, "FREQ=DAILY");
    const got = expandOccurrences(e, e.startUtc, at("2027-11-08T12:00:00-05:00"));
    expect(starts(got)).toEqual([
      "2027-11-07T01:30:00-05:00",
      "2027-11-08T01:30:00-05:00",
    ]);
  });
});

describe("range", () => {
  test("includes a trip in progress with its original start", () => {
    const e = ev("2027-01-01T09:00:00+08:00", 5 * DAY, MANILA);
    const got = expandOccurrences(
      e,
      at("2027-01-03T00:00:00+08:00"),
      at("2027-01-31T00:00:00+08:00"),
    );
    expect(got).toEqual([e]);
  });

  test("includes the previous evening's overnight occurrence", () => {
    const e = ev("2027-01-01T22:00:00+08:00", 4 * HOUR, MANILA, "FREQ=DAILY");
    const got = expandOccurrences(
      e,
      at("2027-01-10T01:00:00+08:00"),
      at("2027-01-11T12:00:00+08:00"),
    );
    expect(starts(got)).toEqual([
      "2027-01-09T22:00:00+08:00",
      "2027-01-10T22:00:00+08:00",
    ]);
  });

  test("leaves out an event that ended exactly at the range start", () => {
    const e = ev("2027-01-01T09:00:00+08:00", HOUR, MANILA);
    expect(expandOccurrences(e, e.endUtc, e.endUtc + DAY)).toEqual([]);
  });

  test("includes starts exactly on either end of the range", () => {
    const e = ev("2027-01-01T09:00:00+08:00", 0, MANILA, "FREQ=DAILY");
    const got = expandOccurrences(e, e.startUtc + DAY, e.startUtc + 2 * DAY);
    expect(starts(got)).toEqual([
      "2027-01-02T09:00:00+08:00",
      "2027-01-03T09:00:00+08:00",
    ]);
  });
});

describe("bad stored data never throws", () => {
  test("an invalid zone repeats in UTC", () => {
    const e = ev("2027-01-04T10:00:00Z", HOUR, "Foo/Bar", "FREQ=WEEKLY");
    const got = expandOccurrences(e, e.startUtc, e.startUtc + 14 * DAY);
    expect(starts(got, "UTC")).toEqual([
      "2027-01-04T10:00:00+00:00",
      "2027-01-11T10:00:00+00:00",
      "2027-01-18T10:00:00+00:00",
    ]);
  });

  test.each(["", "garbage", "FREQ=NOPE", "FREQ=DAILY;UNTIL=soon"])(
    "a malformed rule %j is a one-off",
    (rule) => {
      const e = ev("2027-01-04T10:00:00+08:00", HOUR, MANILA, rule);
      expect(expandOccurrences(e, e.startUtc, e.startUtc + 14 * DAY)).toEqual([e]);
      // In progress, then finished.
      expect(expandOccurrences(e, e.startUtc + 1, e.endUtc + DAY)).toEqual([e]);
      expect(expandOccurrences(e, e.endUtc, e.endUtc + DAY)).toEqual([]);
    },
  );

  test("a start time that is not a valid date gives nothing", () => {
    const e = { ...ev("2027-01-04T10:00:00Z", HOUR, MANILA, "FREQ=DAILY") };
    e.startUtc = e.endUtc = 1e300;
    expect(expandOccurrences(e, 0, DAY)).toEqual([]);
  });
});

describe("maxOccurrences", () => {
  test("keeps exactly the first ones", () => {
    const e = ev("2027-01-01T09:00:00+08:00", HOUR, MANILA, "FREQ=DAILY");
    const got = expandOccurrences(e, e.startUtc, e.startUtc + 365 * DAY, 5);
    expect(starts(got)).toEqual([
      "2027-01-01T09:00:00+08:00",
      "2027-01-02T09:00:00+08:00",
      "2027-01-03T09:00:00+08:00",
      "2027-01-04T09:00:00+08:00",
      "2027-01-05T09:00:00+08:00",
    ]);
  });

  test("does not count occurrences that ended before the range", () => {
    const e = ev("2027-01-01T09:00:00+08:00", HOUR, MANILA, "FREQ=DAILY");
    const rangeStart = at("2027-01-10T10:00:00+08:00");
    const got = expandOccurrences(e, rangeStart, rangeStart + 30 * DAY, 2);
    expect(starts(got)).toEqual([
      "2027-01-11T09:00:00+08:00",
      "2027-01-12T09:00:00+08:00",
    ]);
  });

  test("works for a series that began 5 years earlier", () => {
    const e = ev("2022-01-01T09:00:00+08:00", HOUR, MANILA, "FREQ=DAILY");
    const rangeStart = at("2027-01-01T12:00:00+08:00");
    const got = expandOccurrences(e, rangeStart, rangeStart + 365 * DAY, 5);
    expect(starts(got)).toEqual([
      "2027-01-02T09:00:00+08:00",
      "2027-01-03T09:00:00+08:00",
      "2027-01-04T09:00:00+08:00",
      "2027-01-05T09:00:00+08:00",
      "2027-01-06T09:00:00+08:00",
    ]);
  });
});

describe("hasUpcomingOccurrence", () => {
  const now = at("2027-06-15T12:00:00+08:00");

  test("true for a one-off in progress", () => {
    const e = ev("2027-06-15T11:00:00+08:00", 2 * HOUR, MANILA);
    expect(hasUpcomingOccurrence(e, now)).toBe(true);
  });
  test("true for a one-off more than a year away", () => {
    const e = ev("2029-01-01T11:00:00+08:00", HOUR, MANILA);
    expect(hasUpcomingOccurrence(e, now)).toBe(true);
  });
  test("true for an old weekly event without an end", () => {
    const e = ev("2022-01-03T09:00:00+08:00", HOUR, MANILA, "FREQ=WEEKLY");
    expect(hasUpcomingOccurrence(e, now)).toBe(true);
  });
  test("false for a finished one-off", () => {
    const e = ev("2027-06-15T10:00:00+08:00", HOUR, MANILA);
    expect(hasUpcomingOccurrence(e, now)).toBe(false);
  });
  test("false for a series whose UNTIL has passed", () => {
    const e = ev(
      "2027-01-01T09:00:00+08:00",
      HOUR,
      MANILA,
      "FREQ=WEEKLY;UNTIL=20270601T235959Z",
    );
    expect(hasUpcomingOccurrence(e, now)).toBe(false);
  });
});
