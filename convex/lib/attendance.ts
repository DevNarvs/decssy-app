/**
 * Attendee rows for people who weren't in the group when an event was made.
 *
 * `createEvent` only adds rows for the members of that moment, and leaving a
 * group deletes them, so joining has to add the ones that are missing. No
 * notifications are sent for these.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { hasUpcomingOccurrence } from "./recurrence";

async function upcomingEvents(
  ctx: MutationCtx,
  groupId: Id<"groups">,
  now: number,
): Promise<Doc<"events">[]> {
  const events = await ctx.db
    .query("events")
    .withIndex("by_group", (q) => q.eq("groupId", groupId))
    .collect();
  return events.filter(
    (event) =>
      event.deletedAt === undefined && hasUpcomingOccurrence(event, now),
  );
}

async function addRow(
  ctx: MutationCtx,
  event: Doc<"events">,
  userId: Id<"users">,
  now: number,
): Promise<void> {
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
  let missing = 0;
  for (const event of await upcomingEvents(ctx, groupId, now)) {
    const row = await ctx.db
      .query("eventAttendees")
      .withIndex("by_event_and_user", (q) =>
        q.eq("eventId", event._id).eq("userId", userId),
      )
      .unique();
    if (row) continue;

    missing++;
    if (!dryRun) await addRow(ctx, event, userId, now);
  }
  return missing;
}

/**
 * The same for every member of the group. Reads the events once and each
 * upcoming event's attendees once, so that a large group stays within the
 * limits of one transaction.
 */
export async function addAllMembersToUpcomingEvents(
  ctx: MutationCtx,
  {
    groupId,
    now,
    dryRun,
  }: { groupId: Id<"groups">; now: number; dryRun: boolean },
): Promise<number> {
  const members = await ctx.db
    .query("groupMembers")
    .withIndex("by_group", (q) => q.eq("groupId", groupId))
    .collect();
  // Without the Set, someone listed twice would be added twice.
  const userIds = new Set(members.map((member) => member.userId));

  let missing = 0;
  for (const event of await upcomingEvents(ctx, groupId, now)) {
    const rows = await ctx.db
      .query("eventAttendees")
      .withIndex("by_event", (q) => q.eq("eventId", event._id))
      .collect();
    const rowCounts = new Map<Id<"users">, number>();
    for (const row of rows) {
      rowCounts.set(row.userId, (rowCounts.get(row.userId) ?? 0) + 1);
    }

    for (const userId of userIds) {
      const count = rowCounts.get(userId) ?? 0;
      // Joining and RSVPs read this row with `.unique()`, so report it here.
      if (count > 1) {
        throw new Error(
          `Attendee row is not unique: event ${event._id}, user ${userId}`,
        );
      }
      if (count === 1) continue;

      missing++;
      if (!dryRun) await addRow(ctx, event, userId, now);
    }
  }
  return missing;
}
