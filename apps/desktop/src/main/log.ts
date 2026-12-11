// The app's own log, <data>\logs\app.log: what main and the back-end host report, so the reason a
// packaged app (which has no console) went wrong is kept. Size-capped: at MAX_BYTES the file moves
// to app.1.log (and app.1.log to app.2.log), so the last three are kept.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";

export const LOG_FILE = "app.log";
export const MAX_BYTES = 1024 * 1024;
const KEEP = 3;

export interface AppLog {
  readonly dir: string;
  write(line: string): void;
  /** The last `n` lines, oldest first, across the current file and the one before it. */
  tail(n: number): string[];
}

export function logsDir(dataDir: string): string {
  return join(dataDir, "logs");
}

function rotated(dir: string, n: number): string {
  return join(dir, n === 0 ? LOG_FILE : LOG_FILE.replace(/\.log$/, `.${n}.log`));
}

/** Moves app.log aside when it is over `maxBytes`. Never throws. */
export function rotateIfFull(dir: string, maxBytes = MAX_BYTES): void {
  try {
    const current = rotated(dir, 0);
    if (!existsSync(current) || statSync(current).size < maxBytes) return;
    rmSync(rotated(dir, KEEP - 1), { force: true });
    for (let n = KEEP - 2; n >= 0; n--) {
      if (existsSync(rotated(dir, n))) renameSync(rotated(dir, n), rotated(dir, n + 1));
    }
  } catch {
    // A log that can't rotate keeps growing a little; never worth failing for.
  }
}

export function createLog(dataDir: string, maxBytes = MAX_BYTES): AppLog {
  const dir = logsDir(dataDir);
  return {
    dir,
    write(line) {
      try {
        mkdirSync(dir, { recursive: true });
        rotateIfFull(dir, maxBytes);
        const text = line.replace(/\s+$/, "");
        appendFileSync(rotated(dir, 0), `${new Date().toISOString()} ${text}\n`);
      } catch {
        // A missing log line is better than a dead app.
      }
    },
    tail(n) {
      const lines: string[] = [];
      for (const k of [1, 0]) {
        try {
          lines.push(...readFileSync(rotated(dir, k), "utf8").split(/\r?\n/).filter(Boolean));
        } catch {
          // No such file yet.
        }
      }
      return lines.slice(-n);
    },
  };
}
