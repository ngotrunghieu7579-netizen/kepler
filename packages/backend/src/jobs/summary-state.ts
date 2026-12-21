// Where each session's summary stands, from the job table. The app shows it per session.
import type { Db } from "../db/connection.js";
import type { Session, SessionDetail } from "../types.js";
import { claudeNotReadyUntil, workerAlive } from "./state.js";

/**
 * - running / queued: a summarize job is running (with a live worker) or waiting its turn (running wins).
 *   A "running" row with no live worker is a crashed run: it counts as queued.
 * - waiting_for_claude: queued, and `claude` is not ready (not found, signed out, usage limit).
 * - failed: the latest job failed and the summary is missing or behind the transcript.
 * - summarized: the session has a summary and no job is pending or failed.
 * - not_summarized: nothing summarized it and no job is pending (Claude Desktop chats the user
 *   did not have Claude save, or a session that is still open).
 */
export type SummaryState =
  | "summarized"
  | "queued"
  | "running"
  | "failed"
  | "waiting_for_claude"
  | "not_summarized";

export type SessionView = Session & { summaryState: SummaryState };
export type SessionDetailView = Omit<SessionDetail, "session"> & { session: SessionView };
/** A row of the app's Sessions timeline: a session with the opening line of its summary, when it has one. */
export type SessionRowView = SessionView & {
  parentSessionId?: string;
  model?: string;
  delegated?: boolean;
  gist?: string;
  code?: Omit<import("../transcripts/commits.js").SessionCommit, "toolUseId">[];
  skills?: { name: string; skillId: string | null }[];
};

/** Session ids per query, well under SQLite's limit on bound values. */
const ID_CHUNK = 500;

interface JobRow {
  sid: string;
  status: string;
  behind: 0 | 1;
}

/** The state of each session in `sessions`: one query per ID_CHUNK sessions over their summarize jobs, joined to the session rows. */
export function summaryStates(
  db: Db,
  sessions: Session[],
  now: Date = new Date(),
): Map<string, SummaryState> {
  const states = new Map<string, SummaryState>();
  if (sessions.length === 0) return states;
  // In chunks: the app's timeline can list thousands of sessions, past SQLite's limit on bound values.
  const rows: JobRow[] = [];
  for (let start = 0; start < sessions.length; start += ID_CHUNK) {
    const ids = sessions.slice(start, start + ID_CHUNK).map((s) => s.id);
    rows.push(
      ...(db
        .prepare(
          `select j.sid, j.status, (s.summarized_bytes < s.transcript_bytes) as behind
           from (select id, status, json_extract(payload, '$.sessionId') as sid from job
                 where kind = 'summarize_session') j
           join session s on s.id = j.sid
           where j.sid in (${ids.map(() => "?").join(", ")})
           order by j.id`,
        )
        .all(...ids) as JobRow[]),
    );
  }
  // A session's rows all come from one chunk, in job order, so "latest" below is still its newest job.
  // Per session: is one running, is one queued, how did the latest end.
  const alive = workerAlive(db, now);
  const seen = new Map<string, { running: boolean; queued: boolean; latest: JobRow }>();
  for (const row of rows) {
    const cur = seen.get(row.sid) ?? { running: false, queued: false, latest: row };
    cur.latest = row;
    cur.running ||= row.status === "running" && alive;
    cur.queued ||= row.status === "queued" || (row.status === "running" && !alive);
    seen.set(row.sid, cur);
  }

  const blocked = claudeNotReadyUntil(db, now) !== null;
  for (const session of sessions) {
    const job = seen.get(session.id);
    let state: SummaryState;
    if (job?.running) state = "running";
    else if (job?.queued) state = blocked ? "waiting_for_claude" : "queued";
    else if (job?.latest.status === "failed" && (!session.summarized || job.latest.behind === 1)) {
      state = "failed";
    } else state = session.summarized ? "summarized" : "not_summarized";
    states.set(session.id, state);
  }
  return states;
}

export function withSummaryStates(db: Db, sessions: Session[]): SessionView[] {
  const states = summaryStates(db, sessions);
  return sessions.map((s) => ({ ...s, summaryState: states.get(s.id) ?? "not_summarized" }));
}

export function withSummaryState(db: Db, session: Session): SessionView {
  return withSummaryStates(db, [session])[0] as SessionView;
}

export function detailWithSummaryState(db: Db, detail: SessionDetail): SessionDetailView {
  return { ...detail, session: withSummaryState(db, detail.session) };
}

/** The most of a summary read for its gist: enough for a sentence, small across 50,000 rows. */
const GIST_READ = 400;
const GIST_MAX = 180;

/**
 * A summary's opening sentence, for a timeline row: the first line of prose (headings, list marks
 * and emphasis left out), cut at the first full stop, or at GIST_MAX characters on a word.
 */
export function gistOf(body: string): string | undefined {
  const line = body
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .map((l) =>
      l
        .replace(/^\s*([-*+]\s+|\d+[.)]\s+|>\s*)/, "")
        .replace(/[*_`]/g, "")
        .trim(),
    )
    .find((l) => l.length > 0);
  if (!line) return undefined;
  const sentence = /^(.+?[.!?])(\s|$)/.exec(line)?.[1] ?? line;
  if (sentence.length <= GIST_MAX) return sentence;
  const cut = sentence.slice(0, GIST_MAX);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), GIST_MAX - 30)).trimEnd()}…`;
}

/** The timeline's rows: each summarized session with its gist (one query per ID_CHUNK summaries). */
export function withGists(db: Db, sessions: SessionView[]): SessionRowView[] {
  const ids = sessions.flatMap((s) => (s.summaryMemoryId ? [s.summaryMemoryId] : []));
  const heads = new Map<string, string>();
  for (let start = 0; start < ids.length; start += ID_CHUNK) {
    const chunk = ids.slice(start, start + ID_CHUNK);
    const rows = db
      .prepare(
        `select id, substr(body, 1, ${GIST_READ}) as head from memory
         where id in (${chunk.map(() => "?").join(",")})`,
      )
      .all(...chunk) as { id: string; head: string }[];
    for (const row of rows) heads.set(row.id, row.head);
  }
  // Fetch output for just the sessions in this view, in batches. Never read transcript bodies.
  const outputs = new Map<string, SessionRowView>(
    sessions.map((session) => [session.id, { ...session }]),
  );
  for (let i = 0; i < sessions.length; i += ID_CHUNK) {
    const batch = sessions.slice(i, i + ID_CHUNK).map((s) => s.id);
    const slots = batch.map(() => "?").join(",");
    const links = db
      .prepare(`select id, parent_session_id from session_parent where id in (${slots})`)
      .all(...batch) as { id: string; parent_session_id: string }[];
    for (const link of links) {
      const session = outputs.get(link.id);
      if (session) session.parentSessionId = link.parent_session_id;
    }
    const models = db
      .prepare(`select id,model,delegated from session_model where id in (${slots})`)
      .all(...batch) as { id: string; model: string | null; delegated: number }[];
    for (const info of models) {
      const session = outputs.get(info.id);
      if (!session) continue;
      if (info.model) session.model = info.model;
      if (info.delegated) session.delegated = true;
    }
    const code = db
      .prepare(
        `select session_id,kind,ref,repo,title,url,at from session_commit where session_id in (${slots}) order by at,rowid`,
      )
      .all(...batch) as (NonNullable<SessionRowView["code"]>[number] & { session_id: string })[];
    for (const { session_id, ...item } of code) {
      const row = outputs.get(session_id);
      if (row) {
        row.code ??= [];
        row.code.push(item);
      }
    }
    const skills = db
      .prepare(
        `select distinct session_id,name,skill_id from session_skill where session_id in (${slots}) order by name`,
      )
      .all(...batch) as { session_id: string; name: string; skill_id: string | null }[];
    for (const item of skills) {
      const row = outputs.get(item.session_id);
      if (row) {
        row.skills ??= [];
        row.skills.push({ name: item.name, skillId: item.skill_id });
      }
    }
  }
  return [...outputs.values()].map((s) => {
    const head = s.summaryMemoryId ? heads.get(s.summaryMemoryId) : undefined;
    const gist = head ? gistOf(head) : undefined;
    return gist ? { ...s, gist } : s;
  });
}
