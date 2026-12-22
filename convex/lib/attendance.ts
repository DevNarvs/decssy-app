/**
 * Attendee rows for people who weren't in the group when an event was made.
 *
 * `createEvent` only adds rows for the members of that moment, and leaving a
 * group deletes them, so joining has to add the ones that are missing. No
 * notifications are sent for these.
 */
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { hasUpcomingOccurrence } from "./recurrence";

/** Adds missing attendee rows on the group's upcoming events. Returns how many were missing. */
export async function addMemberToUpcomingEvents(
  ctx: MutationCtx,
  {
    groupId,
    userId,
    now,
    dryRun = false,
  }: {
    groupId: Id<"groups">;
    userId: Id<"users">;
    now: number;
    dryRun?: boolean;
  },
): Promise<number> {
  const events = await ctx.db
    .query("events")
    .withIndex("by_group", (q) => q.eq("groupId", groupId))
    .collect();

  let missing = 0;
  for (const event of events) {
    if (event.deletedAt !== undefined) continue;
    if (!hasUpcomingOccurrence(event, now)) continue;

    const row = await ctx.db
      .query("eventAttendees")
      .withIndex("by_event_and_user", (q) =>
        q.eq("eventId", event._id).eq("userId", userId),
      )
      .unique();
    if (row) continue;

    missing++;
    if (dryRun) continue;

    // Same statuses createEvent gives: group events and your own are a yes.
    const attending =
      event.type === "group_shared" || event.createdBy === userId;
    await ctx.db.insert("eventAttendees", {
      eventId: event._id,
      userId,
      status: attending ? "attending" : "invited",
      respondedAt: attending ? now : undefined,
    });
  }
  return missing;
}
