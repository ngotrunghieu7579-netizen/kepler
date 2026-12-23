// `kepler hook session-start`: Claude Code adds whatever this prints to the conversation.
// This is the hot path: no ops/, mcp/, embed/, zod or MCP SDK (blueprint §4). Whatever goes
// wrong, it still prints a briefing (possibly a minimal one) and returns, never throws.
import { buildBriefingWithSources } from "../briefing/briefing.js";
import { SAVE_GUIDANCE } from "../briefing/guidance.js";
import { buildSinceNoteWithSources } from "../briefing/since.js";
import { recordBriefing } from "../db/briefing-record.js";
import { matchProjectForCwd, normalizeFolder } from "../db/folders.js";
import { parsePid, writeLiveSession } from "../db/live-sessions.js";
import { getMeta } from "../db/meta.js";
import { openStore, type Store } from "../db/open.js";
import { guessProject } from "../db/project-guess.js";
import { isValidSessionId } from "../db/safe-ids.js";
import { recordSessionStart } from "../db/session-writes.js";
import { hasRunnableJobs, type JobKind } from "../jobs/queue.js";
import { startDetachedWorker } from "./session-end.js";

export interface SessionStartInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  source?: "startup" | "resume" | "clear" | "compact" | "fork";
}

export interface SessionStartOptions {
  /** The `kepler` script to run as the background worker. No worker is started without it. */
  keplerScript?: string;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}

/** Reads Claude Code's hook JSON leniently: a briefing without it beats no briefing. */
export function parseHookInput(raw: string): SessionStartInput {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as SessionStartInput) : {};
  } catch {
    return {};
  }
}

/** The briefing has a 300 ms target: a locked database means a briefing without recording, not a stall. */
const BUSY_TIMEOUT_MS = 250;
/**
 * Opening is different: without a store there is no briefing at all. A worker opening or closing the
 * store on a slow disk can own the file for longer than the target, so opening gets a second, longer
 * wait. Both waits stay inside the hook's 1.5 s limit.
 */
const OPEN_RETRY_MS = 750;
const SWEEP_EVERY_MS = 60 * 60_000;
/**
 * Embed jobs need the model, which the hook can't check without loading embed/. MCP writes start
 * those. Skill jobs are the host's: it kicks after a skill sync, under its own rules (skill-rules.ts).
 */
const NOT_FOR_THE_HOOK: JobKind[] = [
  "embed_memory",
  "embed_passages",
  "embed_doc",
  "embed_skill",
  "review_skill",
  "check_conflicts",
  // An MCP write that queues it starts the worker itself.
  "record_reference",
];

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

const MINIMAL = `# Memento briefing\n\nMemento could not read its store just now.\n\n${SAVE_GUIDANCE}`;

/** The text for Claude Code to add to the conversation. "" means say nothing. */
export function sessionStart(input: SessionStartInput, options: SessionStartOptions = {}): string {
  const env = options.env ?? process.env;
  if (env.KEPLER_SUMMARIZER === "1") return ""; // the summarizer's own run: never brief or record it
  try {
    return run(input, options);
  } catch {
    // The store failed to open or read. A briefing with the guidance beats an error.
    return MINIMAL;
  }
}

function openForBriefing(): Store {
  try {
    return openStore({ busyTimeoutMs: BUSY_TIMEOUT_MS });
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code !== "string" || !code.startsWith("SQLITE_BUSY")) throw error;
  }
  const store = openStore({ busyTimeoutMs: OPEN_RETRY_MS });
  store.db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`); // writes still give up early
  return store;
}

function run(input: SessionStartInput, options: SessionStartOptions): string {
  const store = openForBriefing();
  try {
    const now = options.now ?? new Date();
    const cwd = text(input.cwd);
    const rawSessionId = text(input.session_id);
    // An id that is not a plain token is ignored: no row, and the briefing does not repeat it.
    const sessionId = rawSessionId !== null && isValidSessionId(rawSessionId) ? rawSessionId : null;

    // Which project is this folder? A relative or missing path means none, and no guess.
    let folder: string | null = null;
    let projectId: string | null = null;
    let guessed = false;
    if (cwd) {
      try {
        folder = normalizeFolder(cwd).path;
        const match = matchProjectForCwd(store.db, cwd);
        if (match && "projectId" in match) projectId = match.projectId;
        else if (!match) {
          const guess = guessProject(store.db, folder);
          if (guess) {
            projectId = guess.projectId;
            guessed = true;
          }
        }
      } catch {
        folder = null;
      }
    }

    // Record the start. A failure here (a newer schema, a locked file) must not lose the briefing.
    let previousActivityAt: string | null = null;
    if (sessionId) {
      try {
        const recorded = recordSessionStart(store, {
          id: sessionId,
          cwd,
          sourcePath: text(input.transcript_path),
          projectId: guessed ? null : projectId,
          now,
        });
        previousActivityAt = recorded.previousActivityAt;
        // Only a session Kepler has a row for may be attributed automatically.
        noteLiveSession(store.dataDir, options.env ?? process.env, sessionId, input.source, now);
      } catch {
        previousActivityAt = null;
      }
    }

    const out = brief(store, input, { projectId, guessed, folder, sessionId, previousActivityAt });
    if (sessionId) {
      // What this session was told, exactly. A failure here never costs the session its briefing.
      try {
        recordBriefing(store, { sessionId, source: "hook", ...out, at: now });
      } catch {}
    }
    kickWorker(store, options, now);
    return out.text;
  } finally {
    store.close();
  }
}

interface BriefContext {
  projectId: string | null;
  guessed: boolean;
  folder: string | null;
  sessionId: string | null;
  previousActivityAt: string | null;
}

function brief(
  store: Store,
  input: SessionStartInput,
  c: BriefContext,
): { text: string; memories: { id: string; version: number }[] } {
  const resumed = input.source === "resume" || input.source === "fork";
  if (resumed && c.previousActivityAt) {
    return buildSinceNoteWithSources(store, {
      projectId: c.projectId,
      since: c.previousActivityAt,
    });
  }
  return buildBriefingWithSources(store, {
    projectId: c.projectId,
    guessed: c.guessed,
    sessionId: c.sessionId,
    folder: c.folder,
  });
}

/**
 * Tells the MCP server which session its claude.exe now runs (startup, resume, clear, compact,
 * fork). Claude Code passes its own pid in CLAUDE_PID; the hook's parent is a shell, never Claude.
 */
function noteLiveSession(
  dataDir: string,
  env: NodeJS.ProcessEnv,
  sessionId: string | null,
  source: string | undefined,
  now: Date,
): void {
  const pid = parsePid(env.CLAUDE_PID);
  if (!sessionId || pid === null) return;
  try {
    writeLiveSession(dataDir, pid, { sessionId, source: text(source), now });
  } catch {
    // Attribution falls back to explicit ids; the briefing must still print.
  }
}

/** The light kick: start the background worker if a job is due or the last sweep is over an hour old. */
function kickWorker(store: Store, options: SessionStartOptions, now: Date): void {
  if (!options.keplerScript) return;
  try {
    const lastSweep = Date.parse(getMeta(store.db, "last_sweep_at") ?? "");
    const sweepDue = Number.isNaN(lastSweep) || now.getTime() - lastSweep > SWEEP_EVERY_MS;
    if (sweepDue || hasRunnableJobs(store.db, NOT_FOR_THE_HOOK, now)) {
      startDetachedWorker(options.keplerScript, options.env);
    }
  } catch {
    // Never let the kick break a briefing.
  }
}
