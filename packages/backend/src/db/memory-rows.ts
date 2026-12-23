// Plain reads of the memory table. No zod, no ops: the session-start hook uses this directly.
import { versionProvenance } from "../provenance/scope.js";
import type { Attribution, Caller, ChangeTag, Memory, MemoryVersion } from "../types.js";
import type { Db } from "./connection.js";

interface MemoryRow {
  id: string;
  title: string;
  body: string;
  kind: Memory["kind"];
  scope: Memory["scope"];
  project_id: string | null;
  source: Memory["source"];
  session_id: string | null;
  pinned: 0 | 1;
  archived: 0 | 1;
  failed_why: string | null;
  created_at: string;
  updated_at: string;
}

/** The text that stands for a memory in meaning search: the title, why it failed, the body. */
export const embeddedText = (m: { title: string; body: string; failedWhy?: string | null }) =>
  [m.title, ...(m.failedWhy ? [m.failedWhy] : []), m.body].join("\n");

export function rowToMemory(r: MemoryRow): Memory {
  return {
    id: r.id,
    title: r.title,
    body: r.body,
    kind: r.kind,
    scope: r.scope,
    projectId: r.project_id,
    source: r.source,
    sessionId: r.session_id,
    pinned: r.pinned === 1,
    archived: r.archived === 1,
    ...(r.failed_why ? { failedWhy: r.failed_why } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export interface RecentMemoriesQuery {
  /** Keyword, matched case-insensitively in title or body. */
  query?: string;
  limit: number;
}

/** Active memories, most recently changed first. */
export function recentMemories(db: Db, { query, limit }: RecentMemoriesQuery): Memory[] {
  const where = ["archived = 0"];
  const params: Record<string, string | number> = { limit };
  if (query) {
    where.push(`(title like :pattern escape '\\' or body like :pattern escape '\\')`);
    params.pattern = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  }
  const rows = db
    .prepare(
      `select * from memory where ${where.join(" and ")}
       order by updated_at desc, rowid desc limit :limit`,
    )
    .all(params) as MemoryRow[];
  return rows.map(rowToMemory);
}

export function getMemory(db: Db, id: string): Memory | undefined {
  const row = db.prepare("select * from memory where id = ?").get(id) as MemoryRow | undefined;
  return row ? rowToMemory(row) : undefined;
}

/**
 * Appends the next history version from the memory's current row, stamped with the call's
 * provenance (session, attribution, tool use id; all null in the app). Runs inside the caller's transaction.
 */
export function writeVersion(
  db: Db,
  memoryId: string,
  caller: Caller,
  reason: string | null,
  change: ChangeTag = "revision",
): void {
  db.prepare(
    `insert into memory_version
       (memory_id, version, title, body, kind, scope, project_id, pinned, archived, failed_why, changed_by, reason, change, session_id, attribution, tool_use_id, created_at)
     select m.id, (select coalesce(max(version), 0) + 1 from memory_version where memory_id = m.id),
            m.title, m.body, m.kind, m.scope, m.project_id, m.pinned, m.archived, m.failed_why, :caller, :reason, :change, :sessionId, :attribution, :toolUseId, :now
     from memory m where m.id = :id`,
  ).run({
    id: memoryId,
    caller,
    reason,
    change,
    ...versionProvenance(),
    now: new Date().toISOString(),
  });
}

/** Oldest first; every version unless filtered by change or paged by offset and limit. */
export function listVersions(
  db: Db,
  memoryId: string,
  page: { change?: ChangeTag; offset?: number; limit?: number } = {},
): MemoryVersion[] {
  const rows = db
    .prepare(
      `select * from memory_version where memory_id = ? and (? is null or change = ?)
        order by version limit ? offset ?`,
    )
    .all(
      memoryId,
      page.change ?? null,
      page.change ?? null,
      page.limit ?? -1,
      page.offset ?? 0,
    ) as {
    version: number;
    title: string;
    body: string;
    kind: Memory["kind"];
    project_id: string | null;
    pinned: 0 | 1;
    archived: 0 | 1;
    failed_why: string | null;
    changed_by: Caller;
    reason: string | null;
    change: ChangeTag;
    session_id: string | null;
    attribution: Attribution | null;
    created_at: string;
  }[];
  return rows.map((r) => ({
    version: r.version,
    title: r.title,
    body: r.body,
    kind: r.kind,
    projectId: r.project_id,
    pinned: r.pinned === 1,
    archived: r.archived === 1,
    ...(r.failed_why ? { failedWhy: r.failed_why } : {}),
    changedBy: r.changed_by,
    reason: r.reason,
    change: r.change,
    sessionId: r.session_id,
    attribution: r.attribution,
    createdAt: r.created_at,
  }));
}
