// Plain reads for the briefing. No zod, no ops: the session-start hook uses these directly.
import type { Memory, Session } from "../types.js";
import type { Db } from "./connection.js";
import { normalizeFolder } from "./folders.js";
import { rowToMemory } from "./memory-rows.js";
import { rowToSession } from "./session-rows.js";
import { notSuperseded } from "./supersedes.js";

type MemoryRow = Parameters<typeof rowToMemory>[0];
type SessionRow = Parameters<typeof rowToSession>[0];

/** Pinned, unarchived memories. `projectId` null means general memories. Newest first. */
export function pinnedMemories(db: Db, projectId: string | null, limit: number): Memory[] {
  const rows = db
    .prepare(
      `select * from memory where pinned = 1 and archived = 0 and project_id is :projectId
       order by updated_at desc, rowid desc limit :limit`,
    )
    .all({ projectId, limit }) as MemoryRow[];
  return rows.map(rowToMemory);
}

export interface BriefedWith {
  projectName: string;
  pinned: Memory[];
}

/**
 * Pinned memories of the projects listed in a project's `brief_with`, in that list's order, at most
 * `limit` per project, newest first. One query. Archived or deleted projects and projects with
 * nothing pinned are left out.
 */
export function briefedWithPinned(db: Db, projectId: string, limit: number): BriefedWith[] {
  const rows = db
    .prepare(
      `select * from (
         select m.*, p.name as project_name, w.key as position,
           row_number() over (partition by m.project_id order by m.updated_at desc, m.rowid desc) as n
         from project self, json_each(self.brief_with) w
         join project p on p.id = w.value and p.archived = 0
         join memory m on m.project_id = p.id and m.pinned = 1 and m.archived = 0
         where self.id = :projectId
       ) where n <= :limit
       order by position, n`,
    )
    .all({ projectId, limit }) as (MemoryRow & { project_name: string; position: number })[];
  const out: BriefedWith[] = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    if (last && last.projectName === r.project_name) last.pinned.push(rowToMemory(r));
    else out.push({ projectName: r.project_name, pinned: [rowToMemory(r)] });
  }
  return out;
}

/** Unarchived decision memories of a project, newest first. Superseded ones are left out unless pinned. */
export function projectDecisions(db: Db, projectId: string, limit: number): Memory[] {
  const rows = db
    .prepare(
      `select * from memory m where kind = 'decision' and archived = 0 and project_id = :projectId
         and ${notSuperseded("m")}
       order by updated_at desc, rowid desc limit :limit`,
    )
    .all({ projectId, limit }) as MemoryRow[];
  return rows.map(rowToMemory);
}

/** Live document paths of a project, sorted, ignoring case. */
export function liveDocPaths(db: Db, projectId: string, limit: number): string[] {
  const rows = db
    .prepare(
      `select path from document where project_id = :projectId and recycled = 0
       order by path collate nocase, path limit :limit`,
    )
    .all({ projectId, limit }) as { path: string }[];
  return rows.map((r) => r.path);
}

export interface SummarizedSession {
  session: Session;
  summaryBody: string;
}

/**
 * The latest unarchived sessions that have a summary, newest first. With a project id, only that
 * project's sessions; without, all of them. Sessions of an archived project are left out.
 * With a `folder` too, unfiled sessions (no project yet) that ran in that same folder count as
 * the project's: a folder that is only guessed has not been linked, so its sessions stay unfiled.
 */
export function recentSummarizedSessions(
  db: Db,
  projectId: string | null,
  limit: number,
  folder: string | null = null,
): SummarizedSession[] {
  const folderKey = projectId && folder ? folderKeyOf(folder) : null;
  const rows = db
    .prepare(
      `select s.*, m.body as summary_body from session_display s
       join memory m on m.id = s.summary_memory_id
       left join project p on p.id = s.project_id
       where s.archived = 0 and (p.id is null or p.archived = 0)
         and (:projectId is null or s.project_id = :projectId
              or (:withFolder = 1 and s.project_id is null and s.cwd is not null))
       order by s.started_at desc, s.rowid desc limit :limit`,
    )
    .all({
      projectId,
      withFolder: folderKey ? 1 : 0,
      limit: folderKey ? FOLDER_SCAN_LIMIT : limit,
    }) as (SessionRow & { summary_body: string })[];
  const kept = folderKey
    ? rows.filter((r) => r.project_id !== null || folderKeyOf(r.cwd) === folderKey)
    : rows;
  return kept
    .slice(0, limit)
    .map((r) => ({ session: rowToSession(r), summaryBody: r.summary_body }));
}

/** Unfiled sessions looked at when matching a folder; newest first, so the cap only drops old ones. */
const FOLDER_SCAN_LIMIT = 500;

/** The comparison key of a folder (case-insensitive, slashes and trailing slash folded), or null. */
function folderKeyOf(folder: string | null): string | null {
  if (!folder) return null;
  try {
    return normalizeFolder(folder).key;
  } catch {
    return null; // a relative or odd path matches nothing
  }
}

/**
 * Unarchived memories created after `since` (an ISO time), except session summaries and superseded
 * ones (unless pinned). General ones, plus the project's. Newest first.
 */
export function memoriesSince(
  db: Db,
  projectId: string | null,
  since: string,
  limit: number,
): Memory[] {
  const rows = db
    .prepare(
      `select * from memory m
       where archived = 0 and kind != 'session_summary' and created_at > :since
         and (project_id is null or project_id = :projectId) and ${notSuperseded("m")}
       order by created_at desc, rowid desc limit :limit`,
    )
    .all({ projectId, since, limit }) as MemoryRow[];
  return rows.map(rowToMemory);
}

/** Unarchived sessions whose summary was saved after `since`. Unfiled ones, plus the project's. Newest first. */
export function summariesSince(
  db: Db,
  projectId: string | null,
  since: string,
  limit: number,
): SummarizedSession[] {
  const rows = db
    .prepare(
      `select s.*, m.body as summary_body from session_display s
       join memory m on m.id = s.summary_memory_id
       left join project p on p.id = s.project_id
       where s.archived = 0 and m.archived = 0 and m.created_at > :since
         and (p.id is null or p.archived = 0)
         and (s.project_id is null or s.project_id = :projectId)
       order by m.created_at desc, s.rowid desc limit :limit`,
    )
    .all({ projectId, since, limit }) as (SessionRow & { summary_body: string })[];
  return rows.map((r) => ({ session: rowToSession(r), summaryBody: r.summary_body }));
}

/** True when at least one unarchived memory exists. */
export function hasAnyMemory(db: Db): boolean {
  return db.prepare("select 1 from memory where archived = 0 limit 1").get() !== undefined;
}

/** Names of unarchived projects, in creation order. */
export function activeProjectNames(db: Db, limit: number): string[] {
  return (
    db.prepare("select name from project where archived = 0 order by rowid limit ?").all(limit) as {
      name: string;
    }[]
  ).map((r) => r.name);
}
