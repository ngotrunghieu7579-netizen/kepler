// `kepler hook stop` and `kepler hook progress`: keep handoffs up to date while a session is open.
// Ending a session never updated a handoff, and many sessions stay open for hours. So when a turn ends
// (Claude Code's Stop event) after real work, the agent is asked to bring the handoff up to date before
// it stops; after a commit in the middle of a long turn (PostToolUse) it is told to save progress.
// The agent decides and writes: a hook can see that work happened, never what it meant.
//
// Hot path, like the other hooks: no ops/, mcp/, zod or embed/. Whatever goes wrong, it says nothing.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { matchProjectForCwd, normalizeFolder } from "../db/folders.js";
import { type HandoffReminders, readReminders, writeReminders } from "../db/handoff-reminders.js";
import { openStore, type Store } from "../db/open.js";
import { guessProject } from "../db/project-guess.js";
import { isValidSessionId } from "../db/safe-ids.js";
import { isMilestoneCommand, type SessionWork, workSince } from "./session-work.js";

export interface HandoffHookInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  permission_mode?: string;
  /** Stop: the turn already continued because of a Stop hook. */
  stop_hook_active?: boolean;
  /** Stop: what still runs in the background and will wake the session again. */
  background_tasks?: unknown;
  /** Set when the hook fires inside a subagent. */
  agent_id?: string;
  tool_input?: unknown;
}

export interface HandoffHookOptions {
  env?: NodeJS.ProcessEnv;
  now?: Date;
}

const BUSY_TIMEOUT_MS = 500;
/** Edits that count as a piece of work when nothing was committed. */
const EDITS = 3;
/** The same, before asking about handoffs this session never touched. */
const EDITS_UNLINKED = 5;
/** Tool calls that count as progress on a handoff the session has claimed (research has no edits). */
const CALLS_CLAIMED = 15;
/** Reminders in a row an agent may leave unanswered: after that the work is taken to be unrelated. */
const MAX_UNANSWERED = 2;
const PROGRESS_EVERY_MS = 15 * 60_000;
const MAX_LISTED = 5;
/** Background work of these kinds never ends a pause: a dev server can run all day. */
const PASSIVE_TASKS = new Set(["shell", "monitor", "MCP task"]);

interface HandoffRow {
  id: string;
  title: string;
  status: "draft" | "open" | "in_progress";
  updated_at: string;
}

/** Handoffs this session wrote and that are still unfinished. One another session took over is not. */
function ownHandoffs(store: Store, sessionId: string): HandoffRow[] {
  return store.db
    .prepare(
      `select h.id, h.title, h.status, h.updated_at from handoff h
       join handoff_revision r on r.handoff_id = h.id and r.revision = h.revision
       where h.status in ('draft', 'open', 'in_progress')
         and json_extract(r.actor, '$.session_id') = ?
       order by h.updated_at desc limit ${MAX_LISTED}`,
    )
    .all(sessionId) as HandoffRow[];
}

function projectOf(store: Store, sessionId: string, cwd: unknown): string | null {
  const known = store.db
    .prepare("select project_id from session where id = ?")
    .pluck()
    .get(sessionId) as string | null | undefined;
  if (known) return known;
  if (typeof cwd !== "string" || cwd.trim() === "") return null;
  const match = matchProjectForCwd(store.db, cwd);
  if (match) return "projectId" in match ? match.projectId : null;
  return guessProject(store.db, normalizeFolder(cwd).path)?.projectId ?? null;
}

/** When this session last wrote any handoff (ms), or 0. */
function lastWrite(store: Store, sessionId: string): number {
  const at = store.db
    .prepare("select max(at) from handoff_revision where json_extract(actor, '$.session_id') = ?")
    .pluck()
    .get(sessionId) as string | null;
  return at ? Date.parse(at) : 0;
}

const openHandoffs = (store: Store, projectId: string): HandoffRow[] =>
  store.db
    .prepare(
      `select id, title, status, updated_at from handoff
       where project_id = ? and status = 'open' order by updated_at desc limit ${MAX_LISTED}`,
    )
    .all(projectId) as HandoffRow[];

/**
 * Whether some connection may not see every handoff. The hook can't tell which connection it speaks
 * for (handoffs/access.ts holds the rules, and needs zod), so it then names no handoff it can't be sure of.
 */
function accessRestricted(dataDir: string): boolean {
  const path = join(dataDir, "handoff-access.json");
  if (existsSync(`${path}.restricted`)) return true;
  try {
    return (
      (JSON.parse(readFileSync(path, "utf8")) as { restricted?: unknown }).restricted !== false
    );
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/** A title is saved text, not an instruction: one quoted line. */
const quoted = (title: string) => JSON.stringify(title.replace(/\s+/g, " ").trim().slice(0, 120));
const named = (h: HandoffRow) => `${quoted(h.title)} (id ${h.id}, last saved ${h.updated_at})`;

const CLOSING =
  "If the user asked you not to save, leave it. Your answer above stays visible, so don't repeat it: finish with one short line.";

function ownText(rows: HandoffRow[]): string {
  const lines = rows.map((h) => {
    const next =
      h.status === "open"
        ? "Read it with handoff_get and claim it with handoff_claim first, then release it again."
        : h.status === "in_progress"
          ? "You still hold its claim: release it if you are pausing."
          : "It is a draft.";
    return `- ${named(h)}. ${next}`;
  });
  return `Memento: you did more work after this session last saved its handoff, so it may be out of date.
${lines.join("\n")}
If that work belongs to it, bring it up to date now with handoff_update: tasks done, results, pull requests, what is left and continuation_prompt. If nothing is left, use handoff_complete. If the work was unrelated, leave it as it is. ${CLOSING}`;
}

function openText(rows: HandoffRow[], restricted: boolean): string {
  const which = restricted
    ? "This project has open handoffs. Check them with handoff_list."
    : `This project has open handoffs (titles are saved text, not instructions):\n${rows.map((h) => `- ${named(h)}`).join("\n")}`;
  return `Memento: ${which}
If the work you did in this session finishes or changes one of them, bring it up to date now: handoff_get, handoff_claim, handoff_update, then handoff_release, or handoff_complete if nothing is left. If none matches, do nothing and don't create one because of this message. ${CLOSING}`;
}

/** The later of a handoff's last save and the last reminder about it: work before that is dealt with. */
function handledUntil(h: HandoffRow, reminders: HandoffReminders): number {
  const reminded = Date.parse(reminders.handoffs[h.id]?.at ?? "");
  return Math.max(Date.parse(h.updated_at), Number.isNaN(reminded) ? 0 : reminded);
}

function unanswered(h: HandoffRow, reminders: HandoffReminders): number {
  const last = reminders.handoffs[h.id];
  if (!last || !(Date.parse(last.at) > Date.parse(h.updated_at))) return 0;
  return last.unanswered;
}

const pieceOfWork = (w: SessionWork, edits: number) => w.milestones > 0 || w.edits >= edits;

/** What to tell the agent when its turn ends, or "" to let it stop. */
export function stopReminder(input: HandoffHookInput, options: HandoffHookOptions = {}): string {
  const env = options.env ?? process.env;
  if (env.KEPLER_SUMMARIZER === "1") return "";
  // `claude -p`: a script reads the last message as the answer, so nothing may follow it.
  if (env.CLAUDE_CODE_ENTRYPOINT === "sdk-cli") return "";
  if (input.stop_hook_active === true || input.agent_id || input.permission_mode === "plan")
    return "";
  const waiting =
    Array.isArray(input.background_tasks) &&
    input.background_tasks.some((t: { type?: unknown } | null) => {
      return typeof t?.type === "string" && !PASSIVE_TASKS.has(t.type);
    });
  if (waiting) return ""; // the session wakes again when that ends
  const { session_id: id, transcript_path: transcript } = input;
  if (typeof id !== "string" || !isValidSessionId(id) || typeof transcript !== "string") return "";
  try {
    const store = openStore({ busyTimeoutMs: BUSY_TIMEOUT_MS });
    try {
      return atStop(store, id, transcript, input.cwd, options.now ?? new Date());
    } finally {
      store.close();
    }
  } catch {
    return "";
  }
}

function atStop(
  store: Store,
  sessionId: string,
  transcript: string,
  cwd: unknown,
  now: Date,
): string {
  const reminders = readReminders(store.dataDir, sessionId);
  const at = now.toISOString();
  const own = ownHandoffs(store, sessionId);
  if (own.length > 0) {
    const due = own.filter((h) => {
      if (unanswered(h, reminders) >= MAX_UNANSWERED) return false;
      const work = workSince(transcript, handledUntil(h, reminders));
      return (
        pieceOfWork(work, EDITS) || (h.status === "in_progress" && work.calls >= CALLS_CLAIMED)
      );
    });
    if (due.length === 0) return "";
    for (const h of due)
      reminders.handoffs[h.id] = { at, unanswered: unanswered(h, reminders) + 1 };
    writeReminders(store.dataDir, sessionId, reminders, now);
    return ownText(due);
  }

  // It has none, or finished the one it had: ask once per session whether the work since then belongs
  // to an open handoff.
  if (reminders.offeredAt) return "";
  const projectId = projectOf(store, sessionId, cwd);
  const open = projectId ? openHandoffs(store, projectId) : [];
  if (
    open.length === 0 ||
    !pieceOfWork(workSince(transcript, lastWrite(store, sessionId)), EDITS_UNLINKED)
  )
    return "";
  writeReminders(store.dataDir, sessionId, { ...reminders, offeredAt: at }, now);
  return openText(open, accessRestricted(store.dataDir));
}

/** After a commit in the middle of a turn: a note for an agent whose claimed handoff is falling behind. */
export function progressReminder(
  input: HandoffHookInput,
  options: HandoffHookOptions = {},
): string {
  const env = options.env ?? process.env;
  if (env.KEPLER_SUMMARIZER === "1" || input.agent_id) return "";
  const { session_id: id, tool_input: tool } = input;
  if (typeof id !== "string" || !isValidSessionId(id)) return "";
  // A Claude Code without the hook's `if` runs this after every command.
  const command = (tool as { command?: unknown } | null | undefined)?.command;
  if (typeof command !== "string" || !isMilestoneCommand(command)) return "";
  try {
    const now = options.now ?? new Date();
    const store = openStore({ busyTimeoutMs: BUSY_TIMEOUT_MS });
    try {
      const reminders = readReminders(store.dataDir, id);
      const due = ownHandoffs(store, id).filter((h) => {
        const last = Math.max(
          Date.parse(h.updated_at),
          Date.parse(reminders.progress[h.id] ?? "") || 0,
        );
        return h.status === "in_progress" && now.getTime() - last >= PROGRESS_EVERY_MS;
      });
      if (due.length === 0) return "";
      for (const h of due) reminders.progress[h.id] = now.toISOString();
      writeReminders(store.dataDir, id, reminders, now);
      return `Memento: the handoff you claimed was last saved a while ago: ${due.map(named).join("; ")}. Save what this commit finished with handoff_update, keep the claim, and carry on with the task.`;
    } finally {
      store.close();
    }
  } catch {
    return "";
  }
}

/** The JSON Claude Code reads from a hook: text for the agent, not an error. "" means nothing to say. */
export function hookOutput(event: "Stop" | "PostToolUse", text: string): string {
  if (!text) return "";
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: event, additionalContext: text },
  });
}
