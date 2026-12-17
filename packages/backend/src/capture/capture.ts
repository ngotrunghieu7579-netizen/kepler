// The `capture_session` job: copies a Claude Code transcript into the data folder and brings the
// session row up to date. Runs in the worker, never in a hook.
import {
  copyFileSync,
  existsSync,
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
import { recordSessionSkills } from "../db/session-skills.js";
import { upsertCapturedSession } from "../db/session-writes.js";
import { enqueue } from "../jobs/queue.js";
import type { JobHandler } from "../jobs/worker.js";
import { appendLog } from "../logs.js";
import { confirmAutomaticSessions } from "../provenance/confirm.js";
import { type SessionCommit, sessionCommits } from "../transcripts/commits.js";
import { readTranscriptFile, readTranscriptMeta, scanEntries } from "../transcripts/read.js";
import { type SkillCall, skillCalls } from "../transcripts/skills.js";
import { toolUseIds } from "../transcripts/tool-calls.js";

export interface CaptureOptions {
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
  { sessionId, client }: { sessionId: string; client?: "claude-code" | "codex" },
  options: CaptureOptions = {},
): void {
  const { db } = store;
  if (!isValidSessionId(sessionId)) return; // nothing to capture, and nothing written

  // 1. Find the transcript.
  const known = db
    .prepare(
      "select client, source_path, transcript_bytes, last_activity_at, ended_at from session where id = ?",
    )
    .get(sessionId) as
    | {
        client: string;
        source_path: string | null;
        transcript_bytes: number;
        last_activity_at: string | null;
        ended_at: string | null;
      }
    | undefined;
  const codex = (known?.client ?? client) === "codex";
  // A recorded path is untrusted: only a .jsonl file inside Claude's projects folder (or Codex's
  // sessions folder, for a Codex session) is copied.
  const sourceDir = codex
    ? (options.codexSessionsDir ?? codexSessionsDir())
    : (options.projectsDir ?? claudeProjectsDir());
  const claimed = known?.source_path ?? null;
  const claimedOk = claimed !== null && isTranscriptFileIn(sourceDir, claimed) ? claimed : null;
  let source = claimedOk && existsSync(claimedOk) ? claimedOk : null;
  source ??= codex ? findCodexRollout(sourceDir, sessionId) : findTranscript(sourceDir, sessionId);
  // A recorded path outside the projects folder, and no transcript of that id inside it: nothing to copy.
  if (!source && claimed !== null && claimedOk === null) return;
  if (!source) {
    // A session that ended a while ago and never had a transcript won't get one: nothing to copy.
    const endedAt = known?.ended_at ? Date.parse(known.ended_at) : Number.NaN;
    const now = options.now ?? new Date();
    if (known?.transcript_bytes === 0 && now.getTime() - endedAt >= NO_TRANSCRIPT_GRACE_MS) return;
    throw new Error(`Transcript not found for session ${sessionId}.`);
  }

  // 2. Copy it, unless the stored copy is already the same size as the source.
  const relative = join("transcripts", `${sessionId}.jsonl`);
  const dest = resolveInsideDataDir(store.dataDir, relative);
  if (!dest) return;
  mkdirSync(join(store.dataDir, "transcripts"), { recursive: true });
  const sourceBytes = statSync(source).size;
  const copyIsCurrent =
    known?.transcript_bytes === sourceBytes &&
    existsSync(dest) &&
    statSync(dest).size === sourceBytes;
  if (!copyIsCurrent) copyTranscript(source, dest);

  const meta = readTranscriptMeta(dest);
  if (meta.entries === 0) throw new Error(`Transcript has no readable lines: ${basename(source)}`);

  // Claude Code only (Codex skills are phase 2), and only when the copy changed: the skills used,
  // and the tool calls made, read from Kepler's own copy; subagents' calls live in their own files
  // next to the source, which Kepler doesn't copy.
  // Codex sessions get their commits and PRs only: skills and attribution stay off until Codex
  // shows a deterministic marker (docs/decisions.md, 2026-12-16).
  const scan = !copyIsCurrent;
  let skills: SkillCall[] = [];
  let commits: SessionCommit[] = [];
  let callIds = new Set<string>();
  if (scan) {
    const entries = scanEntries(readTranscriptFile(dest)).entries;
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
    if (scan) recordSessionCommits(db, sessionId, commits);
    if (scan && !codex) {
      recordSessionSkills(db, sessionId, skills);
      corrected = confirmAutomaticSessions(db, sessionId, callIds, (s) =>
        sessionEvidence(store, sourceDir, s),
      );
    }

    if (session.endedAt === null) return;
    if (session.transcriptBytes <= session.summarizedBytes) return;
    const since = getMeta(db, "auto_summarize_since");
    const recent =
      since !== undefined && session.lastActivityAt !== null && session.lastActivityAt > since;
    if (recent || session.summaryMemoryId !== null) {
      enqueue(db, "summarize_session", { sessionId });
    }
  });
  for (const line of corrected) appendLog(store.dataDir, "sessions.log", line);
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
  const entries = scanEntries(readTranscriptFile(copy)).entries;
  const skills = row.client === "claude-code" ? skillCalls(entries) : [];
  const commits = sessionCommits(entries);
  writeTx(store, () => {
    recordSessionSkills(store.db, sessionId, skills);
    recordSessionCommits(store.db, sessionId, commits);
  });
}

export const scanSessionHandler: JobHandler = async (store, payload) => {
  const sessionId = (payload as { sessionId?: unknown } | null)?.sessionId;
  if (typeof sessionId !== "string" || sessionId === "") {
    throw new Error("scan_session job has no sessionId.");
  }
  scanStoredSession(store, sessionId);
  return "done";
};

/** The job handler the worker registers. */
export function captureHandler(options: CaptureOptions = {}): JobHandler {
  return async (store, payload) => {
    const p = payload as { sessionId?: unknown; client?: unknown } | null;
    const sessionId = p?.sessionId;
    if (typeof sessionId !== "string" || sessionId === "") {
      throw new Error("capture_session job has no sessionId.");
    }
    captureSession(
      store,
      { sessionId, ...(p?.client === "codex" ? { client: "codex" } : {}) },
      options,
    );
    return "done";
  };
}
