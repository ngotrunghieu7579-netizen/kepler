// Which Claude Code session is running in which claude.exe process. The session-start hook writes
// <data>/live-sessions/<claudePid>.json; the MCP server, a direct child of that claude.exe, reads the
// file for its parent pid on every tool call. Chosen by the session-id spike (2026-12-16): Claude
// Code gives hooks CLAUDE_PID and starts MCP servers as its direct children, while the session id in
// the server's environment is fixed at start and goes stale after --continue and /clear.
// Hot path (session-start hook): node built-ins and safe-ids only.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isValidSessionId } from "./safe-ids.js";

export interface LiveSession {
  sessionId: string;
  source: string | null;
  at: string;
}

const DIR = "live-sessions";

/** A process id as Claude Code passes it in CLAUDE_PID, or null for anything else. */
export function parsePid(raw: unknown): number | null {
  if (typeof raw !== "string" || !/^[1-9][0-9]{0,9}$/.test(raw)) return null;
  const pid = Number(raw);
  return Number.isSafeInteger(pid) ? pid : null;
}

function fileFor(dataDir: string, pid: number): string {
  return join(dataDir, DIR, `${pid}.json`);
}

/** Whether a process with this id is running. EPERM means it exists but belongs to someone else. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Removes records whose claude.exe has exited, so a later process that reuses the pid finds none. */
function sweep(dataDir: string): void {
  let names: string[];
  try {
    names = readdirSync(join(dataDir, DIR));
  } catch {
    return;
  }
  for (const name of names) {
    const pid = parsePid(name.replace(/\.json$/, ""));
    if (pid !== null && !alive(pid)) rmSync(join(dataDir, DIR, name), { force: true });
  }
}

/** Records that this claude.exe now runs sessionId; a newer record replaces the older one. */
export function writeLiveSession(
  dataDir: string,
  pid: number,
  record: { sessionId: string; source: string | null; now: Date },
): void {
  if (!isValidSessionId(record.sessionId)) return;
  sweep(dataDir);
  mkdirSync(join(dataDir, DIR), { recursive: true });
  const file = fileFor(dataDir, pid);
  const tmp = `${file}.${process.pid}.tmp`;
  const body: LiveSession = {
    sessionId: record.sessionId,
    source: record.source,
    at: record.now.toISOString(),
  };
  writeFileSync(tmp, JSON.stringify(body));
  renameSync(tmp, file);
}

/** The session this claude.exe runs now, or null (no record, unreadable, or an odd id). */
export function readLiveSession(dataDir: string, pid: number): string | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(fileFor(dataDir, pid), "utf8"));
    const id = (parsed as { sessionId?: unknown } | null)?.sessionId;
    return isValidSessionId(id) ? id : null;
  } catch {
    return null;
  }
}

/** Removes the record when the session ends, but only while it still names that session. */
export function endLiveSession(dataDir: string, pid: number, sessionId: string): void {
  if (readLiveSession(dataDir, pid) === sessionId) rmSync(fileFor(dataDir, pid), { force: true });
}
