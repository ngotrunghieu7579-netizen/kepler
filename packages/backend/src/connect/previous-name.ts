// What the app wrote into Claude's and Codex's configs while it was still called Loom (renamed to
// Kepler, 2026-12-09). Connecting Kepler takes these out in the same step, so a client never ends
// up with two servers, and disconnecting Kepler takes them out too. Nothing here is ever written.
//
// No imports from the rest of connect: apply.ts and claude-plugin.ts import this file.

/** The MCP server name: `mcpServers.loom`, `[mcp_servers.loom]`, `claude mcp add loom`. */
export const LEGACY_MCP_NAME = "loom";
/** Claude Code's plugin (`loom@loom`) and the local marketplace it came from. */
export const LEGACY_PLUGIN_ID = "loom@loom";
export const LEGACY_MARKETPLACE_NAME = "loom";
/** The old hook commands contained this: `"<node>" "<...>\loom.js" hook session-start`. */
export const LEGACY_HOOK_MARK = 'loom.js" hook';
/** Codex's table for the Claude Code plugin, and for the server. */
export const LEGACY_CODEX_PLUGIN_HEADER = '[plugins."loom@loom"]';
export const LEGACY_CODEX_SERVER_HEADER = "[mcp_servers.loom]";
export const LEGACY_CODEX_ENV_HEADER = "[mcp_servers.loom.env]";

/** True for the header line of the old server table or its `.env` sub-table. */
export function isLegacyServerOrEnvHeader(line: string): boolean {
  return /^\s*\[\s*mcp_servers\s*\.\s*("loom"|loom)\s*(\.\s*("env"|env)\s*)?\]/.test(line);
}

/**
 * True when an MCP entry (or the text of a Codex table) is the one Loom wrote: it runs `loom.js` or
 * sets one of Loom's variables. A server somebody else happens to call "loom" is left alone.
 */
export function isLegacyMcpEntry(entry: unknown): boolean {
  if (entry === null || entry === undefined) return false;
  const text = typeof entry === "string" ? entry : JSON.stringify(entry);
  return /loom\.js/i.test(text) || /LOOM_(DATA_DIR|CLIENT)/.test(text);
}
