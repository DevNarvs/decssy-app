/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";

const modules = import.meta.glob("../../convex/**/*.*s");

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2027-01-10T00:00:00Z");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function setup() {
  const t = convexTest(schema, modules);
  const users = await t.run(async (ctx) => ({
    ana: await ctx.db.insert("users", { name: "Ana" }),
    ben: await ctx.db.insert("users", { name: "Ben" }),
    cai: await ctx.db.insert("users", { name: "Cai" }),
    dan: await ctx.db.insert("users", { name: "Dan" }),
  }));

  const addGroup = (ownerId: Id<"users">, ...others: Id<"users">[]) =>
    t.run(async (ctx) => {
      const groupId = await ctx.db.insert("groups", {
        name: "Trip",
        color: "#000000",
        ownerId,
        createdAt: NOW,
      });
      for (const userId of [ownerId, ...others]) {
        await ctx.db.insert("groupMembers", { groupId, userId, joinedAt: NOW });
      }
      return groupId;
    });
  /** An event with only its creator's row, as if everyone else joined later. */
  const addEvent = (
    groupId: Id<"groups">,
    createdBy: Id<"users">,
    { type = "group_shared", startUtc = NOW + DAY }: Partial<Doc<"events">> = {},
  ) =>
    t.run(async (ctx) => {
      const eventId = await ctx.db.insert("events", {
        groupId,
        type,
        title: "Dinner",
        isAllDay: false,
        startUtc,
        endUtc: startUtc + HOUR,
        eventTimezone: "Asia/Manila",
        createdBy,
        createdAt: NOW,
      });
      await ctx.db.insert("eventAttendees", {
        eventId,
        userId: createdBy,
        status: "attending",
        respondedAt: NOW,
      });
      return eventId;
    });
  const backfill = (dryRun: boolean) =>
    t.action(internal.migrations.backfillAttendees, { dryRun });
  const attendees = () =>
    t.run((ctx) => ctx.db.query("eventAttendees").collect());

  return { t, users, addGroup, addEvent, backfill, attendees };
}

test("a dry run only counts, a real run adds, and a second one finds nothing", async () => {
  const { users, addGroup, addEvent, backfill, attendees } = await setup();
  const groupId = await addGroup(users.ana, users.ben);
  const eventId = await addEvent(groupId, users.ana);
  const before = await attendees();

  expect(await backfill(true)).toEqual({ groups: 1, rows: 1, failed: [] });
  expect(await attendees()).toEqual(before);

  expect(await backfill(false)).toEqual({ groups: 1, rows: 1, failed: [] });
  const after = await attendees();
  expect(after).toHaveLength(2);
  expect(after).toContainEqual(
    expect.objectContaining({
      eventId,
      userId: users.ben,
      status: "attending",
    }),
  );

  expect(await backfill(false)).toEqual({ groups: 1, rows: 0, failed: [] });
  expect(await attendees()).toEqual(after);
});

test("rows are totalled over every group and member", async () => {
  const { users, addGroup, addEvent, backfill, attendees } = await setup();
  const { ana, ben, cai, dan } = users;
  const first = await addGroup(ana, ben, cai);
  await addEvent(first, ana);
  await addEvent(first, ben, { type: "personal_shared" });
  const second = await addGroup(ana, ben, cai, dan);
  await addEvent(second, ana);

  // 2 events x 2 missing members, plus 1 event x 3.
  const expected = { groups: 2, rows: 7, failed: [] };
  expect(await backfill(true)).toEqual(expected);
  expect(await backfill(false)).toEqual(expected);
  expect(await attendees()).toHaveLength(3 + 7);
});

test("existing RSVPs are left unchanged", async () => {
  const { t, users, addGroup, addEvent, backfill, attendees } = await setup();
  const groupId = await addGroup(users.ana, users.ben, users.cai);
  const eventId = await addEvent(groupId, users.ana);
  await t.run((ctx) =>
    ctx.db.insert("eventAttendees", {
      eventId,
      userId: users.ben,
      status: "declined",
      respondedAt: NOW - HOUR,
    }),
  );
  const before = await attendees();

  expect(await backfill(false)).toMatchObject({ rows: 1 });
  const after = await attendees();
  expect(after).toHaveLength(3);
  expect(after).toEqual(expect.arrayContaining(before));
});

test("no notifications are sent", async () => {
  const { t, users, addGroup, addEvent, backfill } = await setup();
  const groupId = await addGroup(users.ana, users.ben, users.cai);
  await addEvent(groupId, users.ana, { type: "personal_shared" });

  expect(await backfill(false)).toMatchObject({ rows: 2 });
  const { notifications, scheduled } = await t.run(async (ctx) => ({
    notifications: await ctx.db.query("notifications").collect(),
    scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
  }));
  expect(notifications).toHaveLength(0);
  expect(scheduled).toHaveLength(0);
});

test("groups without upcoming events add no rows", async () => {
  const { users, addGroup, addEvent, backfill } = await setup();
  await addGroup(users.ana, users.ben);
  const groupId = await addGroup(users.ana, users.ben);
  await addEvent(groupId, users.ana, { startUtc: NOW - DAY });

  expect(await backfill(false)).toEqual({ groups: 2, rows: 0, failed: [] });
});

test("a member listed twice is counted once on a dry run too", async () => {
  const { users, addGroup, addEvent, backfill } = await setup();
  const groupId = await addGroup(users.ana, users.ben, users.ben);
  await addEvent(groupId, users.ana);

  expect(await backfill(true)).toMatchObject({ rows: 1 });
  expect(await backfill(false)).toMatchObject({ rows: 1 });
});

test("a group deleted since it was listed is skipped", async () => {
  const { t, users, addGroup, addEvent, attendees } = await setup();
  const groupId = await addGroup(users.ana, users.ben);
  await addEvent(groupId, users.ana);
  await t.run((ctx) => ctx.db.delete(groupId));
  const before = await attendees();

  expect(
    await t.mutation(internal.migrations._backfillGroup, {
      groupId,
      now: NOW,
      dryRun: false,
    }),
  ).toBeNull();
  expect(await attendees()).toEqual(before);
});

test("a failing group is reported and undone, and the others still run", async () => {
  const { t, users, addGroup, addEvent, backfill, attendees } = await setup();
  const { ana, ben, cai, dan } = users;
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const bad = await addGroup(ana, ben, cai);
  const eventId = await addEvent(bad, ana);
  // Two rows for Cai make the lookup throw, after Ben's row was added.
  const duplicate = await t.run(async (ctx) => {
    const row = { eventId, userId: cai, status: "invited" as const };
    await ctx.db.insert("eventAttendees", row);
    return ctx.db.insert("eventAttendees", row);
  });
  const good = await addGroup(ana, dan);
  await addEvent(good, ana);

  expect(await backfill(false)).toEqual({ groups: 1, rows: 1, failed: [bad] });
  expect(logged).toHaveBeenCalledTimes(1);
  expect(logged).toHaveBeenCalledWith(
    expect.stringContaining(bad),
    expect.stringContaining("unique"),
  );
  expect((await attendees()).filter((row) => row.userId === ben)).toEqual([]);

  // Once the cause is fixed, a rerun picks up only what was left.
  await t.run((ctx) => ctx.db.delete(duplicate));
  expect(await backfill(false)).toEqual({ groups: 2, rows: 1, failed: [] });
});

test("dryRun has to be given", async () => {
  const { t, users, addGroup, addEvent, attendees } = await setup();
  const groupId = await addGroup(users.ana, users.ben);
  await addEvent(groupId, users.ana);

  await expect(
    // @ts-expect-error -- dryRun is required
    t.action(internal.migrations.backfillAttendees, {}),
  ).rejects.toThrow(/dryRun/);
  expect(await attendees()).toHaveLength(1);
});

// Convex's limits for one transaction, which convex-test leaves off by default.
test.each([
  { upcoming: 200, past: 0 },
  { upcoming: 60, past: 600 },
])(
  "50 members with $upcoming upcoming and $past past events fit in one transaction",
  async ({ upcoming, past }) => {
    const t = convexTest({ schema, modules, transactionLimits: true });
    await t.run(async (ctx) => {
      const ownerId = await ctx.db.insert("users", { name: "Ana" });
      const groupId = await ctx.db.insert("groups", {
        name: "Trip",
        color: "#000000",
        ownerId,
        createdAt: NOW,
      });
      await ctx.db.insert("groupMembers", {
        groupId,
        userId: ownerId,
        joinedAt: NOW,
      });
      for (let i = 1; i < 50; i++) {
        const userId = await ctx.db.insert("users", { name: `Member ${i}` });
        await ctx.db.insert("groupMembers", { groupId, userId, joinedAt: NOW });
      }
      for (let i = 0; i < upcoming + past; i++) {
        const startUtc = i < upcoming ? NOW + DAY : NOW - DAY;
        const eventId = await ctx.db.insert("events", {
          groupId,
          type: "group_shared",
          title: "Dinner",
          isAllDay: false,
          startUtc,
          endUtc: startUtc + HOUR,
          eventTimezone: "Asia/Manila",
          createdBy: ownerId,
          createdAt: NOW,
        });
        await ctx.db.insert("eventAttendees", {
          eventId,
          userId: ownerId,
          status: "attending",
          respondedAt: NOW,
        });
      }
    });
    const backfill = (dryRun: boolean) =>
      t.action(internal.migrations.backfillAttendees, { dryRun });

    const expected = { groups: 1, rows: 49 * upcoming, failed: [] };
    expect(await backfill(true)).toEqual(expected);
    expect(await backfill(false)).toEqual(expected);
    // Every row is there now, so this reads the most.
    expect(await backfill(false)).toEqual({ ...expected, rows: 0 });
  },
  30_000,
);
