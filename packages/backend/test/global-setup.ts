import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Removes the temp folders whose name starts with `prefix` and that were last changed more than
 * `olderThanMs` ago. A folder that is still locked is tried again for `waitMs`, then left.
 */
async function removeRoots(prefix: string, waitMs: number, olderThanMs = 0): Promise<void> {
  const tmp = tmpdir();
  const deadline = Date.now() + waitMs;
  for (const name of readdirSync(tmp)) {
    if (!name.startsWith(prefix)) continue;
    const root = join(tmp, name);
    while (true) {
      try {
        if (Date.now() - statSync(root).mtimeMs < olderThanMs) break;
        rmSync(root, { recursive: true, force: true });
        break;
      } catch {
        if (Date.now() >= deadline) break;
        await sleep(300);
      }
    }
  }
}

// Test files put their temporary folders under `<tmp>/kepler-test-<run>-<random>` (see setup.ts) and
// remove them when they end. A detached hook worker can still be finishing then, with a database
// open, so the run's roots are removed again here, waiting for those workers to exit. What is
// still locked after that is removed by the next run, once it has been idle for 30 minutes.
export default async function setup(): Promise<() => Promise<void>> {
  // Only folders idle for 30 minutes: a test run in another terminal is still using its own.
  await removeRoots("kepler-test-", 0, 30 * 60_000);
  const run = randomBytes(4).toString("hex");
  process.env.KEPLER_TEST_RUN = run; // the workers inherit it
  // The hook and CLI tests run the real bundle, as Claude Code would. Build it once.
  execSync("pnpm exec tsup --silent", { cwd: new URL("..", import.meta.url), stdio: "inherit" });
  return () => removeRoots(`kepler-test-${run}-`, 30_000);
}
