/**
 * Find Free Day — search for time slots where a chosen subset of group
 * members are all (or mostly) free.
 *
 * Algorithm:
 * 1. Generate candidate slot start times every 30 min within the
 *    requested time-of-day windows across the date range, in the
 *    searcher's time zone. All-day mode generates one candidate per date.
 * 2. For each current group member in `includeUserIds`, materialize their
 *    busy intervals from events they're attending/maybe/invited to
 *    (recurring expanded).
 * 3. For each candidate, count members with no overlap during the slot.
 * 4. Sort by (freeCount desc, startUtc asc), return top 20.
 */
import { v } from "convex/values";
import { query } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { getAuthUserId } from "@convex-dev/auth/server";
import { buildCandidateSlots } from "./lib/freeSlots";
import { expandOccurrences } from "./lib/recurrence";
import { isValidTimeZone } from "./lib/timezone";

const MAX_RESULTS = 20;
const MAX_RANGE_MS = 365 * 24 * 60 * 60 * 1000;

export const findFreeSlots = query({
  args: {
    groupId: v.id("groups"),
    rangeStart: v.number(),
    rangeEnd: v.number(),
    durationMinutes: v.number(), // 0 = all-day search
    timeOfDayFilters: v.array(
      v.union(
        v.literal("morning"),
        v.literal("afternoon"),
        v.literal("evening"),
      ),
    ),
    includeUserIds: v.array(v.id("users")),
    // The searcher's IANA zone. Optional: installed apps don't send it until
    // they refresh.
    timezone: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const callerId = await getAuthUserId(ctx);
    if (callerId === null) return null;
    const membership = await ctx.db
      .query("groupMembers")
      .withIndex("by_group_and_user", (q) =>
        q.eq("groupId", args.groupId).eq("userId", callerId),
      )
      .unique();
    if (!membership) return null;

    // Only current members can be searched; the ids come from the client.
    const members = await ctx.db
      .query("groupMembers")
      .withIndex("by_group", (q) => q.eq("groupId", args.groupId))
      .collect();
    const requested = new Set(args.includeUserIds);
    const userIds = members
      .map((m) => m.userId)
      .filter((uid) => requested.has(uid));

    if (userIds.length === 0) return [];
    if (args.rangeEnd - args.rangeStart > MAX_RANGE_MS) {
      throw new Error("Range too large — pick a window within 1 year");
    }
    if (args.rangeEnd <= args.rangeStart) {
      throw new Error("End must be after start");
    }

    // Step 1: candidate slot generation, on the searcher's clock.
    const caller = await ctx.db.get(callerId);
    const timezone =
      [args.timezone, caller?.timezone].find(
        (tz) => tz !== undefined && isValidTimeZone(tz),
      ) ?? "UTC";
    const candidates = buildCandidateSlots({
      rangeStart: args.rangeStart,
      rangeEnd: args.rangeEnd,
      durationMinutes: args.durationMinutes,
      timeOfDayFilters: args.timeOfDayFilters,
      timezone,
    });
    const firstSlot = candidates.at(0);
    const lastSlot = candidates.at(-1);
    if (!firstSlot || !lastSlot) return [];

    // Step 2: build busy intervals per user.
    const busyByUser = new Map<string, Array<{ start: number; end: number }>>();
    for (const uid of userIds) busyByUser.set(uid.toString(), []);

    const groupEvents = await ctx.db
      .query("events")
      .withIndex("by_group", (q) => q.eq("groupId", args.groupId))
      .collect();

    for (const e of groupEvents) {
      if (e.deletedAt !== undefined) continue;
      // Up to the last slot's end, which can be past the end of the range.
      const occurrences = expandOccurrences(e, firstSlot.start, lastSlot.end);
      if (occurrences.length === 0) continue;

      const attendees = await ctx.db
        .query("eventAttendees")
        .withIndex("by_event", (q) => q.eq("eventId", e._id))
        .collect();

      for (const a of attendees) {
        if (a.status === "declined") continue;
        const list = busyByUser.get(a.userId.toString());
        if (!list) continue;
        for (const occ of occurrences) {
          list.push({ start: occ.startUtc, end: occ.endUtc });
        }
      }
    }

    // Step 3: score each candidate.
    const scored: Array<{
      start: number;
      end: number;
      freeCount: number;
      busyUserIds: Id<"users">[];
    }> = [];

    for (const c of candidates) {
      const busyUserIds: Id<"users">[] = [];
      for (const uid of userIds) {
        const list = busyByUser.get(uid.toString()) ?? [];
        const conflict = list.some(
          (b) => b.start < c.end && b.end > c.start,
        );
        if (conflict) busyUserIds.push(uid);
      }
      scored.push({
        start: c.start,
        end: c.end,
        freeCount: userIds.length - busyUserIds.length,
        busyUserIds,
      });
    }

    scored.sort((a, b) => {
      if (b.freeCount !== a.freeCount) return b.freeCount - a.freeCount;
      return a.start - b.start;
    });

    // Step 4: hydrate names for the top results.
    const top = scored.slice(0, MAX_RESULTS);
    const userById = new Map<string, Doc<"users">>();
    for (const uid of userIds) {
      const u = await ctx.db.get(uid);
      if (u) userById.set(uid.toString(), u);
    }

    return top.map((s) => ({
      start: s.start,
      end: s.end,
      freeCount: s.freeCount,
      totalCount: userIds.length,
      busyNames: s.busyUserIds.map(
        (uid) =>
          userById.get(uid.toString())?.name ??
          userById.get(uid.toString())?.email ??
          "Anonymous",
      ),
    }));
  },
});
