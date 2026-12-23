// Kepler as a Claude Code plugin: a local marketplace in the data folder that holds one plugin,
// `kepler@kepler`, with Kepler's MCP server and its hooks. Claude Code installs it with its
// own `claude plugin` commands and keeps a copy in its plugin cache, so the plugin names Kepler's
// files by absolute path, and Kepler installs it again whenever one of those paths changes.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isPlainObject, type JsonObject, type McpEntry, pretty } from "./apply.js";

export const PLUGIN_NAME = "kepler";
export const MARKETPLACE_NAME = "kepler";
export const PLUGIN_ID = `${PLUGIN_NAME}@${MARKETPLACE_NAME}`;

/** A hook command as Claude Code's hooks files hold it. */
export interface HookCommand {
  type: "command";
  command: string;
  timeout?: number;
  /** One permission rule: the hook runs only for tool calls that match it. */
  if?: string;
}

interface HookGroup {
  matcher?: string;
  hooks: HookCommand[];
}

export type HookEvent = "SessionStart" | "SessionEnd" | "Stop" | "PostToolUse";

/** What the plugin does: its MCP server and its hooks, as its `.mcp.json` and `hooks/hooks.json` say. */
export interface PluginContent {
  mcpServers: { kepler: McpEntry };
  /** Memento writes every event. A plugin an older version installed has only the session ones. */
  hooks: Partial<Record<HookEvent, HookGroup[]>>;
}

/** Every hook command in a plugin's content, whichever events it has. */
export function pluginHookCommands(content: PluginContent): string[] {
  return Object.values(content.hooks).flatMap((groups) =>
    (Array.isArray(groups) ? groups : []).flatMap((g) => (g.hooks ?? []).map((h) => h.command)),
  );
}

/** The local marketplace Kepler writes the plugin into. */
export function pluginMarketplaceDir(dataDir: string): string {
  return join(dataDir, "claude-plugin");
}

function pluginDirOf(marketplaceDir: string): string {
  return join(marketplaceDir, "plugins", PLUGIN_NAME);
}

/** The plugin's own files in the marketplace (not Claude Code's cached copy). */
export function pluginFiles(marketplaceDir: string): string[] {
  const plugin = pluginDirOf(marketplaceDir);
  return [
    join(marketplaceDir, ".claude-plugin", "marketplace.json"),
    join(plugin, ".claude-plugin", "plugin.json"),
    join(plugin, ".mcp.json"),
    join(plugin, "hooks", "hooks.json"),
  ];
}

/** The files of Claude Code's installed copy that name Kepler's paths. Empty when it is not installed. */
export function installedPluginFiles(claudeHome: string): string[] {
  const installed = readInstalledPlugin(claudeHome);
  if (!installed) return [];
  return [
    join(installed.installPath, ".mcp.json"),
    join(installed.installPath, "hooks", "hooks.json"),
  ];
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
}

/** The plugin's content as a plugin folder holds it, or null when its files are missing or broken. */
export function readPluginContent(pluginDir: string): PluginContent | null {
  const mcp = readJson(join(pluginDir, ".mcp.json"));
  const hooks = readJson(join(pluginDir, "hooks", "hooks.json"));
  if (!isPlainObject(mcp) || !isPlainObject(mcp.mcpServers)) return null;
  if (!isPlainObject(hooks) || !isPlainObject(hooks.hooks)) return null;
  return { mcpServers: mcp.mcpServers, hooks: hooks.hooks } as unknown as PluginContent;
}

export interface InstalledPlugin {
  /** Off when the user turned it off in `/plugin`. */
  enabled: boolean;
  version: string;
  /** Claude Code's cached copy, the files it actually runs. */
  installPath: string;
  /** What that copy does, or null when its files are missing or broken. */
  content: PluginContent | null;
}

/**
 * Kepler's plugin as Claude Code has it installed at user scope, read from Claude Code's own files
 * without running `claude`. Null when it is not installed.
 */
export function readInstalledPlugin(
  claudeHome: string,
  pluginId: string = PLUGIN_ID,
): InstalledPlugin | null {
  const installed = readJson(join(claudeHome, "plugins", "installed_plugins.json"));
  const entries =
    isPlainObject(installed) && isPlainObject(installed.plugins)
      ? installed.plugins[pluginId]
      : undefined;
  if (!Array.isArray(entries)) return null;
  const entry = entries.find((e) => isPlainObject(e) && e.scope === "user") as
    | JsonObject
    | undefined;
  if (!entry || typeof entry.installPath !== "string") return null;
  const settings = readJson(join(claudeHome, "settings.json"));
  const enabledPlugins =
    isPlainObject(settings) && isPlainObject(settings.enabledPlugins)
      ? settings.enabledPlugins
      : {};
  return {
    enabled: enabledPlugins[pluginId] === true,
    version: typeof entry.version === "string" ? entry.version : "",
    installPath: entry.installPath,
    content: readPluginContent(entry.installPath),
  };
}

/** Where Claude Code's known marketplace named `kepler` reads from, or null when there is none. */
export function knownMarketplacePath(
  claudeHome: string,
  marketplace: string = MARKETPLACE_NAME,
): string | null {
  const known = readJson(join(claudeHome, "plugins", "known_marketplaces.json"));
  const entry = isPlainObject(known) ? known[marketplace] : undefined;
  if (!isPlainObject(entry) || !isPlainObject(entry.source)) return null;
  const path = entry.source.path;
  return typeof path === "string" ? path : null;
}

/** A version above `installed` (`1.0.<seconds>`), so `claude plugin update` takes the new files. */
export function nextVersion(installed: string | undefined, now: Date): string {
  const seconds = Math.floor(now.getTime() / 1000);
  const last = /^1\.0\.(\d+)$/.exec(installed ?? "")?.[1];
  const patch = last !== undefined && Number(last) >= seconds ? Number(last) + 1 : seconds;
  return `1.0.${patch}`;
}

/** Writes the marketplace and the plugin's files, replacing what was there. */
export function writePluginFiles(
  marketplaceDir: string,
  content: PluginContent,
  version: string,
): void {
  const plugin = pluginDirOf(marketplaceDir);
  const files: [string, unknown][] = [
    [
      join(marketplaceDir, ".claude-plugin", "marketplace.json"),
      {
        name: MARKETPLACE_NAME,
        owner: { name: "Memento" },
        metadata: { description: "Written by the Memento app on this computer." },
        plugins: [
          {
            name: PLUGIN_NAME,
            source: `./plugins/${PLUGIN_NAME}`,
            description: "One shared memory for Claude Code and Claude Desktop.",
          },
        ],
      },
    ],
    [
      join(plugin, ".claude-plugin", "plugin.json"),
      {
        name: PLUGIN_NAME,
        version,
        description:
          "Memento's memory server, a briefing when a session starts, a record of each session, and a reminder to keep handoffs up to date. Written by the Memento app; connect, reconnect or disconnect it from Memento's Settings.",
        author: { name: "Memento" },
      },
    ],
    [join(plugin, ".mcp.json"), { mcpServers: content.mcpServers }],
    [
      join(plugin, "hooks", "hooks.json"),
      { description: "Memento's hooks.", hooks: content.hooks },
    ],
  ];
  for (const [path, value] of files) {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, `${pretty(value)}\n`, { encoding: "utf8", mode: 0o600 });
  }
}

/** Removes the marketplace folder. Best effort: Claude Code may still hold a file open. */
export function removePluginFiles(marketplaceDir: string): void {
  if (!existsSync(marketplaceDir)) return;
  try {
    rmSync(marketplaceDir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Left behind; it does nothing once the plugin and its marketplace are gone.
  }
}
