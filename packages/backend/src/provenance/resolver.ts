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

/** The resolver for this server: Claude Code's session, else none. */
export function resolverFor(
  clientName: string | undefined,
  _env: Record<string, string | undefined>,
  dataDir: string,
): SessionResolver {
  if (clientName === "claude-code") return claudeCodeResolver(dataDir);
  // Codex: no deterministic way yet for the MCP server to know its session, so attribution stays
  // explicit (its clients can pass session_id). Never guessed. See docs/decisions.md, 2026-12-16.
  if (clientName === "codex") return noResolver;
  return noResolver;
}
