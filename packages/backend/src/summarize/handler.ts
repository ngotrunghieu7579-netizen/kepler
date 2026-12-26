// The `summarize_session` job: condenses a finished session's transcript copy, asks the chosen AI
// for a title, a summary and memories in one call, checks the reply and saves it.
import { ask as realAsk } from "../ai/ask.js";
import { waitOrThrow } from "../ai/outcome.js";
import type { Ask } from "../ai/types.js";
import { isOwnRun } from "../capture/own-runs.js";
import { readConfig } from "../config.js";
import { oneLine } from "../db/fold.js";
import { getMemory } from "../db/memory-rows.js";
import { getMeta, setMeta } from "../db/meta.js";
import { type Store, writeTx } from "../db/open.js";
import { eligible } from "../db/reviews.js";
import { resolveInsideDataDir } from "../db/safe-ids.js";
import type { SessionRow } from "../db/session-rows.js";
import { claudeNotReadyUntil } from "../jobs/state.js";
import type { JobHandler } from "../jobs/worker.js";
import { appendLog } from "../logs.js";
import { saveMemory } from "../ops/memory.js";
import { writeSessionSummary } from "../ops/sessions.js";
import { condense } from "../transcripts/condense.js";
import { type Comparer, compare } from "./compare.js";
import {
  buildPrompt,
  parseReply,
  SUMMARY_SCHEMA,
  SUMMARY_SYSTEM,
  type SummaryReply,
} from "./prompt.js";

/** How much of the already-summarized part a continuation gets as context. */
const CONTEXT_TAIL_CHARS = 4_000;
const BACKLOG_META_KEY = "last_backlog_summary_at";
const MAX_OUTPUT = 16_000;
/** The most already-saved titles the prompt lists. */
const SAVED_TITLES = 50;

export interface SummarizeHandlerOptions {
  /** The real ask() by default. */
  ask?: Ask;
  /** The clock for backlog pacing. Replaceable for tests. */
  now?: () => Date;
  /** The conflict functions the compare step uses. Replaceable for tests. */
  comparer?: Comparer;
}

interface Payload {
  sessionId: string;
  /** A backlog job: paced by `backlogGapSeconds`. (The queue also gives it priority 5.) */
  backlog: boolean;
}

function parsePayload(payload: unknown): Payload {
  const p = (payload ?? {}) as { sessionId?: unknown; backlog?: unknown };
  if (typeof p.sessionId !== "string" || p.sessionId === "") {
    throw new Error("summarize_session job has no sessionId.");
  }
  return { sessionId: p.sessionId, backlog: p.backlog === true };
}

/**
 * The handler the worker registers for `summarize_session`. Returns "done" when the session was
 * summarized or there is nothing to do, `{ waitUntil }` when the AI is not ready (or a backlog
 * job came too soon), and throws when the call failed or its reply was unusable (an attempt).
 */
export function summarizeHandler(options: SummarizeHandlerOptions = {}): JobHandler {
  const clock = options.now ?? (() => new Date());
  const ask = options.ask ?? realAsk;
  // When the AI is not ready until this time, no job of this handler calls it again: the next one
  // would only hit the same wall. One handler lives for one drain, so this resets with the worker.
  let blockedUntil: Date | null = null;

  return async (store, rawPayload) => {
    const { sessionId, backlog } = parsePayload(rawPayload);
    const log = (line: string) =>
      appendLog(store.dataDir, "summarizer.log", `session=${sessionId} ${line}`);
    const { db } = store;

    // 1. Is there anything to summarize?
    const current = () =>
      db.prepare("select * from session where id = ?").get(sessionId) as SessionRow | undefined;
    const session = current();
    const skip = (why: string): "done" => {
      log(`skipped: ${why}`);
      return "done";
    };
    if (!session) return skip("the session no longer exists");
    if (session.archived) return skip("the session is archived");
    if (isOwnRun(session.cwd, store.dataDir)) return skip("Memento's own AI run");
    if (!session.transcript_path) return skip("no transcript copy");
    if (session.ended_at === null) return skip("the session is not finished (resumed)");
    if (session.transcript_bytes <= session.summarized_bytes) return skip("nothing new");

    // The stored mark is checked too: a retry or a resume clears it, and this handler must then try again.
    if (blockedUntil && clock() < blockedUntil && claudeNotReadyUntil(db, clock()) !== null) {
      log(`waiting: the AI is not ready until ${blockedUntil.toISOString()}`);
      return { waitUntil: blockedUntil };
    }

    // 2. A backlog job waits for its turn.
    const config = readConfig(store.dataDir).summarizer;
    if (backlog) {
      const last = getMeta(db, BACKLOG_META_KEY);
      const lastMs = last ? Date.parse(last) : Number.NaN;
      if (!Number.isNaN(lastMs)) {
        const readyAt = lastMs + config.backlogGapSeconds * 1000;
        if (clock().getTime() < readyAt) return { waitUntil: new Date(readyAt) };
      }
    }

    // 3. Condense. A continuation gets only the new part, plus the old summary and a short tail.
    const endByte = session.transcript_bytes;
    const file = resolveInsideDataDir(store.dataDir, session.transcript_path);
    if (!file) return skip("the transcript path is outside the data folder");
    const isContinuation = session.summarized_bytes > 0 && session.summary_memory_id !== null;
    const existing =
      isContinuation && session.summary_memory_id
        ? (getMemory(db, session.summary_memory_id)?.body ?? null)
        : null;
    const fromByte = existing !== null ? session.summarized_bytes : 0;
    const condensed = condense(file, { fromByte, maxChars: config.maxChars });
    if (condensed.text.trim() === "") {
      writeTx(store, () => markSummarized(store, sessionId, endByte));
      return skip("the new part of the transcript has no text");
    }
    let contextTail: string | undefined;
    if (existing !== null) {
      // The whole condensed text ends with the new part, so what comes before it is the old part.
      const whole = condense(file, {}).text;
      const old = whole.endsWith(condensed.text)
        ? whole.slice(0, whole.length - condensed.text.length)
        : "";
      contextTail = old.trim() === "" ? undefined : old.trimEnd().slice(-CONTEXT_TAIL_CHARS);
    }
    const project = session.project_id
      ? (db.prepare("select name from project where id = ?").get(session.project_id) as
          | { name: string }
          | undefined)
      : undefined;
    const savedTitles = db
      .prepare(
        `select title from memory where ${FROM_SESSION} and archived = 0
         order by created_at desc, rowid desc limit ${SAVED_TITLES}`,
      )
      .pluck()
      .all({ id: sessionId }) as string[];
    const prompt = buildPrompt({
      session: {
        id: session.id,
        client: session.client,
        title: session.title,
        cwd: session.cwd,
        startedAt: session.started_at,
      },
      projectName: project?.name ?? null,
      existingSummary: existing,
      condensed: condensed.text,
      isContinuation: existing !== null,
      savedTitles,
      ...(contextTail ? { contextTail } : {}),
    });

    // 4. Ask. ask() keeps the "not ready" mark and the network log.
    const result = await ask(store, {
      task: "summary",
      system: SUMMARY_SYSTEM,
      prompt,
      schema: SUMMARY_SCHEMA,
      maxOutput: MAX_OUTPUT,
      label: `summary of session ${sessionId.replace(/\s+/g, " ")}`,
      timeoutMs: config.timeoutMs,
    });
    log(`outcome=${result.kind}`);
    if (result.kind === "not_ready") {
      blockedUntil = result.retryAt;
      return waitOrThrow(result);
    }
    if (backlog) writeTx(store, () => setMeta(db, BACKLOG_META_KEY, clock().toISOString()));
    if (result.kind !== "ok") return waitOrThrow(result);
    const answer = parseReply(result.reply);

    // 5. Save: the summary, then the memories. A crash in between is retried without doubles.
    // The call can take minutes: the session may be gone or archived by now.
    const open = () => {
      const now = current();
      return now && !now.archived ? now : undefined;
    };
    if (!open()) return skip("the session was removed or archived meanwhile");
    writeSessionSummary(store, "summarizer", {
      sessionId,
      title: answer.title || session.title,
      summary: answer.summary,
    });
    await saveMemories(store, ask, open, answer.memories, options.comparer, log, isContinuation);
    writeTx(store, () => markSummarized(store, sessionId, endByte));
    return "done";
  };
}

const same = (text: string) => oneLine(text).trim().toLowerCase();

/** A summary saves under `session_id`; a live agent's save is stamped on the version instead. */
const FROM_SESSION = `(session_id = @id or id in (select memory_id from memory_version where session_id = @id))
  and kind != 'session_summary'`;

async function saveMemories(
  store: Store,
  ask: Ask,
  /** The session as it is now, or undefined once it may not be written to. */
  open: () => SessionRow | undefined,
  memories: SummaryReply["memories"],
  comparer: Comparer | undefined,
  log: (line: string) => void,
  continuation: boolean,
): Promise<void> {
  let session = open();
  if (!session) return;
  const sessionId = session.id;
  const initialProject = session.project_id;
  // A decision belongs to the session's project even when the model did not say so.
  const projectOf = (m: SummaryReply["memories"][number]) =>
    m.project_only || m.kind === "decision" ? (session?.project_id ?? null) : null;
  // First-run crash retries can repeat a saved fact with a new title or wording.
  // On a continuation, compare changed content even under the same heading.
  const prior = store.db.prepare(`select title,body from memory where ${FROM_SESSION}
    and kind=@kind and project_id is @project`);
  const alreadySaved = (m: SummaryReply["memories"][number]) => {
    const rows = prior.all({ id: sessionId, kind: m.kind, project: projectOf(m) }) as {
      title: string;
      body: string;
    }[];
    return rows.some((r) =>
      continuation
        ? same(r.title) === same(m.title) && r.body === m.body
        : same(r.title) === same(m.title) || r.body === m.body,
    );
  };
  const fresh = memories.filter((m) => !alreadySaved(m));
  const compared = await compare(
    store,
    ask,
    fresh.map((m) => ({ title: m.title, body: m.body, kind: m.kind, projectId: projectOf(m) })),
    comparer,
    () => open()?.project_id === initialProject,
  );
  // The compare call takes time too.
  session = open();
  if (!session) return;
  const known: string[] = [];
  const saved = new Map<number, string>();
  for (const [i, m] of fresh.entries()) {
    if (alreadySaved(m)) continue;
    const projectId = projectOf(m);
    const duplicate = compared?.same.get(i);
    if (duplicate && compared?.current(duplicate, i, projectId)) {
      known.push(duplicate);
      continue;
    }
    const input = {
      title: m.title,
      body: m.body,
      kind: m.kind,
      pinned: false,
      ...(m.topic ? { topic: m.topic } : {}),
      ...(projectId ? { project: projectId } : {}),
    };
    const save = (force: boolean) =>
      saveMemory(store, "summarizer", { ...input, force }, { boundSessionId: sessionId });
    let outcome = await save(false);
    if (outcome.status === "duplicate") {
      const other = outcome.existing;
      // Preserve a revised session fact even without a vector or an AI reply.
      // Never force a replay or replace the earlier record.
      const revised =
        continuation &&
        same(other.title) === same(m.title) &&
        other.body !== m.body &&
        store.db
          .prepare(`select 1 from memory where ${FROM_SESSION} and ${eligible("memory")}
          and id=@other and title=@title and body=@body and kind=@kind and project_id is @project`)
          .get({
            id: sessionId,
            other: other.id,
            title: other.title,
            body: other.body,
            kind: m.kind,
            project: projectId,
          });
      if (
        revised ||
        (duplicate === other.id && other.body !== m.body) ||
        (compared?.different.get(i)?.has(other.id) && compared.current(other.id, i, projectId))
      ) {
        outcome = await save(true);
      }
    }
    if (outcome.status === "saved") saved.set(i, outcome.memory.id);
    else log(`not saved: a near-duplicate of memory ${outcome.existing.id}`);
  }
  if (known.length) log(`not saved: ${known.length} already known (same as ${known.join(", ")})`);
  compared?.record(saved);
}

/** Records how far the summary reaches. Inside the caller's writeTx. */
function markSummarized(store: Store, sessionId: string, endByte: number): void {
  store.db
    .prepare(
      "update session set summarized_bytes = max(summarized_bytes, ?), updated_at = ? where id = ?",
    )
    .run(endByte, new Date().toISOString(), sessionId);
}
