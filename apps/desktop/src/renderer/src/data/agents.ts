// Every agent Kepler connects, as the window names and draws it: one table, so a new agent shows
// up in Settings, the labels, the project page and the palette at once. Typed over the back end's
// ConnectClient, so an agent added there without a row here is a type error.
import type { ConfigAgent, ConnectClient } from "@kepler/backend/protocol";
import {
  ANTIGRAVITY_PATH,
  CLAUDE_PATH,
  COPILOT_PATH,
  CURSOR_PATH,
  GEMINI_PATH,
  OPENAI_PATH,
  ZED_PATH,
} from "../components/brand/marks";

export type { ConfigAgent, ConnectClient };

export interface AgentInfo {
  /** The app's own name: what to install, connect, restart or locate ("Claude Desktop"). Lists,
   * filters, charts and "saved by" use agentName() instead, where both Claude apps are Claude. */
  name: string;
  /** The mark's path data (components/brand), or null for a letter monogram. */
  mark: string | null;
  /** The mark's brand colour token, used wherever the logo is drawn (Agreed 2026-12-17). */
  brand: string;
  /** The agent's own site, for "Not installed". */
  homepage: string;
  /** The words that find it in Ctrl+K besides its name. */
  keywords: string;
}

export const AGENT_INFO: Record<ConnectClient, AgentInfo> = {
  "claude-code": {
    name: "Claude Code",
    mark: CLAUDE_PATH,
    brand: "var(--brand-claude)",
    homepage: "https://claude.com/product/claude-code",
    keywords: "claude anthropic cli",
  },
  "claude-desktop": {
    name: "Claude Desktop",
    mark: CLAUDE_PATH,
    brand: "var(--brand-claude)",
    homepage: "https://claude.com/download",
    keywords: "claude anthropic app",
  },
  codex: {
    name: "Codex",
    mark: OPENAI_PATH,
    brand: "var(--brand-openai)",
    homepage: "https://openai.com/codex/",
    keywords: "openai cli",
  },
  cursor: {
    name: "Cursor",
    mark: CURSOR_PATH,
    brand: "var(--brand-cursor)",
    homepage: "https://cursor.com",
    keywords: "editor ide",
  },
  copilot: {
    name: "GitHub Copilot",
    mark: COPILOT_PATH,
    brand: "var(--brand-copilot)",
    homepage: "https://code.visualstudio.com/docs/agents/overview",
    keywords: "vs code vscode visual studio microsoft github",
  },
  "gemini-cli": {
    name: "Gemini CLI",
    mark: GEMINI_PATH,
    brand: "var(--brand-gemini)",
    homepage: "https://github.com/google-gemini/gemini-cli",
    keywords: "google gemini",
  },
  // Simple Icons has no Antigravity mark (checked 2026-12-13, 16.41.0): LobeHub Icons' (MIT).
  antigravity: {
    name: "Antigravity",
    mark: ANTIGRAVITY_PATH,
    brand: "var(--brand-antigravity)",
    homepage: "https://antigravity.google",
    keywords: "google gemini ide editor",
  },
  zed: {
    name: "Zed",
    mark: ZED_PATH,
    brand: "var(--brand-zed)",
    homepage: "https://zed.dev",
    keywords: "editor ide",
  },
};

/** Every agent, in the order Settings lists them before sorting by status. */
export const CONNECT_CLIENTS = Object.keys(AGENT_INFO) as ConnectClient[];

/** The agents connected through a config file of their own (not the Claude apps or Codex). */
const CONFIG: Record<ConfigAgent, true> = {
  cursor: true,
  copilot: true,
  "gemini-cli": true,
  antigravity: true,
  zed: true,
};
export const CONFIG_AGENTS = Object.keys(CONFIG) as ConfigAgent[];

export function isConfigAgent(client: ConnectClient): client is ConfigAgent {
  return (CONFIG_AGENTS as readonly string[]).includes(client);
}

/** The Claude apps: the default one tap, Restart Claude Desktop, Locate claude.exe. */
export const CLAUDE_APPS: readonly ConnectClient[] = ["claude-code", "claude-desktop"];

// ---- One Claude (Agreed 2026-12-21) ----
// Claude Code and Claude Desktop are one agent, Claude, wherever a person reads who did something
// or filters by agent. The stored ids stay apart: Code has hooks and transcripts, Desktop saves
// summaries when asked, and each has its own config file. Group them here, never in the data.

/** The one name both Claude apps share as an agent. */
export const CLAUDE_AGENT = "Claude";

/** The id that stands for an agent's group: Claude Desktop counts in Claude Code's group. */
export function agentKey<T extends string>(id: T): T | "claude-code" {
  return id === "claude-desktop" ? "claude-code" : id;
}

/** Whether two ids are the same agent to a person (Claude Code and Claude Desktop are). */
export function sameAgent(a: string, b: string): boolean {
  return agentKey(a) === agentKey(b);
}

/** An agent's name in lists, filters, charts and "saved by": "Claude" for both Claude apps. */
export function agentName(client: ConnectClient): string {
  return agentKey(client) === "claude-code" ? CLAUDE_AGENT : AGENT_INFO[client].name;
}

/** The agents as a person sees them, one id each, in the table's order. */
export const DISPLAY_CLIENTS: readonly ConnectClient[] = CONNECT_CLIENTS.filter(
  (c) => agentKey(c) === c,
);

/** The ids in an agent's group: both Claude apps for Claude, else the one id. */
export function agentGroup(client: ConnectClient): readonly ConnectClient[] {
  return agentKey(client) === "claude-code" ? CLAUDE_APPS : [client];
}
