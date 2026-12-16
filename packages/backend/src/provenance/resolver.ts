// How the MCP server finds the session a tool call comes from. The server calls resolve() on every
// tool call and never caches the answer: a Claude Code session can /clear or resume while the
// server lives on, and attribution must follow the newest session.

import { claudeCodeResolver } from "./claude-code.js";

export interface SessionResolver {
  readonly name: string;
  resolve(): string | null;
}

/** No automatic session: an explicit session_id is the only way to attribute. */
export const noResolver: SessionResolver = { name: "none", resolve: () => null };

/** Summarizer mode: every write belongs to the session being summarized. */
export function summarizerResolver(sessionId: string): SessionResolver {
  return { name: "summarizer", resolve: () => sessionId };
}

/** The resolver for this server: the summarizer's session first, then Claude Code's, else none. */
export function resolverFor(
  clientName: string | undefined,
  env: Record<string, string | undefined>,
  dataDir: string,
): SessionResolver {
  const summarized = env.KEPLER_SUMMARIZER_SESSION;
  if (summarized) return summarizerResolver(summarized);
  if (clientName === "claude-code") return claudeCodeResolver(env, dataDir);
  // Codex: no deterministic way yet for the MCP server to know its session, so attribution stays
  // explicit (its clients can pass session_id). Never guessed. See docs/decisions.md, 2026-12-16.
  if (clientName === "codex") return noResolver;
  return noResolver;
}
