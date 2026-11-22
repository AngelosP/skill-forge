import { defineConfig } from "vitest/config";

// Opt-in live tests: they start real Copilot runtimes and sessions, need an
// authenticated Copilot account, and consume model usage. Run with `npm run test:live`.
export default defineConfig({
  test: {
    include: ["tests/sdk-smoke/**/*.test.ts"],
    environment: "node",
    env: { SKILLFORGE_LIVE: "1" },
    testTimeout: 240_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    maxWorkers: 1,
  },
});
