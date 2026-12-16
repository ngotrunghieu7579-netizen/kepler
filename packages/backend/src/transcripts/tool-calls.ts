// The ids of the tool calls in a transcript, for confirming which session made an MCP call.
import type { Entry } from "./read.js";

/** The id of every assistant `tool_use` block. */
export function toolUseIds(entries: Entry[]): Set<string> {
  const ids = new Set<string>();
  for (const e of entries) {
    if (e.type !== "assistant") continue;
    const content = (e.message as { content?: unknown } | null)?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      const b = block as { type?: unknown; id?: unknown } | null;
      if (b?.type === "tool_use" && typeof b.id === "string") ids.add(b.id);
    }
  }
  return ids;
}
