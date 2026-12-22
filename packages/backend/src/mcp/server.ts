// The MCP server: Claude Code and Claude Desktop reach Kepler through these tools.
// Every tool calls a function from ops/, the same one the app calls (blueprint `2.1).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { DESKTOP_GUIDANCE, SAVE_GUIDANCE } from "../briefing/guidance.js";
import type { Store } from "../db/open.js";
import { accessFor, type Grant, pathGranted } from "../handoffs/access.js";
import { appendLog } from "../logs.js";
import { resolverFor, type SessionResolver } from "../provenance/resolver.js";
import { type Caller, CONNECT_CLIENTS } from "../types.js";
import { docTools } from "./tools/docs.js";
import { HANDOFF_GUIDANCE, handoffTools } from "./tools/handoffs.js";
import { knowledgeTool } from "./tools/knowledge.js";
import { linkTools } from "./tools/links.js";
import { memoryTools } from "./tools/memory.js";
import { projectTools } from "./tools/projects.js";
import { sessionTools } from "./tools/sessions.js";
import { skillTools } from "./tools/skills.js";
import { summarizerTools } from "./tools/summarizer.js";
import { topicTools } from "./tools/topics.js";
import { registerTools, type ToolDef } from "./tools.js";

type Env = Record<string, string | undefined>;

/** Client names as sent at connect, measured 2026-12-03 (blueprint `2.1). Unknown names, such as Desktop agent mode's `local-agent-mode-kepler`, fall through to claude-desktop. */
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
  // Every entry Kepler writes names its client; the other coding agents (connect/agents.ts) are
  // known only this way, since their clientInfo names were never measured.
  const fromEnv = env.KEPLER_CLIENT;
  if (fromEnv && (CONNECT_CLIENTS as readonly string[]).includes(fromEnv)) return fromEnv as Caller;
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

export const INSTRUCTIONS = `${HANDOFF_GUIDANCE}\n\n${SAVE_GUIDANCE}\n\n${DESKTOP_GUIDANCE}`;

const sharedTools: ToolDef[] = [
  ...memoryTools,
  ...linkTools,
  ...topicTools,
  knowledgeTool,
  ...projectTools,
  ...sessionTools,
  ...docTools,
  ...skillTools,
];

export const ALL_TOOLS = [...sharedTools, ...handoffTools(process.env, () => "unknown")];

/** The background worker is kicked at most this often per server. */
const KICK_INTERVAL_MS = 30_000;

export interface McpServerOptions {
  store: Store;
  env?: Env;
  /** Starts the background worker after a write. Left out in tests. */
  kickWorker?: () => void;
  /** The clock for the kick throttle; tests inject one. */
  now?: () => number;
  /** Finds the session of each tool call. Tests inject one; the default suits the client. */
  sessionResolver?: SessionResolver;
  /** Whether this connection may read a local path. Tests inject one; the default is its grants. */
  localAccess?: (projectId: string | null, path: string) => boolean;
}

export function createMcpServer({
  store,
  env = process.env,
  kickWorker,
  now = Date.now,
  sessionResolver,
  localAccess,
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

  // The resolver needs the client's name, known only after initialize; it is chosen on the first
  // call, and its answer is asked for afresh on every call.
  let resolver = sessionResolver;
  /** The connection's grants, read at most once per call and only when a local path is asked about. */
  const grantedLocal = () => {
    let grants: Grant[] | null | undefined;
    return (projectId: string | null, path: string) => {
      if (grants === undefined) {
        try {
          grants = accessFor(store.dataDir, env).grants;
        } catch {
          grants = null;
        }
      }
      return grants !== null && pathGranted(grants, projectId, path);
    };
  };
  const scope = () => {
    resolver ??= resolverFor(server.server.getClientVersion()?.name, env, store.dataDir);
    return {
      automaticSession: resolver.resolve(),
      localAccess: localAccess ?? grantedLocal(),
      handoffAccess: (id: string | null) => {
        try {
          const access = accessFor(store.dataDir, env);
          return access.all || (id === null ? access.general : access.projects.includes(id));
        } catch {
          return false;
        }
      },
    };
  };

  registerTools(
    server,
    store,
    caller,
    summarizerSession
      ? summarizerTools(summarizerSession)
      : [
          ...sharedTools,
          ...handoffTools(
            env,
            () =>
              server.server.getClientVersion()?.name.slice(0, 128) ||
              env.KEPLER_CLIENT ||
              "unknown",
          ),
        ],
    onWrite,
    { strict: !summarizerSession, scope },
  );
  return server;
}
