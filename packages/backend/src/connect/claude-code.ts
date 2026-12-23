// What `kepler connect claude-code` changes. Kepler reaches Claude Code as a plugin (claude-plugin.ts)
// that holds its MCP server and its hooks. Before the plugin, Kepler wrote its hooks
// straight into <claude home>\settings.json and its MCP entry into ~/.claude.json (through
// `claude mcp`); connecting takes those out, so nothing runs twice.
import { dirname, join, resolve } from "node:path";
import { hookCommand, KEPLER_HOOK_PATTERN, pathKey } from "../platform.js";
import {
  type Change,
  fileChange,
  isPlainObject,
  type JsonObject,
  type McpEntry,
  type PluginChange,
  readJsonObject,
} from "./apply.js";
import {
  type HookCommand,
  knownMarketplacePath,
  PLUGIN_ID,
  type PluginContent,
  pluginMarketplaceDir,
  readInstalledPlugin,
  readPluginContent,
} from "./claude-plugin.js";
import {
  isLegacyMcpEntry,
  LEGACY_HOOK_MARK,
  LEGACY_MARKETPLACE_NAME,
  LEGACY_MCP_NAME,
  LEGACY_PLUGIN_ID,
} from "./previous-name.js";

/** The variable that makes Electron's executable act as plain Node. */
export const RUN_AS_NODE = "ELECTRON_RUN_AS_NODE";

/**
 * Kepler's own hook commands contain this on Windows: `"<node>" "<...>\kepler.js" hook session-start`.
 * On a Mac the quotes are single; `isKeplerHookCommand` matches both.
 */
export const KEPLER_HOOK_MARK = 'kepler.js" hook';

/** Whether a hook command is one of Kepler's (either quoting). */
export function isKeplerHookCommand(command: string): boolean {
  return KEPLER_HOOK_PATTERN.test(command);
}

export interface ClaudeCodePlanInput {
  claudeHome: string;
  nodeExe: string;
  /**
   * `nodeExe` is the installed app's Kepler.exe, which acts as Node only with ELECTRON_RUN_AS_NODE=1.
   * The hooks set it in front of the command (POSIX shell syntax, as Claude Code runs hooks in Git Bash
   * on Windows and sh on a Mac) and the MCP entry sets it in its env.
   */
  electronAsNode?: boolean;
  /** Whose hook quoting and path rules to use. Default: this machine's. */
  platform?: NodeJS.Platform;
  keplerJs: string;
  dataDir: string;
  handoffKey?: string;
  /** Where Claude Code keeps its user-scope MCP servers. Default: `.claude.json` next to the claude home. */
  claudeJsonPath?: string;
  /** Claude's folders are redirected to a sandbox: `claude` gets the claude home as CLAUDE_CONFIG_DIR. */
  sandboxed?: boolean;
}

/** The data folder rides on the command line: a hook has no other way to learn it, and would use the default folder. */
function keplerHook(
  { nodeExe, keplerJs, dataDir, electronAsNode, platform = process.platform }: ClaudeCodePlanInput,
  sub: string,
  timeout?: number,
): HookCommand {
  const hook: HookCommand = {
    type: "command",
    command: hookCommand(platform, { nodeExe, keplerJs, sub, dataDir, electronAsNode }),
  };
  if (timeout !== undefined) hook.timeout = timeout;
  return hook;
}

function isKeplerHook(hook: unknown): boolean {
  return (
    isPlainObject(hook) &&
    typeof hook.command === "string" &&
    (isKeplerHookCommand(hook.command) || hook.command.includes(LEGACY_HOOK_MARK))
  );
}

/** Drops Kepler's hooks, and the groups and keys that held only them. */
function dropKeplerHooks(groups: unknown[]): unknown[] {
  const out: unknown[] = [];
  for (const group of groups) {
    if (!isPlainObject(group) || !Array.isArray(group.hooks) || !group.hooks.some(isKeplerHook)) {
      out.push(group);
      continue;
    }
    const inner = group.hooks.filter((hook) => !isKeplerHook(hook));
    if (inner.length > 0) out.push({ ...group, hooks: inner });
  }
  return out;
}

export function claudeJsonPathOf(input: { claudeHome: string; claudeJsonPath?: string }): string {
  return input.claudeJsonPath ?? join(dirname(input.claudeHome), ".claude.json");
}

/** Kepler's entry in Claude Code's user-scope MCP servers, read without writing. Null when absent or unreadable. */
export function readKeplerMcpEntry(
  claudeJsonPath: string,
  name: string = "kepler",
): McpEntry | null {
  try {
    const servers = readJsonObject(claudeJsonPath).value.mcpServers;
    const entry = isPlainObject(servers) ? servers[name] : undefined;
    return isPlainObject(entry) ? (entry as unknown as McpEntry) : null;
  } catch {
    return null;
  }
}

export function keplerMcpEntry({
  nodeExe,
  keplerJs,
  dataDir,
  handoffKey,
  electronAsNode,
}: ClaudeCodePlanInput): McpEntry {
  return {
    type: "stdio",
    command: nodeExe,
    args: [keplerJs, "mcp"],
    env: {
      ...(electronAsNode ? { [RUN_AS_NODE]: "1" } : {}),
      KEPLER_DATA_DIR: dataDir,
      KEPLER_CLIENT: "claude-code",
      ...(handoffKey ? { KEPLER_HANDOFF_KEY: handoffKey } : {}),
    },
  };
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** What Kepler's plugin should hold for this copy of Kepler: its MCP server and its hooks. */
export function pluginContentFor(input: ClaudeCodePlanInput): PluginContent {
  return {
    mcpServers: { kepler: keplerMcpEntry(input) },
    hooks: {
      SessionStart: [{ hooks: [keplerHook(input, "session-start")] }],
      SessionEnd: [{ hooks: [keplerHook(input, "session-end", 10)] }],
      Stop: [{ hooks: [keplerHook(input, "stop", 10)] }],
      // Only after a commit: a hook on every command would start a process each time.
      PostToolUse: ["Bash", "PowerShell"].map((tool) => ({
        matcher: tool,
        hooks: [{ ...keplerHook(input, "progress", 10), if: `${tool}(git commit *)` }],
      })),
    },
  };
}

function samePath(a: string | null, b: string, platform: NodeJS.Platform): boolean {
  if (a === null) return false;
  return pathKey(platform, resolve(a)) === pathKey(platform, resolve(b));
}

const PLUGIN_LABEL = `Claude Code plugin (${PLUGIN_ID})`;

/**
 * The changes that connect Claude Code to this copy of Kepler: the plugin, installed and turned on,
 * doing what this copy needs, and no hooks or MCP entry of Kepler's left outside it. Empty when that
 * is already so.
 */
export function planClaudeCode(input: ClaudeCodePlanInput): Change[] {
  const changes = planLegacyRemoval(input);
  const after = pluginContentFor(input);
  const marketplaceDir = pluginMarketplaceDir(input.dataDir);
  const installed = readInstalledPlugin(input.claudeHome);
  const upToDate =
    installed?.enabled === true &&
    sameJson(installed.content, after) &&
    sameJson(readPluginContent(join(marketplaceDir, "plugins", "kepler")), after) &&
    samePath(
      knownMarketplacePath(input.claudeHome),
      marketplaceDir,
      input.platform ?? process.platform,
    );
  if (!upToDate) {
    changes.push(pluginChange(input, marketplaceDir, installed?.content ?? null, after));
  }
  return changes;
}

function pluginChange(
  input: Pick<ClaudeCodePlanInput, "claudeHome" | "sandboxed">,
  marketplaceDir: string,
  before: PluginContent | null,
  after: PluginContent | null,
): PluginChange {
  return {
    kind: "plugin",
    path: marketplaceDir,
    label: PLUGIN_LABEL,
    claudeHome: input.claudeHome,
    ...(input.sandboxed ? { configDir: input.claudeHome } : {}),
    before,
    after,
  };
}

/**
 * Takes out what the app wrote before it was a plugin, and what it wrote while it was still called
 * its old name (its hooks, its old MCP entry, its old plugin), so Claude Code never runs two
 * servers. Empty when there is none of it.
 */
function planLegacyRemoval(
  input: Pick<ClaudeCodePlanInput, "claudeHome" | "claudeJsonPath" | "sandboxed">,
): Change[] {
  const path = join(input.claudeHome, "settings.json");
  // A settings.json Claude Code can't parse either holds no hooks of Kepler's that run: leave it
  // alone rather than block the plugin (`claude plugin` reports it if it minds).
  let original: ReturnType<typeof readJsonObject> | null;
  try {
    original = readJsonObject(path);
  } catch {
    original = null;
  }
  const changes: Change[] = [];
  if (original) {
    const file = legacyHookRemoval(path, original);
    if (file) changes.push(file);
  }

  const before = readKeplerMcpEntry(claudeJsonPathOf(input));
  if (before) {
    changes.push({
      kind: "mcp",
      path: claudeJsonPathOf(input),
      label: "Claude Code MCP server (user scope, from before the plugin)",
      before,
      after: null,
      ...(input.sandboxed ? { configDir: input.claudeHome } : {}),
    });
  }

  const legacyMcp = readKeplerMcpEntry(claudeJsonPathOf(input), LEGACY_MCP_NAME);
  if (legacyMcp && isLegacyMcpEntry(legacyMcp)) {
    changes.push({
      kind: "mcp",
      path: claudeJsonPathOf(input),
      label: `Claude Code MCP server "${LEGACY_MCP_NAME}" (the app's old name, replaced by Memento)`,
      name: LEGACY_MCP_NAME,
      before: legacyMcp,
      after: null,
      ...(input.sandboxed ? { configDir: input.claudeHome } : {}),
    });
  }

  const legacyPlugin = readInstalledPlugin(input.claudeHome, LEGACY_PLUGIN_ID);
  const legacyMarketplace = knownMarketplacePath(input.claudeHome, LEGACY_MARKETPLACE_NAME);
  if (legacyPlugin || legacyMarketplace !== null) {
    changes.push({
      kind: "plugin",
      path: legacyMarketplace ?? input.claudeHome,
      label: `Claude Code plugin (${LEGACY_PLUGIN_ID}, the app's old name, replaced by Memento)`,
      claudeHome: input.claudeHome,
      ...(input.sandboxed ? { configDir: input.claudeHome } : {}),
      legacy: true,
      before: legacyPlugin?.content ?? null,
      after: null,
    });
  }
  return changes;
}

/** settings.json without Kepler's hooks from before the plugin, or null when it has none. */
function legacyHookRemoval(
  path: string,
  original: ReturnType<typeof readJsonObject>,
): Change | null {
  const settings: JsonObject = structuredClone(original.value);
  if (isPlainObject(settings.hooks)) {
    const hooks = settings.hooks;
    let removed = false;
    for (const event of ["SessionStart", "SessionEnd"]) {
      if (!Array.isArray(hooks[event])) continue;
      const kept = dropKeplerHooks(hooks[event]);
      if (sameJson(kept, hooks[event])) continue;
      removed = true;
      if (kept.length > 0) hooks[event] = kept;
      else delete hooks[event];
    }
    if (removed && Object.keys(hooks).length === 0) delete settings.hooks;
  }
  const file = fileChange(
    path,
    "Claude Code settings (Memento's hooks from before the plugin)",
    original,
    settings,
  );
  return file && original.exists ? file : null;
}

/**
 * The changes that take Kepler out of Claude Code: the plugin, its marketplace and folder, and any
 * hooks or MCP entry from before the plugin. Empty when none of it is there.
 */
export function planClaudeCodeDisconnect(
  input: Pick<ClaudeCodePlanInput, "claudeHome" | "claudeJsonPath" | "sandboxed" | "dataDir">,
): Change[] {
  const changes = planLegacyRemoval(input);
  const marketplaceDir = pluginMarketplaceDir(input.dataDir);
  const installed = readInstalledPlugin(input.claudeHome);
  if (installed || knownMarketplacePath(input.claudeHome) !== null) {
    changes.push(pluginChange(input, marketplaceDir, installed?.content ?? null, null));
  }
  return changes;
}
