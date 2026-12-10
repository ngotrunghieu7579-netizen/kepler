// Starts the detached background worker after a write, when there is something it can run.
import type { Store } from "../db/open.js";
import { embedderAvailable } from "../embed/model.js";
import { startDetachedWorker } from "../hook/session-end.js";
import { hasRunnableJobs, type JobKind } from "./queue.js";
import { claudeNotReadyUntil, summariesPaused, workerAlive } from "./state.js";

/**
 * Spawns `kepler worker --drain` unless nothing is runnable or a worker is already running.
 * Embed jobs can't run without the model, and summaries can't while paused or while Claude is
 * not ready, so they don't count: don't spawn a worker just to find that out. True when it
 * spawned one. Callers throttle.
 */
export function kickWorkerIfRunnable(
  store: Store,
  keplerScript: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const now = new Date();
  const except: JobKind[] = embedderAvailable(store.dataDir) ? [] : ["embed_memory", "embed_doc"];
  if (summariesPaused(store.db) || claudeNotReadyUntil(store.db, now)) {
    except.push("summarize_session");
  }
  if (!hasRunnableJobs(store.db, except, now) || workerAlive(store.db, now)) return false; // a live worker picks up new jobs itself
  startDetachedWorker(keplerScript, env);
  return true;
}
