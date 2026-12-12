// One line in <data folder>\logs\<file>, for the calls main makes itself (update checks, the usage
// count). Same line format as the back end's logs (logs.ts), so What leaves this PC reads
// network.log as it is.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export function appendLog(dataDir: string, file: string, line: string): void {
  try {
    const dir = join(dataDir, "logs");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, file), `${new Date().toISOString()} ${line}\n`);
  } catch {
    // A missing log line is better than a failed call.
  }
}
