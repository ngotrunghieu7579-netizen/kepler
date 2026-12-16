// The Skill tool calls in a Claude Code transcript and the exact text each one loaded.
// Plain fs-free parsing over scanEntries output: the skill text entry has isMeta true, so this
// never goes through isSkipped() or the condense filters.
import type { Entry } from "./read.js";

export interface SkillCall {
  toolUseId: string;
  name: string;
  at: string | null;
  /** The skill text as loaded, without Claude Code's "Base directory" line; null when none is linked. */
  text: string | null;
}

/** The line Claude Code puts before a loaded skill's text (spike, 2026-12-16). Absent: text kept as is. */
const BASE_DIR_PREFIX = /^Base directory for this skill: [^\n]*\n\n/;

const record = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

function contentOf(e: Entry): unknown[] {
  const content = record(e.message)?.content;
  return Array.isArray(content) ? content : [];
}

/** The text of a user entry's first content block, or of a plain string content. */
function firstText(e: Entry): string | null {
  const content = record(e.message)?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const block = record(content[0]);
  return block?.type === "text" && typeof block.text === "string" ? block.text : null;
}

/** Every assistant `tool_use` named Skill, with the text linked to it by `sourceToolUseID`. */
export function skillCalls(entries: Entry[]): SkillCall[] {
  const texts = new Map<string, string>();
  for (const e of entries) {
    if (e.type !== "user" || e.isMeta !== true || typeof e.sourceToolUseID !== "string") continue;
    const text = firstText(e);
    if (text !== null && !texts.has(e.sourceToolUseID)) {
      texts.set(e.sourceToolUseID, text.replace(BASE_DIR_PREFIX, ""));
    }
  }
  const calls: SkillCall[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (e.type !== "assistant") continue;
    for (const raw of contentOf(e)) {
      const block = record(raw);
      if (block?.type !== "tool_use" || block.name !== "Skill" || typeof block.id !== "string")
        continue;
      const name = record(block.input)?.skill;
      if (typeof name !== "string" || name.trim() === "" || seen.has(block.id)) continue;
      seen.add(block.id);
      calls.push({
        toolUseId: block.id,
        name: name.trim(),
        at: typeof e.timestamp === "string" ? e.timestamp : null,
        text: texts.get(block.id) ?? null,
      });
    }
  }
  return calls;
}

/** The id of every assistant `tool_use` block, for confirming which session made an MCP call. */
export function toolUseIds(entries: Entry[]): Set<string> {
  const ids = new Set<string>();
  for (const e of entries) {
    if (e.type !== "assistant") continue;
    for (const raw of contentOf(e)) {
      const block = record(raw);
      if (block?.type === "tool_use" && typeof block.id === "string") ids.add(block.id);
    }
  }
  return ids;
}
