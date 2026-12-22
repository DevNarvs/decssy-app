/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { addMemberToUpcomingEvents } from "../../convex/lib/attendance";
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
  vi.useRealTimers();
});

/** A group with its owner, an invite link, and a second user who isn't in yet. */
async function setup() {
  const t = convexTest(schema, modules);
  const { ownerId, newId, groupId } = await t.run(async (ctx) => {
    const ownerId = await ctx.db.insert("users", { name: "Ana" });
    const newId = await ctx.db.insert("users", { name: "Ben" });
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
    await ctx.db.insert("groupInvites", {
      groupId,
      token: "invite-token",
      createdBy: ownerId,
      createdAt: NOW,
      expiresAt: NOW + 7 * DAY,
      usedCount: 0,
    });
    return { ownerId, newId, groupId };
  });
  const asOwner = t.withIdentity({ subject: `${ownerId}|session` });
  const asNew = t.withIdentity({ subject: `${newId}|session` });

  /** Creating and cancelling events schedules pushes. */
  const flush = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  const createEvent = async (
    as: typeof asOwner,
    type: "group_shared" | "personal_shared",
    startUtc: number,
    recurrenceRule?: string,
  ) => {
    const eventId = await as.mutation(api.events.createEvent, {
      groupId,
      type,
      title: "Dinner",
      isAllDay: false,
      startUtc,
      endUtc: startUtc + HOUR,
      eventTimezone: "Asia/Manila",
      recurrenceRule,
    });
    await flush();
    return eventId;
  };
  const join = async () => {
    await asNew.mutation(api.invites.acceptInvite, { token: "invite-token" });
    await flush();
  };
  const rowsFor = (eventId: Id<"events">, userId = newId) =>
    t.run((ctx) =>
      ctx.db
        .query("eventAttendees")
        .withIndex("by_event_and_user", (q) =>
          q.eq("eventId", eventId).eq("userId", userId),
        )
        .collect(),
    );

  return {
    t,
    ownerId,
    newId,
    groupId,
    asOwner,
    asNew,
    flush,
    createEvent,
    join,
    rowsFor,
  };
}

test("a new member is attending an upcoming group event and can RSVP", async () => {
  const { asOwner, asNew, createEvent, join, rowsFor } = await setup();
  const eventId = await createEvent(asOwner, "group_shared", NOW + DAY);
  await join();

  expect(await rowsFor(eventId)).toMatchObject([
    { status: "attending", respondedAt: expect.any(Number) },
  ]);
  await asNew.mutation(api.rsvp.setRsvp, { eventId, status: "maybe" });
  expect(await rowsFor(eventId)).toMatchObject([{ status: "maybe" }]);
});

test("a new member is invited to an upcoming personal event and can comment", async () => {
  const { asOwner, asNew, flush, createEvent, join, rowsFor } = await setup();
  const eventId = await createEvent(asOwner, "personal_shared", NOW + DAY);
  await join();

  await asNew.mutation(api.comments.addComment, { eventId, body: "See you" });
  await flush();
  const rows = await rowsFor(eventId);
  expect(rows).toMatchObject([{ status: "invited" }]);
  expect(rows[0]?.respondedAt).toBeUndefined();
});

test("finished and cancelled events are left alone", async () => {
  const { asOwner, flush, createEvent, join, rowsFor } = await setup();
  const finished = await createEvent(asOwner, "group_shared", NOW - DAY);
  const cancelled = await createEvent(asOwner, "group_shared", NOW + DAY);
  await asOwner.mutation(api.events.cancelEvent, { eventId: cancelled });
  await flush();
  const upcoming = await createEvent(asOwner, "group_shared", NOW + DAY);
  await join();

  expect(await rowsFor(upcoming)).toHaveLength(1);
  expect(await rowsFor(finished)).toHaveLength(0);
  expect(await rowsFor(cancelled)).toHaveLength(0);
});

test("a series that started last year and never ends gets a row", async () => {
  const { asOwner, createEvent, join, rowsFor } = await setup();
  const eventId = await createEvent(
    asOwner,
    "group_shared",
    Date.parse("2026-01-05T19:00:00+08:00"),
    "FREQ=WEEKLY",
  );
  await join();

  expect(await rowsFor(eventId)).toHaveLength(1);
});

test("joining sends the new member no notifications", async () => {
  const { t, newId, asOwner, createEvent, join, rowsFor } = await setup();
  const eventId = await createEvent(asOwner, "personal_shared", NOW + DAY);
  await join();

  expect(await rowsFor(eventId)).toHaveLength(1);
  const notifications = await t.run((ctx) =>
    ctx.db
      .query("notifications")
      .withIndex("by_user_and_created", (q) => q.eq("userId", newId))
      .collect(),
  );
  expect(notifications).toHaveLength(0);
});

test("rejoining restores one attending row on the member's own event", async () => {
  const { groupId, asNew, createEvent, join, rowsFor } = await setup();
  await join();
  const eventId = await createEvent(asNew, "personal_shared", NOW + DAY);
  await asNew.mutation(api.groups.leaveGroup, { groupId });
  expect(await rowsFor(eventId)).toHaveLength(0);
  await join();

  expect(await rowsFor(eventId)).toMatchObject([{ status: "attending" }]);
});

test("the helper counts on a dry run and adds each row only once", async () => {
  const { t, newId, groupId, asOwner, createEvent, rowsFor } = await setup();
  const eventId = await createEvent(asOwner, "group_shared", NOW + DAY);
  const add = (dryRun?: boolean) =>
    t.run((ctx) =>
      addMemberToUpcomingEvents(ctx, {
        groupId,
        userId: newId,
        now: NOW,
        dryRun,
      }),
    );

  expect(await add(true)).toBe(1);
  expect(await rowsFor(eventId)).toHaveLength(0);
  expect(await add()).toBe(1);
  expect(await add()).toBe(0);
  expect(await rowsFor(eventId)).toHaveLength(1);
});
