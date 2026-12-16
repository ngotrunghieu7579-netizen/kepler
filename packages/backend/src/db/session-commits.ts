// session_commit rows: the commits and PRs a session made (migration 0018). No zod.
import type { SessionCommit } from "../transcripts/commits.js";
import type { Db } from "./connection.js";

/**
 * Idempotent: a re-capture finds the rows already there and writes nothing, so it neither fires
 * the change trigger (the open app refetching the session and its traces) nor rewrites a row.
 */
export function recordSessionCommits(db: Db, sessionId: string, commits: SessionCommit[]): void {
  const insert = db.prepare(
    `insert into session_commit (session_id, tool_use_id, kind, ref, repo, title, url, at)
     values (?, ?, ?, ?, ?, ?, ?, ?)
     on conflict (session_id, tool_use_id, kind, ref) do nothing`,
  );
  for (const c of commits)
    insert.run(sessionId, c.toolUseId, c.kind, c.ref, c.repo, c.title, c.url, c.at);
}

/** A session's commits and PRs in the order they were made. */
export function sessionCommitsOf(db: Db, sessionId: string): Omit<SessionCommit, "toolUseId">[] {
  return db
    .prepare(
      `select kind, ref, repo, title, url, at from session_commit
        where session_id = ? order by at is null, at, rowid`,
    )
    .all(sessionId) as Omit<SessionCommit, "toolUseId">[];
}
