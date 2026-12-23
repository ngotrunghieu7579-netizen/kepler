// `kepler hook stop`: when Claude Code finishes a turn that changed something, ask it to bring its
// handoff up to date before it stops. Ending a session never did: SessionEnd can't reach the agent.
// Hot path, like the other hooks: no database, ops/, mcp/ or zod. If anything fails, it says nothing.
import { readFileSync } from "node:fs";
import { type Entry, isSkipped, userTypedText } from "../transcripts/read.js";

export interface StopInput {
  transcript_path?: string;
  /** True when this hook already continued the turn. */
  stop_hook_active?: boolean;
}

const REMINDER =
  "Memento: before you stop, bring the handoff for this work up to date. If this session used one, or handoff_list shows an open one that covers the work, save what was done and what is left with handoff_update (handoff_claim it first if it is open), then handoff_release it, or handoff_complete it if nothing is left. If none covers it, do nothing and don't create one because of this message. Respect a request not to save. Your answer above stays visible: don't repeat it, finish with one short line.";

/** Tools that change files. A subagent's own edits are not in this transcript, so starting one counts. */
const CHANGES = new Set(["Edit", "Write", "NotebookEdit", "Agent", "Task"]);
const COMMIT = /\bgit\b.*\b(?:commit|push|merge)\b|\bgh pr (?:create|merge)\b/;

/** Whether the agent changed files or committed since the user's last message. */
export function turnChangedSomething(transcript: string): boolean {
  const lines = readFileSync(transcript, "utf8").split("\n");
  for (const line of lines.reverse()) {
    let entry: Entry;
    try {
      entry = JSON.parse(line) as Entry;
    } catch {
      continue; // blank, or still being written
    }
    if (isSkipped(entry)) continue;
    if (entry.type === "user" && userTypedText(entry).trim()) return false;
    const content = (entry.message as { content?: unknown } | undefined)?.content;
    if (entry.type !== "assistant" || !Array.isArray(content)) continue;
    for (const { type, name, input } of content)
      if (type === "tool_use" && (CHANGES.has(name) || COMMIT.test(input?.command ?? "")))
        return true;
  }
  return false;
}

/** The JSON Claude Code reads: feedback that continues the turn once, or "" to let it stop. */
export function stopHook(input: StopInput, env: NodeJS.ProcessEnv = process.env): string {
  if (input.stop_hook_active || env.KEPLER_SUMMARIZER === "1") return "";
  // `claude -p`: a script reads the last message as the answer, so nothing may follow it.
  if (env.CLAUDE_CODE_ENTRYPOINT === "sdk-cli") return "";
  try {
    if (!input.transcript_path || !turnChangedSomething(input.transcript_path)) return "";
  } catch {
    return "";
  }
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "Stop", additionalContext: REMINDER },
  });
}
