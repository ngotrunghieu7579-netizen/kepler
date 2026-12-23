// Starts the detached background worker after a write, when there is something it can run.
import { blockedUpkeepKinds } from "../ai/limits.js";
import type { Store } from "../db/open.js";
import { embedderAvailable } from "../embed/model.js";
import { startDetachedWorker } from "../hook/session-end.js";
import { hasRunnableJobs, type JobKind } from "./queue.js";
import { blockedSkillKinds } from "./skill-rules.js";
import { claudeNotReadyUntil, summariesPaused, workerAlive } from "./state.js";

/**
 * Spawns `kepler worker --drain` unless nothing is runnable or a worker is already running.
 * Embed jobs can't run without the model, and summaries can't while paused or while Claude is
 * not ready, so they don't count; nor do the skill jobs that can't run (skill-rules.ts): don't
 * spawn a worker just to find that out. True when it
 * spawned one. Callers throttle. Never for a read-only store.
 */
export function kickWorkerIfRunnable(
  store: Store,
  keplerScript: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  // Data a newer Kepler made is read-only here: a worker would exit at once (G-40).
  if (store.readOnly) return false;
  const now = new Date();
  const except: JobKind[] = embedderAvailable(store.dataDir)
    ? []
    : ["embed_memory", "embed_passages", "embed_doc", "check_conflicts"];
  if (summariesPaused(store.db) || claudeNotReadyUntil(store.db, now)) {
    except.push("summarize_session");
  }
  except.push(...blockedUpkeepKinds(store, now), ...blockedSkillKinds(store, now));
  if (!hasRunnableJobs(store.db, except, now) || workerAlive(store.db, now)) return false; // a live worker picks up new jobs itself
  startDetachedWorker(keplerScript, env);
  return true;
}
