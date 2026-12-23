import { defineConfig } from "@playwright/test";
import "./test/quiet-windows";

// The smoke test runs the built app (`pnpm build` first): `pnpm --filter @kepler/desktop test:e2e`.
// It is kept out of `pnpm test`: Vitest only picks up `*.test.ts(x)`.
export default defineConfig({
  testDir: "test/e2e",
  testMatch: "**/*.spec.ts",
  timeout: 180_000,
  // The first window and the first search can take a few seconds on a cold start.
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: "list",
  outputDir: "test-results",
});
