import { describe, expect, test } from "vitest";
import type { Doc } from "../../convex/_generated/dataModel";
import {
  expandOccurrences,
  hasUpcomingOccurrence,
  isAllowedRecurrenceRule,
} from "../../convex/lib/recurrence";
import { utcToWall, wallToUtc } from "../../convex/lib/timezone";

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
    // Samoa skipped the 30th, so that day's repeat moves onto the 31st's.
    const e = ev("2011-12-28T10:00:00-10:00", HOUR, "Pacific/Apia", "FREQ=DAILY");
    const got = expandOccurrences(e, e.startUtc, at("2012-01-01T12:00:00+14:00"));
    expect(starts(got)).toEqual([
      "2011-12-28T10:00:00-10:00",
      "2011-12-29T10:00:00-10:00",
      "2011-12-31T10:00:00+14:00",
      "2012-01-01T10:00:00+14:00",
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

describe.each(["", "RRULE:"])("isAllowedRecurrenceRule (prefix %j)", (prefix) => {
  test.each([
    "FREQ=DAILY",
    "FREQ=WEEKLY",
    "FREQ=MONTHLY",
    "FREQ=YEARLY",
    "FREQ=DAILY;UNTIL=20261231T235959Z",
    "FREQ=WEEKLY;UNTIL=20261231T235959Z",
    "FREQ=MONTHLY;UNTIL=20261231T235959Z",
    "FREQ=YEARLY;UNTIL=20280229T235959Z",
  ])("allows %j", (rule) => {
    expect(isAllowedRecurrenceRule(prefix + rule)).toBe(true);
  });

  test.each([
    "",
    "garbage",
    "FREQ=HOURLY",
    "FREQ=MINUTELY",
    "FREQ=SECONDLY",
    "FREQ=DAILY;INTERVAL=2",
    "FREQ=DAILY;COUNT=5",
    "FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30",
    "FREQ=DAILY;UNTIL=20261231T235959Z;COUNT=5",
    "UNTIL=20261231T235959Z;FREQ=DAILY",
    "FREQ=DAILY;UNTIL=20260231T235959Z",
    "FREQ=DAILY;UNTIL=20270229T235959Z",
    "FREQ=DAILY;UNTIL=20261301T235959Z",
    "FREQ=DAILY;UNTIL=20260100T235959Z",
    "FREQ=DAILY;UNTIL=20261231",
    "FREQ=DAILY;UNTIL=20261231T000000Z",
    "FREQ=DAILY;UNTIL=20261231T235959",
    "FREQ=DAILY\n",
    "FREQ=DAILY\nDTSTART:19000101T000000Z",
    "DTSTART:19000101T000000Z\nRRULE:FREQ=DAILY",
    "freq=daily",
    "FREQ=daily",
    "FREQ=DAILY;",
    "FREQ=DAILY ",
    " FREQ=DAILY",
    "RRULE:RRULE:FREQ=DAILY",
  ])("does not allow %j", (rule) => {
    expect(isAllowedRecurrenceRule(prefix + rule)).toBe(false);
  });
});

test("isAllowedRecurrenceRule does not allow a lower-case prefix", () => {
  expect(isAllowedRecurrenceRule("rrule:FREQ=DAILY")).toBe(false);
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

  test.each([
    "FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30",
    "RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30",
    "FREQ=SECONDLY",
    "FREQ=DAILY;INTERVAL=2",
    "FREQ=DAILY;UNTIL=20270231T235959Z",
  ])(
    "a rule that is not allowed %j is a one-off",
    (rule) => {
      const e = ev("2027-01-04T10:00:00+08:00", HOUR, MANILA, rule);
      expect(expandOccurrences(e, e.startUtc, e.startUtc + 2 * DAY)).toEqual([e]);
      expect(hasUpcomingOccurrence(e, e.startUtc)).toBe(true);
      expect(hasUpcomingOccurrence(e, e.endUtc)).toBe(false);
    },
    1000,
  );

  test("a repeating event longer than 31 days is a one-off", () => {
    const e = ev("2027-01-04T10:00:00Z", 31 * DAY + 1, "UTC", "FREQ=DAILY");
    expect(expandOccurrences(e, e.startUtc, e.startUtc + 2 * DAY)).toEqual([e]);
    expect(hasUpcomingOccurrence(e, e.endUtc)).toBe(false);
  });

  test("a repeating event of exactly 31 days repeats", () => {
    const e = ev("2027-01-04T10:00:00Z", 31 * DAY, "UTC", "FREQ=DAILY");
    expect(
      expandOccurrences(e, e.startUtc, e.startUtc + 2 * DAY),
    ).toHaveLength(3);
  });

  test("a series that starts before 1970 is a one-off", () => {
    const e = ev("1969-12-31T23:59:59Z", HOUR, "UTC", "FREQ=DAILY");
    expect(expandOccurrences(e, e.startUtc, e.startUtc + 14 * DAY)).toEqual([e]);
    expect(hasUpcomingOccurrence(e, e.endUtc)).toBe(false);
  });

  test("a series that starts exactly at 1970 repeats", () => {
    const e = ev("1970-01-01T00:00:00Z", HOUR, "UTC", "FREQ=DAILY");
    expect(expandOccurrences(e, 0, 2 * DAY)).toHaveLength(3);
  });

  test("a start time that is not a valid date gives nothing", () => {
    const e = { ...ev("2027-01-04T10:00:00Z", HOUR, MANILA, "FREQ=DAILY") };
    e.startUtc = e.endUtc = 1e300;
    expect(expandOccurrences(e, 0, DAY)).toEqual([]);
  });
});

describe("skipping ahead to the range", () => {
  // Each zone with a time of day its clock changes affect, where it has one,
  // and two dates on which its clock changed.
  const zones: [tz: string, time: string, changes: string[]][] = [
    [MANILA, "09:00:00", ["2027-03-14", "2027-11-07"]],
    [NEW_YORK, "02:30:00", ["2027-03-14", "2027-11-07"]],
    ["Australia/Lord_Howe", "02:15:00", ["2027-04-04", "2027-10-03"]],
    ["Pacific/Apia", "10:00:00", ["2011-12-30", "2012-04-01"]],
  ];
  const cases = zones.flatMap(([tz, time, changes]) =>
    changes.flatMap((change) =>
      [
        { freq: "DAILY", step: DAY },
        { freq: "WEEKLY", step: 7 * DAY },
      ].map((rule) => ({ tz, time, change, ...rule })),
    ),
  );

  test.each(cases)(
    "$freq in $tz around $change matches a walk from the start",
    ({ tz, time, change, freq, step }) => {
      const changeDay = at(`${change}T00:00:00Z`);
      const dayText = (wall: number) => new Date(wall).toISOString().slice(0, 10);
      const ranges = (
        [
          [changeDay - 14 * DAY, changeDay],
          [changeDay, changeDay + 14 * DAY],
          [changeDay - 7 * DAY, changeDay + 7 * DAY],
        ] as const
      ).map(([from, to]) => [wallToUtc(from, tz), wallToUtc(to, tz)] as const);
      const firstDays = [
        "1970-01-02",
        "2010-01-01",
        dayText(changeDay - 17 * DAY), // just before the first range
        dayText(changeDay - 6 * DAY), // inside some ranges
      ];
      const untils = [
        undefined,
        dayText(changeDay + 2 * DAY),
        dayText(changeDay - 60 * DAY), // over before every range
      ];
      let found = 0;

      for (const firstDay of firstDays) {
        const startUtc = wallToUtc(at(`${firstDay}T${time}Z`), tz);
        const walk: { wall: number; start: number }[] = [];
        for (
          let wall = utcToWall(startUtc, tz);
          wall <= changeDay + 16 * DAY;
          wall += step
        ) {
          const start = wallToUtc(wall, tz);
          if (start > (walk.at(-1)?.start ?? -Infinity)) {
            walk.push({ wall, start });
          }
        }

        for (const until of untils) {
          const lastWall = until ? at(`${until}T23:59:59Z`) : Infinity;
          const suffix = until ? `;UNTIL=${until.replace(/-/g, "")}T235959Z` : "";
          for (const duration of [2 * HOUR, 3 * DAY, 31 * DAY]) {
            const e = {
              startUtc,
              endUtc: startUtc + duration,
              eventTimezone: tz,
              recurrenceRule: `FREQ=${freq}${suffix}`,
            } as Doc<"events">;
            for (const [from, to] of ranges) {
              const want = walk
                .filter(
                  ({ wall, start }) =>
                    wall <= lastWall &&
                    start <= to &&
                    (start >= from || start + duration > from),
                )
                .map(({ start }) => start);
              const got = expandOccurrences(e, from, to);
              const label = `${firstDay} ${e.recurrenceRule} ${duration} ${from}`;
              expect(got.map((o) => o.startUtc), label).toEqual(want);
              expect(
                expandOccurrences(e, from, to, 2).map((o) => o.startUtc),
                label,
              ).toEqual(want.slice(0, 2));
              found += want.length;
            }
          }
        }
      }
      expect(found).toBeGreaterThan(0);
    },
    20_000,
  );

  test.each([
    "FREQ=DAILY",
    "FREQ=DAILY;UNTIL=20270614T235959Z",
  ])(
    "50 events since 1970 expand quickly (%s)",
    (rule) => {
      const e = ev("1970-01-01T09:00:00Z", HOUR, MANILA, rule);
      const now = at("2027-06-15T12:00:00+08:00");
      for (let i = 0; i < 50; i++) {
        expect(hasUpcomingOccurrence(e, now)).toBe(rule === "FREQ=DAILY");
      }
    },
    1000,
  );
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
