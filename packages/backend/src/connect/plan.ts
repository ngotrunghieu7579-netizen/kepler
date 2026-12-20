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
import { planBinding, redactHandoffKeys } from "../handoffs/access.js";
import type { ConnectClient } from "../types.js";
import {
  CONFIG_AGENT_SPECS,
  isConfigAgent,
  planAgent,
  planAgentDisconnect,
  readAgentEntry,
} from "./agents.js";
import { type Change, idsOf, isPlainObject, pretty, readJsonObject } from "./apply.js";
import { planClaudeCode, planClaudeCodeDisconnect, readKeplerMcpEntry } from "./claude-code.js";
import { planDesktop, planDesktopDisconnect } from "./claude-desktop.js";
import {
  knownMarketplacePath,
  pluginMarketplaceDir,
  readInstalledPlugin,
  readPluginContent,
} from "./claude-plugin.js";
import { codexConfigPath, codexHandoffKey, planCodex, planCodexDisconnect } from "./codex.js";
import { renderDiff } from "./diff.js";

export type { ConnectClient };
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
  /** The user's home folder. Default: os.homedir(). */
  home?: string;
  /** Whose hook quoting and paths to use. Default: this machine's. */
  platform?: NodeJS.Platform;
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
  home?: string,
  platform?: NodeJS.Platform,
): { path: string } | { error: string } {
  if (explicit) return { path: explicit };
  const candidates = desktopConfigCandidates(env, home, platform);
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
 * Things to know before connecting that do not stop it.
 *   Windows: Claude Code runs hook commands in Git Bash, and Kepler's hooks are written for it
 *     (`ELECTRON_RUN_AS_NODE=1 "…Kepler.exe" …`, or `"node" "…kepler.js" …`); without Git Bash
 *     Claude Code falls back to PowerShell and they fail.
 *   macOS: the configs name the app's own path. An app opened straight from the disk image
 *     (/Volumes/…) or from a folder macOS moved it out of for safety (…/AppTranslocation/…, an
 *     unsigned app run from Downloads) has a path that is gone after a restart.
 */
export function connectWarnings(
  client: ConnectClient,
  action: ConnectAction,
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
  appExe?: string,
): string[] {
  if (action !== "connect") return [];
  if (platform === "darwin") {
    if (!appExe || !isTemporaryMacApp(appExe)) return [];
    return [
      "Memento is running from the disk image or a temporary folder, so Claude would lose it after a restart. Drag Memento into Applications, open it from there, and connect again.",
    ];
  }
  if (client !== "claude-code" || platform !== "win32") return [];
  if (findGitBash(env, { settingsEnv: readSettingsEnv(env) })) return [];
  return [
    "Git Bash was not found. Claude Code runs Memento's hooks in Git Bash, so without it Claude Code sessions start without a briefing. Install Git for Windows, or set CLAUDE_CODE_GIT_BASH_PATH to its bash.exe.",
  ];
}

/**
 * The Mac app's executable sits where it won't stay: on the disk image (/Volumes/…) or in the
 * folder macOS runs a downloaded, unsigned app from until it is moved (…/AppTranslocation/…).
 */
export function isTemporaryMacApp(appExe: string): boolean {
  if (!/\/Contents\/MacOS\/[^/]+$/.test(appExe)) return false;
  return appExe.startsWith("/Volumes/") || appExe.includes("/AppTranslocation/");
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
  const { client, action, keplerJs, nodeExe, electronAsNode, dataDir, platform } = input;
  const env = input.env ?? process.env;
  const bind = (
    path: string,
    name: string,
    existing: unknown,
    plan: (handoffKey: string | undefined) => Change[],
  ) => {
    const { key, change } = planBinding(dataDir, client, path, name, action, existing);
    const changes = plan(key);
    if (change) {
      const last = changes.at(-1);
      if (last) last.binding = change;
      // Revocation still works if the user already removed the config entry by hand.
      else if (action === "disconnect")
        changes.push({
          kind: "revoke",
          path,
          label: "Revoke Handoff access",
          binding: change,
          after: null,
        });
    }
    return changes;
  };
  const keyOf = (entry: unknown) =>
    isPlainObject(entry) && isPlainObject(entry.env) ? entry.env.KEPLER_HANDOFF_KEY : undefined;
  if (client === "claude-code") {
    const home = claudeHome(env, input.home);
    const claudeJsonPath = claudeJsonFile(env, input.home);
    // Claude's folders redirected: `claude plugin` must be pointed at the same place.
    const sandboxed = Boolean(env.KEPLER_CLAUDE_HOME?.trim());
    const existing =
      readInstalledPlugin(home)?.content?.mcpServers.kepler ??
      readPluginContent(join(pluginMarketplaceDir(dataDir), "plugins", "kepler"))?.mcpServers
        .kepler;
    return bind(home, "Claude Code", keyOf(existing), (handoffKey) =>
      action === "connect"
        ? planClaudeCode({
            handoffKey,
            claudeHome: home,
            claudeJsonPath,
            nodeExe,
            electronAsNode,
            keplerJs,
            dataDir,
            sandboxed,
            platform,
          })
        : planClaudeCodeDisconnect({ claudeHome: home, claudeJsonPath, dataDir, sandboxed }),
    );
  }
  if (client === "codex") {
    const configPath = codexConfigPath(input.env ?? process.env, input.home);
    return bind(configPath, "Codex", codexHandoffKey(configPath), (handoffKey) =>
      action === "connect"
        ? planCodex({ configPath, nodeExe, electronAsNode, keplerJs, dataDir, handoffKey })
        : planCodexDisconnect({ configPath }),
    );
  }
  if (client === "claude-desktop") {
    const configPath = input.desktopConfig;
    if (!configPath) throw new Error("Claude Desktop's config file is not known.");
    const servers = readJsonObject(configPath).value.mcpServers;
    const existing = isPlainObject(servers) ? keyOf(servers.kepler) : undefined;
    return bind(configPath, "Claude Desktop", existing, (handoffKey) =>
      action === "connect"
        ? planDesktop({ configPath, nodeExe, electronAsNode, keplerJs, dataDir, handoffKey })
        : planDesktopDisconnect({ configPath }),
    );
  }
  if (isConfigAgent(client)) {
    const spec = CONFIG_AGENT_SPECS[client];
    return bind(
      spec.configPath(env),
      spec.name,
      keyOf(readAgentEntry(client, env)),
      (handoffKey) =>
        action === "connect"
          ? planAgent({
              agent: client,
              env,
              nodeExe,
              electronAsNode,
              keplerJs,
              dataDir,
              handoffKey,
            })
          : planAgentDisconnect({ agent: client, env }),
    );
  }
  return unreachable(client);
}

/** A client no branch above handles: a type error when one is added without its own branch. */
export function unreachable(client: never): never {
  throw new Error(`Unknown client ${String(client)}.`);
}

/** The diff the user confirms: what goes in and what comes out, with a little context. */
export function changeDiff(change: Change): string {
  return redactHandoffKeys(rawDiff(change));
}

function rawDiff(change: Change): string {
  if (change.kind === "revoke") return "- Handoff access";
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
    if (change.kind === "revoke") return change.binding?.expected ?? "absent";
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
