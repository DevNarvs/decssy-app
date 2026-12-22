/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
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
  const createEvent = (eventTimezone: string) =>
    asUser.mutation(api.events.createEvent, {
      groupId,
      type: "group_shared",
      title: "Dinner",
      isAllDay: false,
      startUtc: Date.UTC(2027, 0, 1, 10),
      endUtc: Date.UTC(2027, 0, 1, 11),
      eventTimezone,
    });
  return { asUser, groupId, createEvent };
}

test("createEvent rejects an unknown time zone", async () => {
  const { createEvent } = await setup();
  await expect(createEvent("Foo/Bar")).rejects.toThrow("Invalid IANA timezone");
});

test("createEvent accepts Asia/Manila", async () => {
  const { createEvent } = await setup();
  await expect(createEvent("Asia/Manila")).resolves.toBeTruthy();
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
