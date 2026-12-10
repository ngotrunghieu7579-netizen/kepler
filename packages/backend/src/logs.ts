import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Appends one line to <dataDir>/logs/<file>. Never throws: logging must not break
 * the MCP server, and nothing but the protocol may go to its stdout.
 */
export function appendLog(dataDir: string, file: string, line: string): void {
  try {
    const dir = join(dataDir, "logs");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, file), `${new Date().toISOString()} ${line}\n`);
  } catch {
    // Ignore: a missing log line is better than a dead server.
  }
}
