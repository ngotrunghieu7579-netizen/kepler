import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// Every temporary folder a test file makes goes under one per-file root, removed when the file
// ends. os.tmpdir() reads these variables each time it is called.
const root = mkdtempSync(join(tmpdir(), "kepler-test-"));
for (const name of ["TEMP", "TMP", "TMPDIR"]) process.env[name] = root;

const removeRoot = (): void => {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {}
};
afterAll(removeRoot);
process.on("exit", removeRoot);
