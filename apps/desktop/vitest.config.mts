import { defineConfig } from "vitest/config";

// Vitest 5 has no environmentMatchGlobs: two projects pick the environment by file extension.
// `*.test.ts` stays in node (the main process, the files and the CSS); `*.test.tsx` is the
// renderer and runs in jsdom.
const shared = { setupFiles: ["./test/setup.ts"] };

export default defineConfig({
  test: {
    // Gentle on the PC: unlimited workers froze it.
    maxWorkers: 4,
    projects: [
      { test: { ...shared, name: "node", include: ["test/**/*.test.ts"], environment: "node" } },
      { test: { ...shared, name: "jsdom", include: ["test/**/*.test.tsx"], environment: "jsdom" } },
    ],
  },
});
