/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import type { FunctionArgs } from "convex/server";
import { expect, test } from "vitest";
import { api } from "../../convex/_generated/api";
import schema from "../../convex/schema";

const modules = import.meta.glob("../../convex/**/*.*s");

/** Instant for an ISO string with an explicit offset. */
const at = (iso: string) => Date.parse(iso);

/** Ana (signed in) and Ben share a group; Zed is not in it. */
async function setup(timezone = "Asia/Manila") {
  const t = convexTest(schema, modules);
  const { ana, ben, zed, groupId } = await t.run(async (ctx) => {
    const ana = await ctx.db.insert("users", { name: "Ana", timezone });
    const ben = await ctx.db.insert("users", { name: "Ben", timezone });
    const zed = await ctx.db.insert("users", { name: "Zed", timezone });
    const groupId = await ctx.db.insert("groups", {
      name: "Trip",
      color: "#000000",
      ownerId: ana,
      createdAt: Date.now(),
    });
    for (const userId of [ana, ben]) {
      await ctx.db.insert("groupMembers", {
        groupId,
        userId,
        joinedAt: Date.now(),
      });
    }
    return { ana, ben, zed, groupId };
  });
  const asAna = t.withIdentity({ subject: `${ana}|session` });

  /** A group event, which every member attends. */
  const addEvent = (start: string, end: string, recurrenceRule?: string) =>
    asAna.mutation(api.events.createEvent, {
      groupId,
      type: "group_shared",
      title: "Dinner",
      isAllDay: false,
      startUtc: at(start),
      endUtc: at(end),
      eventTimezone: timezone,
      recurrenceRule,
    });

  type Args = FunctionArgs<typeof api.findfree.findFreeSlots>;
  /** An evening search for one free hour on 2027-01-03, Manila time. */
  const search = async (args: Partial<Args> = {}) => {
    const slots = await asAna.query(api.findfree.findFreeSlots, {
      groupId,
      rangeStart: at("2027-01-03T00:00+08:00"),
      rangeEnd: at("2027-01-04T00:00+08:00") - 1,
      durationMinutes: 60,
      timeOfDayFilters: ["evening"],
      includeUserIds: [ana, ben],
      ...args,
    });
    return slots!;
  };
  return { ana, ben, zed, addEvent, search };
}

type Slots = Awaited<ReturnType<Awaited<ReturnType<typeof setup>>["search"]>>;

const freeCountAt = (slots: Slots, iso: string) =>
  slots.find((s) => s.start === at(iso))?.freeCount;

/** Start of the earliest slot; results come most-free first. */
const firstStart = (slots: Slots) => Math.min(...slots.map((s) => s.start));

test("an event makes its attendees busy at that hour", async () => {
  const { addEvent, search } = await setup();
  await addEvent("2027-01-03T18:00+08:00", "2027-01-03T19:00+08:00");

  const slots = await search({ timezone: "Asia/Manila" });
  expect(slots).toHaveLength(9);
  expect(freeCountAt(slots, "2027-01-03T17:00+08:00")).toBe(2);
  expect(freeCountAt(slots, "2027-01-03T18:00+08:00")).toBe(0);
});

test("an overnight event from the day before blocks the first slots", async () => {
  const { addEvent, search } = await setup();
  await addEvent("2027-01-02T22:00+08:00", "2027-01-03T09:30+08:00");

  const slots = await search({
    timezone: "Asia/Manila",
    timeOfDayFilters: ["morning"],
  });
  expect(freeCountAt(slots, "2027-01-03T08:00+08:00")).toBe(0);
  expect(freeCountAt(slots, "2027-01-03T09:00+08:00")).toBe(0);
  expect(freeCountAt(slots, "2027-01-03T09:30+08:00")).toBe(2);
});

test("a weekly event blocks the same local hour across a clock change", async () => {
  const { addEvent, search } = await setup("America/New_York");
  await addEvent(
    "2027-03-10T18:00-05:00",
    "2027-03-10T19:00-05:00",
    "FREQ=WEEKLY",
  );

  // New York's clocks go forward on 2027-03-14.
  for (const [day, offset] of [
    ["2027-03-10", "-05:00"],
    ["2027-03-17", "-04:00"],
  ]) {
    const slots = await search({
      timezone: "America/New_York",
      rangeStart: at(`${day}T00:00${offset}`),
      rangeEnd: at(`${day}T23:59${offset}`),
    });
    expect(freeCountAt(slots, `${day}T17:00${offset}`)).toBe(2);
    expect(freeCountAt(slots, `${day}T18:00${offset}`)).toBe(0);
    expect(freeCountAt(slots, `${day}T19:00${offset}`)).toBe(2);
  }
});

test("an event after the range still blocks a slot that runs into it", async () => {
  const { addEvent, search } = await setup();
  await addEvent("2027-01-03T17:45+08:00", "2027-01-03T19:00+08:00");

  const slots = await search({
    timezone: "Asia/Manila",
    rangeEnd: at("2027-01-03T17:15+08:00"),
  });
  expect(slots.map((s) => s.freeCount)).toEqual([0]);
});

test("people outside the group are left out", async () => {
  const { ana, ben, zed, addEvent, search } = await setup();
  await addEvent("2027-01-03T18:00+08:00", "2027-01-03T19:00+08:00");

  const slots = await search({
    timezone: "Asia/Manila",
    includeUserIds: [ana, ben, zed],
  });
  expect(slots).toHaveLength(9);
  expect(slots.every((s) => s.totalCount === 2)).toBe(true);
  expect(slots.flatMap((s) => s.busyNames)).toContain("Ben");
  expect(slots.flatMap((s) => s.busyNames)).not.toContain("Zed");
});

test("a search with no members left returns nothing", async () => {
  const { zed, search } = await setup();
  expect(await search({ includeUserIds: [] })).toEqual([]);
  expect(await search({ includeUserIds: [zed] })).toEqual([]);
});

test.each([
  ["no time zone", undefined],
  ["an unknown time zone", "Foo/Bar"],
])("%s falls back to the caller's saved one", async (_, timezone) => {
  const { search } = await setup("America/New_York");
  const slots = await search({
    timezone,
    rangeStart: at("2027-01-03T00:00-05:00"),
    rangeEnd: at("2027-01-04T00:00-05:00") - 1,
  });
  expect(slots).toHaveLength(9);
  expect(firstStart(slots)).toBe(at("2027-01-03T17:00-05:00"));
});

test("an unknown saved time zone falls back to UTC", async () => {
  const { search } = await setup("Foo/Bar");
  const slots = await search({
    rangeStart: at("2027-01-03T00:00Z"),
    rangeEnd: at("2027-01-04T00:00Z") - 1,
  });
  expect(firstStart(slots)).toBe(at("2027-01-03T17:00Z"));
});
