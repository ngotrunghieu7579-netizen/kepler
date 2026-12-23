import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import type { Db } from "../src/db/connection.js";
import { openStore, type Store } from "../src/db/open.js";
import type { SaveResult } from "../src/ops/memory.js";
import type { Memory } from "../src/types.js";

/** A fresh, empty data folder for one test. It lives under the per-file temp root (see setup.ts). */
export function freshDataDir(): string {
  return mkdtempSync(join(tmpdir(), "kepler-test-"));
}

const opened: Store[] = [];
// A database file that is still open cannot be deleted on Windows: close what the tests left open.
// Each close writes the database to disk. A file with 39 of them takes 1 s here, and on a slow CI disk
// took longer than the default 10 s.
afterAll(() => {
  for (const s of opened.splice(0)) {
    try {
      s.close();
    } catch {}
  }
}, 60_000);

/** A store on a fresh data folder. It is closed when the test file ends if the test did not. */
export function freshStore(): Store {
  const store = openStore({ dataDir: freshDataDir() });
  opened.push(store);
  return store;
}

/** The memory from a save that must not have been a duplicate. */
export function saved(result: SaveResult): Memory {
  if (result.status !== "saved") throw new Error("expected the memory to be saved");
  return result.memory;
}

const CONCEPTS = [/coffee|espresso|caffeine|latte/i, /pnpm|npm/i, /tiger|feline/i];

/** A fake embedder where each concept is one axis, so "espresso" and "caffeine" are the same meaning. */
export async function conceptEmbedder(_dir: string, texts: string[]): Promise<Float32Array[]> {
  return texts.map((t) => {
    const v = new Float32Array(384);
    let any = false;
    CONCEPTS.forEach((re, i) => {
      if (re.test(t)) {
        v[i] = 1;
        any = true;
      }
    });
    if (!any) v[100] = 1;
    const norm = Math.hypot(...v);
    return v.map((x) => x / norm);
  });
}

/**
 * Runs a timed attempt up to `tries` times and returns the fastest, stopping at the first one
 * under `boundMs`. A hook's 1.5 s limit is a real bound, but a parallel test run can stall one
 * process start for a second: three misses in a row is a real problem, one is not.
 * Each attempt should set up its own state (a fresh data folder).
 */
export async function fastestOf<T extends { ms: number }>(
  attempt: () => T | Promise<T>,
  boundMs = 1500,
  tries = 3,
): Promise<T> {
  let best: T | undefined;
  for (let i = 0; i < tries; i++) {
    const r = await attempt();
    if (!best || r.ms < best.ms) best = r;
    if (r.ms < boundMs) break;
  }
  return best as T;
}

/**
 * Undoes the enhanced-memory migrations that cannot run twice (alter table add column: 0014 on
 * memory_version, 0016 on attachment) on a store opened at the current schema, so a test can
 * rewind user_version to an older step and run the migrations again.
 */
export function dropProvenance(db: Db): void {
  db.exec(
    "drop index if exists memory_version_tool_use; drop index memory_version_session; drop index memory_version_evolution; alter table memory_version drop column change; alter table memory_version drop column session_id; alter table memory_version drop column attribution; alter table memory_version drop column tool_use_id;",
  );
  const attachment = db
    .prepare("select 1 from pragma_table_info('attachment') where name = 'recorded'")
    .get();
  if (attachment) db.exec("alter table attachment drop column recorded;");
}

/** The schema version just before 0014; pair it with dropProvenance when rewinding. */
export const BEFORE_0014 = 13;
