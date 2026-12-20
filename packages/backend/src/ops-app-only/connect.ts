// Connect Claude Code, Claude Desktop and Codex to Kepler from the app. App-only: Claude does not
// rewire its own config. The work is shared with `kepler connect` (connect/).
//
// Two ways in:
//   - One tap (`createConnectRunner`): detect the clients, plan, apply with backups, then verify
//     for real, in the background, with progress; failures are codes, never raw text.
//   - Plan, then apply with the token the plan returned (the "See what changes" disclosure, the
//     per-client Disconnect, and the window from before the one tap).
// Both share one lock, so two connects never run at once.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import {
  type ClaudeLocation,
  claudeHome,
  claudeJsonFile,
  codexHome,
  desktopPresence,
  findGitBash,
  locateClaude,
  registryGitDirs,
} from "../claude-paths.js";
import { readConfig } from "../config.js";
import {
  agentPresent,
  CONFIG_AGENT_SPECS,
  isConfigAgent,
  readAgentEntry,
  withoutKeplerEntry,
} from "../connect/agents.js";
import {
  type ApplyResult,
  applyChanges,
  type Change,
  type ConnectStep,
  isPlainObject,
  manualMcpCommand,
  manualPluginCommands,
  readJsonObject,
} from "../connect/apply.js";
import { isKeplerHookCommand, keplerMcpEntry, readKeplerMcpEntry } from "../connect/claude-code.js";
import { readInstalledPlugin } from "../connect/claude-plugin.js";
import { codexConfigPath, codexKeplerScript } from "../connect/codex.js";
import {
  CONNECT_ACTIONS,
  CONNECT_MESSAGES,
  ConnectFailure,
  type ConnectFailureInfo,
  type ConnectWarningCode,
  toConnectFailure,
} from "../connect/errors.js";
import {
  type ConnectAction,
  type ConnectClient,
  changeDiff,
  chooseDesktopConfig,
  currentState,
  isTemporaryMacApp,
  planChanges,
  readSettingsEnv,
  unreachable,
} from "../connect/plan.js";
import {
  agentState,
  type ConnectionState,
  claudeCodeState,
  claudeDesktopState,
  codexState,
} from "../connect/status.js";
import {
  type VerifyOptions,
  type VerifyResult,
  verifyAgent,
  verifyClaudeCode,
  verifyCodex,
  verifyDesktop,
} from "../connect/verify.js";
import { setMetaIfMissing } from "../db/meta.js";
import { type Store, writeTx } from "../db/open.js";
import { devCheckoutDataDir } from "../db/paths.js";
import { KeplerError } from "../errors.js";
import { redactHandoffKeys } from "../handoffs/access.js";
import { appendLog } from "../logs.js";
import { hookCommandParts } from "../platform.js";
import { CONFIG_AGENTS, CONNECT_CLIENTS, type ConfigAgent } from "../types.js";

type Env = Record<string, string | undefined>;

const clientEnum = z.enum(CONNECT_CLIENTS as [ConnectClient, ...ConnectClient[]]);

export const connectInput = z.object({
  client: clientEnum,
  action: z.enum(["connect", "disconnect"]),
});
/** What the renderer chooses. Where the files are and which program to run come from the host. */
export type ConnectInput = z.input<typeof connectInput>;

export const applyConnectionInput = z.object({ token: z.string().trim().min(1) });
export type ApplyConnectionInput = z.input<typeof applyConnectionInput>;

export const connectAllInput = z.object({
  /** Which clients to connect. Default: Claude Code and Claude Desktop, each when it is on this PC. */
  clients: z.array(clientEnum).optional(),
});
export type ConnectAllInput = z.input<typeof connectAllInput>;

/** What Claude's configs get pointed at: the program and kepler.js this build runs. */
export interface ConnectTargetLike {
  keplerJs: string;
  nodeExe: string;
  electronAsNode?: boolean;
  env?: Env;
}

export interface PlanConnectionOptions {
  client: ConnectClient;
  action: ConnectAction;
  keplerJs: string;
  nodeExe: string;
  /** `nodeExe` is the installed app's Kepler.exe, which acts as Node only with ELECTRON_RUN_AS_NODE=1. */
  electronAsNode?: boolean;
  dataDir: string;
  /** Claude's config folders (KEPLER_CLAUDE_HOME, KEPLER_DESKTOP_CONFIG, KEPLER_CLAUDE_BIN). Default: the process environment. */
  env?: Env;
  /** Where `claude` is; looked up (without blocking) when left out. */
  claude?: ClaudeLocation | null;
  /** The folders Git for Windows records in the registry; tests replace it. */
  registryGitDirs?: () => Promise<string[]>;
}

export interface PlannedChange {
  /** The file the change is in. */
  path: string;
  label: string;
  /** Lines to add, `+ `, and to remove, `- `, with a little context. */
  diff: string;
}

export interface ConnectionPlan {
  changes: PlannedChange[];
  /** Pass it to `applyConnection`. It stands for the config as the plan read it. */
  token: string;
  /** `claude` commands to run by hand: `claude` was not found, so apply leaves Claude Code's MCP entry and plugin for them. */
  manual: string[];
  /** Things to show beside the diff that do not stop the change, as codes (see ConnectWarning). */
  warnings: ConnectWarning[];
  /** Claude Code's settings.json, when the warning `settings_unreadable` is there (for Open the file). */
  settingsPath: string | null;
}

/** What was written, the backups made (and their folders), and the `claude` commands left to run by hand. */
export type ConnectionResult = ApplyResult;

interface Pending {
  client: ConnectClient;
  action: ConnectAction;
  changes: Change[];
  /** What each target held when the plan read it. */
  state: string[];
  dataDir: string;
  env: Env;
}

/** Plans waiting to be applied, newest last. A few is plenty: one dialog is open at a time. */
const MAX_PENDING = 8;
const pending = new Map<string, Pending>();

/** One connect at a time, in this process: the one tap, a repair and a plan's apply queue here. */
let queue: Promise<unknown> = Promise.resolve();

/** Runs `run` after every connect already queued has finished, never beside one. */
function alone<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run);
  queue = next.catch(() => {});
  return next;
}

/** Errors already turned into what the window gets, so a caller up the line doesn't do it twice. */
const forWindow = new WeakSet<object>();

/**
 * What a connect call that failed sends to the window: a KeplerError whose message is one plain
 * sentence for its code (CONNECT_MESSAGES) and whose `details` are the code, the action and the
 * file. The KeplerError code stays `config_changed` and `not_found` (plan_expired) where the window
 * plans again; else `invalid`. The raw detail (a CLI's output, a parse position, a stack) goes
 * to `<data>\logs\connect.log` only.
 */
export function connectErrorForWindow(
  error: unknown,
  dataDir: string | undefined,
  what: string,
): KeplerError {
  if (error instanceof KeplerError && forWindow.has(error)) return error;
  const failure = toConnectFailure(error);
  if (dataDir) {
    const detail = failure.detail !== failure.message ? ` | ${failure.detail}` : "";
    appendLog(
      dataDir,
      "connect.log",
      `${what} failed ${failure.code}: ${failure.message}${detail}`,
    );
  }
  const code =
    failure.code === "config_changed"
      ? "config_changed"
      : failure.code === "plan_expired"
        ? "not_found"
        : "invalid";
  const out = new KeplerError(code, CONNECT_MESSAGES[failure.code], failure.info());
  forWindow.add(out);
  return out;
}

/** Runs one connect call for the window: whatever it throws arrives as `connectErrorForWindow`. */
export async function asConnectCall<T>(
  dataDir: string | undefined,
  what: string,
  call: () => T | Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw connectErrorForWindow(error, dataDir, what);
  }
}

/** Claude Code's settings.json, or null when it can be read (or isn't there). */
function unreadableSettings(env: Env): string | null {
  const path = join(claudeHome(env), "settings.json");
  try {
    readJsonObject(path);
    return null;
  } catch {
    return path;
  }
}

/** Git Bash is missing on Windows, where Claude Code runs Kepler's hooks in it. */
async function gitBashMissing(
  env: Env,
  registry: () => Promise<string[]> = registryGitDirs,
): Promise<boolean> {
  if (process.platform !== "win32") return false;
  const dirs = await registry().catch(() => []);
  return findGitBash(env, { settingsEnv: readSettingsEnv(env), registryGitDirs: dirs }) === null;
}

/**
 * A development build (a kepler.js inside a checkout) must not wire the real Claude configs to itself.
 * It may when both of Claude's targets and `claude` itself are redirected to a sandbox (a manual
 * test). `claude` too: Kepler points the real one at KEPLER_CLAUDE_HOME with CLAUDE_CONFIG_DIR, but a
 * redirected `claude` is the safety net if anything ever runs it without that.
 */
function refuseDevelopmentBuild(keplerJs: string, env: Env | undefined, client: ConnectClient) {
  // Whatever the data folder is (KEPLER_DATA_DIR included), a kepler.js in a checkout is unfrozen and in flux.
  if (devCheckoutDataDir(keplerJs) === null) return;
  // The other coding agents' files all live under KEPLER_AGENTS_HOME when it is set (connect/agents.ts).
  if (isConfigAgent(client) && env?.KEPLER_AGENTS_HOME?.trim()) return;
  if (
    !isConfigAgent(client) &&
    env?.KEPLER_CLAUDE_HOME?.trim() &&
    env.KEPLER_DESKTOP_CONFIG?.trim() &&
    env.KEPLER_CODEX_HOME?.trim() &&
    env.KEPLER_CLAUDE_BIN?.trim()
  ) {
    return;
  }
  throw new KeplerError(
    "invalid",
    "Connecting from a development build is not allowed unless KEPLER_CLAUDE_HOME, KEPLER_DESKTOP_CONFIG, KEPLER_CODEX_HOME and KEPLER_CLAUDE_BIN all point at a sandbox (KEPLER_AGENTS_HOME for the other coding agents). Run `kepler connect` from a terminal.",
    { code: "dev_build", action: CONNECT_ACTIONS.dev_build },
  );
}

/** What to run by hand for a change when `claude` can't be run from here. */
function manualCommands(change: Change): string[] {
  if (change.kind === "mcp") return [manualMcpCommand(change)];
  if (change.kind === "plugin") return manualPluginCommands(change);
  return [];
}

/**
 * Claude Desktop's config file for a plan: the one it reads now, or, for an installed Desktop that
 * has none yet, where it will read it (CF-24). Throws a ConnectFailure when there is none.
 */
function desktopConfigFor(env: Env): string {
  const presence = desktopPresence(env);
  if (presence.config) return presence.config;
  if (presence.createAt) return presence.createAt;
  if (presence.needsFirstStart)
    throw new ConnectFailure(
      "desktop_first_start",
      "Claude Desktop has never started on this PC, so its settings file isn't there yet. Open Claude Desktop once, then try again.",
    );
  const chosen = chooseDesktopConfig(env, undefined, "newest");
  throw new ConnectFailure(
    "desktop_not_found",
    "error" in chosen ? chosen.error : "Claude Desktop was not found.",
  );
}

/** The changes a client needs. Throws a ConnectFailure (a config can't be read) or KeplerError (dev build). */
function plannedChanges(opts: PlanConnectionOptions, env: Env): Change[] {
  refuseDevelopmentBuild(opts.keplerJs, env, opts.client);
  const desktopConfig = opts.client === "claude-desktop" ? desktopConfigFor(env) : undefined;
  try {
    return planChanges({ ...opts, desktopConfig, env });
  } catch (error) {
    if (error instanceof ConnectFailure) throw error;
    // An unexpected shape (`mcpServers` not an object, say): the file needs a look.
    const path =
      opts.client === "claude-desktop"
        ? desktopConfig
        : isConfigAgent(opts.client)
          ? CONFIG_AGENT_SPECS[opts.client].configPath(env)
          : undefined;
    throw new ConnectFailure("config_invalid", (error as Error).message, path ? { path } : {});
  }
}

function tokenOf(state: string[], changes: Change[]): string {
  return createHash("sha256")
    .update(
      redactHandoffKeys(
        JSON.stringify([state, changes.map((c) => [c.path, c.kind === "file" ? c.text : c.after])]),
      ),
    )
    .digest("hex");
}

/** What connecting or disconnecting one client would change, as diffs. Writes nothing. */
export function planConnection(opts: PlanConnectionOptions): Promise<ConnectionPlan> {
  return asConnectCall(opts.dataDir, `plan ${opts.action} ${opts.client}`, () => plan(opts));
}

async function plan(opts: PlanConnectionOptions): Promise<ConnectionPlan> {
  const env = opts.env ?? process.env;
  const changes = plannedChanges(opts, env);
  const state = currentState(changes);
  // The token says what would be written to what: a changed file or a different plan is a different token.
  const token = tokenOf(state, changes);
  pending.set(token, {
    client: opts.client,
    action: opts.action,
    changes,
    state,
    dataDir: opts.dataDir,
    env,
  });
  while (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value as string);

  const claude =
    opts.claude !== undefined
      ? opts.claude
      : await locateClaude(env, readConfig(opts.dataDir).summarizer);
  const warnings: ConnectWarning[] = [];
  let settingsPath: string | null = null;
  if (
    opts.action === "connect" &&
    changes.length > 0 &&
    process.platform === "darwin" &&
    opts.electronAsNode &&
    isTemporaryMacApp(opts.nodeExe)
  )
    warnings.push("app_not_installed");
  if (opts.client === "claude-code" && opts.action === "connect" && changes.length > 0) {
    settingsPath = unreadableSettings(env);
    if (settingsPath) warnings.push("settings_unreadable");
    if (await gitBashMissing(env, opts.registryGitDirs)) warnings.push("git_bash_missing");
  }
  return {
    token,
    changes: changes.map((c) => ({ path: c.path, label: c.label, diff: changeDiff(c) })),
    manual: claude ? [] : changes.flatMap(manualCommands),
    warnings,
    settingsPath,
  };
}

export interface ApplyConnectionOptions {
  now?: Date;
  /** The app's store. Connecting Claude Code for the first time marks when automatic summarizing starts, as `kepler connect` does. */
  store?: Store;
  /** Called as each step starts. */
  onStep?: (step: ConnectStep) => void;
}

function markSummarizing(store: Store | undefined, client: ConnectClient, now: Date): void {
  if (!store || store.readOnly || (client !== "claude-code" && client !== "codex")) return;
  writeTx(store, () => setMetaIfMissing(store.db, "auto_summarize_since", now.toISOString()));
}

/**
 * Writes a plan. Refuses with `config_changed`, writing nothing, when a config file changed since
 * the plan; then the token stays usable for nothing, and planning again is the way on. A token
 * that is gone (used, or the back end restarted) is `not_found` with `details.code` plan_expired.
 */
export async function applyConnection(
  token: string,
  { now = new Date(), store, onStep }: ApplyConnectionOptions = {},
): Promise<ConnectionResult> {
  let dataDir = store?.dataDir;
  let what = "apply";
  try {
    return await alone(async () => {
      const plan = pending.get(token);
      if (plan) {
        dataDir = plan.dataDir;
        what = `apply ${plan.action} ${plan.client}`;
      }
      return await applyPlan(token, plan, now, store, onStep);
    });
  } catch (error) {
    throw connectErrorForWindow(error, dataDir, what);
  }
}

async function applyPlan(
  token: string,
  plan: Pending | undefined,
  now: Date,
  store: Store | undefined,
  onStep: ((step: ConnectStep) => void) | undefined,
): Promise<ConnectionResult> {
  if (!plan) throw new ConnectFailure("plan_expired", "That change is no longer waiting.");
  pending.delete(token); // one plan, one apply
  const state = currentState(plan.changes);
  if (state.some((s, i) => s !== plan.state[i]))
    throw new ConnectFailure(
      "config_changed",
      "A Claude config file changed after you looked at it. Nothing was written.",
    );
  const claude = await locateClaude(plan.env, readConfig(plan.dataDir).summarizer);
  const result = await applyChanges(plan.changes, { claude: claude?.bin ?? null, now, onStep });
  if (plan.action === "connect") markSummarizing(store, plan.client, now);
  return result;
}

// --- One tap ---------------------------------------------------------------------------------

/** What is left for the person after a client connected: one sentence, at most one action. */
export type ConnectNext =
  /** "Start a new Claude Code session." (or Codex session) */
  | "new_session"
  /** Claude Desktop is running: offer Restart Claude Desktop. */
  | "restart_desktop"
  /** An editor (Cursor, Copilot in VS Code, Zed): restart it if it is open, so it reads the change. */
  | "restart_app"
  /** Nothing: Claude Desktop isn't running, so it reads the change when it next starts. */
  | null;

/** A note beside a client's result that does not stop it (see CONNECT_WARNINGS in connect/errors.ts). */
export type ConnectWarning = ConnectWarningCode;

export interface ConnectRunClient {
  client: ConnectClient;
  /** waiting: not started yet; working: see `step`; skipped: not on this PC. */
  state: "waiting" | "working" | "connected" | "failed" | "skipped";
  step: "plan" | ConnectStep | null;
  failure: ConnectFailureInfo | null;
  next: ConnectNext;
  warnings: ConnectWarning[];
  /** Nothing needed changing (it was already connected); the check still ran. */
  unchanged: boolean;
  /** The folders the backups of the changed files are in (CF-30). */
  backupFolders: string[];
  /** Claude Code's settings.json, when the warning `settings_unreadable` is there (for Open the file). */
  settingsPath: string | null;
}

export interface ConnectRun {
  id: number;
  /** connect: the one tap. repair: the silent repair after an app update. */
  kind: "connect" | "repair";
  state: "running" | "done";
  startedAt: string;
  finishedAt: string | null;
  clients: ConnectRunClient[];
}

export interface ClientStatus {
  /** The client is on this PC. */
  present: boolean;
  /**
   * connected only when the files point at this build, hold what it would write (`matches` not
   * false) and the last check in this app session, if any, passed; else out_of_date (Kepler's
   * entries are there) or not_connected.
   */
  state: ConnectionState;
  /** The last check in this app session: true passed, false failed, null not checked. */
  verified: boolean | null;
  /** The client's files hold exactly what this build would write (an empty plan); null when it can't tell (a development build, a broken file). */
  matches: boolean | null;
}

export interface ConnectionStatus {
  claudeCode: ClientStatus & {
    /** `claude` was found (and how), or null. */
    claudePath: string | null;
    viaShim: boolean;
    /** On Windows: Git Bash, which Claude Code runs Kepler's hooks in, was found. Null elsewhere. */
    gitBash: boolean | null;
  };
  claudeDesktop: ClientStatus & { needsFirstStart: boolean; running: boolean };
  codex: ClientStatus;
  /**
   * The other coding agents (connect/agents.ts), each by its id. Optional: a back end from before
   * them has none, and the window then lists them as not on this PC.
   */
  agents?: Partial<Record<ConfigAgent, ClientStatus>>;
  /** The run in progress, or the last one, in this app session. */
  run: ConnectRun | null;
}

export interface SilentRepairInput {
  /** The installed app, not a development build. */
  packaged: boolean;
  state: ConnectionState;
  /** Every program and script the client's current Kepler entries run. */
  entryPaths: string[];
  /** The data folder each of the client's current Kepler entries saves into ("" when unreadable). */
  entryDataDirs: string[];
  /** The installed app's folders (its Kepler.exe's and its kepler.js's). */
  installDirs: string[];
  dataDir: string;
  changes: Change[];
}

const inside = (path: string, dir: string) => {
  const rel = relative(resolve(dir), resolve(path));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

/** The same folder, whatever its case on Windows or a trailing separator. */
const sameDir = (a: string, b: string) => {
  if (!a || !b || !isAbsolute(a) || !isAbsolute(b)) return false;
  const norm = (p: string) => {
    const full = resolve(p).replace(/[\\/]+$/, "");
    return process.platform === "win32" ? full.toLowerCase() : full;
  };
  return norm(a) === norm(b);
};

/** A file change that touches nothing but Kepler's own entries (`mcpServers.kepler`, Kepler's hooks). */
function onlyKeplerEntries(change: Change): boolean {
  if (change.kind !== "file") return true; // the plugin is Memento's own (an `mcp` change is refused before)
  if (change.raw && change.servers) {
    // A config agent's file, edited in place: the same once Kepler's entry is taken out of both.
    if (change.before === null) return false;
    try {
      return (
        withoutKeplerEntry(change.before, change.servers) ===
        withoutKeplerEntry(change.after, change.servers)
      );
    } catch {
      return false;
    }
  }
  if (change.raw) return false; // Codex's TOML: not judged here, so never silent
  const strip = (text: string | null) => {
    if (text === null) return null;
    const value = JSON.parse(text) as Record<string, unknown>;
    if (isPlainObject(value.mcpServers)) {
      const { kepler: _kepler, ...rest } = value.mcpServers;
      value.mcpServers = rest;
      if (Object.keys(rest).length === 0) delete value.mcpServers;
    }
    if (isPlainObject(value.hooks)) {
      const hooks: Record<string, unknown> = {};
      for (const [event, groups] of Object.entries(value.hooks)) {
        const kept = (Array.isArray(groups) ? groups : [])
          .map((g) =>
            isPlainObject(g) && Array.isArray(g.hooks)
              ? {
                  ...g,
                  hooks: g.hooks.filter(
                    (h) => !(isPlainObject(h) && isKeplerHookCommand(String(h.command ?? ""))),
                  ),
                }
              : g,
          )
          .filter((g) => !(isPlainObject(g) && Array.isArray(g.hooks) && g.hooks.length === 0));
        if (kept.length > 0) hooks[event] = kept;
      }
      value.hooks = hooks;
      if (Object.keys(hooks).length === 0) delete value.hooks;
    }
    return JSON.stringify(value);
  };
  try {
    return strip(change.before) === strip(change.after) && change.before !== null;
  } catch {
    return false;
  }
}

/**
 * Whether a client may be repaired without a tap after an app update (CF-18). All of these hold:
 * the app is packaged; the client was connected before (out_of_date); every program and script its
 * entries run is inside this install or this data folder's own copies (`<data>\app\…`,
 * `<data>\claude-plugin\…`) and still exists; and the plan rewrites only Kepler's own entries.
 * Anything else (a development checkout's kepler.js, another install, a path that is gone) waits
 * for the person's tap.
 */
export function silentRepairAllowed(input: SilentRepairInput): {
  allowed: boolean;
  reason: string;
} {
  if (!input.packaged) return { allowed: false, reason: "development build" };
  if (input.state !== "out_of_date") return { allowed: false, reason: `state ${input.state}` };
  if (input.changes.length === 0) return { allowed: false, reason: "nothing to change" };
  if (input.changes.some((c) => c.binding?.needsReconnect))
    return { allowed: false, reason: "Handoffs needs an explicit reconnect" };
  if (input.entryPaths.length === 0) return { allowed: false, reason: "no entry paths" };
  // Claude Code's old `.claude.json` entry is changed through `claude mcp`, so Kepler keeps no
  // backup of it: that waits for the tap.
  if (input.changes.some((c) => c.kind === "mcp"))
    return { allowed: false, reason: "the plan changes the old .claude.json entry" };
  const ours = [
    ...input.installDirs,
    join(input.dataDir, "app"),
    join(input.dataDir, "claude-plugin"),
  ];
  // A repair refreshes program paths; it never changes where Claude saves (A-I1). An entry that
  // saves into another data folder (another Kepler, a tester's KEPLER_DATA_DIR) waits for the tap.
  if (input.entryDataDirs.length === 0) return { allowed: false, reason: "no entry data folders" };
  for (const dir of input.entryDataDirs)
    if (!sameDir(dir, input.dataDir))
      return { allowed: false, reason: `saves elsewhere: ${dir || "(unknown)"}` };
  for (const path of input.entryPaths) {
    if (!isAbsolute(path) || !existsSync(path))
      return { allowed: false, reason: `missing: ${path}` };
    if (!ours.some((dir) => inside(path, dir)))
      return { allowed: false, reason: `not ours: ${path}` };
  }
  if (!input.changes.every(onlyKeplerEntries))
    return { allowed: false, reason: "the plan changes more than Memento's entries" };
  return { allowed: true, reason: "ok" };
}

/** The programs and scripts a client's current Kepler entries run, read from its config. */
export function keplerEntryPaths(client: ConnectClient, env: Env): string[] {
  const fromEntry = (entry: unknown): string[] => {
    if (!isPlainObject(entry)) return [];
    const args = Array.isArray(entry.args) ? entry.args : [];
    return [entry.command, args[0]].filter((p): p is string => typeof p === "string");
  };
  // A hook's programs; "" (never ours) when Kepler's mark is there but no path can be read.
  // Windows writes them in double quotes (…Kepler.exe, …kepler.js); a Mac in single quotes, and
  // its program (…/Contents/MacOS/Kepler) has no extension, so the words before `hook` are read.
  const fromHook = (command: string): string[] => {
    const files = [...command.matchAll(/"([^"]+\.(?:exe|js))"/gi)].map((m) => m[1] as string);
    if (files.length === 0 && command.includes("'")) files.push(...hookCommandParts(command).files);
    return files.length > 0 ? files : [""];
  };
  if (client === "claude-code") {
    const plugin = readInstalledPlugin(claudeHome(env));
    if (!plugin?.content) return [];
    const hooks = [...plugin.content.hooks.SessionStart, ...plugin.content.hooks.SessionEnd]
      .flatMap((g) => g.hooks.map((h) => h.command))
      .flatMap(fromHook);
    // The entries from before the plugin, which a repair would remove, count too: one that runs
    // anything but this install's or this data folder's copies waits for the tap.
    const legacy: string[] = [];
    const old = readKeplerMcpEntry(claudeJsonFile(env));
    if (old) legacy.push(...(fromEntry(old).length > 0 ? fromEntry(old) : [""]));
    try {
      const settingsHooks = readJsonObject(join(claudeHome(env), "settings.json")).value.hooks;
      for (const groups of Object.values(isPlainObject(settingsHooks) ? settingsHooks : {}))
        for (const g of Array.isArray(groups) ? groups : [])
          for (const h of isPlainObject(g) && Array.isArray(g.hooks) ? g.hooks : [])
            if (isPlainObject(h) && isKeplerHookCommand(String(h.command ?? "")))
              legacy.push(...fromHook(String(h.command)));
    } catch {
      // Unreadable: a plan leaves settings.json alone (CF-9), so nothing there is rewritten.
    }
    return [...new Set([...fromEntry(plugin.content.mcpServers.kepler), ...hooks, ...legacy])];
  }
  if (client === "claude-desktop") {
    const config = desktopPresence(env).config;
    if (!config) return [];
    try {
      const servers = readJsonObject(config).value.mcpServers;
      return fromEntry(isPlainObject(servers) ? servers.kepler : undefined);
    } catch {
      return [];
    }
  }
  if (isConfigAgent(client)) return fromEntry(readAgentEntry(client, env));
  if (client !== "codex") return unreachable(client);
  try {
    const script = codexKeplerScript(readFileSync(codexConfigPath(env), "utf8"));
    return script ? [script] : [];
  } catch {
    return [];
  }
}

/**
 * The data folder each of a client's current Kepler entries saves into: `KEPLER_DATA_DIR` in an MCP
 * entry's env, `--data-dir` in a hook. "" where none can be read, which never matches a folder.
 */
export function keplerEntryDataDirs(client: ConnectClient, env: Env): string[] {
  const fromEntry = (entry: unknown): string => {
    if (!isPlainObject(entry) || !isPlainObject(entry.env)) return "";
    const dir = entry.env.KEPLER_DATA_DIR;
    return typeof dir === "string" ? dir : "";
  };
  const fromHook = (command: string): string =>
    command.includes("--data-dir '")
      ? (hookCommandParts(command).dataDir ?? "")
      : (/--data-dir\s+(?:"([^"]+)"|(\S+))/.exec(command)?.slice(1).find(Boolean) ?? "");
  if (client === "claude-code") {
    const dirs: string[] = [];
    const plugin = readInstalledPlugin(claudeHome(env));
    if (plugin?.content) {
      dirs.push(fromEntry(plugin.content.mcpServers.kepler));
      for (const g of [...plugin.content.hooks.SessionStart, ...plugin.content.hooks.SessionEnd])
        for (const h of g.hooks) dirs.push(fromHook(h.command));
    }
    const old = readKeplerMcpEntry(claudeJsonFile(env));
    if (old) dirs.push(fromEntry(old));
    try {
      const settingsHooks = readJsonObject(join(claudeHome(env), "settings.json")).value.hooks;
      for (const groups of Object.values(isPlainObject(settingsHooks) ? settingsHooks : {}))
        for (const g of Array.isArray(groups) ? groups : [])
          for (const h of isPlainObject(g) && Array.isArray(g.hooks) ? g.hooks : [])
            if (isPlainObject(h) && isKeplerHookCommand(String(h.command ?? "")))
              dirs.push(fromHook(String(h.command)));
    } catch {
      // Unreadable: a plan leaves settings.json alone (CF-9).
    }
    return [...new Set(dirs)];
  }
  if (client === "claude-desktop") {
    const config = desktopPresence(env).config;
    if (!config) return [];
    try {
      const servers = readJsonObject(config).value.mcpServers;
      return [fromEntry(isPlainObject(servers) ? servers.kepler : undefined)];
    } catch {
      return [];
    }
  }
  if (isConfigAgent(client)) {
    const entry = readAgentEntry(client, env);
    return entry ? [fromEntry(entry)] : [];
  }
  if (client !== "codex") return unreachable(client);
  // Codex's TOML is never repaired silently (onlyKeplerEntries), so its folder isn't read here.
  return [""];
}

export interface ConnectRunnerOptions {
  store: Store;
  /** What the configs point at. Without it every client fails with `no_runtime`. */
  target?: ConnectTargetLike;
  /** Called whenever the run changes (each step, each result). */
  onChange?: (run: ConnectRun) => void;
  /** The checks after connecting; tests replace them. */
  verify?: {
    claudeCode?: (claudeHome: string, o: VerifyOptions) => Promise<VerifyResult>;
    desktop?: (configPath: string, o: VerifyOptions) => Promise<VerifyResult>;
    codex?: typeof verifyCodex;
    /** A config agent's check (Cursor, Copilot, Gemini CLI, Antigravity, Zed). */
    agent?: (agent: ConfigAgent, env: Env, o: VerifyOptions) => Promise<VerifyResult>;
  };
  /** Whether Claude Desktop is running (by its executable's path). Default: never. */
  desktopRunning?: () => Promise<boolean>;
  /** Finds `claude`; tests replace it. */
  locate?: typeof locateClaude;
  /** The folders Git for Windows records in the registry; tests replace it. */
  registryGitDirs?: () => Promise<string[]>;
  now?: () => Date;
}

export interface ConnectRunner {
  /** Starts the one tap and returns at once. While a connect runs, returns that run: never a second. */
  start(input?: ConnectAllInput): ConnectRun;
  /** The run in progress, or the last one. */
  current(): ConnectRun | null;
  /** Resolves when the current run is done (for tests and the command line). */
  settled(): Promise<ConnectRun | null>;
  status(): Promise<ConnectionStatus>;
  /**
   * After an app update: repairs, without a tap, each client `silentRepairAllowed` lets through,
   * as a run of kind `repair`. Null when there is nothing to repair silently (the chip then offers
   * the tap). Never in a development build (`packaged` false).
   */
  repair(input: { packaged: boolean }): Promise<ConnectRun | null>;
}

const CLIENT_NAMES: Record<ConnectClient, string> = {
  "claude-code": "Claude Code",
  "claude-desktop": "Claude Desktop",
  codex: "Codex",
  ...(Object.fromEntries(CONFIG_AGENTS.map((a) => [a, CONFIG_AGENT_SPECS[a].name])) as Record<
    ConfigAgent,
    string
  >),
};

export function createConnectRunner(opts: ConnectRunnerOptions): ConnectRunner {
  const { store } = opts;
  const env = opts.target?.env ?? process.env;
  const now = opts.now ?? (() => new Date());
  const locate = opts.locate ?? locateClaude;
  const verifiers = {
    "claude-code": opts.verify?.claudeCode ?? verifyClaudeCode,
    "claude-desktop": opts.verify?.desktop ?? verifyDesktop,
    codex: opts.verify?.codex ?? verifyCodex,
    agent: opts.verify?.agent ?? verifyAgent,
  };
  const log = (line: string) => appendLog(store.dataDir, "connect.log", line);
  const lastVerify = new Map<ConnectClient, boolean>();
  let run: ConnectRun | null = null;
  let running: Promise<void> | null = null;
  let nextId = 1;

  const emit = () => {
    if (run) opts.onChange?.(structuredClone(run));
  };

  const fail = (entry: ConnectRunClient, error: unknown) => {
    // config_changed from a second try keeps its code; anything without one is `unknown`.
    const failure = toConnectFailure(error);
    log(`${entry.client} failed ${failure.code}: ${failure.message} | ${failure.detail}`);
    entry.state = "failed";
    entry.step = null;
    entry.failure = failure.info();
  };

  const verifyOne = async (client: ConnectClient, desktopConfig: string | null) => {
    if (client === "claude-code") return verifiers["claude-code"](claudeHome(env), {});
    if (client === "claude-desktop")
      return verifiers["claude-desktop"](desktopConfig as string, {});
    if (isConfigAgent(client)) return verifiers.agent(client, env, {});
    if (client !== "codex") return unreachable(client);
    // Codex: config.toml is TOML; the command checked is the one this build just wrote there.
    const t = opts.target as ConnectTargetLike;
    const entry = keplerMcpEntry({
      claudeHome: "",
      nodeExe: t.nodeExe,
      keplerJs: t.keplerJs,
      dataDir: store.dataDir,
      electronAsNode: t.electronAsNode,
    });
    return verifiers.codex({
      command: entry.command,
      args: entry.args,
      env: { ...entry.env, KEPLER_CLIENT: "codex" },
    });
  };

  /**
   * Connects one client. `stillAllowed`, for a silent repair, is asked again right before each
   * write; when it says no, the client is skipped and nothing is written.
   */
  const connectOne = async (
    entry: ConnectRunClient,
    claude: ClaudeLocation | null,
    stillAllowed?: () => boolean,
  ) => {
    const client = entry.client;
    const target = opts.target;
    entry.state = "working";
    entry.step = "plan";
    emit();
    try {
      if (!target) throw new ConnectFailure("no_runtime", "Nothing was found to run Memento with.");
      if (client === "claude-code" && !claude)
        throw new ConnectFailure("claude_not_found", "Claude Code (claude) was not found.");
      const planOpts: PlanConnectionOptions = {
        client,
        action: "connect",
        keplerJs: target.keplerJs,
        nodeExe: target.nodeExe,
        electronAsNode: target.electronAsNode,
        dataDir: store.dataDir,
        env,
        claude,
      };
      const desktopConfig = client === "claude-desktop" ? desktopConfigFor(env) : null;
      if (client === "claude-code") {
        entry.settingsPath = unreadableSettings(env);
        if (entry.settingsPath) entry.warnings.push("settings_unreadable");
      }
      // Planned and applied in one go; a config that changes in between is planned once more (CF-28).
      let result: ApplyResult | null = null;
      for (let attempt = 0; ; attempt++) {
        if (stillAllowed && !stillAllowed()) {
          log(`${client}: no longer repaired silently; nothing written`);
          entry.state = "skipped";
          entry.step = null;
          emit();
          return;
        }
        const changes = plannedChanges(planOpts, env);
        if (changes.length === 0) {
          entry.unchanged = true;
          break;
        }
        try {
          result = await applyChanges(changes, {
            claude: claude?.bin ?? null,
            now: now(),
            silentRepair: Boolean(stillAllowed),
            onStep: (step) => {
              entry.step = step;
              emit();
            },
          });
          break;
        } catch (error) {
          const changed =
            (error instanceof KeplerError || error instanceof ConnectFailure) &&
            error.code === "config_changed";
          if (!changed || attempt >= 1) throw error;
          log(`${client}: a config changed while connecting; planning again`);
        }
      }
      if (result) {
        entry.backupFolders = result.backupFolders;
        if (result.manual.length > 0)
          // Never say connected while steps are left (CF-6).
          throw new ConnectFailure("claude_not_found", "Claude Code (claude) was not found.");
      }
      markSummarizing(store, client, now());
      if (client === "claude-code" && (await gitBashMissing(env, opts.registryGitDirs)))
        entry.warnings.push("git_bash_missing");
      entry.step = "verify";
      emit();
      const verified = await verifyOne(client, desktopConfig);
      lastVerify.set(client, verified.ok);
      if (!verified.ok)
        throw new ConnectFailure(verified.code, `${CLIENT_NAMES[client]} can't reach Memento.`, {
          detail: verified.detail,
        });
      entry.state = "connected";
      entry.step = null;
      entry.next =
        client === "claude-desktop"
          ? (await (opts.desktopRunning ?? (async () => false))())
            ? "restart_desktop"
            : null
          : isConfigAgent(client)
            ? CONFIG_AGENT_SPECS[client].next
            : "new_session";
      log(`${client} connected${entry.unchanged ? " (already)" : ""}`);
    } catch (error) {
      fail(entry, error);
    }
    emit();
  };

  const begin = (
    kind: ConnectRun["kind"],
    clients: ConnectRunClient[],
    work: () => Promise<void>,
  ) => {
    run = {
      id: nextId++,
      kind,
      state: "running",
      startedAt: now().toISOString(),
      finishedAt: null,
      clients,
    };
    const current = run;
    emit();
    const p = alone(work)
      .catch((error: unknown) => {
        for (const c of current.clients)
          if (c.state === "waiting" || c.state === "working") fail(c, error);
      })
      .finally(() => {
        current.state = "done";
        current.finishedAt = now().toISOString();
        running = null;
        emit();
      });
    running = p;
    return structuredClone(current);
  };

  const entryFor = (client: ConnectClient): ConnectRunClient => ({
    client,
    state: "waiting",
    step: null,
    failure: null,
    next: null,
    warnings: [],
    unchanged: false,
    backupFolders: [],
    settingsPath: null,
  });

  const claudeCodePresent = (claude: ClaudeLocation | null) =>
    claude !== null || existsSync(claudeHome(env));

  /** Whether a client is on this PC (Claude Code's answer needs `claude` looked up first). */
  const presentOn = (client: ConnectClient, claude: ClaudeLocation | null): boolean => {
    if (client === "claude-code") return claudeCodePresent(claude);
    if (client === "claude-desktop") return desktopPresence(env).found;
    if (client === "codex") return existsSync(codexHome(env));
    if (isConfigAgent(client)) return agentPresent(client, env);
    return unreachable(client);
  };

  /** What a client's files say, before this session's checks. */
  const baseState = (client: ConnectClient, installed: string | undefined): ConnectionState => {
    if (client === "claude-code") return claudeCodeState(store.dataDir, env, installed);
    if (client === "claude-desktop") return claudeDesktopState(store.dataDir, env, installed);
    if (client === "codex") return codexState(store.dataDir, env, installed);
    if (isConfigAgent(client)) return agentState(client, store.dataDir, env, installed);
    return unreachable(client);
  };

  return {
    start(input = {}) {
      if (run && run.state === "running") return structuredClone(run);
      const parsed = connectAllInput.parse(input);
      // Who is on this PC is known once `claude` is looked up; the entries are filled in then.
      const clients: ConnectRunClient[] = (parsed.clients ?? ["claude-code", "claude-desktop"]).map(
        entryFor,
      );
      return begin("connect", clients, async () => {
        const claude = await locate(env, readConfig(store.dataDir).summarizer);
        for (const entry of clients) {
          const present = presentOn(entry.client, claude);
          // Only the default clients are skipped when absent; one asked for by name is tried.
          if (!present && !parsed.clients) {
            entry.state = "skipped";
            emit();
            continue;
          }
          await connectOne(entry, claude);
        }
      });
    },
    current: () => (run ? structuredClone(run) : null),
    async settled() {
      await running;
      return run ? structuredClone(run) : null;
    },
    async status() {
      // Looked up side by side: the window's call has 10 s in all.
      const [claude, gitDirs, desktopRunning] = await Promise.all([
        locate(env, readConfig(store.dataDir).summarizer),
        process.platform === "win32"
          ? (opts.registryGitDirs ?? registryGitDirs)()
          : Promise.resolve([]),
        (opts.desktopRunning ?? (async () => false))().catch(() => false),
      ]);
      const installed = opts.target?.electronAsNode ? opts.target.keplerJs : undefined;
      const one = (
        client: ConnectClient,
        present: boolean,
        base: ConnectionState,
      ): ClientStatus => {
        // Null: this build can't plan here (a development build, a broken file): trust the files.
        let matches: boolean | null = null;
        if (opts.target && base !== "not_connected") {
          try {
            matches =
              plannedChanges(
                {
                  client,
                  action: "connect",
                  keplerJs: opts.target.keplerJs,
                  nodeExe: opts.target.nodeExe,
                  electronAsNode: opts.target.electronAsNode,
                  dataDir: store.dataDir,
                  env,
                  claude,
                },
                env,
              ).length === 0;
          } catch {
            matches = null;
          }
        }
        const verified = lastVerify.get(client) ?? null;
        let state: ConnectionState = base;
        if (base !== "not_connected") {
          if (verified === false) state = "out_of_date";
          // A check passed earlier doesn't cover a config changed since (an update's drift).
          else if (base === "connected" && matches !== false) state = "connected";
          else state = "out_of_date";
        }
        return { present, state, verified, matches };
      };
      const desktop = desktopPresence(env);
      const gitBash =
        process.platform === "win32"
          ? findGitBash(env, { settingsEnv: readSettingsEnv(env), registryGitDirs: gitDirs }) !==
            null
          : null;
      return {
        claudeCode: {
          ...one(
            "claude-code",
            claudeCodePresent(claude),
            claudeCodeState(store.dataDir, env, installed),
          ),
          claudePath: claude?.path ?? null,
          viaShim: claude?.shim != null,
          gitBash,
        },
        claudeDesktop: {
          ...one(
            "claude-desktop",
            desktop.found,
            claudeDesktopState(store.dataDir, env, installed),
          ),
          needsFirstStart: desktop.needsFirstStart,
          running: desktopRunning,
        },
        codex: one("codex", existsSync(codexHome(env)), codexState(store.dataDir, env, installed)),
        agents: Object.fromEntries(
          CONFIG_AGENTS.map((agent) => [
            agent,
            one(agent, presentOn(agent, claude), baseState(agent, installed)),
          ]),
        ) as Record<ConfigAgent, ClientStatus>,
        run: run ? structuredClone(run) : null,
      };
    },
    async repair({ packaged }) {
      if (!packaged || !opts.target || (run && run.state === "running")) return null;
      const target = opts.target;
      const claude = await locate(env, readConfig(store.dataDir).summarizer);
      /** Whether `client` may be repaired silently, judged on its config as it is right now. */
      const allowed = (client: ConnectClient): boolean => {
        const installed = target.electronAsNode ? target.keplerJs : undefined;
        const base = baseState(client, installed);
        if (base === "not_connected") return false;
        if (client === "claude-code" && !claude) return false;
        let changes: Change[];
        try {
          changes = plannedChanges(
            {
              client,
              action: "connect",
              keplerJs: target.keplerJs,
              nodeExe: target.nodeExe,
              electronAsNode: target.electronAsNode,
              dataDir: store.dataDir,
              env,
              claude,
            },
            env,
          );
        } catch {
          return false;
        }
        // As status() reads it: files that look connected but differ from what this build
        // writes (new hook args or env after an update) are out of date too.
        const state: ConnectionState =
          base === "connected" && changes.length > 0 ? "out_of_date" : base;
        const decision = silentRepairAllowed({
          packaged,
          state,
          entryPaths: keplerEntryPaths(client, env),
          entryDataDirs: keplerEntryDataDirs(client, env),
          installDirs: [dirname(target.keplerJs), dirname(target.nodeExe)],
          dataDir: store.dataDir,
          changes,
        });
        log(`repair ${client}: ${decision.allowed ? "yes" : `no (${decision.reason})`}`);
        return decision.allowed;
      };
      const due = CONNECT_CLIENTS.filter(allowed);
      if (due.length === 0) return null;
      const clients = due.map(entryFor);
      begin("repair", clients, async () => {
        // Each client is judged again just before its write: a Disconnect (or any change) made
        // since the first look is never undone (area 1 part 1 review, Minor 6).
        for (const entry of clients) await connectOne(entry, claude, () => allowed(entry.client));
      });
      await running;
      return run ? structuredClone(run) : null;
    },
  };
}
