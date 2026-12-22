/**
 * One-time data repairs, run by hand with `npx convex run`. Everything here
 * is internal, so no client can call it.
 *
 * backfillAttendees: adds the attendee rows that members are missing on
 * upcoming events made before they joined. Each group is its own
 * transaction and rows that exist are skipped, so a run that stops halfway
 * can simply be started again. No notifications are sent, but people added
 * this way do start getting reminders for those events.
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
} from "./_generated/server";
import { addMemberToUpcomingEvents } from "./lib/attendance";

/**
 * Returns the groups that were checked, the rows that were missing from them
 * and the groups that failed. `dryRun` has no default, so nobody writes by
 * accident.
 */
export const backfillAttendees = internalAction({
  args: { dryRun: v.boolean() },
  handler: async (
    ctx,
    { dryRun },
  ): Promise<{ groups: number; rows: number; failed: Id<"groups">[] }> => {
    const now = Date.now();
    const groupIds: Id<"groups">[] = await ctx.runQuery(
      internal.migrations._listGroupIds,
      {},
    );

    let groups = 0;
    let rows = 0;
    const failed: Id<"groups">[] = [];
    for (const groupId of groupIds) {
      try {
        const missing: number | null = await ctx.runMutation(
          internal.migrations._backfillGroup,
          { groupId, now, dryRun },
        );
        if (missing === null) continue; // deleted since it was listed
        groups++;
        rows += missing;
      } catch (err: unknown) {
        // Only this group is undone; carry on with the others.
        failed.push(groupId);
        console.error(
          `[migrations] group ${groupId} failed:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
    return { groups, rows, failed };
  },
});

export const _listGroupIds = internalQuery({
  args: {},
  handler: async (ctx) => {
    const groups = await ctx.db.query("groups").collect();
    return groups.map((group) => group._id);
  },
});

/** Returns how many rows were missing, or null if the group is gone. */
export const _backfillGroup = internalMutation({
  args: { groupId: v.id("groups"), now: v.number(), dryRun: v.boolean() },
  handler: async (ctx, { groupId, now, dryRun }) => {
    if (!(await ctx.db.get(groupId))) return null;

    const members = await ctx.db
      .query("groupMembers")
      .withIndex("by_group", (q) => q.eq("groupId", groupId))
      .collect();
    // Without the Set, someone listed twice would count double on a dry run.
    const userIds = new Set(members.map((member) => member.userId));

    let missing = 0;
    for (const userId of userIds) {
      missing += await addMemberToUpcomingEvents(ctx, {
        groupId,
        userId,
        now,
        dryRun,
      });
    }
    return missing;
  },
});
