// Hook-side writes to the session table. Plain SQL inside one write transaction: the
// session-start hook uses this, so it must not import ops/ or zod.

import type { SessionClient } from "../types.js";
import { matchProjectForCwd } from "./folders.js";
import { setMetaIfMissing } from "./meta.js";
import { type Store, writeTx } from "./open.js";
import { fallbackTitle } from "./session-rows.js";

export interface RecordSessionStartInput {
  id: string;
  cwd: string | null;
  /** The transcript Claude Code writes (outside the data folder). */
  sourcePath: string | null;
  /** The linked project only. A guessed project is not recorded. */
  projectId: string | null;
  now: Date;
}

export interface RecordedSessionStart {
  existed: boolean;
  /** The row's last_activity_at before this call (null for a new row or one that never had one). */
  previousActivityAt: string | null;
}

/**
 * Records that a Claude Code session started or resumed. A new row gets client `claude-code`.
 * An existing row only has last_activity_at, cwd and source_path refreshed, and project_id
 * filled in if it was empty. Also sets meta.auto_summarize_since the first time it runs.
 */
export function recordSessionStart(
  store: Store,
  { id, cwd, sourcePath, projectId, now }: RecordSessionStartInput,
): RecordedSessionStart {
  const stamp = now.toISOString();
  return writeTx(store, () => {
    const { db } = store;
    const existing = db.prepare("select last_activity_at from session where id = ?").get(id) as
      | { last_activity_at: string | null }
      | undefined;
    if (existing) {
      db.prepare(
        `update session set last_activity_at = :stamp, ended_at = null, cwd = coalesce(:cwd, cwd),
           source_path = coalesce(:sourcePath, source_path),
           project_id = coalesce(project_id, :projectId), updated_at = :stamp
         where id = :id`,
      ).run({ id, stamp, cwd, sourcePath, projectId });
    } else {
      db.prepare(
        `insert into session (id, client, project_id, cwd, title, title_origin, started_at, source_path,
                              last_activity_at, archived, created_at, updated_at)
         values (:id, 'claude-code', :projectId, :cwd, :title, 'placeholder', :stamp, :sourcePath, :stamp, 0, :stamp, :stamp)`,
      ).run({
        id,
        projectId,
        cwd,
        title: fallbackTitle(db, "claude-code", projectId),
        stamp,
        sourcePath,
      });
    }
    setMetaIfMissing(db, "auto_summarize_since", stamp);
    return {
      existed: existing !== undefined,
      previousActivityAt: existing?.last_activity_at ?? null,
    };
  });
}

export interface RecordSessionEndInput {
  id: string;
  cwd: string | null;
  sourcePath: string | null;
  now: Date;
}

/**
 * Records that a Claude Code session ended. Creates the row if the start hook never ran (client
 * `claude-code`, no project: the capture job and the sweep fill in the rest). Sets ended_at and
 * last_activity_at, and fills in cwd and source_path if they were empty.
 *
 * Plain statements with no transaction of its own: call it inside the caller's writeTx, so the
 * capture job is queued in the same transaction.
 */
export function recordSessionEnd(
  store: Store,
  { id, cwd, sourcePath, now }: RecordSessionEndInput,
): void {
  const stamp = now.toISOString();
  const { db } = store;
  const updated = db
    .prepare(
      `update session set ended_at = :stamp, last_activity_at = :stamp, cwd = coalesce(cwd, :cwd),
         source_path = coalesce(:sourcePath, source_path), updated_at = :stamp
       where id = :id`,
    )
    .run({ id, stamp, cwd, sourcePath });
  if (updated.changes === 0) {
    db.prepare(
      `insert into session (id, client, project_id, cwd, title, title_origin, started_at, ended_at, source_path,
                            last_activity_at, archived, created_at, updated_at)
       values (:id, 'claude-code', null, :cwd, :title, 'placeholder', :stamp, :stamp, :sourcePath, :stamp, 0, :stamp, :stamp)`,
    ).run({ id, cwd, title: "Claude Code session", stamp, sourcePath });
  }
  setMetaIfMissing(db, "auto_summarize_since", stamp);
}

/** Transcript activity this much after ended_at means the session was resumed. */
const RESUME_MARGIN_MS = 60_000;

const PLACEHOLDER_TITLE = /^Claude Code (?:in .+|session)$/;

export interface UpsertCapturedSessionInput {
  id: string;
  /** The client of a new row. Defaults to `claude-code`. */
  client?: SessionClient;
  /** The transcript's own working folder. Used only when the row has none. */
  cwd: string | null;
  sourcePath: string | null;
  /** Relative to the data folder. */
  transcriptPath: string;
  transcriptBytes: number;
  /** The transcript's first and last timestamps, when it has them. */
  startedAt: string | null;
  lastActivityAt: string | null;
  /** The transcript's own title. Replaces the placeholder title only. */
  title: string | null;
  /** The idle end (the transcript's last activity), or null when the session isn't idle. Sets ended_at when empty; replaces it when the session was resumed after it. */
  endedAt: string | null;
  now: Date;
}

export interface CapturedSession {
  endedAt: string | null;
  lastActivityAt: string | null;
  summaryMemoryId: string | null;
  summarizedBytes: number;
  transcriptBytes: number;
}

/**
 * Records what a transcript capture found. Creates the row (client `claude-code`) if the hooks
 * never saw the session. Never overwrites a project or a title someone set: the project is only
 * filled in when empty (from the linked folder holding cwd), and the title only replaces the
 * placeholder. Plain statements with no transaction of its own: call it inside the caller's writeTx.
 */
export function upsertCapturedSession(
  store: Store,
  input: UpsertCapturedSessionInput,
): CapturedSession {
  const { db } = store;
  const stamp = input.now.toISOString();
  const existing = db
    .prepare(
      "select title, title_origin, summary_memory_id, cwd, project_id, ended_at from session where id = ?",
    )
    .get(input.id) as
    | {
        title: string;
        title_origin: string | null;
        summary_memory_id: string | null;
        cwd: string | null;
        project_id: string | null;
        ended_at: string | null;
      }
    | undefined;
  if (!existing) {
    db.prepare(
      `insert into session (id, client, cwd, title, title_origin, started_at, archived, created_at, updated_at)
       values (:id, :client, :cwd, :title, 'placeholder', :startedAt, 0, :stamp, :stamp)`,
    ).run({
      id: input.id,
      client: input.client ?? "claude-code",
      cwd: input.cwd,
      title: fallbackTitle(db, input.client ?? "claude-code", null),
      startedAt: input.startedAt ?? stamp,
      stamp,
    });
  }
  // A session that was ended and then written to again (claude --resume) is live again: its
  // ended_at is replaced by the idle end (or cleared) so a mid-run capture doesn't summarize it.
  let endedAt = existing?.ended_at ?? input.endedAt;
  if (existing?.ended_at && input.lastActivityAt) {
    const resumed =
      Date.parse(input.lastActivityAt) > Date.parse(existing.ended_at) + RESUME_MARGIN_MS;
    if (resumed) endedAt = input.endedAt;
  }
  const cwd = existing?.cwd ?? input.cwd;
  const replaceTitle =
    !existing ||
    existing.title_origin === "placeholder" ||
    (!existing.title_origin &&
      !existing.summary_memory_id &&
      PLACEHOLDER_TITLE.test(existing.title));

  let projectId: string | null = null;
  if (cwd && !existing?.project_id) {
    try {
      const match = matchProjectForCwd(db, cwd);
      if (match && "projectId" in match) projectId = match.projectId;
    } catch {
      // A cwd that isn't an absolute path matches no folder.
    }
  }

  db.prepare(
    `update session set
       cwd = coalesce(cwd, :cwd),
       source_path = coalesce(:sourcePath, source_path),
       transcript_path = :transcriptPath,
       transcript_bytes = :transcriptBytes,
       started_at = coalesce(:startedAt, started_at),
       last_activity_at = coalesce(:lastActivityAt, last_activity_at),
       ended_at = :endedAt,
       title_origin = case when :replaceTitle = 1 then :origin else title_origin end,
       title = case when :replaceTitle = 1 then :title else title end,
       project_id = coalesce(project_id, :projectId),
       updated_at = :stamp
     where id = :id`,
  ).run({
    id: input.id,
    cwd: input.cwd,
    sourcePath: input.sourcePath,
    transcriptPath: input.transcriptPath,
    transcriptBytes: input.transcriptBytes,
    startedAt: input.startedAt,
    lastActivityAt: input.lastActivityAt,
    endedAt,
    replaceTitle: replaceTitle ? 1 : 0,
    origin: input.title ? "capture" : "placeholder",
    title:
      input.title ??
      fallbackTitle(db, input.client ?? "claude-code", existing?.project_id ?? projectId),
    projectId,
    stamp,
  });

  const row = db
    .prepare(
      `select ended_at, last_activity_at, summary_memory_id, summarized_bytes, transcript_bytes
       from session where id = ?`,
    )
    .get(input.id) as {
    ended_at: string | null;
    last_activity_at: string | null;
    summary_memory_id: string | null;
    summarized_bytes: number;
    transcript_bytes: number;
  };
  return {
    endedAt: row.ended_at,
    lastActivityAt: row.last_activity_at,
    summaryMemoryId: row.summary_memory_id,
    summarizedBytes: row.summarized_bytes,
    transcriptBytes: row.transcript_bytes,
  };
}
