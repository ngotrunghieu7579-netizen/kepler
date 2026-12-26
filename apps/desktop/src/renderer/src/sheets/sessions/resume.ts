import type { SessionRowView } from "@kepler/backend/protocol";

/**
 * The command that reopens a session in its agent, or null. Only for a session Kepler captured
 * from the agent's own files (it has a working folder): its id is then the agent's session id. A
 * session saved through Kepler's tools has an id of Kepler's own, which the agent wouldn't know.
 */
export function resumeCommand(
  s: Pick<SessionRowView, "id" | "client" | "cwd" | "parentSessionId" | "delegated">,
): string | null {
  if (!s.cwd || (s.client === "claude-code" && s.parentSessionId && !s.delegated)) return null;
  if (s.client === "claude-code") return `claude --resume ${s.id}`;
  if (s.client === "codex") return `codex resume ${s.id}`;
  return null;
}
