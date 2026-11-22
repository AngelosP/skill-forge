import { defineConfig } from "vitest/config";

// Offline suites only: nothing here needs Copilot credentials or network access.
// Live SDK tests live in tests/sdk-smoke and run through vitest.live.config.ts.
export default defineConfig({
  test: {
    include: [
      "tests/unit/**/*.test.ts",
      "tests/integration/**/*.test.ts",
      "tests/end-to-end/**/*.test.ts",
    ],
    environment: "node",
    testTimeout: 20_000,
    maxWorkers: 2,
  },
});
