// The short "what changed" note for a resumed session (decision 9). Database reads only.

import { type BriefedMemory, memoriesIn } from "../db/briefing-record.js";
import { memoriesSince, summariesSince } from "../db/briefing-rows.js";
import type { Store } from "../db/open.js";
import { memoryLabel, memoryText, nameText, safeLine } from "./briefing.js";

const LIMIT = 8;
const MAX_TITLE = 160;
const MAX_LINE = 200;
const SUMMARY_LINES = 2;
const MORE_LINE = "- … more: use memory_search";

const clip = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const lines = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .map(safeLine);

export interface SinceOptions {
  projectId: string | null;
  /** ISO time: the session's last activity before it resumed. */
  since: string;
}

/**
 * Memories and session summaries saved since `since`, for the general scope and the project.
 * Summary memories are left out of the memory list: their sessions are listed on their own.
 * Returns "" when there is nothing new.
 */
export function buildSinceNote(store: Store, { projectId, since }: SinceOptions): string {
  const { db } = store;
  const memories = memoriesSince(db, projectId, since, LIMIT + 1);
  const summaries = summariesSince(db, projectId, since, LIMIT + 1);
  if (memories.length === 0 && summaries.length === 0) return "";

  const out = [
    `# Memento: new since this session was last active (${since.slice(0, 16).replace("T", " ")} UTC)`,
    "",
  ];
  if (memories.length > 0) {
    out.push("New memories:");
    for (const m of memories.slice(0, LIMIT)) {
      out.push(
        `- ${memoryLabel(m, MAX_TITLE)} (id ${m.id}): ${clip(m.failedWhy ? memoryText(m) : (lines(m.body)[0] ?? ""), MAX_LINE)}`,
      );
    }
    if (memories.length > LIMIT) out.push(MORE_LINE);
    out.push("");
  }
  if (summaries.length > 0) {
    out.push("New session summaries:");
    for (const { session: s, summaryBody } of summaries.slice(0, LIMIT)) {
      out.push(
        `- ${nameText(s.title, MAX_TITLE)} (${s.client}, ${s.startedAt.slice(0, 10)}, id ${s.id})`,
      );
      for (const l of lines(summaryBody).slice(0, SUMMARY_LINES))
        out.push(`  ${clip(l, MAX_LINE)}`);
    }
    if (summaries.length > LIMIT) out.push(MORE_LINE);
    out.push("");
  }
  out.push("Use memory_get and session_get to read one in full.");
  return out.join("\n");
}

/** The note, and every memory named in it with the version it showed. */
export function buildSinceNoteWithSources(
  store: Store,
  opts: SinceOptions,
): { text: string; memories: BriefedMemory[] } {
  const text = buildSinceNote(store, opts);
  return { text, memories: memoriesIn(store.db, text) };
}
