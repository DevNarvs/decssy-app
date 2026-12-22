# Plan 11: Security Upgrades and Scheduling Fixes

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the known critical dependency holes, then make Find Free Day, recurring events and new-member RSVPs behave as the PRD says.

**Architecture:** Date logic moves into small pure helpers under `convex/lib/` that do wall-clock arithmetic in a named time zone, so it can be unit tested. Joining a group and repairing old data share one helper that adds missing attendee rows. No schema changes.

**Tech stack:** Next.js 16, Convex, Convex Auth v1, rrule, Vitest + convex-test (new).

**Spec:** [PRD.md](../PRD.md) §4.3 (new members), §11 (Find Free Day), §14 (time zones).

## Decisions

Approved by Narvs on 2026-12-22:

- New members are added to upcoming `group_shared` events as `attending` and upcoming `personal_shared` events as `invited`. No notifications are sent for these.
- Existing members get a one-time repair with a dry run. Narvs runs it on production.
- Scope is security plus bugs 1–4. Everything else is under "Out of scope".

Defaults chosen in this plan:

- Stay on Convex Auth v1 (`0.0.100`, its patched line). Version 2 is a migration and is not needed for the fixes.
- Find Free Day windows use the searcher's browser time zone (PRD §11.3).
- A monthly event on the 31st still skips shorter months. This is standard RRULE behavior.

## Global constraints

- Exact versions: `next@16.5.3`, `eslint-config-next@16.5.3`, `convex@^1.52.0`, `@convex-dev/auth@^0.0.100`, `@auth/core@^0.41.3`, `sharp@^0.35.6`, `vitest@^5.1.2`, `convex-test@^0.0.76`, `@types/node@^22`.
- Vitest 5 needs Node `^22.12.0`, `^24` or `>=26`.
- Read the relevant guide in `node_modules/next/dist/docs/` before changing Next.js code (AGENTS.md).
- New Convex function arguments must be optional. Installed PWAs keep calling with the old arguments until refreshed.
- Lint already fails with 31 errors in app code. Do not add new ones.
- Never run a command with `--prod`, `npx convex deploy` or `git push` without Narvs' go-ahead.

## Review focus

1. **One event with an invalid time zone** (`"Foo/Bar"` passes today's regex) must not break the calendar for the whole group. Pinned in Tasks 2 and 3.
2. **Searching "today" in the evening** must not return times that have already passed. Pinned in Task 4.
3. **Days when clocks change** must give one correct slot per day, including the 23-hour day. Pinned in Tasks 2 and 4.
4. **Someone who leaves and rejoins** must get one attendee row per event, and `attending` on events they created. Pinned in Task 5.
5. **An end date before the start date, or in the past,** must show a message instead of crashing the Find page. Pinned in Task 4.

## Files

| File | Change |
|---|---|
| `package.json`, `package-lock.json` | Upgrades, `test` script |
| `vitest.config.mts` | New: unit test setup |
| `convex/lib/timezone.ts` | New: wall-clock and UTC conversion |
| `convex/lib/recurrence.ts` | Expand in the event's time zone; include events in progress |
| `convex/lib/freeSlots.ts` | New: candidate slot generation |
| `convex/lib/attendance.ts` | New: add missing attendee rows |
| `convex/findfree.ts`, `convex/events.ts`, `convex/invites.ts` | Use the helpers |
| `convex/migrations.ts` | New: one-time repair |
| `components/find/FindFreeForm.tsx`, `components/find/FreeSlotCard.tsx` | Send time zone, block bad ranges, 23-hour days |
| `tests/unit/*.test.ts` | New |

---

### Task 1: Security upgrades (ships on its own, first)

**Files:** Modify `package.json`, `package-lock.json`, `README.md` (Node version line).

Trialed in a scratch copy: the type check and build pass, lint errors stay at 31, and the production audit reports 0 vulnerabilities. Sign-in was not tested there because it needs a live backend.

- [x] **Step 1: Create the branch** `fix/security-upgrades`.
- [x] **Step 2: Install**

```bash
npm install --save-exact next@16.5.3
npm install convex@^1.52.0 @convex-dev/auth@^0.0.100 @auth/core@^0.41.3
npm install -D --save-exact eslint-config-next@16.5.3
npm install -D sharp@^0.35.6 @types/node@^22
npm audit fix
```

- [x] **Step 3: Check**

Run: `npm audit`, `npx tsc --noEmit`, `npm run build`
Expected: 0 vulnerabilities, no type errors, build completes. A "middleware is deprecated" warning is expected.

- [x] **Step 4: Check icon generation.** Run `npm run gen:icons`. Expected: it finishes without error. Restore the icon files afterwards with `git checkout -- public app`, after confirming with `git status` that only generated icons changed.
- [ ] **Step 5: Check auth on the dev deployment** (`npx convex dev` plus `npm run dev`): sign up with a password, sign out and in, reset the password (the code prints in the Convex log if Resend is not set up), sign in with Google, and sign in with an account created before the upgrade.
- [x] **Step 6: Update the README** prerequisite to `Node.js 22.12 or newer`.
- [x] **Step 7: Commit** `fix(security): upgrade next, convex and convex auth`.
- [ ] **Step 8: Release (Narvs).** The auth code runs on Convex, so pushing to Vercel alone does not apply the auth fix. In this order:
  1. In Vercel, open Settings > Node.js Version and set 22.x or 24.x. `convex@1.52` needs Node 22 or newer.
  2. Merge into `main` locally, confirm `git status` is clean, and run `npm ci`. `npx convex deploy` ships the local folder, not a commit.
  3. Run `npx convex deploy`. The current live site keeps working with the new backend.
  4. Check password and Google sign-in on the live site.
  5. Push `main` and the `v1.1.1` tag. Confirm that Vercel's production deployment is on the new commit, then repeat the sign-in checks.
  6. In the Convex production dashboard, look for past spikes in `auth:signIn` calls, which would suggest password or code guessing.

**Rollback:** in Vercel, promote the previous deployment. For Convex, check out `v1.1.0`, run `npm ci`, then `npx convex deploy`; this reopens the auth holes, so prefer fixing forward. The auth tables are unchanged, so no data rollback is needed.

---

### Task 2: Test setup and time zone helpers

**Files:** Create `vitest.config.mts`, `convex/lib/timezone.ts`, `tests/unit/timezone.test.ts`. Modify `package.json`, `convex/events.ts`.

**Interfaces — produces:**

```ts
export function isValidTimeZone(tz: string): boolean;
/** UTC instant -> the zone's wall clock, encoded as if it were UTC. */
export function utcToWall(utcMs: number, tz: string): number;
/** Inverse. Skipped times move forward; repeated times use the first. */
export function wallToUtc(wallMs: number, tz: string): number;
```

- [x] **Step 1: Create the branch** `fix/scheduling` from the updated `main`.
- [x] **Step 2: Set up Vitest.** Run `npm install -D vitest@^5.1.2 convex-test@^0.0.76 @edge-runtime/vm`. Add the script `"test": "vitest run"`. Config: `environment: "edge-runtime"`, `include: ["tests/unit/**/*.test.ts"]`, `env: { TZ: "UTC" }` to match Convex.
- [x] **Step 3: Write the failing tests**

```ts
const at = (iso: string) => Date.parse(iso);

test("converts Manila midnight both ways", () => {
  const utc = at("2027-01-01T00:00:00+08:00");
  expect(utcToWall(utc, "Asia/Manila")).toBe(Date.UTC(2027, 0, 1));
  expect(wallToUtc(Date.UTC(2027, 0, 1), "Asia/Manila")).toBe(utc);
});
test("moves a skipped time forward", () => {
  expect(wallToUtc(Date.UTC(2027, 2, 14, 2, 30), "America/New_York"))
    .toBe(at("2027-03-14T03:30:00-04:00"));
});
test("uses the first of two repeated times", () => {
  expect(wallToUtc(Date.UTC(2027, 10, 7, 1, 30), "America/New_York"))
    .toBe(at("2027-11-07T01:30:00-04:00"));
});
test("validates zone names", () => {
  expect(isValidTimeZone("Asia/Manila")).toBe(true);
  expect(isValidTimeZone("UTC")).toBe(true);
  expect(isValidTimeZone("Foo/Bar")).toBe(false);
});
```

- [x] **Step 4: Run `npm test`.** Expected: FAIL, module not found.
- [x] **Step 5: Implement.** Use `Intl.DateTimeFormat(...).formatToParts` with `hourCycle: "h23"`, one cached formatter per zone, and keep the milliseconds. The inverse needs this algorithm:

```ts
const DAY = 86_400_000;
const offset = (utc: number) => utcToWall(utc, tz) - utc;
const before = wallMs - offset(wallMs - DAY);
const after = wallMs - offset(wallMs + DAY);
if (utcToWall(before, tz) === wallMs) return before;
if (utcToWall(after, tz) === wallMs) return after;
return before; // skipped time
```

- [x] **Step 6: Use it in `validate()`** in `convex/events.ts`: replace `TZ_PATTERN` with `isValidTimeZone`, keeping the message `Invalid IANA timezone`.
- [x] **Step 7: Run `npm test`.** Expected: PASS.
- [ ] **Step 8: Confirm the live runtime agrees.** (Passed on a local Convex backend on 2026-12-22; repeat on the cloud dev deployment.) I found no official Convex statement on `Intl` time zone support. On the dev deployment, create one event in `Asia/Manila` (expect success), then call `events:createEvent` from the Convex dashboard, acting as that user, with `eventTimezone: "Foo/Bar"` (expect `Invalid IANA timezone`). If the Manila event is rejected, stop and report: the helper would need a time zone library.
- [x] **Step 9: Commit** `test: add unit tests and time zone helpers`.

---

### Task 3: Recurring and in-progress events (bugs 2 and 3)

**Files:** Modify `convex/lib/recurrence.ts`, `convex/events.ts` (`listUpcomingEventsInGroup`). Test: `tests/unit/recurrence.test.ts`.

**Interfaces**
- Consumes: Task 2 helpers.
- Produces:

```ts
export function expandOccurrences(
  event: Doc<"events">, rangeStart: number, rangeEnd: number, maxOccurrences?: number,
): Doc<"events">[];
export function hasUpcomingOccurrence(event: Doc<"events">, now: number): boolean;
```

An occurrence is in range when `start <= rangeEnd && (start >= rangeStart || end > rangeStart)`.

- [x] **Step 1: Write the failing tests.** `ev()` builds a partial event; `starts()` returns the `startUtc` values as ISO strings in the event's zone.

| Test | Input | Expected starts |
|---|---|---|
| monthly on the 1st, Manila | all-day from 2027-01-01, `FREQ=MONTHLY`, range to 2027-12-31 | midnight on the 1st of all 12 months |
| weekly across a clock change | New York, Mon 2027-03-01 19:00, `FREQ=WEEKLY`, 28 days | 19:00 local on Mar 1, 8, 15, 22, 29 |
| end date is local | Manila all-day daily from 2027-01-01, `UNTIL=20270103T235959Z` | Jan 1, 2, 3 |
| trip in progress | Manila, 5 days from 2027-01-01 09:00, range from 2027-01-03 | the trip, with its original start |
| recurring overnight event in progress | Manila daily 22:00–02:00, range starts at 01:00 | includes the previous evening's occurrence |
| ended exactly at range start | one-off with `endUtc === rangeStart` | none |
| invalid zone | weekly event, `eventTimezone: "Foo/Bar"` | does not throw; repeats in UTC |
| cap | daily event, 1-year range, `maxOccurrences: 5` | exactly the first 5 |

Also test `hasUpcomingOccurrence`: `true` for a one-off in progress and for an old weekly event without an end; `false` for a finished one-off and for a series whose `UNTIL` has passed.

- [x] **Step 2: Run `npm test`.** Expected: the new tests FAIL.
- [x] **Step 3: Implement.** Build the rule with `dtstart = new Date(utcToWall(event.startUtc, tz))`, where `tz` is the event's zone or `"UTC"` if invalid. Query wall-clock time from `utcToWall(rangeStart - duration, tz) - 1 day` to `utcToWall(rangeEnd, tz) + 1 day`, convert each result with `wallToUtc`, then apply the range rule above. Pass an iterator to `rule.between` so it stops once `maxOccurrences` matches are kept. Keep the fallback that treats a malformed rule as a one-off.
- [x] **Step 4: Pass `limit ?? 5` as `maxOccurrences`** in `listUpcomingEventsInGroup`. Expanding a daily event over that query's 1-year window took about 10 ms per event in a prototype, which would add up in a busy group.
- [x] **Step 5: Run `npm test`.** Expected: PASS.
- [x] **Step 6: Commit** `fix: expand recurring events in their own time zone`.

Behavior changes: existing recurring events move to their correct times without a data change, and a group's upcoming list now includes events happening right now.

---

### Task 4: Find Free Day (bug 1)

**Files:** Create `convex/lib/freeSlots.ts`. Modify `convex/findfree.ts`, `components/find/FindFreeForm.tsx`, `components/find/FreeSlotCard.tsx`. Test: `tests/unit/freeSlots.test.ts`, `tests/unit/findfree.test.ts`.

**Interfaces**
- Consumes: Task 2 helpers, Task 3 `expandOccurrences`.
- Produces:

```ts
export type TimeOfDay = "morning" | "afternoon" | "evening";
export function buildCandidateSlots(args: {
  rangeStart: number; rangeEnd: number; durationMinutes: number;
  timeOfDayFilters: TimeOfDay[]; timezone: string;
}): Array<{ start: number; end: number }>;
```

`findFreeSlots` gains `timezone: v.optional(v.string())`. `FindFreeFormValues` gains `timezone: string`.

- [x] **Step 1: Write the failing slot tests**

| Test | Input | Expected |
|---|---|---|
| Manila evening | 2027-01-03, 60 min, evening | 9 slots; first starts 17:00+08:00, last starts 21:00+08:00 |
| Manila all day | 2027-01-03 to 2027-01-04, duration 0 | 2 slots, each from midnight to midnight, Manila time |
| 23-hour day | New York 2027-03-14, duration 0 | 1 slot, 23 hours long |
| range across a clock change | New York 2027-03-13 to 2027-03-15, 60 min, evening | 27 slots; each day's first starts at 17:00 local |
| already past | Manila 2027-01-03, `rangeStart` 19:10, 60 min, evening | first slot starts 19:30 |

- [x] **Step 2: Write the failing query tests** with `convexTest(schema, import.meta.glob("../../convex/**/*.*s"))` and `t.withIdentity({ subject: `${userId}|session` })`:
  - Two Manila members, group event 2027-01-03 18:00–19:00. An evening 60-minute search returns 17:00 with `freeCount` 2, and 18:00 with `freeCount` 0.
  - Passing a non-member's id in `includeUserIds` leaves them out: `totalCount` counts members only, and their name never appears.
  - Omitting `timezone` uses the caller's saved `users.timezone`.
- [x] **Step 3: Run `npm test`.** Expected: the new tests FAIL.
- [x] **Step 4: Implement `buildCandidateSlots`.** Step through wall-clock days from the day containing `rangeStart` and convert each slot start with `wallToUtc`. A timed slot ends at start + duration; an all-day slot ends at the next local midnight. Drop slots with `start < rangeStart` or `start >= rangeEnd`. Keep the existing windows (8–12, 12–17, 17–22) and the 30-minute step.
- [x] **Step 5: Use it in `findFreeSlots`.** The zone is the first valid one of `args.timezone`, the caller's `timezone`, `"UTC"`. Filter `includeUserIds` to current group members before searching.
- [x] **Step 6: Update the form.** Send `Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"`. For timed searches, use the later of the start date's midnight and now as `rangeStart`. If `rangeEnd <= rangeStart`, do not submit; show `Pick an end date that's today or later, and not before the start date.` in a `role="alert"` box styled like the one in `EventCreateForm`.
- [x] **Step 7: Update `FreeSlotCard`** so 23 hours or longer counts as all day (`>=` instead of `>`).
- [x] **Step 8: Run `npm test` and `npx tsc --noEmit`.** Expected: PASS.
- [x] **Step 9: Check in the app** (done on a local Convex backend instead of the dev deployment): an evening search shows times from 5pm to 10pm, and an end date before the start date shows the message.
- [x] **Step 10: Commit** `fix: search free times in the searcher's time zone`.

---

### Task 5: New members can RSVP (bug 4)

**Files:** Create `convex/lib/attendance.ts`. Modify `convex/invites.ts` (`acceptInvite`). Test: `tests/unit/attendance.test.ts`.

**Interfaces**
- Consumes: Task 3 `hasUpcomingOccurrence`.
- Produces:

```ts
/** Adds missing attendee rows on the group's upcoming events. Returns how many were missing. */
export async function addMemberToUpcomingEvents(
  ctx: MutationCtx,
  args: { groupId: Id<"groups">; userId: Id<"users">; now: number; dryRun?: boolean },
): Promise<number>;
```

- [x] **Step 1: Write the failing tests.** Each creates events, then has a second user accept an invite. Use `vi.useFakeTimers()` and `t.finishAllScheduledFunctions(vi.runAllTimers)`, because creating events schedules pushes.
  - Upcoming `group_shared` event: status `attending`, and `setRsvp` to `maybe` succeeds.
  - Upcoming `personal_shared` event: status `invited`, `respondedAt` undefined, and `addComment` succeeds.
  - Finished and cancelled events: no row.
  - Weekly event that started last year with no end: a row is added.
  - The new member has 0 notifications after joining.
  - A member who created an event, left and rejoined has exactly 1 row on it, with status `attending`.
- [x] **Step 2: Run `npm test`.** Expected: FAIL with `You're not on this event's invite list`.
- [x] **Step 3: Implement the helper.** Skip deleted events, events without an upcoming occurrence, and events where the user already has a row. Status is `attending` with `respondedAt: now` for `group_shared` events or the event's creator, otherwise `invited`. With `dryRun`, count without inserting.
- [x] **Step 4: Call it in `acceptInvite`** right after the `groupMembers` insert.
- [x] **Step 5: Run `npm test`.** Expected: PASS.
- [x] **Step 6: Commit** `fix: add new members to upcoming events`.

---

### Task 6: One-time repair for existing members

**Files:** Create `convex/migrations.ts`. Test: `tests/unit/migrations.test.ts`.

**Interfaces**
- Consumes: Task 5 `addMemberToUpcomingEvents`.
- Produces: `internal.migrations.backfillAttendees`, an internal action with args `{ dryRun: boolean }` returning `{ groups: number; rows: number; failed: Id<"groups">[] }`. It lists the group ids with an internal query, then runs one internal mutation per group so each group is its own transaction.

- [x] **Step 1: Write the failing test.** One group with 2 members and 1 upcoming event that has only the creator's row. A dry run returns `{ groups: 1, rows: 1 }` and adds nothing. A real run returns the same and adds 1 row. A second real run returns `rows: 0`.
- [x] **Step 2: Run `npm test`.** Expected: FAIL.
- [x] **Step 3: Implement** and rerun `npm test`. Expected: PASS.
- [ ] **Step 4: Run it on the dev deployment** (Git Bash): `npx convex run migrations:backfillAttendees '{"dryRun": true}'`, then with `false`, then with `true` again. Expected: the last run reports `rows: 0`.
- [x] **Step 5: Commit** `feat: add one-time attendee repair`.

---

### Added during the run: limit repeat rules

A security check of Task 5 showed that a crafted `recurrenceRule` could stall every query for a group, and now joining it too.

- [x] `createEvent` accepts only the rules the repeat picker sends: `FREQ=DAILY|WEEKLY|MONTHLY|YEARLY`, with an optional `UNTIL`.
- [x] Event dates must be between 1970 and 2100, and repeating events can last up to 31 days.
- [x] Stored rows outside these limits are treated as one-off events.
- [x] Daily and weekly rules are searched from just before the range, not from the series start.
- [x] After the branch review: list queries leave out the description and location, the repair reads each group's data once, and the create form explains the date limits.

---

### Task 7: Release v1.1.2

Task 1 ships as v1.1.1, using the changelog's release steps.

- [x] **Step 1: Full check.** Run `npm test`, `npx tsc --noEmit`, `npm run build` and `npx eslint app components convex lib tests middleware.ts`. Expected: everything passes except lint, which reports no more than the existing 31 errors.
- [x] **Step 2: Update `CHANGELOG.md`** under `### Fixed` and set the version to `1.1.2`. Commit `chore(release): v1.1.2`.
- [ ] **Step 3: Deploy (Narvs), in this order.** Run `npx convex deploy`, then push. The backend accepts old clients, so this order is safe.
- [ ] **Step 4: Repair production (Narvs).** Take a backup with `npx convex export --prod --path <folder outside the repo>`; it contains user data, so keep it private. Then run:

```bash
npx convex run --prod migrations:backfillAttendees '{"dryRun": true}'
npx convex run --prod migrations:backfillAttendees '{"dryRun": false}'
```

These are Git Bash commands; in PowerShell write the argument as `'{\"dryRun\": true}'`. Continue to the second command only if the first prints `"failed": []` and its count looks reasonable. A group in `failed` was left unchanged; the reason is in the logs. The second run must print `"failed": []` too. People added this way start getting reminders for those events.

- [ ] **Step 5: Check production.** Find a free evening, open a recurring event, and RSVP as a member who joined late.

**If something goes wrong:** redeploy the previous tag to Convex and Vercel. For v1.1.2 the added attendee rows are harmless to the old code. Going back past v1.1.1 reopens the security holes.

---

## Out of scope (second plan)

- No screen for editing events, although `updateEvent` exists.
- Events are stuck when their creator leaves the group, and the creator can still change them through the API.
- "Just me" is missing for people who join or create a group before first opening the calendar.
- Deleting a group leaves share links, reminders and mutes behind.
- Deleting an account leaves its `authRateLimits` rows, which can include the person's email.
- The new "too many failed attempts" sign-up error has no friendly message in `AuthForm.tsx`.
- `.ics` exports of timed recurring events still repeat in UTC, so other calendar apps can show the wrong day or hour.
- "Create event" from a free slot does not pre-fill the form (PRD §11.4).
- No limit on how many events a member can create, so a flood of them can still slow a group down or stop reminders for everyone.
- Only the creator can cancel an event, even after they were removed from the group.
- All-day repeats end an hour late or early when the clocks change (not in Manila), and so do one-off all-day events from the create form.
- The month view asks for only the first 6 days of the next month, so later days in its last row show no events.
- An all-day search with a past start date still lists past days.
- An all-day event stored with an invalid time zone still breaks `EventTimeDisplay`.
- Repeats of one event share a list key on the group page.
- The 31 lint errors, CI, renaming `middleware.ts` to `proxy.ts`, and the reminder job's full table scan.
