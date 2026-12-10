// The app's Import history and "What leaves this PC" sections. App-only (the MCP server never
// imports this folder): Claude does not start imports or read the network log.
// The import logic itself is shared with `kepler import` in import/backlog.ts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { getMeta } from "../db/meta.js";
import type { Store } from "../db/open.js";
import {
  AUTO_SUMMARIZE_KEY,
  backlogCandidates,
  copyTranscripts,
  markAutoSummarizeSince,
  pendingBacklog,
  queueBacklog,
  type ScanOptions,
} from "../import/backlog.js";

export interface ImportStatus {
  /** When the transcript sweep last ran, or null if it never has. */
  lastSweepAt: string | null;
  /** Sessions whose transcript Kepler holds a copy of. */
  sessionsImported: number;
  /** Of those, the ones that have a summary. */
  sessionsSummarized: number;
  /** Finished sessions from the last 30 days that still need a summary: what "Summarize older sessions" would queue. */
  backlog: number;
  /**
   * When automatic summaries began (the first `kepler import` or Summarize older sessions). Sessions
   * from before it are the backlog. Null until then.
   */
  autoSummarizeSince: string | null;
}

const count = (store: Store, where: string): number =>
  (store.db.prepare(`select count(*) as n from session where ${where}`).get() as { n: number }).n;

/** What the Import history section shows. Reads only; nothing is recorded or queued. */
export function importStatus(store: Store, options: { now?: Date } = {}): ImportStatus {
  const now = options.now ?? new Date();
  return {
    lastSweepAt: getMeta(store.db, "last_sweep_at") ?? null,
    sessionsImported: count(store, "transcript_path is not null"),
    sessionsSummarized: count(
      store,
      "transcript_path is not null and summary_memory_id is not null",
    ),
    backlog: pendingBacklog(store, now).length,
    autoSummarizeSince: getMeta(store.db, AUTO_SUMMARIZE_KEY) ?? null,
  };
}

/** Copies new transcripts now, as `kepler import` does first. `waiting`: copies another worker or an unreadable file left undone. */
export async function scanNow(
  store: Store,
  options: ScanOptions = {},
): Promise<{ copied: number; waiting: number }> {
  return await copyTranscripts(store, options);
}

/**
 * Queues a summary for each finished session from the last 30 days that has none, slowly in the
 * background: the same steps as `kepler import` after you agree (records when automatic summaries
 * began, copies the transcripts, queues). Returns how many it queued. The caller starts the worker.
 */
export async function importBacklog(store: Store, options: ScanOptions = {}): Promise<number> {
  const now = options.now ?? new Date();
  const since = markAutoSummarizeSince(store, now);
  await copyTranscripts(store, options);
  const ids = backlogCandidates(store, now, since);
  queueBacklog(store, ids);
  return ids.length;
}

export const outboundLogInput = z.object({
  limit: z.number().int().min(1).max(500).optional(),
});
export type OutboundLogInput = z.input<typeof outboundLogInput>;

export interface OutboundEntry {
  /** ISO 8601. */
  time: string;
  /** What was called and why, as logged: "summary of session <id> via claude -p", "model download start: ...". */
  text: string;
}

const DEFAULT_OUTBOUND = 20;

/**
 * The last `limit` (default 20) lines of <dataDir>\logs\network.log, newest first. Every line is
 * written when something goes to the network: a Claude run that writes a summary, the embedding
 * model download. No file is an empty list. Lines that do not start with a time are skipped.
 */
export function outboundLog(
  store: Pick<Store, "dataDir">,
  raw: OutboundLogInput = {},
): OutboundEntry[] {
  const limit = outboundLogInput.parse(raw).limit ?? DEFAULT_OUTBOUND;
  let text: string;
  try {
    text = readFileSync(join(store.dataDir, "logs", "network.log"), "utf8");
  } catch {
    return [];
  }
  const entries: OutboundEntry[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0 && entries.length < limit; i--) {
    const m = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) (.+)$/.exec(lines[i] as string);
    if (m) entries.push({ time: m[1] as string, text: m[2] as string });
  }
  return entries;
}
