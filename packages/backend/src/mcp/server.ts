// The MCP server: Claude Code and Claude Desktop reach Kepler through these tools.
// Every tool calls a function from ops/, the same one the app calls (blueprint §2.1).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { DESKTOP_GUIDANCE, SAVE_GUIDANCE } from "../briefing/guidance.js";
import type { Store } from "../db/open.js";
import { appendLog } from "../logs.js";
import type { Caller } from "../types.js";
import { docTools } from "./tools/docs.js";
import { linkTools } from "./tools/links.js";
import { memoryTools } from "./tools/memory.js";
import { projectTools } from "./tools/projects.js";
import { sessionTools } from "./tools/sessions.js";
import { summarizerTools } from "./tools/summarizer.js";
import { registerTools, type ToolDef } from "./tools.js";

type Env = Record<string, string | undefined>;

/** Client names as sent at connect, measured 2026-12-03 (blueprint §2.1). Unknown names, such as Desktop agent mode's `local-agent-mode-kepler`, fall through to claude-desktop. */
const KNOWN_CLIENTS: Record<string, Caller> = {
  "claude-code": "claude-code",
  "claude-ai": "claude-desktop",
  // Codex (CLI and desktop app), measured 2026-12-08: it wins over KEPLER_CLIENT, so Codex running
  // Claude Code's kepler@kepler plugin is still recorded as Codex.
  "codex-mcp-client": "codex",
};

/** Which Claude client this server is serving: summarizer mode first, then the client name, then KEPLER_CLIENT. */
export function callerFor(clientName: string | undefined, env: Env): Caller {
  // `claude -p` for the summarizer connects as claude-code, so the environment decides.
  if (summarizerSessionOf(env)) return "summarizer";
  const known = clientName ? KNOWN_CLIENTS[clientName] : undefined;
  if (known) return known;
  const fromEnv = env.KEPLER_CLIENT;
  if (fromEnv === "claude-code" || fromEnv === "claude-desktop" || fromEnv === "codex")
    return fromEnv;
  // Unknown client and no hint: Claude Code's configs are written by `claude mcp add` with
  // KEPLER_CLIENT set, so an unlabelled client is most likely Claude Desktop.
  return "claude-desktop";
}

/** The session a summarizer run is bound to, or undefined in normal mode. */
function summarizerSessionOf(env: Env): string | undefined {
  return env.KEPLER_SUMMARIZER_SESSION || undefined;
}

const SUMMARIZER_INSTRUCTIONS =
  "You are writing memory for one finished session. Write the session summary once, first. Then search before saving, and save only lasting facts, preferences and decisions.";

export const INSTRUCTIONS = `${SAVE_GUIDANCE}

${DESKTOP_GUIDANCE}`;

export const ALL_TOOLS: ToolDef[] = [
  ...memoryTools,
  ...linkTools,
  ...projectTools,
  ...sessionTools,
  ...docTools,
];

/** The background worker is kicked at most this often per server. */
const KICK_INTERVAL_MS = 30_000;

export interface McpServerOptions {
  store: Store;
  env?: Env;
  /** Starts the background worker after a write. Left out in tests. */
  kickWorker?: () => void;
  /** The clock for the kick throttle; tests inject one. */
  now?: () => number;
}

export function createMcpServer({
  store,
  env = process.env,
  kickWorker,
  now = Date.now,
}: McpServerOptions): McpServer {
  const summarizerSession = summarizerSessionOf(env);
  const server = new McpServer(
    { name: "kepler", version: "0.0.0" },
    { instructions: summarizerSession ? SUMMARIZER_INSTRUCTIONS : INSTRUCTIONS },
  );

  const caller = (): Caller => callerFor(server.server.getClientVersion()?.name, env);

  server.server.oninitialized = () => {
    const client = server.server.getClientVersion();
    appendLog(
      store.dataDir,
      "clients.log",
      `client="${client?.name ?? ""}" version="${client?.version ?? ""}" ` +
        `KEPLER_CLIENT="${env.KEPLER_CLIENT ?? ""}" caller=${caller()}`,
    );
  };

  let lastKick = Number.NEGATIVE_INFINITY;
  const onWrite = () => {
    // Summarizer mode runs inside a worker that is already running and picks up the next job itself.
    if (!kickWorker || summarizerSession) return;
    const t = now();
    if (t - lastKick < KICK_INTERVAL_MS) return;
    lastKick = t;
    kickWorker();
  };

  registerTools(
    server,
    store,
    caller,
    summarizerSession ? summarizerTools(summarizerSession) : ALL_TOOLS,
    onWrite,
    { strict: !summarizerSession },
  );
  return server;
}
