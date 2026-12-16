// Which Claude Code session is running in which claude.exe process. The session-start hook writes
// <data>/live-sessions/<claudePid>/<sessionId>.json; the MCP server, a direct child of that
// claude.exe, reads the newest record under its parent pid on every tool call. Chosen by the
// session-id spike (2026-12-16): Claude Code gives hooks CLAUDE_PID and starts MCP servers as its
// direct children, while the session id in the server's environment goes stale after --continue
// and /clear. One file per session means an ending session can only ever remove its own record,
// even when /clear's SessionEnd and the next SessionStart overlap.
// Hot path (session-start hook): node built-ins, safe-ids and docs/files (node built-ins) only.
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../docs/files.js";
import { isValidSessionId } from "./safe-ids.js";

export interface LiveSession {
  sessionId: string;
  source: string | null;
  at: string;
}

const DIR = "live-sessions";
/** A temp file older than this was left by a crashed write. */
const STALE_TMP_MS = 60_000;

/** A process id as Claude Code passes it in CLAUDE_PID, or null for anything else. */
export function parsePid(raw: unknown): number | null {
  if (typeof raw !== "string" || !/^[1-9][0-9]{0,9}$/.test(raw)) return null;
  const pid = Number(raw);
  return Number.isSafeInteger(pid) ? pid : null;
}

const pidDir = (dataDir: string, pid: number) => join(dataDir, DIR, String(pid));

/** Whether a process with this id is running. EPERM means it exists but belongs to someone else. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * Removes the records of claude.exe processes that have exited, so a later process that reuses
 * the pid finds none, and temp files a crashed write left behind.
 */
function sweep(dataDir: string, now: Date): void {
  const root = join(dataDir, DIR);
  for (const name of list(root)) {
    const pid = parsePid(name);
    if (pid !== null && !alive(pid)) {
      rmSync(join(root, name), { recursive: true, force: true });
      continue;
    }
    if (pid === null) continue;
    for (const file of list(join(root, name))) {
      if (!file.endsWith(".tmp")) continue;
      const abs = join(root, name, file);
      try {
        if (now.getTime() - statSync(abs).mtimeMs > STALE_TMP_MS) rmSync(abs, { force: true });
      } catch {
        // Gone already.
      }
    }
  }
}

/** Records that this claude.exe now runs sessionId (startup, resume, clear, compact, fork). */
export function writeLiveSession(
  dataDir: string,
  pid: number,
  record: { sessionId: string; source: string | null; now: Date },
): void {
  if (!isValidSessionId(record.sessionId)) return;
  sweep(dataDir, record.now);
  const body: LiveSession = {
    sessionId: record.sessionId,
    source: record.source,
    at: record.now.toISOString(),
  };
  writeFileAtomic(join(pidDir(dataDir, pid), `${record.sessionId}.json`), JSON.stringify(body));
}

/** The session this claude.exe runs now: its newest valid record, or null. Never throws. */
export function readLiveSession(dataDir: string, pid: number): string | null {
  let best: LiveSession | null = null;
  for (const file of list(pidDir(dataDir, pid))) {
    if (!file.endsWith(".json")) continue;
    try {
      const r = JSON.parse(readFileSync(join(pidDir(dataDir, pid), file), "utf8")) as LiveSession;
      // The file name and the content must agree, so a stray file cannot pose as a session.
      if (!isValidSessionId(r?.sessionId) || `${r.sessionId}.json` !== file) continue;
      if (typeof r.at !== "string") continue;
      if (!best || r.at > best.at) best = r;
    } catch {
      // An unreadable record is skipped, never trusted.
    }
  }
  return best?.sessionId ?? null;
}

/** Removes this session's own record when it ends; other sessions' records are never touched. */
export function endLiveSession(dataDir: string, pid: number, sessionId: string): void {
  if (!isValidSessionId(sessionId)) return;
  rmSync(join(pidDir(dataDir, pid), `${sessionId}.json`), { force: true });
}
