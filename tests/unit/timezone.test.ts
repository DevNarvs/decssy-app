import { expect, test } from "vitest";
import {
  isValidTimeZone,
  utcToWall,
  wallToUtc,
} from "../../convex/lib/timezone";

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

test("rejects an empty zone name", () => {
  expect(isValidTimeZone("")).toBe(false);
});

test("keeps milliseconds both ways", () => {
  const utc = at("2027-01-01T23:59:59.999+08:00");
  const wall = Date.UTC(2027, 0, 1, 23, 59, 59, 999);
  expect(utcToWall(utc, "Asia/Manila")).toBe(wall);
  expect(wallToUtc(wall, "Asia/Manila")).toBe(utc);
});

// Lord Howe shifts by only 30 minutes; Kathmandu sits at +05:45.
test.each([
  "Asia/Manila",
  "America/New_York",
  "Australia/Lord_Howe",
  "Asia/Kathmandu",
])("round-trips every half hour of 2027 in %s", (tz) => {
  const bad: string[] = [];
  const end = Date.UTC(2028, 0, 1);
  for (let t = Date.UTC(2027, 0, 1); t < end; t += 30 * 60_000) {
    const wall = utcToWall(t, tz);
    if (utcToWall(wallToUtc(wall, tz), tz) !== wall) {
      bad.push(new Date(t).toISOString());
    }
  }
  expect(bad).toEqual([]);
});
