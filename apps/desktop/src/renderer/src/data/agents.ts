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
