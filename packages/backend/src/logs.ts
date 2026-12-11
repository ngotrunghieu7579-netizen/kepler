import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Logs are capped as main caps app.log (G-12, G-30): past MAX_LOG_BYTES, network.log moves to
 * network.1.log and network.1.log to network.2.log, so the last three files are kept.
 */
const MAX_LOG_BYTES = 1024 * 1024;
const KEEP = 3;

/** network.log, network.1.log, network.2.log. */
function rotated(path: string, n: number): string {
  return n === 0 ? path : path.replace(/(\.log)?$/, (ext) => `.${n}${ext}`);
}

function rotateIfFull(path: string): void {
  try {
    if (statSync(path).size < MAX_LOG_BYTES) return;
    rmSync(rotated(path, KEEP - 1), { force: true });
    for (let n = KEEP - 2; n >= 0; n--) {
      if (existsSync(rotated(path, n))) renameSync(rotated(path, n), rotated(path, n + 1));
    }
  } catch {
    // No file yet, or another process moved it first.
  }
}

/**
 * Appends one line to <dataDir>/logs/<file>. Never throws: logging must not break
 * the MCP server, and nothing but the protocol may go to its stdout.
 */
export function appendLog(dataDir: string, file: string, line: string): void {
  try {
    const dir = join(dataDir, "logs");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, file);
    rotateIfFull(path);
    appendFileSync(path, `${new Date().toISOString()} ${line}\n`);
  } catch {
    // Ignore: a missing log line is better than a dead server.
  }
}
