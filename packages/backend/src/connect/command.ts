// `kepler connect claude-code|claude-desktop|codex|cursor|copilot|gemini-cli|antigravity|zed` and `kepler disconnect …`.
// Shows the exact change, asks y/N, backs up, then writes. Nothing is written on "n".
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  claudeHome,
  claudeJsonFile,
  desktopConfigCandidates,
  resolveClaudeBin,
} from "../claude-paths.js";
import { readConfig } from "../config.js";
import { setMetaIfMissing } from "../db/meta.js";
import { openStore, writeTx } from "../db/open.js";
import { migrateLegacyDataDir } from "../db/previous-name.js";
import { appExecutableBeside, homeDir, posixQuote } from "../platform.js";
import { CONFIG_AGENTS, CONNECT_CLIENTS, type ConnectClient } from "../types.js";
import { CONFIG_AGENT_SPECS, isConfigAgent } from "./agents.js";
import { applyChanges, type Change, manualMcpCommand, manualPluginCommands } from "./apply.js";
import { installedPluginFiles, pluginFiles, pluginMarketplaceDir } from "./claude-plugin.js";
import { codexConfigPath } from "./codex.js";
import {
  type DeployInput,
  deployFrozen,
  type FrozenCopy,
  findRepoRoot,
  frozenCopyDir,
  pruneOldCopies,
} from "./deploy.js";
import { chooseDesktopConfig, connectWarnings, planChanges, renderChange } from "./plan.js";
import { confirm } from "./prompt.js";

export interface ConnectDeps {
  env?: Record<string, string | undefined>;
  out?: (text: string) => void;
  err?: (text: string) => void;
  /** Reads one answer. Default: a line from stdin. */
  ask?: (question: string) => Promise<string>;
  /** Whether a person can answer. Default: stdin is a terminal. */
  interactive?: boolean;
  nodeExe?: string;
  /** The user's home folder, where the real data folder is. Default: os.homedir(). */
  home?: string;
  /** Default: this machine's. */
  platform?: NodeJS.Platform;
  now?: () => Date;
  /** The development checkout to copy. Default: the one this script runs from; null when there is none. */
  repoRoot?: string | null;
  /**
   * The `kepler.js` of the installed app, when this runs as Kepler.exe with ELECTRON_RUN_AS_NODE: connect
   * points the clients at it in place (its path is stable, so no frozen copy). Default: the kepler.js
   * beside this script when running under Electron's runtime, else null.
   */
  installedKeplerJs?: string | null;
  /**
   * The installed app this kepler.js belongs to, when it was started with plain Node instead of the
   * app's runtime. Default: the app's executable for this kepler.js's place in the app
   * (`appExecutableBeside`: Kepler.exe on Windows, Contents/MacOS/Kepler on a Mac), else null.
   */
  installedAppExe?: string | null;
  /** Makes the frozen copy. Tests replace it so they skip the 500 MB copy. */
  deploy?: (input: DeployInput) => FrozenCopy;
  where?: () => string[];
}

export const CONNECT_USAGE = `Usage: kepler connect|disconnect <${CONNECT_CLIENTS.join(" | ")}> [--yes] [--config <path>] [--data-dir <path>] [--app-root <path>]\n`;

interface Args {
  target: ConnectClient;
  yes: boolean;
  config?: string;
  dataDir?: string;
  appRoot?: string;
}

function parseArgs(argv: string[]): Args | string {
  const args: Partial<Args> & { yes: boolean } = { yes: false };
  const values = new Map([
    ["--config", "config"],
    ["--data-dir", "dataDir"],
    ["--app-root", "appRoot"],
  ] as const);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const key = values.get(arg as "--config");
    if (arg === "--yes" || arg === "-y") args.yes = true;
    else if (key) {
      const value = argv[++i];
      if (!value) return `${arg} needs a value.`;
      args[key] = value;
    } else if ((CONNECT_CLIENTS as readonly string[]).includes(arg))
      args.target = arg as ConnectClient;
    else return `Unknown argument "${arg}".`;
  }
  if (!args.target) return `Say which client: ${CONNECT_CLIENTS.join(", ")}.`;
  return args as Args;
}

/** The installed app's executable, when `keplerJs` is its `<resources>/kepler/kepler.js`. */
function installedAppBeside(platform: NodeJS.Platform, keplerJs: string): string | null {
  const exe = appExecutableBeside(platform, keplerJs);
  return existsSync(exe) ? resolve(exe) : null;
}

/** The command that runs `kepler.js` with the app's executable acting as Node, for a person to type. */
function runAsNodeAdvice(platform: NodeJS.Platform, appExe: string, args: string): string {
  return platform === "win32"
    ? `In PowerShell:\n  $env:ELECTRON_RUN_AS_NODE = "1"; & "${appExe}" ${args}`
    : `In Terminal:\n  ELECTRON_RUN_AS_NODE=1 ${posixQuote(appExe)} ${args}`;
}

/** Records when automatic summarizing starts, the first time Claude Code is connected. Never throws. */
function markAutoSummarizeSince(dataDir: string, now: Date, warn: (text: string) => void): void {
  try {
    const store = openStore({ dataDir });
    try {
      if (!store.readOnly)
        writeTx(store, () => setMetaIfMissing(store.db, "auto_summarize_since", now.toISOString()));
    } finally {
      store.close();
    }
  } catch (error) {
    warn(`Could not open the Memento database in ${dataDir}: ${(error as Error).message}\n`);
  }
}

export async function runConnectCommand(
  mode: "connect" | "disconnect",
  argv: string[],
  deps: ConnectDeps = {},
): Promise<number> {
  const env = deps.env ?? process.env;
  const out = deps.out ?? ((t: string) => void process.stdout.write(t));
  const err = deps.err ?? ((t: string) => void process.stderr.write(t));
  const nodeExe = deps.nodeExe ?? process.execPath;
  const home = deps.home ?? homeDir();
  const platform = deps.platform ?? process.platform;
  const now = deps.now ?? (() => new Date());
  const deploy = deps.deploy ?? deployFrozen;

  const parsed = parseArgs(argv);
  if (typeof parsed === "string") {
    err(`${parsed}\n${CONNECT_USAGE}`);
    return 1;
  }
  // Never the development fallback (<repo>\.dev-data): connect runs from the checkout but wires the real folder.
  const dataDir = parsed.dataDir ?? join(home, "Kepler");
  if (!isAbsolute(dataDir)) {
    err(`--data-dir must be an absolute path (got "${dataDir}").\n`);
    return 1;
  }
  // Data from before the rename is moved first: this is the folder the clients get wired to, and Connect
  // would otherwise create it empty (a frozen copy, a plugin folder) and hide the old data behind it.
  try {
    await migrateLegacyDataDir({ dataDir, home });
  } catch (error) {
    err(`${(error as Error).message}
`);
    return 1;
  }
  const appRoot = parsed.appRoot ?? join(dataDir, "app");
  const claude = resolveClaudeBin(env, readConfig(dataDir).summarizer, deps.where);

  // Where each client's config is.
  let desktopConfig = parsed.config;
  const claudeDir = claudeHome(env, home);
  if (parsed.target === "claude-desktop") {
    const chosen = chooseDesktopConfig(env, desktopConfig, "refuse", home, platform);
    if ("error" in chosen) {
      err(`${chosen.error}\n`);
      return 1;
    }
    desktopConfig = chosen.path;
  }

  // Plan. A connect points the config at the folder the new copy will have.
  let changes: Change[];
  let plannedDir: string | null = null;
  let repoRoot: string | null = null;
  let keplerJs = "";
  const here = join(dirname(fileURLToPath(import.meta.url)), "kepler.js");
  const installedKeplerJs =
    deps.installedKeplerJs !== undefined
      ? deps.installedKeplerJs
      : process.versions.electron
        ? here
        : null;
  try {
    if (mode === "connect") {
      repoRoot =
        deps.repoRoot !== undefined ? deps.repoRoot : findRepoRoot(fileURLToPath(import.meta.url));
      if (!repoRoot && installedKeplerJs) {
        // The installed app: its kepler.js path is stable, so the clients run it in place (no frozen copy).
        keplerJs = installedKeplerJs;
      } else if (!repoRoot) {
        const appExe =
          deps.installedAppExe !== undefined
            ? deps.installedAppExe
            : installedAppBeside(platform, here);
        if (appExe) {
          const script = platform === "win32" ? `"${here}"` : posixQuote(here);
          err(
            `This is the installed Memento's kepler.js, started with Node. Start it with the Memento app acting as Node instead. ${runAsNodeAdvice(platform, appExe, `${script} connect ${parsed.target}`)}\n`,
          );
          return 1;
        }
        err(
          "kepler connect makes the copy from the development checkout. Run it from there (node packages/backend/dist/kepler.js connect …).\n",
        );
        return 1;
      } else {
        if (
          !deps.deploy &&
          !existsSync(join(repoRoot, "packages", "backend", "dist", "kepler.js"))
        ) {
          err("packages/backend/dist/kepler.js is missing. Run `pnpm build` first.\n");
          return 1;
        }
        plannedDir = frozenCopyDir({ repoRoot, appRoot, now: now() });
        keplerJs = join(plannedDir, "dist", "kepler.js");
      }
    }
    changes = planChanges({
      client: parsed.target,
      action: mode,
      keplerJs,
      nodeExe,
      // The installed app's program is Kepler.exe, which acts as Node only with ELECTRON_RUN_AS_NODE=1.
      electronAsNode: mode === "connect" && !plannedDir,
      dataDir,
      desktopConfig,
      env,
      home,
      platform,
    });
  } catch (error) {
    err(`${(error as Error).message}\n`);
    return 1;
  }

  const clientName = isConfigAgent(parsed.target)
    ? CONFIG_AGENT_SPECS[parsed.target].name
    : {
        "claude-code": "Claude Code",
        "claude-desktop": "Claude Desktop",
        codex: "Codex",
      }[parsed.target];
  if (changes.length === 0) {
    out(
      mode === "connect"
        ? `${clientName} already uses this copy of Memento. Nothing to change.\n`
        : `Memento is not set up in ${clientName}. Nothing to change.\n`,
    );
    return 0;
  }

  out(
    `Memento will ${mode === "connect" ? "be connected to" : "be removed from"} ${clientName}.\n`,
  );
  if (mode === "connect") {
    out(
      plannedDir
        ? `Data folder: ${dataDir}\nNew copy:    ${plannedDir}\n`
        : `Data folder: ${dataDir}\nRuns from:   ${keplerJs}\n`,
    );
  }
  out("\n");
  for (const change of changes) out(`${renderChange(change)}\n\n`);
  for (const warning of connectWarnings(parsed.target, mode, env, platform, nodeExe))
    out(`Warning: ${warning}\n\n`);
  const needsClaude = changes.some((c) => c.kind === "mcp" || c.kind === "plugin");
  if (needsClaude && !claude) {
    out(
      `Claude Code (claude) was not found, so Memento can't change its MCP server or plugin from here. After the files are written, run:\n`,
    );
    for (const change of changes) {
      if (change.kind === "mcp") out(`  ${manualMcpCommand(change)}\n`);
      if (change.kind === "plugin")
        for (const line of manualPluginCommands(change)) out(`  ${line}\n`);
    }
    out("\n");
  }

  const interactive = deps.interactive ?? Boolean(process.stdin.isTTY);
  const yes = await confirm("Apply these changes?", {
    yes: parsed.yes,
    interactive,
    ask: deps.ask,
  });
  if (!yes) {
    out(
      interactive
        ? "Cancelled. Nothing was changed.\n"
        : "Cancelled. Nothing was changed (not a terminal: run with --yes to apply without asking).\n",
    );
    return 1;
  }

  let frozen: FrozenCopy | null = null;
  if (mode === "connect" && plannedDir) {
    out("Making the copy (this takes a few seconds)…\n");
    try {
      frozen = deploy({
        repoRoot: repoRoot as string,
        appRoot,
        dataDir,
        dir: plannedDir as string,
      });
    } catch (error) {
      err(`${(error as Error).message}\nNothing was changed.\n`);
      return 1;
    }
  }

  try {
    const result = await applyChanges(changes, { claude, now: now() });
    for (const change of changes) {
      if (change.kind === "file" || result.written.includes(change.path))
        out(`Done: ${change.label}\n`);
    }
  } catch (error) {
    err(`Failed. Files already written were put back as they were.\n${(error as Error).message}\n`);
    return 1;
  }

  if (mode === "connect" && (parsed.target === "claude-code" || parsed.target === "codex")) {
    markAutoSummarizeSince(dataDir, now(), err);
  }
  if (mode === "connect" && frozen) {
    const referenced = [
      join(claudeDir, "settings.json"),
      claudeJsonFile(env, home),
      // The plugin names kepler.js too: Kepler's own files and Claude Code's installed copy of them.
      ...pluginFiles(pluginMarketplaceDir(dataDir)),
      ...installedPluginFiles(claudeDir),
      codexConfigPath(env, home),
      ...CONFIG_AGENTS.map((agent) => CONFIG_AGENT_SPECS[agent].configPath(env)),
      ...desktopConfigCandidates(env, home, platform)
        .filter((c) => c.exists)
        .map((c) => c.path),
    ];
    if (desktopConfig) referenced.push(desktopConfig);
    const removed = pruneOldCopies(appRoot, frozen.dir, referenced, { now: now() });
    if (removed.length > 0)
      out(`Removed ${removed.length} older cop${removed.length === 1 ? "y" : "ies"}.\n`);
  }
  out(
    isConfigAgent(parsed.target)
      ? CONFIG_AGENT_SPECS[parsed.target].next === "new_session"
        ? `New ${clientName} sessions use the change.\n`
        : `Restart ${clientName} if it is open, so it picks up the change.\n`
      : parsed.target === "claude-desktop"
        ? "Restart Claude Desktop for the change to take effect.\n"
        : parsed.target === "codex"
          ? "New Codex sessions use the change. Restart the Codex app if it is open.\n"
          : "New Claude Code sessions use the change. Sessions that are already open keep the old one.\n",
  );
  if (mode === "connect" && frozen && parsed.target === "claude-code") {
    // From the checkout `kepler import` would use the dev data folder, so name the copy's own command.
    out(
      `\nTo bring in your existing Claude Code history, run this (it asks before summarizing anything):\n  node "${join(frozen.dir, "dist", "kepler.js")}" import\n`,
    );
  }
  return 0;
}
