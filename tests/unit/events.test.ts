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
  return { createEvent };
}

test("createEvent rejects an unknown time zone", async () => {
  const { createEvent } = await setup();
  await expect(createEvent("Foo/Bar")).rejects.toThrow("Invalid IANA timezone");
});

test("createEvent accepts Asia/Manila", async () => {
  const { createEvent } = await setup();
  await expect(createEvent("Asia/Manila")).resolves.toBeTruthy();
});
