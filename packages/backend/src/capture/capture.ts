// The `capture_session` job: copies a Claude Code transcript into the data folder and brings the
// session row up to date. Runs in the worker, never in a hook.
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { claudeProjectsDir, codexSessionsDir } from "../claude-paths.js";
import { readConfig } from "../config.js";
import { getMeta } from "../db/meta.js";
import { type Store, writeTx } from "../db/open.js";
import { isValidSessionId, resolveInside, resolveInsideDataDir } from "../db/safe-ids.js";
import { recordSessionCommits } from "../db/session-commits.js";
import { isSubsession, recordParent } from "../db/session-parent.js";
import { fallbackTitle } from "../db/session-rows.js";
import { recordSessionSkills } from "../db/session-skills.js";
import { upsertCapturedSession } from "../db/session-writes.js";
import { enqueue } from "../jobs/queue.js";
import type { JobHandler } from "../jobs/worker.js";
import { appendLog } from "../logs.js";
import { confirmAutomaticSessions } from "../provenance/confirm.js";
import { attachmentTitle } from "../session-title.js";
import { codexMetaOf, isCodexImport } from "../transcripts/codex.js";
import { type SessionCommit, sessionCommits } from "../transcripts/commits.js";
import {
  readTranscriptFile,
  readTranscriptMeta,
  scanEntries,
  scanLines,
} from "../transcripts/read.js";
import { type SkillCall, skillCalls } from "../transcripts/skills.js";
import { toolUseIds } from "../transcripts/tool-calls.js";
import { captureClaudeChildren } from "./claude-subagents.js";
import { applyDelegation, readDelegations } from "./delegations.js";
import { isOwnRun } from "./own-runs.js";

export interface CaptureOptions {
  /** Explicit metadata source for an isolated integration test. */
  delegationDb?: string;
  /** Where Claude Code keeps its transcripts. Defaults to `<claude home>/projects`. */
  projectsDir?: string;
  /** Where Codex keeps its rollouts. Defaults to `<codex home>/sessions`. */
  codexSessionsDir?: string;
  /** Replaceable for tests. */
  now?: Date;
}

const HOUR_MS = 3_600_000;

/**
 * How long after a session ended its transcript may still be missing before capture stops looking.
 * Claude Code writes the file as the session goes, so a session that ended with no file never had
 * a message (or ran with `--no-session-persistence`): retrying can't find what was never written.
 */
const NO_TRANSCRIPT_GRACE_MS = 5 * 60_000;

/** An ended session's file is not there yet: worth one more look, but it is no failure. */
export class TranscriptNotYet extends Error {
  constructor(
    sessionId: string,
    readonly retryAt: Date,
  ) {
    super(`Transcript not found for session ${sessionId}.`);
  }
}

/** A `.jsonl` path strictly inside Claude's projects folder (the hook's transcript_path is untrusted). */
function isTranscriptFileIn(projectsDir: string, file: string): boolean {
  return file.toLowerCase().endsWith(".jsonl") && resolveInside(projectsDir, file) !== null;
}

/** `<projectsDir>/<slug>/<sessionId>.jsonl`, the first folder that has it. */
export function findTranscript(projectsDir: string, sessionId: string): string | null {
  let folders: string[];
  try {
    folders = readdirSync(projectsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return null;
  }
  for (const folder of folders) {
    const candidate = join(projectsDir, folder, `${sessionId}.jsonl`);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Codex's rollout of a thread: `<sessionsDir>/YYYY/MM/DD/rollout-<stamp>-<id>.jsonl`, newest day first. */
export function findCodexRollout(sessionsDir: string, sessionId: string): string | null {
  const suffix = `-${sessionId}.jsonl`;
  const dirs = (dir: string): string[] => {
    try {
      return readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort()
        .reverse();
    } catch {
      return [];
    }
  };
  for (const y of dirs(sessionsDir))
    for (const m of dirs(join(sessionsDir, y)))
      for (const d of dirs(join(sessionsDir, y, m))) {
        const day = join(sessionsDir, y, m, d);
        let names: string[];
        try {
          names = readdirSync(day);
        } catch {
          continue;
        }
        const name = names.find((n) => n.startsWith("rollout-") && n.endsWith(suffix));
        if (name) return join(day, name);
      }
  return null;
}

function findArchivedChild(sessionsDir: string, id: string) {
  const archive = join(dirname(sessionsDir), "archived_sessions");
  try {
    if (!lstatSync(archive).isDirectory()) return null;
    const entry = readdirSync(archive, { withFileTypes: true }).find(
      (e) => e.isFile() && e.name.startsWith("rollout-") && e.name.endsWith(`-${id}.jsonl`),
    );
    return entry ? join(archive, entry.name) : null;
  } catch {
    return null;
  }
}

/** Bind existing rows, or queue only missing provider transcripts named in a delegation. */
export function syncDelegations(store: Store, options: CaptureOptions = {}) {
  if (store.readOnly) return 0;
  const links = readDelegations(store, options.delegationDb);
  if (!links.length) return 0;
  const sessions = options.codexSessionsDir ?? codexSessionsDir();
  const projects = options.projectsDir ?? claudeProjectsDir();
  const known = store.db.prepare("select client from session where id=?").pluck();
  const missing = new Map<string, "codex" | "claude-code">();
  for (const link of links) {
    for (const endpoint of [link.parent, link.child]) {
      const { id, client } = endpoint;
      if (known.get(id) || missing.has(id)) continue;
      const path =
        client === "codex"
          ? (findCodexRollout(sessions, id) ??
            (endpoint === link.child ? findArchivedChild(sessions, id) : null))
          : findTranscript(projects, id);
      if (path) missing.set(id, client);
    }
  }
  return writeTx(store, () => {
    for (const link of links) applyDelegation(store.db, link);
    let queued = 0;
    for (const [sessionId, client] of missing) {
      if (
        enqueue(
          store.db,
          "capture_session",
          client === "codex" ? { sessionId, client } : { sessionId },
        )
      )
        queued++;
    }
    return queued;
  });
}

/** Copies through a temporary file and a rename, so a reader never sees half a copy. */
function copyTranscript(source: string, dest: string): void {
  const temp = `${dest}.${process.pid}.tmp`;
  try {
    copyFileSync(source, temp);
    renameSync(temp, dest);
  } catch (e) {
    try {
      unlinkSync(temp);
    } catch {
      // Nothing to clean up.
    }
    throw e;
  }
}

/**
 * Captures one session. Idempotent: a second run with an unchanged source copies nothing and
 * changes nothing but updated_at. If the file can't be read the copy stays and this throws, so
 * the job retries with backoff.
 */
export function captureSession(
  store: Store,
  {
    sessionId,
    client,
    lastLook,
  }: { sessionId: string; client?: "claude-code" | "codex"; lastLook?: boolean },
  options: CaptureOptions = {},
): void {
  const { db } = store;
  if (!isValidSessionId(sessionId)) return; // nothing to capture, and nothing written

  // 1. Find the transcript.
  const known = db
    .prepare(
      `select client, cwd, source_path, transcript_path, transcript_bytes, last_activity_at, ended_at
       from session where id = ?`,
    )
    .get(sessionId) as
    | {
        client: string;
        cwd: string | null;
        source_path: string | null;
        transcript_path: string | null;
        transcript_bytes: number;
        last_activity_at: string | null;
        ended_at: string | null;
      }
    | undefined;
  if (isOwnRun(known?.cwd, store.dataDir)) return;
  // Only the dedicated sidechain reader can refresh a synthetic child. A
  // generic capture would overwrite its isolated copy with raw sidechain data.
  if (
    known?.client === "claude-code" &&
    sessionId.startsWith("cc-agent-") &&
    isSubsession(db, sessionId)
  )
    return;
  const codex = (known?.client ?? client) === "codex";
  // A recorded path is untrusted: only a .jsonl file inside Claude's projects folder (or Codex's
  // sessions folder, for a Codex session) is copied.
  const sourceDir = codex
    ? (options.codexSessionsDir ?? codexSessionsDir())
    : (options.projectsDir ?? claudeProjectsDir());
  const links = readDelegations(store, options.delegationDb).filter(
    (l) => l.child.id === sessionId || l.parent.id === sessionId,
  );
  const delegated = links.some(
    (l) => l.child.id === sessionId && l.child.client === (codex ? "codex" : "claude-code"),
  );
  const claimed = known?.source_path ?? null;
  const claimedOk = claimed !== null && isTranscriptFileIn(sourceDir, claimed) ? claimed : null;
  let source = claimedOk && existsSync(claimedOk) ? claimedOk : null;
  source ??= codex ? findCodexRollout(sourceDir, sessionId) : findTranscript(sourceDir, sessionId);
  // The application can archive a delegated Codex rollout before Kepler's first scan.
  // Only open the exact native ID named by a verified delegation.
  if (!source && codex && delegated) {
    source = findArchivedChild(sourceDir, sessionId);
    if (source) {
      const entries = scanLines(readTranscriptFile(source)).entries;
      if (!entries[0] || codexMetaOf(entries[0])?.id !== sessionId || isCodexImport(entries))
        return;
    }
  }
  const relative = join("transcripts", `${sessionId}.jsonl`);
  const dest = resolveInsideDataDir(store.dataDir, relative);
  if (!dest) return;
  // The source was moved or deleted (Codex archives them): carry on from Memento's own copy.
  const fromCopy = !source && !!known?.transcript_path && existsSync(dest);
  // A recorded path outside the projects folder, and no transcript of that id inside it: nothing to copy.
  if (!source && !fromCopy && claimed !== null && claimedOk === null) return;
  if (!source && !fromCopy) {
    if (known?.transcript_bytes === 0) {
      // Never ended and nothing written: nothing to copy yet. The sweep picks the file up if it
      // appears, and closes the session as empty if it never does.
      if (!known.ended_at) return;
      // A session that ended a while ago and never had a transcript won't get one.
      const retryAt = new Date(Date.parse(known.ended_at) + NO_TRANSCRIPT_GRACE_MS);
      // The second look is the last, whatever the clock says: a caller's frozen `now` must not loop.
      if (lastLook || (options.now ?? new Date()) >= retryAt) return;
      throw new TranscriptNotYet(sessionId, retryAt);
    }
    throw new Error(`Transcript not found for session ${sessionId}.`);
  }

  // 2. Copy it, unless the stored copy is already the same size as the source.
  let copyIsCurrent = true;
  if (source) {
    // A run of Memento's own that no hook recorded: it is not a session.
    if (!known && isOwnRun(readTranscriptMeta(source).cwd, store.dataDir)) return;
    mkdirSync(join(store.dataDir, "transcripts"), { recursive: true });
    const sourceBytes = statSync(source).size;
    copyIsCurrent =
      known?.transcript_bytes === sourceBytes &&
      existsSync(dest) &&
      statSync(dest).size === sourceBytes;
    if (!copyIsCurrent) copyTranscript(source, dest);
  }

  const meta = readTranscriptMeta(dest);
  if (meta.entries === 0)
    throw new Error(`Transcript has no readable lines: ${basename(source ?? dest)}`);

  // Claude Code only (Codex skills are phase 2), and only when the copy changed: the skills used,
  // and the tool calls made, read from Kepler's own copy; subagents' calls live in their own files
  // next to the source. Their own session copies never replace parent attribution.
  // Codex sessions get their commits and PRs only: skills and attribution stay off until Codex
  // shows a deterministic marker (docs/decisions.md, 2026-12-16).
  const scan = source !== null && !copyIsCurrent;
  let parentId: string | undefined;
  let skills: SkillCall[] = [];
  let commits: SessionCommit[] = [];
  let callIds = new Set<string>();
  if (scan && source) {
    const { entries, codex: thread } = scanEntries(readTranscriptFile(dest));
    if (codex && thread?.id === sessionId) parentId = thread.parentSessionId;
    commits = sessionCommits(entries);
    if (!codex) {
      skills = skillCalls(entries);
      callIds = withSubagentCalls(
        toolUseIds(entries),
        join(dirname(source), sessionId, "subagents"),
      );
    }
  }

  // 3 and 4. Update the row and queue a summary, in one write.
  const { idleHours } = readConfig(store.dataDir).summarizer;
  let corrected: string[] = [];
  writeTx(store, () => {
    // Taken here, after the copy and the read, unless a test injects it.
    const now = options.now ?? new Date();
    const lastActivity = meta.lastAt ?? known?.last_activity_at ?? null;
    const idle =
      lastActivity !== null && now.getTime() - Date.parse(lastActivity) >= idleHours * HOUR_MS;
    const session = upsertCapturedSession(store, {
      id: sessionId,
      client: codex ? "codex" : "claude-code",
      cwd: meta.cwd ?? null,
      sourcePath: source,
      transcriptPath: relative,
      transcriptBytes: meta.bytes,
      startedAt: meta.firstAt ?? null,
      lastActivityAt: meta.lastAt ?? null,
      title: meta.title ?? null,
      endedAt: idle ? lastActivity : null,
      now,
    });
    if (parentId) recordParent(store.db, sessionId, parentId);
    for (const link of links) applyDelegation(db, link);
    if (!known && delegated)
      db.prepare(`update session set project_id=(select parent.project_id from session_parent sp join session parent on parent.id=sp.parent_session_id where sp.id=session.id)
      where id=? and project_id is null and exists(select 1 from session_parent where id=session.id)`).run(
        sessionId,
      );
    if (scan) recordSessionCommits(db, sessionId, commits);
    if (scan && source && !codex) {
      recordSessionSkills(db, sessionId, skills);
      corrected = confirmAutomaticSessions(db, sessionId, callIds, (s) =>
        sessionEvidence(store, sourceDir, s),
      );
    }

    // Discovering spawned threads must not schedule a separate paid summary for each one.
    if (session.endedAt === null || delegated || isSubsession(db, sessionId)) return;
    if (session.transcriptBytes <= session.summarizedBytes) return;
    const since = getMeta(db, "auto_summarize_since");
    const recent =
      since !== undefined && session.lastActivityAt !== null && session.lastActivityAt > since;
    if (recent || session.summaryMemoryId !== null) {
      enqueue(db, "summarize_session", { sessionId });
    }
  });
  for (const line of corrected) appendLog(store.dataDir, "sessions.log", line);
  if (!codex) captureClaudeChildren(store, sourceDir, sessionId, options.now ?? new Date());
}

/**
 * Every tool call a Claude Code session has made, read as it is now: from Claude's file and its
 * subagents' files while they exist (a live or resumed session may have moved past Kepler's copy),
 * else from Kepler's copy, which is then final. Null when neither can be read.
 */
function sessionEvidence(store: Store, sourceDir: string, sessionId: string): Set<string> | null {
  const row = store.db
    .prepare("select source_path, transcript_path from session where id = ?")
    .get(sessionId) as { source_path: string | null; transcript_path: string | null } | undefined;
  if (!row) return null;
  try {
    const source = row.source_path;
    if (source && isTranscriptFileIn(sourceDir, source) && existsSync(source)) {
      const ids = toolUseIds(scanEntries(readTranscriptFile(source)).entries);
      return withSubagentCalls(ids, join(dirname(source), sessionId, "subagents"));
    }
    const copy = row.transcript_path
      ? resolveInsideDataDir(store.dataDir, row.transcript_path)
      : null;
    if (!copy || !existsSync(copy)) return null;
    return toolUseIds(scanEntries(readTranscriptFile(copy)).entries);
  } catch {
    return null;
  }
}

/**
 * Adds the tool calls of a session's subagent transcripts. They only ever prove a call was this
 * session's, so a file that can't be read is simply left out.
 */
function withSubagentCalls(ids: Set<string>, folder: string): Set<string> {
  let names: string[] = [];
  try {
    names = existsSync(folder) ? readdirSync(folder) : [];
  } catch {}
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    try {
      for (const id of toolUseIds(scanEntries(readFileSync(join(folder, name))).entries))
        ids.add(id);
    } catch {}
  }
  return ids;
}

/**
 * The `scan_session` job: a session captured before session skills and commits existed gets them from
 * Kepler's own copy of its transcript. Never reads Claude's file, never re-copies or re-summarizes.
 */
export function scanStoredSession(store: Store, sessionId: string): void {
  if (!isValidSessionId(sessionId)) return;
  const row = store.db
    .prepare("select client, transcript_path from session where id = ?")
    .get(sessionId) as { client: string; transcript_path: string | null } | undefined;
  if (
    !row ||
    (row.client !== "claude-code" && row.client !== "codex") ||
    row.transcript_path === null
  )
    return;
  const copy = resolveInsideDataDir(store.dataDir, row.transcript_path);
  if (!copy || !existsSync(copy)) return;
  const { entries, codex } = scanEntries(readTranscriptFile(copy));
  const skills = row.client === "claude-code" ? skillCalls(entries) : [];
  const commits = sessionCommits(entries);
  writeTx(store, () => {
    if (row.client === "codex" && codex?.id === sessionId && codex.parentSessionId)
      recordParent(store.db, sessionId, codex.parentSessionId);
    recordSessionSkills(store.db, sessionId, skills);
    recordSessionCommits(store.db, sessionId, commits);
  });
}

/** Upgrade only a reproducible automatic title. Never rescan skills or queue a summary. */
export function repairSessionTitle(store: Store, id: string): void {
  if (!isValidSessionId(id)) return;
  const { db } = store;
  const row = db
    .prepare(`select title, transcript_path, project_id from session
    where id=? and client='codex' and title_origin is null and summary_memory_id is null`)
    .get(id) as
    | { title: string; transcript_path: string | null; project_id: string | null }
    | undefined;
  if (!row?.transcript_path || !attachmentTitle(row.title)) return;
  const copy = resolveInsideDataDir(store.dataDir, row.transcript_path);
  if (!copy || !existsSync(copy)) return;
  const meta = readTranscriptMeta(copy);
  if (meta.sessionId !== id || meta.legacyAttachmentTitle !== row.title) return;
  writeTx(store, () => {
    db.prepare(`update session set title=?, title_origin=?
       where id=? and title=? and title_origin is null and summary_memory_id is null and transcript_path=?`).run(
      meta.title ?? fallbackTitle(db, "codex", row.project_id),
      meta.title ? "capture" : "placeholder",
      id,
      row.title,
      row.transcript_path,
    );
  });
}

export const scanSessionHandler: JobHandler = async (store, payload) => {
  const sessionId = (payload as { sessionId?: unknown } | null)?.sessionId;
  if (typeof sessionId !== "string" || sessionId === "") {
    throw new Error("scan_session job has no sessionId.");
  }
  if ((payload as { titleOnly?: number }).titleOnly === 1) repairSessionTitle(store, sessionId);
  else scanStoredSession(store, sessionId);
  return "done";
};

/** The job handler the worker registers. */
export function captureHandler(options: CaptureOptions = {}): JobHandler {
  return async (store, payload) => {
    const p = payload as {
      sessionId?: unknown;
      client?: unknown;
      childrenOnly?: unknown;
      lastLook?: unknown;
    } | null;
    const sessionId = p?.sessionId;
    if (typeof sessionId !== "string" || sessionId === "") {
      throw new Error("capture_session job has no sessionId.");
    }
    if (p?.childrenOnly === true) {
      captureClaudeChildren(
        store,
        options.projectsDir ?? claudeProjectsDir(),
        sessionId,
        options.now ?? new Date(),
      );
      return "done";
    }
    try {
      captureSession(
        store,
        {
          sessionId,
          ...(p?.client === "codex" ? { client: "codex" } : {}),
          ...(p?.lastLook === true ? { lastLook: true } : {}),
        },
        options,
      );
    } catch (error) {
      if (!(error instanceof TranscriptNotYet)) throw error;
      // A new job for later, not a wait: a wait would hold back every other capture in this drain.
      writeTx(store, () =>
        enqueue(
          store.db,
          "capture_session",
          { ...p, lastLook: true },
          {
            runAfter: error.retryAt.toISOString(),
          },
        ),
      );
    }
    return "done";
  };
}
