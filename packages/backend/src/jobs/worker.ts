// `kepler worker --drain`: takes the worker lease, then runs queued jobs until none is runnable.

import { randomUUID } from "node:crypto";
import os from "node:os";
import { blockedUpkeepKinds } from "../ai/limits.js";
import { syncUpkeep } from "../ai/upkeep.js";
import { captureHandler, scanSessionHandler, syncDelegations } from "../capture/capture.js";
import { sweepIfDue } from "../capture/sweep.js";
import { checkConflicts } from "../contradictions/handler.js";
import { NewerSchemaError, openStore, type Store, writeTx } from "../db/open.js";
import { resolveDataDir } from "../db/paths.js";
import { embedHandlers, requeueIfModelChanged } from "../embed/handlers.js";
import { embedderAvailable } from "../embed/model.js";
import { startPassageBackfill } from "../embed/passages.js";
import { appendLog } from "../logs.js";
import { backupIfDue } from "../ops-app-only/backup.js";
import { checkFilesHandler, queueFileChecks } from "../ops-app-only/file-checks.js";
import { recordReferenceHandler } from "../ops-app-only/reference-records.js";
import { skillHandlers } from "../skills/handlers.js";
import { sortMemories } from "../sorting/handler.js";
import { summarizeHandler } from "../summarize/handler.js";
import { acquireLease, holderAlive, readLease, releaseLease, renewLease } from "./lease.js";
import type { JobKind } from "./queue.js";
import { blockedSkillKinds } from "./skill-rules.js";
import { summariesPaused } from "./state.js";

/** What the worker hands a running job. */
export interface JobContext {
  /** Renews the worker's lease now; false when it was lost. For a handler about to block the event loop. */
  renewLease: () => boolean;
}

export type JobHandler = (
  store: Store,
  payload: unknown,
  context?: JobContext,
) => Promise<"done" | "wait" | { waitUntil: Date }>;

export interface DrainOptions {
  store: Store;
  handlers: Partial<Record<JobKind, JobHandler>>;
  holder?: string;
  now?: () => Date;
  /** How often to renew the lease while a handler runs (a model load can outlast the TTL). Default 20 s. */
  heartbeatMs?: number;
  /**
   * When no job is claimable but a handled one comes due within this many ms, wait for it
   * (keeping the lease) instead of exiting. Default 0: exit at once.
   */
  lingerMs?: number;
  /** Replaceable for tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Kinds this drain leaves queued, whatever else allows them. */
  blockedKinds?: readonly JobKind[];
  /** Runs once the lease is held, before any job (the daily backup). Its failure never stops the drain. */
  afterLease?: () => Promise<void>;
}

export interface DrainResult {
  claimed: number;
  done: number;
  failed: number;
  waiting: number;
}

const LEASE_NAME = "worker";
const LEASE_TTL_MS = 60_000;
const HEARTBEAT_MS = 20_000;
/**
 * A lease that ran out while its holder's process still lives (a PC that slept mid-job) is watched
 * this many times, TAKEOVER_STEP_MS apart, before it is taken: the holder renews it on its next
 * heartbeat after waking. Counted in looks, not wall clock, so a sleep during the watch counts once.
 */
const TAKEOVER_LOOKS = 9;
const TAKEOVER_STEP_MS = 5_000; // 9 x 5 s = 45 s, more than two heartbeats
const MAX_ATTEMPTS = 5;
const BACKOFF_BASE_MS = 60_000;
/** `kepler worker --drain` stays alive this long for a job that is about to come due. */
const LINGER_MS = 10 * 60_000;
/** KEPLER_WORKER_LINGER_MS overrides the linger (the tests set 0 so their workers exit at once). */
export function lingerMsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.KEPLER_WORKER_LINGER_MS;
  if (raw === undefined || raw.trim() === "") return LINGER_MS; // blank counts as unset (Number("") is 0)
  const ms = Number(raw);
  return Number.isFinite(ms) && ms >= 0 ? ms : LINGER_MS;
}

interface ClaimedJob {
  id: number;
  kind: JobKind;
  payload: string;
  attempts: number;
}

function claim(store: Store, kinds: string[], now: Date): ClaimedJob | undefined {
  if (kinds.length === 0) return undefined;
  const nowIso = now.toISOString();
  return writeTx(store, () => {
    const job = store.db
      .prepare(
        `select id, kind, payload, attempts from job
         where status = 'queued' and run_after <= ? and kind in (${kinds.map(() => "?").join(", ")})
         order by priority desc, run_after, id limit 1`,
      )
      .get(nowIso, ...kinds) as ClaimedJob | undefined;
    if (job) {
      store.db
        .prepare("update job set status = 'running', updated_at = ? where id = ?")
        .run(nowIso, job.id);
    }
    return job;
  });
}

/** The earliest run_after of a queued job of these kinds that is due by `until` (and after `after`, when given), if any. */
function nextDue(store: Store, kinds: string[], until: Date, after?: Date): Date | undefined {
  if (kinds.length === 0) return undefined;
  const row = store.db
    .prepare(
      `select min(run_after) as at from job
       where status = 'queued' and run_after <= ? and run_after > ?
         and kind in (${kinds.map(() => "?").join(", ")})`,
    )
    .get(until.toISOString(), after?.toISOString() ?? "", ...kinds) as { at: string | null };
  return row.at ? new Date(row.at) : undefined;
}

/**
 * Takes the worker lease. An expired lease whose holder's process is still running is not taken at
 * once: that worker may only have been asleep with its job still running (G-19). It is watched for a
 * renewal first, and taken only if it stays untouched.
 */
async function takeWorkerLease(
  store: Store,
  holder: string,
  now: () => Date,
  sleep: (ms: number) => Promise<void>,
): Promise<boolean> {
  const seen = readLease(store, LEASE_NAME);
  if (seen && seen.holder !== holder && holderAlive(seen.holder) === true) {
    if (seen.expiresAt > now().toISOString()) return false; // held: the usual case
    for (let look = 0; look < TAKEOVER_LOOKS; look++) {
      await sleep(TAKEOVER_STEP_MS);
      const current = readLease(store, LEASE_NAME);
      if (!current) break; // released: free to take
      if (current.holder !== seen.holder || current.expiresAt !== seen.expiresAt) return false;
    }
  }
  return acquireLease(store, LEASE_NAME, holder, LEASE_TTL_MS, now());
}

/** Runs queued jobs through `handlers` until none is runnable. Returns at once if another worker holds the lease. */
export async function drain(options: DrainOptions): Promise<DrainResult> {
  const { store, handlers } = options;
  const holder = options.holder ?? `${process.pid}-${randomUUID()}`;
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
  const result: DrainResult = { claimed: 0, done: 0, failed: 0, waiting: 0 };

  if (!(await takeWorkerLease(store, holder, now, sleep))) return result;
  try {
    // A worker that crashed mid-job leaves 'running' rows that nothing else would pick up.
    writeTx(store, () => {
      store.db
        .prepare("update job set status = 'queued', updated_at = ? where status = 'running'")
        .run(now().toISOString());
    });
    try {
      await options.afterLease?.();
    } catch {
      // The caller logs it; jobs still run.
    }

    const waitingKinds = new Set<string>();
    while (true) {
      // Read every round: the user can pause or resume while this worker runs.
      const paused = summariesPaused(store.db);
      // Skill jobs that can't run (no model, review off, Claude not ready, today's cap) stay queued.
      const blocked = new Set<JobKind>([
        ...(options.blockedKinds ?? []),
        ...blockedSkillKinds(store, now()),
        ...blockedUpkeepKinds(store, now()),
      ]);
      if (!embedderAvailable(store.dataDir)) blocked.add("check_conflicts");
      const kinds = (Object.keys(handlers) as JobKind[]).filter(
        (k) =>
          handlers[k] &&
          !waitingKinds.has(k) &&
          !blocked.has(k) &&
          !(paused && k === "summarize_session"),
      );
      const job = claim(store, kinds, now());
      if (!job) {
        const lingerMs = options.lingerMs ?? 0;
        if (lingerMs <= 0) break;
        const until = new Date(now().getTime() + lingerMs);
        // A kind that asked to wait (waitUntil) counts too, but only for a job set to a later time:
        // a job that returned "wait" is due already and must not keep the worker alive.
        const waited = nextDue(store, [...waitingKinds], until, now());
        const due = [nextDue(store, kinds, until), waited]
          .filter((d): d is Date => d !== undefined)
          .sort((a, b) => a.getTime() - b.getTime())[0];
        if (!due) break;
        // Sleep in heartbeat-sized steps so the lease never lapses while we wait.
        let interrupted = false;
        while (now() < due) {
          await sleep(Math.min(due.getTime() - now().getTime(), heartbeatMs));
          if (!renewLease(store, LEASE_NAME, holder, LEASE_TTL_MS, now())) return result;
          // A job queued meanwhile (a live-session summary during a backlog wait) must not wait for `due`.
          if (nextDue(store, kinds, now())) {
            interrupted = true;
            break;
          }
        }
        // The wait is over: give the kinds that asked for it another try.
        if (!interrupted) waitingKinds.clear();
        continue;
      }
      result.claimed++;

      let outcome: Awaited<ReturnType<JobHandler>> | Error;
      const heartbeat = setInterval(() => {
        try {
          renewLease(store, LEASE_NAME, holder, LEASE_TTL_MS, now());
        } catch {
          // The next tick or the end-of-job renewal reports a lost lease.
        }
      }, heartbeatMs);
      try {
        outcome = await (handlers[job.kind] as JobHandler)(store, JSON.parse(job.payload), {
          renewLease: () => renewLease(store, LEASE_NAME, holder, LEASE_TTL_MS, now()),
        });
      } catch (e) {
        outcome = e instanceof Error ? e : new Error(String(e));
      } finally {
        clearInterval(heartbeat);
      }

      const at = now();
      // A waitUntil that is not in the future would be claimed again at once: treat it as "wait".
      if (typeof outcome === "object" && "waitUntil" in outcome && outcome.waitUntil <= at) {
        outcome = "wait";
      }
      const stamp = at.toISOString();
      // A worker that lost the lease (taken over after it stopped renewing) no longer owns its job:
      // the new holder put it back in the queue, and may be running it now. Write nothing.
      const owned = writeTx(store, () => {
        const held = store.db
          .prepare("select 1 from lease where name = ? and holder = ?")
          .get(LEASE_NAME, holder);
        if (!held) return false;
        if (outcome === "done") {
          store.db
            .prepare("update job set status = 'done', updated_at = ? where id = ?")
            .run(stamp, job.id);
        } else if (typeof outcome === "object" && "waitUntil" in outcome) {
          // Not a failure: attempts stay as they are.
          store.db
            .prepare("update job set status = 'queued', run_after = ?, updated_at = ? where id = ?")
            .run(outcome.waitUntil.toISOString(), stamp, job.id);
        } else if (outcome === "wait") {
          store.db
            .prepare("update job set status = 'queued', updated_at = ? where id = ?")
            .run(stamp, job.id);
        } else if (outcome instanceof Error) {
          const attempts = job.attempts + 1;
          const failed = attempts >= MAX_ATTEMPTS;
          const runAfter = new Date(
            at.getTime() + BACKOFF_BASE_MS * 2 ** (attempts - 1),
          ).toISOString();
          store.db
            .prepare(
              `update job set attempts = ?, last_error = ?, status = ?,
                 run_after = case when ? then run_after else ? end, updated_at = ?
               where id = ?`,
            )
            .run(
              attempts,
              outcome.message,
              failed ? "failed" : "queued",
              failed ? 1 : 0,
              runAfter,
              stamp,
              job.id,
            );
        }
        return true;
      });
      if (!owned) break;
      if (outcome === "done") result.done++;
      else if (outcome instanceof Error) {
        // The full text goes to worker.log; Settings shows a plain sentence for it (G-17).
        appendLog(
          store.dataDir,
          "worker.log",
          `${job.kind} job ${job.id} failed (try ${job.attempts + 1} of ${MAX_ATTEMPTS}): ${outcome.message}`,
        );
        if (job.attempts + 1 >= MAX_ATTEMPTS) result.failed++;
      } else {
        result.waiting++;
        // A short wait (inside the linger window) is already held by the job's own run_after, and
        // other jobs of the kind must stay claimable. A long one (limited, not installed) skips the
        // kind for the rest of the drain: the next job would only hit the same wall.
        const shortWait =
          typeof outcome === "object" &&
          "waitUntil" in outcome &&
          outcome.waitUntil.getTime() <= now().getTime() + (options.lingerMs ?? 0);
        if (!shortWait) waitingKinds.add(job.kind);
      }

      if (!renewLease(store, LEASE_NAME, holder, LEASE_TTL_MS, now())) break;
    }
  } finally {
    releaseLease(store, LEASE_NAME, holder);
  }
  return result;
}

/** How a job lowers and restores the process priority. Replaceable for tests. */
export interface PriorityControl {
  get: () => number;
  set: (priority: number) => void;
}

const processPriority: PriorityControl = {
  get: () => os.getPriority(),
  set: (priority) => os.setPriority(priority),
};

/**
 * Runs the handler with this process below normal priority, then puts the priority back. A
 * failure to read or change it (a locked-down machine) never stops the job.
 */
export function atLowPriority(
  handler: JobHandler,
  control: PriorityControl = processPriority,
): JobHandler {
  return async (store, payload, context) => {
    let before: number | undefined;
    try {
      before = control.get();
      if (before < os.constants.priority.PRIORITY_BELOW_NORMAL) {
        control.set(os.constants.priority.PRIORITY_BELOW_NORMAL);
      }
    } catch {
      before = undefined;
    }
    try {
      return await handler(store, payload, context);
    } finally {
      if (before !== undefined) {
        try {
          control.set(before);
        } catch {
          // Left lower: the worker exits soon anyway.
        }
      }
    }
  };
}

/**
 * Makes the database agree with config.json before a drain. When that fails, the upkeep kinds it
 * returns must not run: the database may still say on for something the file says is off.
 */
export function startupUpkeep(store: Store): JobKind[] {
  try {
    syncUpkeep(store);
    return [];
  } catch (error) {
    appendLog(store.dataDir, "worker.log", `AI upkeep sync failed: ${String(error)}`);
    return ["check_conflicts", "sort_memories"];
  }
}

/**
 * What `kepler worker --drain` runs: the spike, the model-change check, the sweep (at most every
 * 15 minutes; its failure is logged and never stops the drain), then a drain with the embed,
 * capture, summarize and layout handlers.
 */
export async function runWorkerCli(): Promise<DrainResult> {
  await detachedWorkerSpike();
  const store = openStore();
  try {
    try {
      requeueIfModelChanged(store);
    } catch (error) {
      if (!(error instanceof NewerSchemaError)) throw error;
      process.stderr.write(`kepler worker: ${error.message}\n`);
      return { claimed: 0, done: 0, failed: 0, waiting: 0 };
    }
    const blockedKinds = startupUpkeep(store);
    try {
      sweepIfDue(store);
      syncDelegations(store);
      queueFileChecks(store);
    } catch (error) {
      appendLog(store.dataDir, "worker.log", `sweep failed: ${String(error)}`);
    }
    return await drain({
      store,
      blockedKinds,
      handlers: {
        ...embedHandlers,
        check_conflicts: checkConflicts(),
        sort_memories: sortMemories(),
        capture_session: captureHandler(),
        summarize_session: summarizeHandler(),
        // The same process runs captures and summaries: only skill jobs run at a lower priority.
        embed_skill: atLowPriority(skillHandlers.embed_skill),
        review_skill: atLowPriority(skillHandlers.review_skill),
        record_reference: recordReferenceHandler,
        check_files: checkFilesHandler,
        scan_session: atLowPriority(scanSessionHandler),
      },
      lingerMs: lingerMsFromEnv(),
      // The daily backup happens with the window closed too: every worker checks it, under the lease.
      afterLease: async () => {
        startPassageBackfill(store);
        try {
          await backupIfDue(store);
        } catch (error) {
          appendLog(store.dataDir, "worker.log", `daily backup failed: ${String(error)}`);
        }
      },
    });
  } finally {
    store.close();
  }
}

/**
 * Scaffold spike (plan step 4): does a worker started by the session-end hook outlive
 * Claude Code? With KEPLER_SPIKE_WORKER_SLEEP_MS set, sleep, then write a line to
 * logs/worker-spike.log. Does nothing otherwise.
 */
export async function detachedWorkerSpike(): Promise<void> {
  const ms = Number(process.env.KEPLER_SPIKE_WORKER_SLEEP_MS);
  if (!Number.isFinite(ms) || ms <= 0) return;
  const started = new Date().toISOString();
  await new Promise((resolve) => setTimeout(resolve, ms));
  appendLog(
    resolveDataDir(),
    "worker-spike.log",
    `worker survived; slept ${ms} ms; pid ${process.pid}; started ${started}`,
  );
}
