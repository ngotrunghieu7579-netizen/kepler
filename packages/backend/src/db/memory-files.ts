// The files a memory relies on (issue #59). A file needs a recheck when what the worker found
// differs from what the memory was last checked against, and the memory has no newer version since.
// Nothing here opens a file. No zod: the session-start hook's briefing imports this.
import { basename } from "node:path";
import type { RefState } from "../references/states.js";
import type { Db } from "./connection.js";
import { revision } from "./reviews.js";

export interface MemoryFile {
  memoryId: string;
  path: string;
  baseline: string | null;
  /** The fingerprint found last, "missing", or null before the first check. */
  found: string | null;
  blocked: "no_access" | "unreadable" | null;
  /** The memory needs a recheck because of this file. */
  changed: boolean;
}

/** Per memory among `ids`, the files it relies on. */
export function memoryFiles(db: Db, ids: readonly string[]): MemoryFile[] {
  if (ids.length === 0) return [];
  const rows = db
    .prepare(
      `select f.memory_id as memoryId, f.path, f.baseline, f.found, f.blocked,
              (f.baseline is not null and f.found is not null and f.found <> f.baseline
               and f.changed_at > coalesce((select v.created_at from memory_version v
                     where v.memory_id = m.id and v.version = ${revision("m")}), '')) as changed
         from memory_file f join memory m on m.id = f.memory_id
        where f.memory_id in (select value from json_each(?))
        order by f.memory_id, f.path`,
    )
    .all(JSON.stringify(ids)) as (Omit<MemoryFile, "changed"> & { changed: number })[];
  return rows.map((r) => ({ ...r, changed: !!r.changed }));
}

export const fileTitle = (path: string) => basename(path);

/** Its state in words. A file that could not be looked at never reads as unchanged. */
export function fileState(f: MemoryFile): { state: RefState; text: string } {
  if (f.blocked === "no_access")
    return { state: "unavailable", text: "Not checked: no access granted" };
  if (f.blocked) return { state: "unavailable", text: "Couldn't be read" };
  if (f.found === null) return { state: "unavailable", text: "Not checked yet" };
  if (f.changed)
    return f.found === "missing"
      ? { state: "missing", text: "Now missing" }
      : { state: "changed", text: "Changed since this memory was checked" };
  if (f.found === f.baseline && f.found !== "missing")
    return { state: "current", text: "Now the same" };
  return f.found === "missing"
    ? { state: "missing", text: "Missing, and checked since" }
    : { state: "current", text: "Checked since it changed" };
}

export interface FileFingerprint {
  path: string;
  baseline: string | null;
  blocked: "no_access" | null;
  size: number | null;
  mtimeMs: number | null;
}

/** Records that a memory relies on a file as it is now. Naming it again is a recheck. */
export function relyOnFile(db: Db, memoryId: string, by: string, f: FileFingerprint): void {
  const at = new Date().toISOString();
  db.prepare(
    `insert into memory_file (memory_id, path, added_by, added_at, baseline, found, blocked, size, mtime_ms)
     values (:memoryId, :path, :by, :at, :baseline, :baseline, :blocked, :size, :mtimeMs)
     on conflict (memory_id, path) do update set added_by = excluded.added_by, added_at = excluded.added_at,
       baseline = excluded.baseline, found = excluded.found, blocked = excluded.blocked,
       size = excluded.size, mtime_ms = excluded.mtime_ms, changed_at = null, checked_at = null`,
  ).run({ memoryId, by, at, ...f });
}

export const forgetFile = (db: Db, memoryId: string, path: string): number =>
  Number(
    db.prepare("delete from memory_file where memory_id = ? and path = ?").run(memoryId, path)
      .changes,
  );

/** "Still true": the memory was checked against what was found, if that is still what is there. */
export const acceptFile = (db: Db, memoryId: string, path: string, found: string): boolean =>
  Number(
    db
      .prepare(
        "update memory_file set baseline = found where memory_id = ? and path = ? and found = ?",
      )
      .run(memoryId, path, found).changes,
  ) > 0;

/** A merge keeps what the merged memory relied on, with any pending change. */
export function carryFiles(db: Db, keep: string, other: string): void {
  db.prepare(
    `insert or ignore into memory_file (memory_id, path, added_by, added_at, baseline, found, blocked, size, mtime_ms, changed_at, checked_at)
     select ?, path, added_by, added_at, baseline, found, blocked, size, mtime_ms, changed_at, checked_at
       from memory_file where memory_id = ?`,
  ).run(keep, other);
  db.prepare("delete from memory_file where memory_id = ?").run(other);
}
