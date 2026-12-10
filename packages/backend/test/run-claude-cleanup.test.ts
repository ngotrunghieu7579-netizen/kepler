import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

// A locked file (EBUSY/EPERM on Windows) must not turn a finished run into a thrown error.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    rmSync: () => {
      throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
    },
  };
});

import { openStore } from "../src/db/open.js";
import { runClaude } from "../src/summarize/run-claude.js";
import { KEPLER_JS } from "./cli.js";
import { freshDataDir } from "./helpers.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));

describe("runClaude cleanup", () => {
  it("keeps the outcome when deleting the per-run files fails", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    const out = await runClaude({
      store,
      sessionId: "sess-1",
      stdin: "x",
      config: {
        model: "haiku",
        idleHours: 2,
        maxChars: 1,
        backlogGapSeconds: 1,
        timeoutMs: 20_000,
      },
      env: { ...process.env, KEPLER_CLAUDE_BIN: FAKE, FAKE_CLAUDE_MODE: "noop" },
      keplerScript: KEPLER_JS,
    });
    store.close();
    expect(out).toEqual({ kind: "ok" });
  });
});
