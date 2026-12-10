// Reads the condensed transcript text the host sends (packages/backend/src/transcripts/condense.ts)
// into blocks the page can draw. The format: "User: …" and "Claude: …" start a message (its next
// lines belong to it), "→ Tool(args)" is a tool call and "← …" or "← error: …" its result, and a
// line "[… N characters omitted …]" marks text the condenser cut.

export type TranscriptBlock =
  | { type: "user" | "claude" | "note"; text: string }
  /** A run of tool calls and their results, folded by default. `names` are the tools used, once each. */
  | { type: "tools"; steps: string[]; names: string[] };

const OMITTED = /^\[… \d+ characters omitted …\]$/;
const EARLIER = "Earlier conversation, summarized:";
const TOOL_CALL = /^→ ([^(\s]+)\(/;

/**
 * The text of the pages loaded so far, as blocks. Pages are raw slices that can cut a line in
 * two, so give this the pages joined, not one at a time.
 */
export function parseTranscript(text: string): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  /** The message still taking lines, if any. */
  const state: { message: { type: "user" | "claude" | "note"; lines: string[] } | null } = {
    message: null,
  };

  const close = () => {
    if (state.message) {
      blocks.push({ type: state.message.type, text: state.message.lines.join("\n").trim() });
    }
    state.message = null;
  };
  const start = (type: "user" | "claude" | "note", first: string) => {
    close();
    state.message = { type, lines: [first] };
  };

  for (const line of text.split("\n")) {
    if (line.startsWith("→ ") || line.startsWith("← ")) {
      close();
      let tools = blocks[blocks.length - 1];
      if (tools?.type !== "tools") {
        tools = { type: "tools", steps: [], names: [] };
        blocks.push(tools);
      }
      tools.steps.push(line);
      const name = TOOL_CALL.exec(line)?.[1];
      if (name && !tools.names.includes(name)) tools.names.push(name);
    } else if (line.startsWith("User: ")) start("user", line.slice(6));
    else if (line.startsWith("Claude: ")) start("claude", line.slice(8));
    else if (OMITTED.test(line)) {
      close();
      blocks.push({ type: "note", text: line });
    } else if (line.startsWith(EARLIER)) start("note", line);
    else if (state.message) state.message.lines.push(line);
    else if (line.trim() !== "") start("claude", line);
  }
  close();
  return blocks;
}
