// Plain reads of the session table. No zod, no ops: the briefing and hooks reuse these.
import type { Session } from "../types.js";
import type { Db } from "./connection.js";

export interface SessionRow {
  id: string;
  client: Session["client"];
  project_id: string | null;
  cwd: string | null;
  title: string;
  display_title: string;
  started_at: string;
  ended_at: string | null;
  summary_memory_id: string | null;
  transcript_path: string | null;
  source_path: string | null;
  transcript_bytes: number;
  summarized_bytes: number;
  last_activity_at: string | null;
  archived: 0 | 1;
}

export function fallbackTitle(db: Db, client: string, projectId: string | null): string {
  const agent = client === "codex" ? "Codex" : "Claude Code";
  const name = projectId
    ? db.prepare("select name from project where id = ?").pluck().get(projectId)
    : null;
  return name ? `${agent} in ${name}` : `${agent} session`;
}

export function rowToSession(r: SessionRow): Session {
  return {
    id: r.id,
    client: r.client,
    projectId: r.project_id,
    cwd: r.cwd,
    title: r.display_title,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    summaryMemoryId: r.summary_memory_id,
    archived: r.archived === 1,
    summarized: r.summary_memory_id !== null,
  };
}

export function getSessionRow(db: Db, id: string): Session | undefined {
  const row = db.prepare("select * from session_display where id = ?").get(id) as
    | SessionRow
    | undefined;
  return row ? rowToSession(row) : undefined;
}
