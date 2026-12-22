/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "../../convex/_generated/api";
import schema from "../../convex/schema";

const modules = import.meta.glob("../../convex/**/*.*s");

/** A signed-in group owner plus their group. */
async function setup() {
  const t = convexTest(schema, modules);
  const { userId, groupId } = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { name: "Ana" });
    const groupId = await ctx.db.insert("groups", {
      name: "Trip",
      color: "#000000",
      ownerId: userId,
      createdAt: Date.now(),
    });
    await ctx.db.insert("groupMembers", {
      groupId,
      userId,
      joinedAt: Date.now(),
    });
    return { userId, groupId };
  });
  const asUser = t.withIdentity({ subject: `${userId}|session` });
  const createEvent = (
    eventTimezone: string,
    overrides: {
      startUtc?: number;
      endUtc?: number;
      recurrenceRule?: string;
      title?: string;
      description?: string;
      location?: string;
    } = {},
  ) =>
    asUser.mutation(api.events.createEvent, {
      groupId,
      type: "group_shared",
      title: "Dinner",
      isAllDay: false,
      startUtc: Date.UTC(2027, 0, 1, 10),
      endUtc: Date.UTC(2027, 0, 1, 11),
      eventTimezone,
      ...overrides,
    });
  return { t, asUser, groupId, createEvent };
}

test("createEvent rejects an unknown time zone", async () => {
  const { createEvent } = await setup();
  await expect(createEvent("Foo/Bar")).rejects.toThrow("Invalid IANA timezone");
});

test("createEvent accepts Asia/Manila", async () => {
  const { createEvent } = await setup();
  await expect(createEvent("Asia/Manila")).resolves.toBeTruthy();
});

test.each([
  "FREQ=DAILY",
  "RRULE:FREQ=WEEKLY",
  "FREQ=MONTHLY;UNTIL=20271231T235959Z",
])("createEvent accepts the repeat rule %j", async (recurrenceRule) => {
  const { createEvent } = await setup();
  await expect(
    createEvent("Asia/Manila", { recurrenceRule }),
  ).resolves.toBeTruthy();
});

test.each([
  "",
  "FREQ=SECONDLY",
  "FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30",
  "RRULE:FREQ=DAILY;INTERVAL=2",
  "FREQ=DAILY;UNTIL=20260231T235959Z",
])("createEvent rejects the repeat rule %j", async (recurrenceRule) => {
  const { createEvent } = await setup();
  await expect(createEvent("Asia/Manila", { recurrenceRule })).rejects.toThrow(
    "Invalid repeat rule",
  );
});

describe("event dates", () => {
  const MIN = Date.UTC(1970, 0, 1);
  const MAX = Date.UTC(2100, 0, 1);
  const message = "Event dates must be between 1970 and 2100";

  test("createEvent accepts both ends of the allowed range", async () => {
    const { createEvent } = await setup();
    await expect(
      createEvent("Asia/Manila", { startUtc: MIN, endUtc: MAX }),
    ).resolves.toBeTruthy();
  });

  test.each([
    ["start before 1970", { startUtc: MIN - 1 }],
    ["end after 2100", { endUtc: MAX + 1 }],
    ["start and end after 2100", { startUtc: MAX + 1, endUtc: MAX + 2 }],
    ["start and end before 1970", { startUtc: MIN - 2, endUtc: MIN - 1 }],
    ["start NaN", { startUtc: NaN }],
    ["end NaN", { endUtc: NaN }],
    ["start -Infinity", { startUtc: -Infinity }],
    ["end Infinity", { endUtc: Infinity }],
  ])("createEvent rejects %s", async (_name, dates) => {
    const { createEvent } = await setup();
    await expect(createEvent("Asia/Manila", dates)).rejects.toThrow(message);
  });

  test.each([
    ["start", { startUtc: MIN - 1 }],
    ["end", { endUtc: MAX + 1 }],
  ])("updateEvent rejects a bad %s", async (_name, dates) => {
    const { asUser, createEvent } = await setup();
    const eventId = await createEvent("Asia/Manila");
    await expect(
      asUser.mutation(api.events.updateEvent, { eventId, ...dates }),
    ).rejects.toThrow(message);
  });
});

describe("length of repeating events", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const start = Date.UTC(2027, 0, 1, 10); // createEvent's default start
  const message = "Repeating events can last up to 31 days";

  test("createEvent accepts exactly 31 days", async () => {
    const { createEvent } = await setup();
    await expect(
      createEvent("Asia/Manila", {
        endUtc: start + 31 * DAY,
        recurrenceRule: "FREQ=MONTHLY",
      }),
    ).resolves.toBeTruthy();
  });

  test("createEvent rejects 1 ms more", async () => {
    const { createEvent } = await setup();
    await expect(
      createEvent("Asia/Manila", {
        endUtc: start + 31 * DAY + 1,
        recurrenceRule: "FREQ=MONTHLY",
      }),
    ).rejects.toThrow(message);
  });

  test("updateEvent accepts exactly 31 days and rejects 1 ms more", async () => {
    const { asUser, createEvent } = await setup();
    const eventId = await createEvent("Asia/Manila", {
      recurrenceRule: "FREQ=MONTHLY",
    });
    const setEnd = (endUtc: number) =>
      asUser.mutation(api.events.updateEvent, { eventId, endUtc });
    await expect(setEnd(start + 31 * DAY)).resolves.toBeNull();
    await expect(setEnd(start + 31 * DAY + 1)).rejects.toThrow(message);
  });

  test("a one-off can be longer", async () => {
    const { asUser, createEvent } = await setup();
    const eventId = await createEvent("Asia/Manila", {
      endUtc: start + 90 * DAY,
    });
    await expect(
      asUser.mutation(api.events.updateEvent, {
        eventId,
        endUtc: start + 120 * DAY,
      }),
    ).resolves.toBeNull();
  });
});

test("listUpcomingEventsInGroup includes an event happening now", async () => {
  const { asUser, groupId } = await setup();
  const hour = 60 * 60 * 1000;
  const now = Date.now();
  const add = (title: string, startUtc: number, endUtc: number) =>
    asUser.mutation(api.events.createEvent, {
      groupId,
      type: "group_shared",
      title,
      isAllDay: false,
      startUtc,
      endUtc,
      eventTimezone: "Asia/Manila",
    });
  await add("Later", now + hour, now + 2 * hour);
  await add("Now", now - hour, now + hour);
  await add("Finished", now - 2 * hour, now - hour);

  const upcoming = await asUser.query(api.events.listUpcomingEventsInGroup, {
    groupId,
  });
  expect(upcoming?.map((e) => e.title)).toEqual(["Now", "Later"]);
});

describe("event lists", () => {
  const DAY = 24 * 60 * 60 * 1000;

  test("leave out the description and location that getEvent returns", async () => {
    const { t, asUser, groupId, createEvent } = await setup();
    const details = { description: "Bring a coat", location: "Cafe Lola" };
    const startUtc = Date.now() + DAY;
    const dates = { startUtc, endUtc: startUtc + 60 * 60 * 1000 };
    const range = { rangeStart: Date.now(), rangeEnd: Date.now() + 7 * DAY };
    const oneOff = await createEvent("Asia/Manila", { ...dates, ...details });
    const daily = await createEvent("Asia/Manila", {
      ...dates,
      ...details,
      recurrenceRule: "FREQ=DAILY",
    });
    // Someone outside the group, who gets both through a share.
    const guestId = await t.run(async (ctx) => {
      const guestId = await ctx.db.insert("users", { name: "Ben" });
      for (const eventId of [oneOff, daily]) {
        await ctx.db.insert("eventAttendees", {
          eventId,
          userId: guestId,
          status: "attending",
        });
      }
      return guestId;
    });
    const asGuest = t.withIdentity({ subject: `${guestId}|session` });

    const mine = await asUser.query(api.events.listMyEventsInRange, range);
    const shared = await asGuest.query(api.events.listMyEventsInRange, range);
    const lists = {
      group: await asUser.query(api.events.listGroupEvents, {
        groupId,
        ...range,
      }),
      upcoming: await asUser.query(api.events.listUpcomingEventsInGroup, {
        groupId,
      }),
      mine: mine?.map(({ event }) => event),
      shared: shared?.map(({ event }) => event),
    };
    for (const [name, events] of Object.entries(lists)) {
      const ids = events?.map((event) => event._id) ?? [];
      expect(ids, name).toContain(oneOff);
      expect(ids.filter((id) => id === daily).length, name).toBeGreaterThan(1);
      for (const event of events ?? []) {
        expect(event, name).not.toHaveProperty("description");
        expect(event, name).not.toHaveProperty("location");
      }
    }

    for (const eventId of [oneOff, daily]) {
      const detail = await asUser.query(api.events.getEvent, { eventId });
      expect(detail?.event).toMatchObject(details);
    }
  });

  test("a calendar full of long daily events stays small", async () => {
    const { asUser, createEvent } = await setup();
    const startUtc = Date.UTC(2027, 0, 1);
    // The longest text allowed, in characters that take 3 bytes each.
    const text = (length: number) => "漢".repeat(length);
    for (let i = 0; i < 31; i++) {
      await createEvent("Asia/Manila", {
        title: text(100),
        description: text(2000),
        location: text(200),
        startUtc,
        endUtc: startUtc + 31 * DAY,
        recurrenceRule: "FREQ=DAILY",
      });
    }

    const events = await asUser.query(api.events.listMyEventsInRange, {
      rangeStart: startUtc + 60 * DAY,
      rangeEnd: startUtc + 102 * DAY - 1,
    });
    // 42 days, plus the 30 repeats still going from before.
    expect(events).toHaveLength(31 * (42 + 30));
    // Convex's own limit is 16 MiB.
    const bytes = new TextEncoder().encode(JSON.stringify(events)).length;
    expect(bytes).toBeLessThan(4 * 1024 * 1024);
  });
});
