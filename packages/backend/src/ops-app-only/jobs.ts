// Background work, as the app controls it: status, retry, summarize again, pause. App-only (the
// MCP server never imports this folder): Claude does not manage the queue.
import { z } from "zod";
import {
  agentState,
  type ConnectionState,
  claudeCodeState,
  claudeDesktopState,
  codexState,
} from "../connect/status.js";
import { type Store, writeTx } from "../db/open.js";
import { KeplerError } from "../errors.js";
import { enqueue } from "../jobs/queue.js";
import { blockedSkillKinds } from "../jobs/skill-rules.js";
import {
  claudeNotReadyUntil,
  clearClaudeNotReady,
  summariesPaused,
  workerAlive,
  writeSummariesPaused,
} from "../jobs/state.js";
import { CONFIG_AGENTS, type ConfigAgent } from "../types.js";

export interface JobStatus {
  /** Jobs queued and not blocked on Claude (due now, delayed, or waiting for a retry). */
  waiting: number;
  /** Jobs a live worker is running. */
  running: number;
  /** Jobs that ran out of attempts. */
  failed: number;
  /**
   * Why they failed (G-17): the latest distinct reasons, newest first, at most three, each a
   * first line cut to 200 characters, with how many failed jobs gave it. Always set by the host.
   */
  failedReasons?: { reason: string; count: number }[];
  /** Summaries queued while `claude` is not ready (not found, signed out, usage limit). */
  waitingForClaude: number;
  /**
   * Skill jobs held back on purpose: no search model yet, Haiku reviews off or paused, Claude not
   * ready, or today's review cap reached. They are not in `waiting`, so they never look like stuck
   * work. Always set by the host.
   */
  heldSkillJobs?: number;
  paused: boolean;
  claudeCode: ConnectionState;
  claudeDesktop: ConnectionState;
  codex: ConnectionState;
  /** The other coding agents (connect/agents.ts). Optional: a back end from before them has none. */
  agents?: Partial<Record<ConfigAgent, ConnectionState>>;
}

export interface JobStatusOptions {
  /** Where Claude's config folders are (KEPLER_CLAUDE_HOME, KEPLER_DESKTOP_CONFIG). Default: the process environment. */
  env?: Record<string, string | undefined>;
  now?: Date;
  /**
   * The installed app's own kepler.js. When set, a Claude config that runs any other kepler.js (a
   * frozen copy) is out_of_date. Left out in a development build.
   */
  installedKeplerJs?: string;
}

export const sessionJobInput = z.object({ session_id: z.string().trim().min(1) });
export type SessionJobInput = z.input<typeof sessionJobInput>;

export const pausedInput = z.object({ paused: z.boolean() });
export type PausedInput = z.input<typeof pausedInput>;

interface Counts {
  status: string;
  kind: string;
  n: number;
}

export const CMD_REASON =
  "Memento can't run Claude Code installed as a .cmd file: show Memento where claude.exe is.";
export const UNKNOWN_REASON =
  "Something went wrong that Memento can't describe: the full error is in worker.log in the logs folder.";

/**
 * What Settings → Background work shows for a failed job (G-17): one plain sentence per kind of
 * failure, never the raw error (which can hold paths and error codes). The worker writes the raw
 * text to worker.log.
 */
const REASONS: [RegExp, string][] = [
  [/\.(cmd|bat)\b/i, CMD_REASON],
  [/timed out/i, "Claude took too long to write the summary and was stopped."],
  [/no JSON|not a result object/i, "Claude stopped without writing a summary."],
  [/saved nothing/i, "Claude finished but saved no summary."],
  [
    /could not start claude|claude was not found|KEPLER_CLAUDE_BIN/i,
    "Memento couldn't start Claude Code.",
  ],
  [
    /transcript (not found|is empty|has no readable lines)|could not read the transcript/i,
    "The session's transcript is missing, empty or can't be read, so there is nothing to work from.",
  ],
  [
    /ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|fetch failed|network/i,
    "Claude couldn't be reached: check the internet connection.",
  ],
  [/SQLITE_FULL|ENOSPC|disk is full/i, "The disk is full: free some space."],
  [
    // The search model's own files and runtime only: Claude's errors also say "model".
    /\.onnx\b|onnxruntime|model_quantized|tokenizer\.json|search model|embedding model/i,
    "The search model is missing or damaged: download it again under Search model.",
  ],
  [/has no sessionId|no kepler script/i, "Memento made this job without what it needs to run."],
];

export function plainReason(error: string | null): string {
  const text = error ?? "";
  return REASONS.find(([pattern]) => pattern.test(text))?.[1] ?? UNKNOWN_REASON;
}

function failedReasons(db: Store["db"]): { reason: string; count: number }[] {
  const rows = db
    .prepare("select last_error from job where status = 'failed' order by updated_at desc")
    .all() as { last_error: string | null }[];
  const reasons = new Map<string, number>();
  for (const row of rows) {
    const reason = plainReason(row.last_error);
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  return [...reasons].slice(0, 3).map(([reason, count]) => ({ reason, count }));
}

export function jobStatus(store: Store, options: JobStatusOptions = {}): JobStatus {
  const env = options.env ?? process.env;
  const now = options.now ?? new Date();
  const { db } = store;
  const rows = db
    .prepare(
      `select status, kind, count(*) as n from job
       where kind!='check_conflicts' and status in ('queued', 'running', 'failed') group by status, kind`,
    )
    .all() as Counts[];
  const count = (status: string, kind?: string) =>
    rows
      .filter((r) => r.status === status && (kind === undefined || r.kind === kind))
      .reduce((sum, r) => sum + r.n, 0);

  // A crashed worker leaves 'running' rows until the next one starts: without a live lease they are only waiting.
  const running = workerAlive(db, now) ? count("running") : 0;
  // Sessions, not jobs: a session can have a backlog job and a live one queued at once.
  let waitingForClaude = 0;
  let blockedJobs = 0;
  if (claudeNotReadyUntil(db, now)) {
    blockedJobs = count("queued", "summarize_session");
    waitingForClaude = (
      db
        .prepare(
          `select count(distinct json_extract(payload, '$.sessionId')) as n from job
           where kind = 'summarize_session' and status = 'queued'`,
        )
        .get() as { n: number }
    ).n;
  }
  // Skill jobs that can't run (no model, reviews off or capped) wait by design: reported apart.
  const heldSkillJobs = blockedSkillKinds(store, now).reduce(
    (sum, kind) => sum + count("queued", kind),
    0,
  );
  return {
    waiting: count("queued") - blockedJobs - heldSkillJobs + (count("running") - running),
    running,
    failed: count("failed"),
    failedReasons: failedReasons(db),
    waitingForClaude,
    heldSkillJobs,
    paused: summariesPaused(db),
    claudeCode: claudeCodeState(store.dataDir, env, options.installedKeplerJs),
    claudeDesktop: claudeDesktopState(store.dataDir, env, options.installedKeplerJs),
    codex: codexState(store.dataDir, env, options.installedKeplerJs),
    agents: Object.fromEntries(
      CONFIG_AGENTS.map((agent) => [
        agent,
        agentState(agent, store.dataDir, env, options.installedKeplerJs),
      ]),
    ),
  };
}

/**
 * Makes queued summaries that wait for Claude (never failed: attempts 0) due now, and forgets
 * that Claude was not ready, so the next worker tries again. Inside the caller's writeTx.
 */
function releaseClaudeWait(store: Store, now: string, sessionId?: string): void {
  store.db
    .prepare(
      `update job set run_after = ?, updated_at = ?
       where kind = 'summarize_session' and status = 'queued' and attempts = 0 and run_after > ?
         ${sessionId ? "and json_extract(payload, '$.sessionId') = ?" : ""}`,
    )
    .run(now, now, now, ...(sessionId ? [sessionId] : []));
  clearClaudeNotReady(store.db);
}

/** Puts every failed job back in the queue with its attempts reset. Returns how many. */
export function retryFailedJobs(store: Store): number {
  return writeTx(store, () => {
    const now = new Date().toISOString();
    const changed = store.db
      .prepare(
        `update job set status = 'queued', attempts = 0, run_after = ?, last_error = null, updated_at = ?
         where status = 'failed'`,
      )
      .run(now, now).changes;
    releaseClaudeWait(store, now);
    return Number(changed);
  });
}

/** The session, which must have a transcript copy to summarize. */
function summarizable(store: Store, sessionId: string): void {
  const row = store.db.prepare("select transcript_path from session where id = ?").get(sessionId) as
    | { transcript_path: string | null }
    | undefined;
  if (!row) throw new KeplerError("not_found", `No session with id ${sessionId}.`);
  if (!row.transcript_path)
    throw new KeplerError("invalid", "This session has no transcript to summarize.");
}

/**
 * Tries a session's summary again: its failed job is re-queued, or a job is queued if there is none.
 * A session with no summary (it was deleted forever) is summarized from the start: only this
 * explicit ask does that, so nothing else brings back a summary the user deleted.
 */
export function retrySummary(store: Store, raw: SessionJobInput): void {
  const { session_id: sessionId } = sessionJobInput.parse(raw);
  writeTx(store, () => {
    summarizable(store, sessionId);
    const now = new Date().toISOString();
    // The summarizer skips a session whose summarized_bytes already reach the end of its transcript.
    store.db
      .prepare(
        `update session set summarized_bytes = 0, updated_at = ?
         where id = ? and summary_memory_id is null and summarized_bytes > 0`,
      )
      .run(now, sessionId);
    const failed = store.db
      .prepare(
        `update job set status = 'queued', attempts = 0, run_after = ?, last_error = null, updated_at = ?
         where kind = 'summarize_session' and status = 'failed'
           and json_extract(payload, '$.sessionId') = ?`,
      )
      .run(now, now, sessionId).changes;
    // Queued already: enqueue does nothing. Nothing failed and nothing queued: it queues a new one.
    if (Number(failed) === 0) enqueue(store.db, "summarize_session", { sessionId });
    releaseClaudeWait(store, now, sessionId);
  });
}

/**
 * Writes the summary again from the whole transcript. The summary memory keeps its old text in
 * its history: the new one is saved as its next version.
 */
export function summarizeAgain(store: Store, raw: SessionJobInput): void {
  const { session_id: sessionId } = sessionJobInput.parse(raw);
  writeTx(store, () => {
    summarizable(store, sessionId);
    const now = new Date().toISOString();
    // The summarizer skips a session whose summary already reaches the end of its transcript.
    store.db
      .prepare("update session set summarized_bytes = 0, updated_at = ? where id = ?")
      .run(now, sessionId);
    enqueue(store.db, "summarize_session", { sessionId }, { priority: 20 });
    releaseClaudeWait(store, now, sessionId);
  });
}

/** While paused, the worker runs no summaries. Embeddings and captures go on. */
export function setSummariesPaused(store: Store, raw: boolean): void {
  const paused = pausedInput.shape.paused.parse(raw);
  writeTx(store, () => {
    writeSummariesPaused(store.db, paused);
    if (!paused) releaseClaudeWait(store, new Date().toISOString());
  });
}
