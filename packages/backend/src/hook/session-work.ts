// What a Claude Code session did since a moment, read from its transcript: file edits, git and pull
// request steps, and tool calls in general. The Stop hook uses it to tell a finished piece of work from
// a chat. Hot path: node built-ins only, and only the end of a long transcript is read.
import { closeSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export interface SessionWork {
  /** File edits, the session's subagents included. */
  edits: number;
  /** Commits, pushes, merges and pull request steps: the moments a handoff usually goes out of date. */
  milestones: number;
  /** Every tool call of the main conversation, except those to handoffs. */
  calls: number;
}

/** More than a long turn writes. An older part of the transcript than this is not counted. */
const TAIL_BYTES = 8 * 1024 * 1024;

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
/** The agent's own notes and plans are not work on the project. */
const OWN_FILES = /[\\/]\.claude[\\/](?:projects|plans)[\\/]|[\\/]scratchpad[\\/]/i;
const GIT_STEP =
  /\bgit(?:\s+-[cC]\s+(?:"[^"]*"|'[^']*'|\S+)|\s+--?[\w-]+(?:=\S+)?)*\s+(?:commit|push|merge|rebase|cherry-pick)(?=$|[\s;&|)])/;
const GH_STEP = /\bgh\s+(?:pr|release|issue)\s+(?:create|merge|ready|close|reopen|edit)\b/;
const MCP_STEP =
  /^mcp__.*__(?:create_pull_request|merge_pull_request|update_pull_request|push_files|create_or_update_file)$/;
const HANDOFF_TOOL = /(?:^|__)handoff_[a-z_]+$/;

/** Whether a shell command commits, pushes, merges or changes a pull request. */
export function isMilestoneCommand(command: string): boolean {
  return GIT_STEP.test(command) || GH_STEP.test(command);
}

/** The complete lines at the end of a file. */
function tailLines(file: string): string[] {
  const fd = openSync(file, "r");
  try {
    const { size } = fstatSync(fd);
    const from = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - from);
    const read = readSync(fd, buf, 0, buf.length, from);
    const lines = buf.toString("utf8", 0, read).split("\n");
    if (from > 0) lines.shift(); // cut off
    return lines;
  } finally {
    closeSync(fd);
  }
}

interface ToolUse {
  type?: unknown;
  name?: unknown;
  input?: { command?: unknown; file_path?: unknown; notebook_path?: unknown };
}

function count(file: string, since: number, work: SessionWork, main: boolean): void {
  for (const line of tailLines(file)) {
    if (!line.includes('"tool_use"')) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue; // still being written
    }
    if (entry?.type !== "assistant" || (main && entry.isSidechain === true)) continue;
    const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
    if (!(at > since)) continue;
    const content = (entry.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content as ToolUse[]) {
      if (block?.type !== "tool_use" || typeof block.name !== "string") continue;
      const { name, input } = block;
      if (HANDOFF_TOOL.test(name)) continue;
      if (main) work.calls++;
      if (EDIT_TOOLS.has(name)) {
        const path = input?.file_path ?? input?.notebook_path;
        if (typeof path !== "string" || !OWN_FILES.test(path)) work.edits++;
      } else if (
        MCP_STEP.test(name) ||
        (SHELL_TOOLS.has(name) &&
          typeof input?.command === "string" &&
          isMilestoneCommand(input.command))
      )
        work.milestones++;
    }
  }
}

/** The work after `since` (ms). A transcript that can't be read counts as no work. */
export function workSince(transcript: string, since: number): SessionWork {
  const work: SessionWork = { edits: 0, milestones: 0, calls: 0 };
  try {
    count(transcript, since, work, true);
  } catch {
    return work;
  }
  // Subagents write beside the transcript: <session id>/subagents/agent-<id>.jsonl.
  const folder = join(dirname(transcript), basename(transcript, ".jsonl"), "subagents");
  let names: string[] = [];
  try {
    names = readdirSync(folder);
  } catch {
    // It started none.
  }
  for (const name of names) {
    if (!/^agent-[\w-]+\.jsonl$/.test(name)) continue;
    const file = join(folder, name);
    try {
      if (statSync(file).mtimeMs > since) count(file, since, work, false);
    } catch {
      // Gone or unreadable: count the rest.
    }
  }
  return work;
}
