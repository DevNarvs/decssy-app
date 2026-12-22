import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Closest match to the Convex runtime, which also runs in UTC.
    environment: "edge-runtime",
    env: { TZ: "UTC" },
    include: ["tests/unit/**/*.test.ts"],
  },
});
