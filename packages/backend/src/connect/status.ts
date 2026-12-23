// Is Kepler wired into Claude Code and Claude Desktop, read from their config files without writing.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { claudeHome, claudeJsonFile, desktopConfigCandidates } from "../claude-paths.js";
import { hookScriptOf } from "../platform.js";
import type { ConfigAgent } from "../types.js";
import { readAgentEntry } from "./agents.js";
import { isPlainObject, type JsonObject, readJsonObject } from "./apply.js";
import { isKeplerHookCommand, readKeplerMcpEntry } from "./claude-code.js";
import { readInstalledPlugin } from "./claude-plugin.js";
import { codexConfigPath, codexKeplerScript, codexPluginEnabled } from "./codex.js";

/**
 * For Claude Code, Kepler's entries are its plugin's (claude-plugin.ts). Hooks or an MCP entry from
 * before the plugin make it out_of_date, so Settings offers Reconnect, which moves them into the plugin.
 *
 * connected: Kepler's entries are there and point at the newest copy.
 * out_of_date: they are there but incomplete, or point at a copy that is gone or older than the
 * newest one in `<data>\app` (`kepler connect` moves them). In the installed app, also when they
 * point at anything but the installed `kepler.js` (a frozen copy can't write a database the app has
 * migrated), so Settings offers Reconnect.
 * not_connected: no entry of Kepler's at all.
 */
export type ConnectionState = "connected" | "not_connected" | "out_of_date";

type Env = Record<string, string | undefined>;

const COPY_NAME = /^\d{8}-\d{6}-[0-9a-z]+$/i;

function newestCopy(appRoot: string): string | null {
  try {
    const names = readdirSync(appRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory() && COPY_NAME.test(e.name))
      .map((e) => e.name)
      .sort();
    return names.at(-1) ?? null;
  } catch {
    return null;
  }
}

/** A kepler.js is current when it exists and, if it is a frozen copy, is the newest one. Elsewhere (the checkout) it just has to exist. */
function isCurrent(keplerJs: string, appRoot: string): boolean {
  if (!existsSync(keplerJs)) return false;
  const inside = relative(appRoot, keplerJs);
  if (inside.startsWith("..") || isAbsolute(inside)) return true; // not under appRoot
  const copy = inside.split(sep)[0] ?? "";
  if (!COPY_NAME.test(copy)) return true;
  return copy.toLowerCase() === newestCopy(appRoot)?.toLowerCase();
}

/** One path, however it is spelled: resolved, and case-insensitive on Windows. */
function samePath(a: string, b: string): boolean {
  const key = (p: string) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
  return key(a) === key(b);
}

/** In the installed app (`installedKeplerJs` set), only that kepler.js is current; elsewhere `isCurrent`'s rule. */
function isCurrentFor(keplerJs: string, appRoot: string, installedKeplerJs?: string): boolean {
  if (installedKeplerJs === undefined) return isCurrent(keplerJs, appRoot);
  return existsSync(keplerJs) && samePath(keplerJs, installedKeplerJs);
}

function scriptOfMcp(entry: { args?: unknown } | null): string | null {
  const first = Array.isArray(entry?.args) ? entry.args[0] : undefined;
  return typeof first === "string" && /kepler\.js$/i.test(first) ? first : null;
}

function readOrEmpty(path: string): JsonObject | null {
  try {
    return readJsonObject(path).value;
  } catch {
    return null; // unreadable: say nothing is connected rather than fail the status
  }
}

/** The kepler.js a Kepler hook of this event runs, or null when the event has none. */
function hookScript(settings: JsonObject, event: string): string | null {
  const hooks = isPlainObject(settings.hooks) ? settings.hooks : {};
  const groups = Array.isArray(hooks[event]) ? hooks[event] : [];
  for (const group of groups) {
    if (!isPlainObject(group) || !Array.isArray(group.hooks)) continue;
    for (const hook of group.hooks) {
      if (!isPlainObject(hook) || typeof hook.command !== "string") continue;
      if (!isKeplerHookCommand(hook.command)) continue;
      return hookScriptOf(hook.command) ?? "";
    }
  }
  return null;
}

function combine(
  scripts: (string | null)[],
  appRoot: string,
  installedKeplerJs?: string,
): ConnectionState {
  const present = scripts.filter((s) => s !== null);
  if (present.length === 0) return "not_connected";
  if (present.length < scripts.length) return "out_of_date";
  return scripts.every((s) => s && isCurrentFor(s, appRoot, installedKeplerJs))
    ? "connected"
    : "out_of_date";
}

/** `installedKeplerJs`: the installed app's own kepler.js. Leave it out in a development build. */
export function claudeCodeState(
  dataDir: string,
  env: Env = process.env,
  installedKeplerJs?: string,
): ConnectionState {
  const home = claudeHome(env);
  const settings = readOrEmpty(join(home, "settings.json")) ?? {};
  const entry = readKeplerMcpEntry(claudeJsonFile(env));
  const legacy = [
    hookScript(settings, "SessionStart"),
    hookScript(settings, "SessionEnd"),
    entry ? (scriptOfMcp(entry) ?? "") : null,
  ];
  const hasLegacy = legacy.some((s) => s !== null);
  const plugin = readInstalledPlugin(home);
  // Turned off in /plugin: the user's choice, not something to repair. Connect turns it back on.
  if (!plugin?.enabled) return hasLegacy ? "out_of_date" : "not_connected";
  if (hasLegacy || !plugin.content) return "out_of_date";
  const hooks = plugin.content.hooks as unknown as JsonObject;
  const scripts = [
    hookScript({ hooks }, "SessionStart"),
    hookScript({ hooks }, "SessionEnd"),
    // Missing in a plugin from before these hooks: out of date, so the app installs it again.
    hookScript({ hooks }, "Stop"),
    hookScript({ hooks }, "PostToolUse"),
    scriptOfMcp(plugin.content.mcpServers?.kepler ?? null) ?? "",
  ];
  return combine(scripts, join(dataDir, "app"), installedKeplerJs);
}

export function claudeDesktopState(
  dataDir: string,
  env: Env = process.env,
  installedKeplerJs?: string,
): ConnectionState {
  // The newest existing config is the one Claude Desktop reads (and the one `kepler connect` writes):
  // an older config that still has Kepler's entry does not count.
  const live = desktopConfigCandidates(env).find((c) => c.exists);
  if (!live) return "not_connected";
  const config = readOrEmpty(live.path);
  const servers = config && isPlainObject(config.mcpServers) ? config.mcpServers : {};
  if (!isPlainObject(servers.kepler)) return "not_connected";
  return combine([scriptOfMcp(servers.kepler) ?? ""], join(dataDir, "app"), installedKeplerJs);
}

/** A config agent (Cursor, Copilot, Gemini CLI, Antigravity, Zed): its `kepler` entry runs a current kepler.js. */
export function agentState(
  agent: ConfigAgent,
  dataDir: string,
  env: Env = process.env,
  installedKeplerJs?: string,
): ConnectionState {
  const entry = readAgentEntry(agent, env);
  if (!entry) return "not_connected";
  return combine([scriptOfMcp(entry) ?? ""], join(dataDir, "app"), installedKeplerJs);
}

/**
 * Codex: connected when config.toml has Kepler's own `[mcp_servers.kepler]` pointing at a current
 * kepler.js. Codex running Kepler only through Claude Code's plugin (`kepler@kepler`), or through both,
 * is out_of_date: it works, but Codex is then one more Claude Code to Kepler, or has two servers.
 */
export function codexState(
  dataDir: string,
  env: Env = process.env,
  installedKeplerJs?: string,
): ConnectionState {
  let text: string;
  try {
    const path = codexConfigPath(env);
    if (!existsSync(path)) return "not_connected";
    text = readFileSync(path, "utf8");
  } catch {
    return "not_connected";
  }
  const script = codexKeplerScript(text);
  const plugin = codexPluginEnabled(text);
  if (script === null) return plugin ? "out_of_date" : "not_connected";
  if (plugin) return "out_of_date";
  return combine([script || ""], join(dataDir, "app"), installedKeplerJs);
}
