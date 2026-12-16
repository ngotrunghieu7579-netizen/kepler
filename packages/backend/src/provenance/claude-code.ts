// The Claude Code resolver (session-id spike, 2026-12-16, mechanism C). Claude Code starts this MCP
// server as a direct child of its claude.exe, so process.ppid is that Claude for the server's whole
// life; the session-start hook records which session that Claude runs now. resolve() reads the
// record on every call, so /clear, --continue and resume move attribution to the new session.
import { readLiveSession } from "../db/live-sessions.js";
import type { SessionResolver } from "./resolver.js";

export function claudeCodeResolver(
  _env: Record<string, string | undefined>,
  dataDir: string,
  claudePid: number = process.ppid,
): SessionResolver {
  return { name: "claude-code", resolve: () => readLiveSession(dataDir, claudePid) };
}
