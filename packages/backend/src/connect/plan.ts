// What connecting or disconnecting a client changes, worked out without writing anything.
// Shared by the `kepler connect` command and the app's Settings sheet (ops-app-only/connect.ts).
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  claudeHome,
  claudeJsonFile,
  desktopConfigCandidates,
  findGitBash,
} from "../claude-paths.js";
import { type Change, idsOf, isPlainObject, pretty, readJsonObject } from "./apply.js";
import { planClaudeCode, planClaudeCodeDisconnect, readKeplerMcpEntry } from "./claude-code.js";
import { planDesktop, planDesktopDisconnect } from "./claude-desktop.js";
import { knownMarketplacePath, readInstalledPlugin } from "./claude-plugin.js";
import { codexConfigPath, planCodex, planCodexDisconnect } from "./codex.js";
import { renderDiff } from "./diff.js";

export type ConnectClient = "claude-code" | "claude-desktop" | "codex";
export type ConnectAction = "connect" | "disconnect";

type Env = Record<string, string | undefined>;

export interface PlanChangesInput {
  client: ConnectClient;
  action: ConnectAction;
  /** The `kepler.js` the clients will run. Not used by a disconnect. */
  keplerJs: string;
  nodeExe: string;
  /** `nodeExe` is the installed app's Kepler.exe, which acts as Node only with ELECTRON_RUN_AS_NODE=1. */
  electronAsNode?: boolean;
  dataDir: string;
  /** Where Claude Desktop's config is. Needed for claude-desktop; see `chooseDesktopConfig`. */
  desktopConfig?: string;
  env?: Env;
}

/**
 * Which Claude Desktop config to change. `explicit` wins. Otherwise the one that exists; with
 * several, `refuse` asks the caller to pick (the command line) and `newest` takes the one most
 * recently changed, which is the one Claude Desktop reads (the app, and the connection status).
 */
export function chooseDesktopConfig(
  env: Env,
  explicit: string | undefined,
  several: "refuse" | "newest",
): { path: string } | { error: string } {
  if (explicit) return { path: explicit };
  const candidates = desktopConfigCandidates(env);
  const live = candidates.filter((c) => c.exists);
  if (live.length === 0) {
    return {
      error:
        `No Claude Desktop config was found. Start Claude Desktop once, or pass --config <path>.\n` +
        `Looked in:\n${candidates.map((c) => `  ${c.path}`).join("\n")}`,
    };
  }
  if (live.length > 1 && several === "refuse") {
    return {
      error:
        `More than one Claude Desktop config exists. Pick one with --config <path>:\n` +
        live
          .map((c) => `  ${c.path}  (changed ${new Date(c.mtimeMs ?? 0).toISOString()})`)
          .join("\n"),
    };
  }
  return { path: (live[0] as { path: string }).path };
}

/**
 * Things to know before connecting that do not stop it. On Windows, Claude Code runs hook commands
 * in Git Bash, and Kepler's hooks are written for it (`ELECTRON_RUN_AS_NODE=1 "…Kepler.exe" …`, or
 * `"node" "…kepler.js" …`); without Git Bash Claude Code falls back to PowerShell and they fail.
 */
export function connectWarnings(
  client: ConnectClient,
  action: ConnectAction,
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (client !== "claude-code" || action !== "connect" || platform !== "win32") return [];
  if (findGitBash(env, { settingsEnv: readSettingsEnv(env) })) return [];
  return [
    "Git Bash was not found. Claude Code runs Kepler's hooks in Git Bash, so without it Claude Code sessions start without a briefing. Install Git for Windows, or set CLAUDE_CODE_GIT_BASH_PATH to its bash.exe.",
  ];
}

/** `env` in Claude Code's settings.json (where CLAUDE_CODE_GIT_BASH_PATH may be set), or empty. */
export function readSettingsEnv(env: Env): Env {
  try {
    const value = readJsonObject(join(claudeHome(env), "settings.json")).value.env;
    return isPlainObject(value)
      ? (Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === "string")) as Env)
      : {};
  } catch {
    return {};
  }
}

/** The changes to make, empty when the client is already as asked. Throws a message when a config cannot be read. */
export function planChanges(input: PlanChangesInput): Change[] {
  const { client, action, keplerJs, nodeExe, electronAsNode, dataDir } = input;
  if (client === "claude-code") {
    const env = input.env ?? process.env;
    const home = claudeHome(env);
    const claudeJsonPath = claudeJsonFile(env);
    // Claude's folders redirected: `claude plugin` must be pointed at the same place.
    const sandboxed = Boolean(env.KEPLER_CLAUDE_HOME?.trim());
    return action === "connect"
      ? planClaudeCode({
          claudeHome: home,
          claudeJsonPath,
          nodeExe,
          electronAsNode,
          keplerJs,
          dataDir,
          sandboxed,
        })
      : planClaudeCodeDisconnect({ claudeHome: home, claudeJsonPath, dataDir, sandboxed });
  }
  if (client === "codex") {
    const configPath = codexConfigPath(input.env ?? process.env);
    return action === "connect"
      ? planCodex({ configPath, nodeExe, electronAsNode, keplerJs, dataDir })
      : planCodexDisconnect({ configPath });
  }
  const configPath = input.desktopConfig;
  if (!configPath) throw new Error("Claude Desktop's config file is not known.");
  return action === "connect"
    ? planDesktop({ configPath, nodeExe, electronAsNode, keplerJs, dataDir })
    : planDesktopDisconnect({ configPath });
}

/** The diff the user confirms: what goes in and what comes out, with a little context. */
export function changeDiff(change: Change): string {
  if (change.kind === "file") {
    if (change.before === null)
      return change.after
        .trimEnd()
        .split("\n")
        .map((line) => `+ ${line}`)
        .join("\n");
    return renderDiff(change.before, change.after.trimEnd());
  }
  if (change.kind === "plugin") {
    // Installed or uninstalled whole: every line is new, or every line goes.
    const all = (content: unknown, sign: "+" | "-") =>
      pretty(content)
        .split("\n")
        .map((line) => `${sign} ${line}`)
        .join("\n");
    if (change.before === null) return all(change.after, "+");
    if (change.after === null) return all(change.before, "-");
    return renderDiff(pretty(change.before), pretty(change.after));
  }
  const name = change.name ?? "kepler";
  const wrap = (entry: unknown) => pretty({ mcpServers: entry ? { [name]: entry } : {} });
  return renderDiff(wrap(change.before), wrap(change.after));
}

/** The change as the command line prints it: a heading, then the diff. */
export function renderChange(change: Change): string {
  const header = change.kind === "mcp" ? change.label : `${change.label}: ${change.path}`;
  const isNew = change.kind === "file" && change.before === null;
  return `${header}${isNew ? " (new file)" : ""}\n${changeDiff(change)}`;
}

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/**
 * What each change's target holds right now, as one string per change. A config file counts as its
 * exact bytes; Claude Code's `.claude.json`, which Claude Code rewrites all the time, counts only
 * as Kepler's own entry in it, and the plugin counts as Claude Code's record of it. Two reads that differ mean somebody changed the config in between.
 */
export function currentState(changes: Change[]): string[] {
  return changes.map((change) => {
    if (change.kind === "mcp")
      return sha(JSON.stringify(readKeplerMcpEntry(change.path, change.name)));
    if (change.kind === "plugin") {
      const { pluginId, marketplace } = idsOf(change);
      return sha(
        JSON.stringify([
          readInstalledPlugin(change.claudeHome, pluginId),
          knownMarketplacePath(change.claudeHome, marketplace),
        ]),
      );
    }
    return existsSync(change.path) ? sha(readFileSync(change.path)) : "absent";
  });
}
