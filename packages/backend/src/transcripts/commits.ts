// The commits and PRs a Claude Code session made, read from its transcript: a Bash tool call whose
// command is `git commit` or `gh pr create`, paired with its successful result. Decided by the
// command text, never by output alone. Shown through the session, never attached to a memory.
import { toolResultText } from "./condense.js";
import type { Entry } from "./read.js";

export interface SessionCommit {
  toolUseId: string;
  kind: "commit" | "pr";
  /** The commit's sha as printed, or the PR's number. */
  ref: string;
  /** The folder for a commit, owner/repo for a PR. */
  repo: string | null;
  title: string | null;
  url: string | null;
  at: string | null;
}

const GIT_COMMIT = /(^|[;&|(]\s*)git(\s+-C\s+("[^"]+"|\S+))?\s+commit\b/;
const COMMIT_LINE = /^\[(\S+)(?: \(root-commit\))? ([0-9a-f]{7,40})\] (.+)$/gm;
const GH_PR_CREATE = /(^|[;&|(]\s*)gh\s+pr\s+create\b/;
const PR_URL = /https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)/g;

const record = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

function blocks(e: Entry): Record<string, unknown>[] {
  const content = record(e.message)?.content;
  return Array.isArray(content) ? content.map(record).filter((b) => b !== null) : [];
}

interface Call {
  id: string;
  command: string;
  cwd: string | null;
  at: string | null;
}

export function sessionCommits(entries: Entry[]): SessionCommit[] {
  const calls = new Map<string, Call>();
  const out: SessionCommit[] = [];
  for (const e of entries) {
    if (e.type === "assistant") {
      for (const b of blocks(e)) {
        const command = record(b.input)?.command;
        if (b.type !== "tool_use" || typeof b.id !== "string" || typeof command !== "string")
          continue;
        calls.set(b.id, {
          id: b.id,
          command,
          cwd: typeof e.cwd === "string" ? e.cwd : null,
          at: typeof e.timestamp === "string" ? e.timestamp : null,
        });
      }
      continue;
    }
    if (e.type !== "user") continue;
    for (const b of blocks(e)) {
      if (b.type !== "tool_result" || b.is_error === true || typeof b.tool_use_id !== "string")
        continue;
      const call = calls.get(b.tool_use_id);
      if (!call) continue;
      const text = toolResultText(b.content);
      const commit = GIT_COMMIT.exec(call.command);
      if (commit) {
        const folder = commit[3]?.replace(/^"|"$/g, "") ?? null;
        for (const m of text.matchAll(COMMIT_LINE)) {
          out.push({
            toolUseId: call.id,
            kind: "commit",
            ref: m[2] as string,
            repo: folder ?? call.cwd,
            title: (m[3] as string).trim(),
            url: null,
            at: call.at,
          });
        }
      }
      if (GH_PR_CREATE.test(call.command)) {
        const urls = [...text.matchAll(PR_URL)];
        const last = urls[urls.length - 1];
        if (last) {
          out.push({
            toolUseId: call.id,
            kind: "pr",
            ref: last[3] as string,
            repo: `${last[1]}/${last[2]}`,
            title: null,
            url: last[0],
            at: call.at,
          });
        }
      }
    }
  }
  return out;
}
