// The `summarize_session` job: condenses a finished session's transcript copy, runs headless
// `claude -p` on it through run-claude.ts, and checks that something really was saved.
import { readConfig } from "../config.js";
import { getMemory } from "../db/memory-rows.js";
import { getMeta, setMeta } from "../db/meta.js";
import { type Store, writeTx } from "../db/open.js";
import { resolveInsideDataDir } from "../db/safe-ids.js";
import type { SessionRow } from "../db/session-rows.js";
import { claudeNotReadyUntil, clearClaudeNotReady, markClaudeNotReady } from "../jobs/state.js";
import type { JobHandler } from "../jobs/worker.js";
import { appendLog } from "../logs.js";
import { condense } from "../transcripts/condense.js";
import { buildPrompt } from "./prompt.js";
import { type RunClaudeOptions, runClaude } from "./run-claude.js";

/** How much of the already-summarized part a continuation gets as context. */
const CONTEXT_TAIL_CHARS = 4_000;
const BACKLOG_META_KEY = "last_backlog_summary_at";

export interface SummarizeHandlerOptions {
  /** The kepler.js that the summarizer's own `claude -p` runs as `kepler mcp`. The worker passes its own script. */
  keplerScript: string;
  env?: RunClaudeOptions["env"];
  resolveBin?: RunClaudeOptions["resolveBin"];
  /** The clock for backlog pacing. Replaceable for tests. */
  now?: () => Date;
}

interface Payload {
  sessionId: string;
  /** A backlog job: paced by `backlogGapSeconds`. (The queue also gives it priority 5.) */
  backlog: boolean;
}

function parsePayload(payload: unknown): Payload {
  const p = (payload ?? {}) as { sessionId?: unknown; backlog?: unknown };
  if (typeof p.sessionId !== "string" || p.sessionId === "") {
    throw new Error("summarize_session job has no sessionId.");
  }
  return { sessionId: p.sessionId, backlog: p.backlog === true };
}

/**
 * The handler the worker registers for `summarize_session`. Returns "done" when the session was
 * summarized or there is nothing to do, `{ waitUntil }` when claude is not ready (or a backlog
 * job came too soon), and throws when the run failed or saved nothing (an attempt).
 */
export function summarizeHandler(options: SummarizeHandlerOptions): JobHandler {
  const clock = options.now ?? (() => new Date());
  // When claude is not ready (usage limit, logged out, not installed) until this time, no job of
  // this handler spawns it again: the next one would only hit the same wall. One handler lives
  // for one drain, so this resets with the worker.
  let blockedUntil: Date | null = null;

  return async (store, rawPayload) => {
    const { sessionId, backlog } = parsePayload(rawPayload);
    const log = (line: string) =>
      appendLog(store.dataDir, "summarizer.log", `session=${sessionId} ${line}`);
    const { db } = store;

    // 1. Is there anything to summarize?
    const session = db.prepare("select * from session where id = ?").get(sessionId) as
      | SessionRow
      | undefined;
    const skip = (why: string): "done" => {
      log(`skipped: ${why}`);
      return "done";
    };
    if (!session) return skip("the session no longer exists");
    if (!session.transcript_path) return skip("no transcript copy");
    if (session.ended_at === null) return skip("the session is not finished (resumed)");
    if (session.transcript_bytes <= session.summarized_bytes) return skip("nothing new");

    // The stored mark is checked too: a retry or a resume clears it, and this handler must then try again.
    if (blockedUntil && clock() < blockedUntil && claudeNotReadyUntil(db, clock()) !== null) {
      log(`waiting: claude is not ready until ${blockedUntil.toISOString()}`);
      return { waitUntil: blockedUntil };
    }

    // 2. A backlog job waits for its turn.
    const config = readConfig(store.dataDir).summarizer;
    if (backlog) {
      const last = getMeta(db, BACKLOG_META_KEY);
      const lastMs = last ? Date.parse(last) : Number.NaN;
      if (!Number.isNaN(lastMs)) {
        const readyAt = lastMs + config.backlogGapSeconds * 1000;
        if (clock().getTime() < readyAt) return { waitUntil: new Date(readyAt) };
      }
    }

    // 3. Condense. A continuation gets only the new part, plus the old summary and a short tail.
    const endByte = session.transcript_bytes;
    const file = resolveInsideDataDir(store.dataDir, session.transcript_path);
    if (!file) return skip("the transcript path is outside the data folder");
    const isContinuation = session.summarized_bytes > 0 && session.summary_memory_id !== null;
    const existing =
      isContinuation && session.summary_memory_id
        ? (getMemory(db, session.summary_memory_id)?.body ?? null)
        : null;
    const fromByte = existing !== null ? session.summarized_bytes : 0;
    const condensed = condense(file, { fromByte, maxChars: config.maxChars });
    if (condensed.text.trim() === "") {
      writeTx(store, () => markSummarized(store, sessionId, endByte));
      return skip("the new part of the transcript has no text");
    }
    let contextTail: string | undefined;
    if (existing !== null) {
      // The whole condensed text ends with the new part, so what comes before it is the old part.
      const whole = condense(file, {}).text;
      const old = whole.endsWith(condensed.text)
        ? whole.slice(0, whole.length - condensed.text.length)
        : "";
      contextTail = old.trim() === "" ? undefined : old.trimEnd().slice(-CONTEXT_TAIL_CHARS);
    }
    const project = session.project_id
      ? (db.prepare("select name from project where id = ?").get(session.project_id) as
          | { name: string }
          | undefined)
      : undefined;
    const stdin = buildPrompt({
      session: {
        id: session.id,
        client: session.client,
        title: session.title,
        cwd: session.cwd,
        startedAt: session.started_at,
      },
      projectName: project?.name ?? null,
      existingSummary: existing,
      condensed: condensed.text,
      isContinuation: existing !== null,
      ...(contextTail ? { contextTail } : {}),
    });

    // 4. Run claude.
    const runStart = new Date().toISOString();
    const outcome = await runClaude({
      store,
      sessionId,
      stdin,
      config,
      keplerScript: options.keplerScript,
      ...(options.env ? { env: options.env } : {}),
      ...(options.resolveBin ? { resolveBin: options.resolveBin } : {}),
    });
    if (
      outcome.kind === "not_installed" ||
      outcome.kind === "not_logged_in" ||
      outcome.kind === "limited" ||
      outcome.kind === "offline"
    ) {
      blockedUntil = outcome.retryAt;
      // Kept in the database: the app shows "waiting for Claude", and the kick stops starting workers.
      writeTx(store, () => markClaudeNotReady(db, outcome.retryAt));
      return { waitUntil: outcome.retryAt };
    }
    writeTx(store, () => clearClaudeNotReady(db));
    if (backlog) writeTx(store, () => setMeta(db, BACKLOG_META_KEY, clock().toISOString()));
    if (outcome.kind === "error") throw new Error(outcome.message);

    // 5. Exit 0 is not proof: the summary must have been written during this run.
    const after = db
      .prepare("select summary_memory_id, updated_at from session where id = ?")
      .get(sessionId) as { summary_memory_id: string | null; updated_at: string } | undefined;
    const summary = after?.summary_memory_id ? getMemory(db, after.summary_memory_id) : undefined;
    // A rewrite with identical text leaves the memory untouched (no new version), but
    // session_write_summary still touches the session row: when the session already had a
    // summary (a continuation, or "summarize again") that counts.
    const written =
      summary !== undefined &&
      (summary.updatedAt >= runStart ||
        (session.summary_memory_id !== null && (after?.updated_at ?? "") >= runStart));
    if (!written) {
      log("claude finished but the summary was not written");
      throw new Error("summarizer saved nothing");
    }
    writeTx(store, () => markSummarized(store, sessionId, endByte));
    return "done";
  };
}

/** Records how far the summary reaches. Inside the caller's writeTx. */
function markSummarized(store: Store, sessionId: string, endByte: number): void {
  store.db
    .prepare(
      "update session set summarized_bytes = max(summarized_bytes, ?), updated_at = ? where id = ?",
    )
    .run(endByte, new Date().toISOString(), sessionId);
}
