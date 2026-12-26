// Session operations. Shared by the MCP server and the app's back-end host.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { findClaudePath } from "../claude-paths.js";
import { readConfig } from "../config.js";
import { briefingsOf } from "../db/briefing-record.js";
import type { Db } from "../db/connection.js";
import { oneLine } from "../db/fold.js";
import { getMemory, rowToMemory } from "../db/memory-rows.js";
import { type Store, writeTx } from "../db/open.js";
import { getProjectRow } from "../db/project-rows.js";
import { withWarnings } from "../db/reviews.js";
import { resolveInsideDataDir } from "../db/safe-ids.js";
import { isSubsession, recordParent } from "../db/session-parent.js";
import { getSessionRow, rowToSession, type SessionRow } from "../db/session-rows.js";
import { KeplerError } from "../errors.js";
import { enqueue } from "../jobs/queue.js";
import { claudeNotReadyUntil, summariesPaused } from "../jobs/state.js";
import { withVersionProvenance } from "../provenance/scope.js";
import { usableTitle } from "../session-title.js";
import { condense, pageOf } from "../transcripts/condense.js";
import {
  type Caller,
  CONFIG_AGENTS,
  CONNECT_CLIENTS,
  type Memory,
  type Session,
  type SessionClient,
  type SessionDetail,
  type SessionTranscript,
} from "../types.js";
import { applyMemoryUpdate, saveMemoryRow } from "./memory.js";
import { resolveProject } from "./projects.js";

const CLIENTS = CONNECT_CLIENTS as readonly [SessionClient, ...SessionClient[]];
const SUMMARY_HINT =
  "This created a new session record. To revise it later, call session_update with the session id.";
const NO_TRANSCRIPT = "No transcript captured for this session.";
const NOT_ASKED =
  "The transcript was not included. Call session_get with include_transcript: true to read it.";
const SUMMARY_QUEUED = "A summary is being written in the background.";
const SUMMARY_PAUSED =
  "A summary is queued, but summaries are paused in Memento's settings, so none is being written now. Read the transcript instead.";
const SUMMARY_BLOCKED =
  "A summary is queued, but Claude Code can't write it right now (signed out, at its usage limit or not answering). Memento tries again later; read the transcript instead.";
const SUMMARY_BLOCKED_KEY =
  "A summary is queued, but the chosen AI can't write it right now (no key, no credit, at its limit or not answering). Memento tries again later; read the transcript instead.";
const SUMMARY_NO_CLAUDE =
  "A summary is queued, but Claude Code wasn't found on this PC, so none can be written until it is installed (or summarizer.claudePath is set in Memento's config.json). Read the transcript instead.";

/**
 * What the note on a queued summary can honestly promise (B-17): the worker is held while
 * summaries are paused or `claude` is not ready, and it can't start at all without `claude`.
 */
function queuedNote(store: Store): string {
  if (summariesPaused(store.db)) return SUMMARY_PAUSED;
  const { ai, summarizer } = readConfig(store.dataDir);
  const claude = ai.provider === "claude-code";
  if (claudeNotReadyUntil(store.db)) return claude ? SUMMARY_BLOCKED : SUMMARY_BLOCKED_KEY;
  try {
    if (claude && !findClaudePath(process.env, summarizer)) return SUMMARY_NO_CLAUDE;
  } catch {
    // Finding `claude` is the worker's problem to report; the queue itself stands.
  }
  return SUMMARY_QUEUED;
}

export const saveSessionSummaryInput = z.object({
  parent_session_id: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe(
      "Cursor, GitHub Copilot, Gemini CLI, Antigravity and Zed only. For a subagent, supply the Memento session ID returned when its parent was saved. Never guess a parent.",
    ),
  title: z.string().trim().min(1).max(200).describe("What the chat was about, on one line"),
  summary: z
    .string()
    .trim()
    .min(1)
    .max(20_000)
    .describe("What was discussed, decided and left open"),
  project: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Project name or id; leave out for general"),
});
export type SaveSessionSummaryInput = z.input<typeof saveSessionSummaryInput>;

export const listSessionsInput = z.object({
  project: z.string().trim().min(1).optional().describe("Project name or id"),
  client: z.enum(CLIENTS).optional().describe("Only sessions from this client"),
  // An ISO date or datetime. Normalised to ISO UTC in listSessions before comparing.
  since: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Only sessions after this ISO date, e.g. 2026-12-01"),
  until: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Only sessions that started before this ISO date, e.g. 2026-12-08"),
  general: z
    .boolean()
    .optional()
    .describe("true: only sessions filed under no project (general, or not yet filed)"),
  unsummarized: z.boolean().optional().describe("true: only sessions that have no summary yet"),
  offset: z.number().int().min(0).default(0).describe("Skip this many, to read the next page"),
  limit: z.number().int().min(1).max(200).default(20).describe("How many to return, at most 200"),
  include_archived: z.boolean().default(false).describe("Also list archived sessions"),
});
export type ListSessionsInput = z.input<typeof listSessionsInput>;

export const idInput = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .describe("The session's id, from session_list, a search or a briefing"),
});
export type SessionIdInput = z.input<typeof idInput>;

export const getSessionInput = idInput.extend({
  include_transcript: z
    .boolean()
    .optional()
    .describe("Return the transcript too (a session with no summary always returns it)"),
  page: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Transcript page, from 1 (20,000 characters each). Past the end gives the last page"),
  include_briefings: z
    .boolean()
    .optional()
    .describe(
      "Also return the exact briefings this session received, with the memory versions in each",
    ),
});
export type GetSessionInput = z.input<typeof getSessionInput>;

export const updateSessionInput = idInput.extend({
  title: z.string().trim().min(1).max(200).optional().describe("A new title, on one line"),
  summary: z
    .string()
    .trim()
    .min(1)
    .max(20_000)
    .optional()
    .describe("A new summary, replacing the old one; its history keeps the old one"),
  // undefined = unchanged, null = general, a string = that project.
  project: z
    .string()
    .trim()
    .min(1)
    .nullable()
    .optional()
    .describe("Project name or id; null moves it to general"),
  reason: z.string().trim().max(500).optional().describe("Why it changed, kept in the history"),
});
export type UpdateSessionInput = z.input<typeof updateSessionInput>;

function requireSession(db: Db, id: string): Session {
  const s = getSessionRow(db, id);
  if (!s) throw new KeplerError("not_found", `No session with id ${id}.`);
  return s;
}

export function saveSessionSummary(
  store: Store,
  caller: Caller,
  raw: SaveSessionSummaryInput,
): { session: Session; summary: Memory; hint: string } {
  const input = saveSessionSummaryInput.parse(raw);
  input.title = oneLine(input.title);
  if (!(CONNECT_CLIENTS as readonly string[]).includes(caller)) {
    throw new KeplerError("invalid", "Only a connected agent can save a session summary.");
  }
  return writeTx(store, () => {
    const parentId = input.parent_session_id;
    if (parentId && !(CONFIG_AGENTS as readonly string[]).includes(caller)) {
      throw new KeplerError("invalid", "This client cannot supply a parent session.");
    }
    const parent = parentId ? requireSession(store.db, parentId) : undefined;
    const projectId = input.project
      ? resolveProject(store, input.project).id
      : (parent?.projectId ?? null);
    if (parent && (parent.client !== caller || parent.projectId !== projectId || parent.archived)) {
      throw new KeplerError("invalid", "Choose an active parent from the same client and project.");
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    // The session goes in first: the summary memory references it.
    store.db
      .prepare(
        `insert into session (id, client, project_id, title, started_at, ended_at, archived, created_at, updated_at)
         values (:id, :client, :projectId, :title, :now, :now, 0, :now, :now)`,
      )
      .run({ id, client: caller, projectId, title: input.title, now });
    if (parentId) recordParent(store.db, id, parentId);
    // The summary is that session's own: its version 1 is attributed to it.
    // The caller's tool call belongs to the caller's session, not to this new one.
    const summary = withVersionProvenance(
      { sessionId: id, attribution: "automatic", toolUseId: null },
      () =>
        saveMemoryRow(store.db, caller, {
          title: input.title,
          body: input.summary,
          kind: "session_summary",
          pinned: false,
          projectId,
          sessionId: id,
        }),
    );
    store.db.prepare("update session set summary_memory_id = ? where id = ?").run(summary.id, id);
    return { session: requireSession(store.db, id), summary, hint: SUMMARY_HINT };
  });
}

export const writeSessionSummaryInput = z.object({
  sessionId: z.string().trim().min(1),
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(20_000),
});
export type WriteSessionSummaryInput = z.input<typeof writeSessionSummaryInput>;

const SUMMARY_CONTINUED = "summary updated (session continued)";

/**
 * Writes the summary of an existing session (the summarizer's one write to a memory it did not
 * just create). The first call creates the session_summary memory; later calls update it through
 * applyMemoryUpdate, so version 1 stays in its history. The session's title follows the summary's.
 */
export function writeSessionSummary(
  store: Store,
  caller: Caller,
  raw: WriteSessionSummaryInput,
): { session: Session; summary: Memory } {
  const input = writeSessionSummaryInput.parse(raw);
  input.title = oneLine(input.title);
  // Every version of the summary written here belongs to the summarized session.
  const provenance = { sessionId: input.sessionId, attribution: "automatic" } as const;
  return withVersionProvenance(provenance, () =>
    writeTx(store, () => {
      const db = store.db;
      const session = requireSession(db, input.sessionId);
      // Recheck inside the write transaction: the user may have renamed it during the AI call.
      const manual = db
        .prepare("select 1 from session where id = ? and title_origin = 'manual'")
        .get(session.id);
      if (manual || !usableTitle(input.title)) input.title = session.title;
      let summary: Memory;
      if (session.summaryMemoryId && getMemory(db, session.summaryMemoryId)) {
        summary = applyMemoryUpdate(
          db,
          caller,
          session.summaryMemoryId,
          { title: input.title, body: input.summary },
          SUMMARY_CONTINUED,
        );
      } else {
        summary = saveMemoryRow(db, caller, {
          title: input.title,
          body: input.summary,
          kind: "session_summary",
          pinned: false,
          projectId: session.projectId,
          sessionId: session.id,
        });
      }
      db.prepare(
        "update session set title = ?, title_origin = case when title_origin = 'manual' then 'manual' else 'summary' end, summary_memory_id = ?, updated_at = ? where id = ?",
      ).run(input.title, summary.id, new Date().toISOString(), session.id);
      return { session: requireSession(db, session.id), summary };
    }),
  );
}

export function listSessions(store: Store, _caller: Caller, raw: ListSessionsInput): Session[] {
  return querySessions(store, listSessionsInput.parse(raw));
}

/** The most sessions the app's timeline is sent: a safety stop, far past any real store. */
export const SESSION_ROWS_MAX = 50_000;

/** listSessions' filters, without Claude's cap of 200: by default, every session. */
export const listSessionRowsInput = listSessionsInput.extend({
  limit: z.number().int().min(1).max(SESSION_ROWS_MAX).default(SESSION_ROWS_MAX),
});
export type ListSessionRowsInput = z.input<typeof listSessionRowsInput>;

/** Every session for the app's Sessions timeline, newest first. App-only: no MCP tool. */
export function listSessionRows(
  store: Store,
  _caller: Caller,
  raw: ListSessionRowsInput = {},
): Session[] {
  return querySessions(store, listSessionRowsInput.parse(raw));
}

/** How many sessions match listSessions' filters, over every page: session_list's total. */
export function countSessions(store: Store, _caller: Caller, raw: ListSessionsInput): number {
  const { where, params } = sessionFilter(store, listSessionsInput.parse(raw));
  return (
    store.db
      .prepare(
        `select count(*) as n from session ${where.length ? `where ${where.join(" and ")}` : ""}`,
      )
      .get(params) as { n: number }
  ).n;
}

function querySessions(store: Store, input: z.output<typeof listSessionsInput>): Session[] {
  const { where, params } = sessionFilter(store, input);
  params.limit = input.limit;
  params.offset = input.offset;
  const rows = store.db
    .prepare(
      `select * from session_display ${where.length ? `where ${where.join(" and ")}` : ""}
       order by started_at desc, rowid desc limit :limit offset :offset`,
    )
    .all(params) as Parameters<typeof rowToSession>[0][];
  return rows.map(rowToSession);
}

function sessionFilter(
  store: Store,
  input: z.output<typeof listSessionsInput>,
): { where: string[]; params: Record<string, string | number> } {
  const where: string[] = [];
  const params: Record<string, string | number> = {};
  if (!input.include_archived) where.push("archived = 0");
  if (input.project) {
    where.push("project_id = :projectId");
    params.projectId = resolveProject(store, input.project).id;
  }
  if (input.client) {
    where.push("client = :client");
    params.client = input.client;
  }
  if (input.project && input.general) {
    throw new KeplerError("invalid", "Pass project or general, not both.");
  }
  if (input.general) where.push("project_id is null");
  if (input.unsummarized) where.push("summary_memory_id is null");
  const iso = (name: string, value: string): string => {
    const ms = Date.parse(value);
    if (Number.isNaN(ms)) {
      throw new KeplerError("invalid", `${name} must be an ISO date or datetime, got "${value}".`);
    }
    return new Date(ms).toISOString();
  };
  if (input.since) {
    where.push("started_at >= :since");
    params.since = iso("since", input.since);
  }
  if (input.until) {
    where.push("started_at < :until");
    params.until = iso("until", input.until);
  }
  return { where, params };
}

function sessionDetail(db: Db, session: Session, transcript: SessionTranscript): SessionDetail {
  const rows = db
    .prepare(
      `select * from memory where session_id = :id and id is not :summaryId
       order by created_at desc, rowid desc`,
    )
    .all({ id: session.id, summaryId: session.summaryMemoryId }) as Parameters<
    typeof rowToMemory
  >[0][];
  const memories = rows.map(rowToMemory);
  return {
    session,
    summary: session.summaryMemoryId ? (getMemory(db, session.summaryMemoryId) ?? null) : null,
    memories,
    ...withWarnings(db, memories),
    transcript,
  };
}

/** The data-folder-relative path of the session's transcript copy, if it has one. */
function transcriptPathOf(db: Db, id: string): string | null {
  const row = db.prepare("select transcript_path from session where id = ?").get(id) as
    | Pick<SessionRow, "transcript_path">
    | undefined;
  return row?.transcript_path || null;
}

/**
 * Makes sure a summarize job is queued or running for the session. True when one is.
 * Not when the session has nothing left to summarize (the handler marks a session with no text
 * summarized), nor when its latest summarize job failed: it ran out of attempts, and opening the
 * session must not start five more `claude` runs. The user retries from the app (milestone 3).
 */
function ensureSummaryQueued(store: Store, sessionId: string): boolean {
  if (store.readOnly) return false;
  const row = store.db
    .prepare("select transcript_bytes, summarized_bytes from session where id = ?")
    .get(sessionId) as { transcript_bytes: number; summarized_bytes: number } | undefined;
  if (!row || row.summarized_bytes >= row.transcript_bytes) return false;
  const latest = () =>
    store.db
      .prepare(
        `select status from job
         where kind = 'summarize_session' and json_extract(payload, '$.sessionId') = ?
         order by id desc limit 1`,
      )
      .get(sessionId) as { status: string } | undefined;
  const pending = () => {
    const status = latest()?.status;
    return status === "queued" || status === "running";
  };
  if (pending()) return true;
  if (latest()?.status === "failed") return false;
  try {
    writeTx(store, () => {
      if (!pending()) enqueue(store.db, "summarize_session", { sessionId });
    });
  } catch {
    return false; // reading must not fail because the queue could not be written
  }
  return pending();
}

export function getSession(store: Store, caller: Caller, raw: GetSessionInput): SessionDetail {
  const detail = sessionWithTranscript(store, caller, raw);
  if (getSessionInput.parse(raw).include_briefings !== true) return detail;
  return { ...detail, briefings: briefingsOf(store.db, detail.session.id) };
}

function sessionWithTranscript(store: Store, caller: Caller, raw: GetSessionInput): SessionDetail {
  const input = getSessionInput.parse(raw);
  const session = requireSession(store.db, input.id);
  const relPath = transcriptPathOf(store.db, session.id);
  if (!relPath) return sessionDetail(store.db, session, { available: false, note: NO_TRANSCRIPT });

  const wanted =
    input.include_transcript === true || input.page !== undefined || !session.summarized;
  if (!wanted) return sessionDetail(store.db, session, { available: false, note: NOT_ASKED });

  let text: string;
  try {
    // The whole transcript, no cap: the pages must cover everything.
    const file = resolveInsideDataDir(store.dataDir, relPath);
    if (!file) return sessionDetail(store.db, session, { available: false, note: NO_TRANSCRIPT });
    text = condense(file).text;
  } catch {
    return sessionDetail(store.db, session, { available: false, note: NO_TRANSCRIPT });
  }
  const page = pageOf(text, input.page ?? 1);
  const queued =
    !session.summarized &&
    session.endedAt !== null &&
    caller !== "summarizer" &&
    !isSubsession(store.db, session.id) &&
    ensureSummaryQueued(store, session.id);
  const transcript: SessionTranscript = {
    available: true,
    ...page,
    ...(queued ? { note: queuedNote(store) } : {}),
  };
  return sessionDetail(store.db, session, transcript);
}

export function updateSession(
  store: Store,
  caller: Caller,
  raw: UpdateSessionInput,
): SessionDetail {
  const parsed = updateSessionInput.parse(raw);
  const { id, summary, project, reason } = parsed;
  const title = parsed.title === undefined ? undefined : oneLine(parsed.title);
  return writeTx(store, () => {
    const db = store.db;
    let session = requireSession(db, id);
    const now = () => new Date().toISOString();

    if (title !== undefined && title !== session.title) {
      db.prepare(
        "update session set title = ?, title_origin = 'manual', updated_at = ? where id = ?",
      ).run(title, now(), id);
      if (session.summaryMemoryId) {
        applyMemoryUpdate(
          db,
          caller,
          session.summaryMemoryId,
          { title },
          reason ?? "session renamed",
        );
      }
    }

    if (summary !== undefined) {
      if (session.summaryMemoryId) {
        applyMemoryUpdate(
          db,
          caller,
          session.summaryMemoryId,
          { body: summary },
          reason ?? "summary corrected",
        );
      } else {
        const current = requireSession(db, id);
        const memory = saveMemoryRow(db, caller, {
          title: title ?? current.title,
          body: summary,
          kind: "session_summary",
          pinned: false,
          projectId: current.projectId,
          reason,
          sessionId: id,
        });
        db.prepare("update session set summary_memory_id = ?, updated_at = ? where id = ?").run(
          memory.id,
          now(),
          id,
        );
      }
    }

    if (project !== undefined) {
      const target = project === null ? null : resolveProject(store, project);
      const projectId = target?.id ?? null;
      if (projectId !== session.projectId) {
        db.prepare("update session set project_id = ?, updated_at = ? where id = ?").run(
          projectId,
          now(),
          id,
        );
      }
      const label = target ? getProjectRow(db, target.id)?.name : "general";
      const ids = db.prepare("select id from memory where session_id = ?").all(id) as {
        id: string;
      }[];
      for (const m of ids) {
        applyMemoryUpdate(db, caller, m.id, { projectId }, reason ?? `session moved to ${label}`);
      }
    }

    session = requireSession(db, id);
    return sessionDetail(db, session, {
      available: false,
      note: transcriptPathOf(db, id) ? NOT_ASKED : NO_TRANSCRIPT,
    });
  });
}

function setArchived(store: Store, raw: SessionIdInput, archived: boolean): Session {
  const { id } = idInput.parse(raw);
  return writeTx(store, () => {
    const current = requireSession(store.db, id);
    if (current.archived === archived) return current;
    store.db
      .prepare("update session set archived = ?, updated_at = ? where id = ?")
      .run(archived ? 1 : 0, new Date().toISOString(), id);
    return requireSession(store.db, id);
  });
}

export function archiveSession(store: Store, _caller: Caller, raw: SessionIdInput): Session {
  return setArchived(store, raw, true);
}

export function restoreSession(store: Store, _caller: Caller, raw: SessionIdInput): Session {
  return setArchived(store, raw, false);
}
