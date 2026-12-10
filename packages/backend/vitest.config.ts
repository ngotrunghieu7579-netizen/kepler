import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    {
      // Same as tsup's text loader: `import sql from "./x.sql"` gives the file as a string.
      name: "sql-as-text",
      enforce: "pre",
      load(id) {
        if (!id.endsWith(".sql")) return null;
        return `export default ${JSON.stringify(readFileSync(id, "utf8"))};`;
      },
    },
  ],
  test: {
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/setup.ts"],
    testTimeout: 20_000,
    // Gentle on the PC: unlimited workers froze it (many tests start kepler.js and open SQLite).
    maxWorkers: 4,
  },
});
