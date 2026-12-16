// How the MCP server finds the session a tool call comes from. The server calls resolve() on every
// tool call and never caches the answer: a Claude Code session can /clear or resume while the
// server lives on, and attribution must follow the newest session.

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

/** The resolver for this server: the summarizer's session first, else none (Claude Code comes next). */
export function resolverFor(
  _clientName: string | undefined,
  env: Record<string, string | undefined>,
  _dataDir: string,
): SessionResolver {
  const summarized = env.KEPLER_SUMMARIZER_SESSION;
  if (summarized) return summarizerResolver(summarized);
  return noResolver;
}
