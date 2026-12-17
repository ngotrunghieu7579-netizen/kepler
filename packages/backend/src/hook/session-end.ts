// `kepler hook session-end`: must return within Claude Code's 1.5 s limit. It records "session
// ended" and queues a capture job in one write, then starts `kepler worker --drain` detached and
// exits. Fast path: no ops/, mcp/, zod or embed/ (blueprint section 4); the worker is a separate process.
import { spawn } from "node:child_process";
import { endLiveSession, parsePid } from "../db/live-sessions.js";
import { openStore, writeTx } from "../db/open.js";
import { resolveDataDir } from "../db/paths.js";
import { isValidSessionId } from "../db/safe-ids.js";
import { recordSessionEnd } from "../db/session-writes.js";
import { enqueue } from "../jobs/queue.js";

export interface SessionEndInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  reason?: string;
}

export interface SessionEndOptions {
  env?: NodeJS.ProcessEnv;
  now?: Date;
  /** For tests. Defaults to `startDetachedWorker`. */
  startWorker?: (keplerScript: string, env?: NodeJS.ProcessEnv) => unknown;
}

/** Reads Claude Code's hook JSON leniently: anything unreadable counts as no input. */
export function parseSessionEndInput(raw: string): SessionEndInput {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as SessionEndInput)
      : {};
  } catch {
    return {};
  }
}

/** Claude Code kills a SessionEnd hook at 1.5 s: give up on a locked database well before that. */
const BUSY_TIMEOUT_MS = 700;

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

/**
 * Records the end of the session, queues its capture, and starts the worker. Never throws:
 * if the write fails (a locked file, a newer schema) the worker still starts and its sweep
 * will find the session. With KEPLER_SUMMARIZER=1 (the summarizer's own run) it does nothing.
 */
export function sessionEnd(
  input: SessionEndInput,
  keplerScript: string,
  options: SessionEndOptions = {},
): void {
  const env = options.env ?? process.env;
  if (env.KEPLER_SUMMARIZER === "1") return;
  try {
    record(input, options.now ?? new Date());
  } catch {
    // Silent: a hook must never fail Claude Code's exit.
  }
  try {
    forgetLiveSession(input, env);
  } catch {
    // Same; the sweep removes the record once this claude.exe exits.
  }
  try {
    (options.startWorker ?? startDetachedWorker)(keplerScript, env);
  } catch {
    // Same.
  }
}

function record(input: SessionEndInput, now: Date): void {
  const id = text(input.session_id);
  if (!id || !isValidSessionId(id)) return; // a hostile or odd id never becomes a row or a file name
  const store = openStore({ busyTimeoutMs: BUSY_TIMEOUT_MS });
  try {
    writeTx(store, () => {
      recordSessionEnd(store, {
        id,
        cwd: text(input.cwd),
        sourcePath: text(input.transcript_path),
        now,
      });
      enqueue(store.db, "capture_session", { sessionId: id });
    });
  } finally {
    store.close();
  }
}

/** Drops this session's live-sessions record (its own file only, so /clear's next session keeps its). */
function forgetLiveSession(input: SessionEndInput, env: NodeJS.ProcessEnv): void {
  const id = text(input.session_id);
  const pid = parsePid(env.CLAUDE_PID);
  if (!id || !isValidSessionId(id) || pid === null) return;
  endLiveSession(resolveDataDir(env), pid, id);
}

export function startDetachedWorker(
  keplerScript: string,
  env: NodeJS.ProcessEnv = process.env,
): number | undefined {
  const child = spawn(process.execPath, [keplerScript, "worker", "--drain"], {
    detached: true, // own process group: not killed with Claude Code's terminal
    stdio: "ignore",
    windowsHide: true,
    env,
  });
  child.on("error", () => {}); // an async spawn failure must not crash a long-lived caller
  child.unref();
  return child.pid;
}
