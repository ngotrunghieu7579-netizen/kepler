// The check_files job (worker only): looks again at the files memories rely on (issue #59). It
// hashes by streaming, away from the MCP server and the app host, and only a file whose size or
// modification time moved. It records what it found and nothing else: no memory is changed.
import { existsSync, lstatSync } from "node:fs";
import { parse } from "node:path";
import { type Store, writeTx } from "../db/open.js";
import { getPolicy, pathGranted } from "../handoffs/access.js";
import { enqueue } from "../jobs/queue.js";
import type { JobHandler } from "../jobs/worker.js";
import { canonicalFile, canonicalFolder } from "../references/canonical.js";
import { sha256Of } from "./reference-records.js";

export const FILE_CHECK_EVERY_MS = 10 * 60_000;

const LIVE = "from memory_file f join memory m on m.id = f.memory_id where m.archived = 0";

/** Queues one check when a file is due. True when it queued one. */
export function queueFileChecks(store: Store, now = new Date()): boolean {
  const due = new Date(now.getTime() - FILE_CHECK_EVERY_MS).toISOString();
  if (
    !store.db
      .prepare(`select 1 ${LIVE} and (f.checked_at is null or f.checked_at <= ?) limit 1`)
      .get(due)
  )
    return false;
  return writeTx(store, () => enqueue(store.db, "check_files", {}));
}

interface Row {
  memory_id: string;
  path: string;
  added_by: string;
  added_at: string;
  baseline: string | null;
  found: string | null;
  size: number | null;
  mtime_ms: number | null;
  project_id: string | null;
}
type Look =
  | { blocked: "no_access" | "unreadable" }
  | { found: "missing" }
  | { size: number; mtimeMs: number };

function look(path: string): Look {
  // An unplugged drive says nothing about the file.
  if (!existsSync(parse(path).root)) return { blocked: "unreadable" };
  try {
    // A path that now goes through a link is outside its grant, as for evidence.
    if (!canonicalFolder(path)) return { blocked: "no_access" };
    const stat = lstatSync(path);
    if (!canonicalFile(path)) return { blocked: "no_access" };
    if (!stat.isFile() || stat.nlink !== 1) return { blocked: "unreadable" };
    return { size: stat.size, mtimeMs: stat.mtimeMs };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR"
      ? { found: "missing" }
      : { blocked: "unreadable" };
  }
}

/** A connection's grants as they are now, so removing one stops the checks it allowed. */
function grantedNow(store: Store): (projectId: string | null, path: string) => boolean {
  try {
    const { connections } = getPolicy(store.dataDir);
    return (projectId, path) => connections.some((c) => pathGranted(c.grants, projectId, path));
  } catch {
    return () => false;
  }
}

export const checkFilesHandler: JobHandler = async (store) => {
  const rows = store.db.prepare(`select f.*, m.project_id ${LIVE} order by f.path`).all() as Row[];
  const granted = grantedNow(store);
  const save = store.db.prepare(
    // Only the row this check read: one named again meanwhile starts over.
    `update memory_file set baseline = :baseline, found = :found, blocked = :blocked, size = :size,
       mtime_ms = :mtimeMs, checked_at = :at,
       changed_at = case when :found is not found then :at else changed_at end
     where memory_id = :id and path = :path and added_at = :added`,
  );
  let last: { path: string; size: number; mtimeMs: number; sha: string } | undefined;
  for (const r of rows) {
    const next = {
      baseline: r.baseline,
      found: r.found,
      blocked: null as "no_access" | "unreadable" | null,
      size: r.size,
      mtimeMs: r.mtime_ms,
    };
    // What the user named in the app needs no grant.
    const seen: Look =
      r.added_by === "user" || granted(r.project_id, r.path)
        ? look(r.path)
        : { blocked: "no_access" };
    if ("blocked" in seen) next.blocked = seen.blocked;
    else if ("found" in seen) {
      next.found = seen.found;
      next.size = next.mtimeMs = null;
      // Gone before it was ever read.
      next.baseline ??= "unknown";
    } else {
      const same = seen.size === r.size && seen.mtimeMs === r.mtime_ms;
      if (!same || r.found === null || r.found === "missing") {
        if (last?.path !== r.path || last.size !== seen.size || last.mtimeMs !== seen.mtimeMs) {
          try {
            const sha = await sha256Of(r.path);
            const after = look(r.path);
            // Written while it was read: the next check looks again.
            if (!("size" in after) || after.size !== seen.size || after.mtimeMs !== seen.mtimeMs)
              continue;
            last = { path: r.path, ...seen, sha };
          } catch {
            last = undefined;
          }
        }
        if (last?.path === r.path) {
          next.found = last.sha;
          next.size = seen.size;
          next.mtimeMs = seen.mtimeMs;
          // The first reading is what the memory relied on, unless the file moved on before it.
          next.baseline ??= r.mtime_ms === null || same ? last.sha : "unknown";
        } else next.blocked = "unreadable";
      }
    }
    writeTx(store, () =>
      save.run({
        ...next,
        id: r.memory_id,
        path: r.path,
        added: r.added_at,
        at: new Date().toISOString(),
      }),
    );
  }
  return "done";
};
