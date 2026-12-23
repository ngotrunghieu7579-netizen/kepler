// What `kepler connect` changes, and how a change is written.
import { spawn } from "node:child_process";
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ClaudeBin } from "../claude-paths.js";
import { KeplerError } from "../errors.js";
import { type BindingChange, commitBinding, redactHandoffKeys } from "../handoffs/access.js";
import { killTree } from "../summarize/run-claude.js";
import {
  knownMarketplacePath,
  MARKETPLACE_NAME,
  nextVersion,
  PLUGIN_ID,
  type PluginContent,
  readInstalledPlugin,
  removePluginFiles,
  writePluginFiles,
} from "./claude-plugin.js";
import { ConnectFailure } from "./errors.js";
import { LEGACY_MARKETPLACE_NAME, LEGACY_PLUGIN_ID } from "./previous-name.js";

export type JsonObject = Record<string, unknown>;

/** How a JSON file was laid out, so a rewrite keeps it: a BOM, the indentation, the line ends, a final newline. */
export interface JsonFormat {
  bom: boolean;
  indent: string;
  eol: "\n" | "\r\n";
  finalNewline: boolean;
}

const DEFAULT_FORMAT: JsonFormat = { bom: false, indent: "  ", eol: "\n", finalNewline: true };

/** A whole-file change of a JSON config. `before` is the file as pretty-printed JSON, null when it did not exist. */
export interface FileChange {
  kind: "file";
  path: string;
  label: string;
  before: string | null;
  /** The changed file as pretty-printed JSON with a final newline: what the diff shows. */
  after: string;
  /** What is written: the same JSON in the file's own layout (BOM, indentation, line ends). */
  text: string;
  /** Not JSON (Codex's config.toml), or JSON edited as text (connect/agents.ts): `before`, `after` and `text` are the file's own text. */
  raw?: true;
  /**
   * A JSON-with-comments file edited in place (connect/agents.ts): the keys down to its servers
   * object, so a silent repair can tell that only Kepler's entry changed.
   */
  servers?: readonly string[];
}

export interface McpEntry {
  type?: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** Claude Code's `kepler` entry at user scope, from before the plugin: connect and disconnect only remove it (only `before` set). */
export interface McpChange {
  kind: "mcp";
  /** The file that holds the entry (Claude Code's `.claude.json`). It is changed through `claude mcp`, never written here. */
  path: string;
  label: string;
  /** The server's name in the config. Default `kepler`; the old name for the entry the app wrote before it was renamed. */
  name?: string;
  before: McpEntry | null;
  after: McpEntry | null;
  /** As PluginChange.configDir: set only in a sandbox, so `claude mcp` never reaches the real `.claude.json`. */
  configDir?: string;
}

/**
 * Kepler's Claude Code plugin (`kepler@kepler`). `after` set: write the plugin's files into the local
 * marketplace at `path`, then install, update or turn it on through `claude plugin`. `after` null:
 * uninstall it, drop the marketplace and its folder.
 */
export interface PluginChange {
  kind: "plugin";
  /** The local marketplace folder Kepler writes the plugin into. */
  path: string;
  label: string;
  /** Claude Code's config folder, where it keeps its installed plugins. */
  claudeHome: string;
  /**
   * Set only when Claude's folders are redirected (a sandbox): `claude` then gets it as
   * CLAUDE_CONFIG_DIR. Never set for the real folder, where that variable would also move `.claude.json`.
   */
  configDir?: string;
  /**
   * The plugin the app installed before it was renamed (see previous-name.ts): `after` is null, and its files in
   * the old data folder are left where they are.
   */
  legacy?: boolean;
  /** What the installed copy does, null when it is not installed. */
  before: PluginContent | null;
  after: PluginContent | null;
}

interface RevokeChange {
  kind: "revoke";
  path: string;
  label: string;
  after: null;
}

export type Change = (FileChange | McpChange | PluginChange | RevokeChange) & {
  binding?: BindingChange;
};

export function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/** The layout of a JSON text. Anything it cannot tell (an empty or one-line file) gets the default. */
export function detectFormat(raw: string): JsonFormat {
  const bom = raw.startsWith("\uFEFF");
  const text = bom ? raw.slice(1) : raw;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const indent = /\n([ \t]+)\S/.exec(text)?.[1]?.slice(0, 10) ?? DEFAULT_FORMAT.indent;
  return { bom, indent, eol, finalNewline: text.trim() === "" ? true : /\n\s*$/.test(text) };
}

/** The JSON text of `value` in `format`. */
export function serializeJson(value: unknown, format: JsonFormat): string {
  const body = JSON.stringify(value, null, format.indent).replaceAll("\n", format.eol);
  return `${format.bom ? "\uFEFF" : ""}${body}${format.finalNewline ? format.eol : ""}`;
}

export interface ReadJson {
  value: JsonObject;
  exists: boolean;
  format: JsonFormat;
}

/** Reads a JSON object file. Missing or empty gives `{}` and `exists` false/true. Anything else broken throws, so nothing is overwritten. */
export function readJsonObject(path: string): ReadJson {
  if (!existsSync(path)) return { value: {}, exists: false, format: DEFAULT_FORMAT };
  const raw = readFileSync(path, "utf8");
  const text = raw.replace(/^\uFEFF/, "");
  if (!text.trim()) return { value: {}, exists: true, format: detectFormat(raw) };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ConnectFailure("config_invalid", `${path} is not valid JSON. Nothing was changed.`, {
      path,
    });
  }
  if (!isPlainObject(parsed))
    throw new ConnectFailure(
      "config_invalid",
      `${path} does not hold a JSON object. Nothing was changed.`,
      { path },
    );
  return { value: parsed, exists: true, format: detectFormat(raw) };
}

/** A FileChange from the parsed file and the edited copy, or null when they are the same JSON. */
export function fileChange(
  path: string,
  label: string,
  original: ReadJson,
  edited: JsonObject,
): FileChange | null {
  const before = original.exists ? pretty(original.value) : null;
  const after = pretty(edited);
  if (before === after) return null;
  return {
    kind: "file",
    path,
    label,
    before,
    after: `${after}\n`,
    text: serializeJson(edited, original.format),
  };
}

/** The `yyyyMMdd-HHmmss` stamp used in folder and backup names (local time). */
export function stampOf(now: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return (
    `${p(now.getFullYear(), 4)}${p(now.getMonth() + 1)}${p(now.getDate())}-` +
    `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
  );
}

/** What connecting is doing now, for the window's progress line. */
export type ConnectStep =
  | "write_config" // "Updating Claude Desktop's settings…"
  | "remove_old" // "Removing Memento's old entries…"
  | "install_plugin" // "Installing Memento's plugin…"
  | "remove_plugin" // "Removing Memento's plugin…"
  | "verify"; // "Checking that Claude Code can reach Memento…" (ops-app-only/connect.ts)

export interface ApplyContext {
  /** Startup repair must never bind a new restricted or revoked connection. */
  silentRepair?: boolean;
  /** Null when `claude` was not found: an MCP change then fails with a message, and a plugin change only writes or removes its files. */
  claude: ClaudeBin | null;
  now: Date;
  /** Called as each step starts. */
  onStep?: (step: ConnectStep) => void;
  /** How long one `claude` command may take. Default 120 s. */
  claudeTimeoutMs?: number;
}

/** What one `claude` command did. */
export interface ClaudeRun {
  ok: boolean;
  output: string;
  timedOut: boolean;
}

const MAX_OUTPUT = 200_000;

/**
 * Runs one `claude` command without blocking the caller's loop (CF-2): the app's host keeps
 * answering other calls meanwhile. Never through a shell. Never rejects.
 */
export function runClaudeCommand(
  claude: ClaudeBin,
  args: string[],
  { configDir, timeoutMs = 120_000 }: { configDir?: string; timeoutMs?: number } = {},
): Promise<ClaudeRun> {
  return new Promise((done) => {
    let output = "";
    let finished = false;
    const finish = (run: ClaudeRun) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      done(run);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(claude.command, [...claude.prefixArgs, ...args], {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          ...claude.env,
          ...(configDir ? { CLAUDE_CONFIG_DIR: configDir } : {}),
        },
      });
    } catch (error) {
      done({ ok: false, output: (error as Error).message, timedOut: false });
      return;
    }
    const timer = setTimeout(() => {
      killTree(child);
      finish({ ok: false, output: output.trim(), timedOut: true });
    }, timeoutMs);
    const take = (d: Buffer | string) => {
      if (output.length < MAX_OUTPUT) output += d.toString();
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.on("error", (error) => finish({ ok: false, output: error.message, timedOut: false }));
    child.on("close", (code) => finish({ ok: code === 0, output: output.trim(), timedOut: false }));
  });
}

/** A `claude` that answers this way has no such command: it is too old for plugins. */
const UNKNOWN_COMMAND =
  /unknown command|unknown option|error: too many arguments|not a valid command/i;

/** Turns a failed `claude` command into a failure the window can show. */
export function claudeFailure(args: string[], run: ClaudeRun): ConnectFailure {
  const what = `claude ${args.slice(0, 3).join(" ")}`;
  if (run.timedOut)
    return new ConnectFailure("claude_timeout", `${what} didn't finish in time.`, {
      detail: run.output,
    });
  if (args[0] === "plugin" && UNKNOWN_COMMAND.test(run.output))
    return new ConnectFailure(
      "claude_too_old",
      `This Claude Code has no \`claude plugin\`: update Claude Code. (${what}: ${run.output})`,
      { detail: run.output },
    );
  return new ConnectFailure("claude_failed", `${what} failed: ${run.output}`, {
    detail: run.output,
  });
}

/** The command the user can run by hand when `claude` cannot be run from here. */
export function manualMcpCommand(change: McpChange): string {
  const name = change.name ?? "kepler";
  if (!change.after) return `claude mcp remove --scope user ${name}`;
  return `claude mcp add-json --scope user ${name} '${redactHandoffKeys(JSON.stringify(change.after))}'`;
}

/** The plugin and marketplace a change is about: Kepler's, or the pre-rename ones. */
export function idsOf(change: Pick<PluginChange, "legacy">): {
  pluginId: string;
  marketplace: string;
} {
  return change.legacy
    ? { pluginId: LEGACY_PLUGIN_ID, marketplace: LEGACY_MARKETPLACE_NAME }
    : { pluginId: PLUGIN_ID, marketplace: MARKETPLACE_NAME };
}

/** The `claude plugin` commands that do a plugin change, for the user to run when Kepler can't. */
export function manualPluginCommands(change: PluginChange): string[] {
  const { pluginId, marketplace } = idsOf(change);
  const installed = readInstalledPlugin(change.claudeHome, pluginId);
  const known = knownMarketplacePath(change.claudeHome, marketplace);
  if (!change.after)
    return [
      ...(installed ? [`claude plugin uninstall ${pluginId} --scope user`] : []),
      ...(known !== null ? [`claude plugin marketplace remove ${marketplace}`] : []),
    ];
  // The same steps writePlugin takes. Removing the marketplace uninstalls the plugin.
  const moved = known !== null && !samePathText(known, change.path);
  const out: string[] = [];
  if (moved) out.push(`claude plugin marketplace remove ${MARKETPLACE_NAME}`);
  if (known === null || moved)
    out.push(`claude plugin marketplace add "${change.path}" --scope user`);
  if (!installed || moved) out.push(`claude plugin install ${PLUGIN_ID} --scope user`);
  else {
    out.push(`claude plugin update ${PLUGIN_ID} --scope user`);
    if (!installed.enabled) out.push(`claude plugin enable ${PLUGIN_ID} --scope user`);
  }
  return out;
}

/** Copies `path` to `<path>.kepler-backup-<stamp>`, or `-2`, `-3`… when that name is taken. Never overwrites a backup. */
function backUp(path: string, now: Date): string {
  const base = `${path}.kepler-backup-${stampOf(now)}`;
  for (let n = 1; ; n++) {
    const target = n === 1 ? base : `${base}-${n}`;
    try {
      copyFileSync(path, target, constants.COPYFILE_EXCL);
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || n > 1000) throw error;
    }
  }
}

/** `after` was worked out before the prompt and the copy: if somebody wrote the file since, don't overwrite them. */
function assertUnchanged(change: FileChange): void {
  const current = !existsSync(change.path)
    ? null
    : change.raw
      ? readFileSync(change.path, "utf8")
      : pretty(readJsonObject(change.path).value);
  if (current !== change.before) {
    throw new KeplerError(
      "config_changed",
      `${change.path} changed while connect was waiting; run it again.`,
    );
  }
}

/** How many backups of one file are kept (CF-30). */
export const BACKUPS_KEPT = 3;

/** Removes all but the newest `keep` `<file>.kepler-backup-*` beside `path`. Best effort. */
export function pruneBackups(path: string, keep = BACKUPS_KEPT): void {
  const dir = dirname(path);
  const prefix = `${basename(path)}.kepler-backup-`.toLowerCase();
  try {
    // Newest first by name: the stamp, then -2, -3… within one second. (A copy keeps the original's
    // modified time on Windows, so the time can't tell.)
    const backups = readdirSync(dir)
      .filter((f) => f.toLowerCase().startsWith(prefix) && statSync(join(dir, f)).isFile())
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
    for (const old of backups.slice(keep)) {
      try {
        unlinkSync(join(dir, old));
      } catch {
        // Held open: the next connect tries again.
      }
    }
  } catch {
    // The folder can't be read: nothing to prune.
  }
}

/** The errors a briefly locked or protected file gives on Windows: antivirus, Claude Desktop, a read-only flag. */
const LOCKED = new Set(["EPERM", "EBUSY", "EACCES"]);

/** Waits between tries when a file is locked: 100, 200, 400, 800 ms, about 1.5 s in all. */
const RETRY_DELAYS_MS = [100, 200, 400, 800];

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Runs `step`, again after a short wait while it fails with a lock error. */
export async function withLockRetry<T>(
  step: () => T,
  delays: readonly number[] = RETRY_DELAYS_MS,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return step();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!LOCKED.has(code) || attempt >= delays.length) throw error;
      await sleep(delays[attempt] as number);
    }
  }
}

function removeQuietly(path: string): void {
  try {
    // A backup of a read-only file is read-only too, and Windows won't delete it as it is.
    chmodSync(path, 0o666);
  } catch {
    // Not there: nothing to remove.
  }
  try {
    unlinkSync(path);
  } catch {
    // It was never written, or it is already gone.
  }
}

/**
 * Backs the file up (when there is one), then writes a temporary file beside it and renames it
 * over, retrying briefly while the file is locked (CF-8). On failure nothing is left behind: no
 * temporary file and no backup. Returns the backup's path. Keeps the newest BACKUPS_KEPT backups.
 */
async function writeFile(
  change: FileChange,
  now: Date,
  delays: readonly number[] = RETRY_DELAYS_MS,
): Promise<string | null> {
  const temp = `${change.path}.kepler-tmp-${process.pid}`;
  let backup: string | null = null;
  try {
    mkdirSync(dirname(change.path), { recursive: true });
    backup = existsSync(change.path)
      ? await withLockRetry(() => backUp(change.path, now), delays)
      : null;
    await withLockRetry(
      () => writeFileSync(temp, change.text, { encoding: "utf8", mode: 0o600 }),
      delays,
    );
    await withLockRetry(() => renameSync(temp, change.path), delays);
  } catch (error) {
    removeQuietly(temp);
    if (backup) removeQuietly(backup);
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (LOCKED.has(code))
      throw new ConnectFailure(
        "config_locked",
        `${change.path} couldn't be written: it is in use, read-only or protected. Nothing was changed.`,
        { path: change.path, detail: (error as Error).message },
      );
    throw error;
  }
  pruneBackups(change.path);
  return backup;
}

/** For tests: the retry waits, so a test of a lock that never lifts doesn't take 1.5 s. */
export const writeFileForTest = writeFile;

/** The MCP entry goes through Claude Code's own `claude mcp` commands. Throws on failure. */
async function writeMcp(
  change: McpChange,
  claude: ClaudeBin | null,
  timeoutMs?: number,
): Promise<void> {
  if (!claude)
    throw new ConnectFailure(
      "claude_not_found",
      `Claude Code (claude) was not found. Run this yourself:\n  ${manualMcpCommand(change)}`,
    );
  const run = (args: string[]) =>
    runClaudeCommand(claude, args, { configDir: change.configDir, timeoutMs });
  const add = (entry: McpEntry) =>
    run(["mcp", "add-json", "--scope", "user", change.name ?? "kepler", JSON.stringify(entry)]);
  if (change.before) {
    const args = ["mcp", "remove", "--scope", "user", change.name ?? "kepler"];
    const removed = await run(args);
    if (!removed.ok) throw claudeFailure(args, removed);
  }
  if (change.after) {
    const added = await add(change.after);
    if (!added.ok) {
      if (change.before) await add(change.before); // put the old entry back; if that fails too, the message says what to run
      const failure = claudeFailure(["mcp", "add-json"], added);
      throw new ConnectFailure(
        failure.code,
        `${failure.message}\nRun this yourself:\n  ${manualMcpCommand(change)}`,
        { detail: added.output },
      );
    }
  }
}

function samePathText(a: string, b: string): boolean {
  const key = (p: string) => p.replace(/[\\/]+$/, "").replaceAll("\\", "/");
  return process.platform === "win32"
    ? key(a).toLowerCase() === key(b).toLowerCase()
    : key(a) === key(b);
}

/**
 * Writes the plugin and has Claude Code install it, or uninstalls it. Every step is checked against
 * Claude Code's own files first, so running it again after a partial failure finishes the job.
 * Throws on failure.
 */
async function writePlugin(
  change: PluginChange,
  claude: ClaudeBin | null,
  now: Date,
  timeoutMs?: number,
): Promise<void> {
  const run = async (args: string[]) => {
    if (!claude)
      throw new ConnectFailure("claude_not_found", "Claude Code (claude) was not found.");
    const r = await runClaudeCommand(claude, args, { configDir: change.configDir, timeoutMs });
    if (!r.ok) throw claudeFailure(args, r);
  };
  const { pluginId, marketplace } = idsOf(change);
  const installed = readInstalledPlugin(change.claudeHome, pluginId);
  const known = knownMarketplacePath(change.claudeHome, marketplace);
  if (!change.after) {
    // Without claude the manual commands uninstall it; the files are no longer needed either way.
    // The pre-rename plugin's files sit in the old data folder, which Kepler never changes.
    const dropFiles = () => {
      if (!change.legacy) removePluginFiles(change.path);
    };
    if (!claude) {
      dropFiles();
      return;
    }
    if (installed) await run(["plugin", "uninstall", pluginId, "--scope", "user"]);
    if (known !== null) await run(["plugin", "marketplace", "remove", marketplace]);
    dropFiles();
    return;
  }
  writePluginFiles(change.path, change.after, nextVersion(installed?.version, now));
  if (!claude) return; // the files are there; the manual commands install them
  if (known !== null && !samePathText(known, change.path))
    await run(["plugin", "marketplace", "remove", MARKETPLACE_NAME]);
  if (known === null || !samePathText(known, change.path))
    await run(["plugin", "marketplace", "add", change.path, "--scope", "user"]);
  // Removing a marketplace uninstalls its plugins (Claude Code 2.1.335), so look again.
  const current = readInstalledPlugin(change.claudeHome);
  if (!current) {
    await run(["plugin", "install", PLUGIN_ID, "--scope", "user"]);
    return;
  }
  await run(["plugin", "update", PLUGIN_ID, "--scope", "user"]);
  if (!current.enabled) await run(["plugin", "enable", PLUGIN_ID, "--scope", "user"]);
}

/**
 * Writes one change. A file that changed since it was planned is refused. A file is backed up to `<file>.kepler-backup-<stamp>` first, then written
 * to a temporary file in the same folder and renamed over the original.
 * Throws on failure.
 */
export async function applyChange(
  change: Change,
  { claude, now, claudeTimeoutMs, silentRepair }: ApplyContext,
): Promise<void> {
  if (change.kind === "file") {
    assertUnchanged(change);
    await writeFile(change, now);
  } else if (change.kind === "plugin") {
    await writePlugin(change, claude, now, claudeTimeoutMs);
  } else if (change.kind === "mcp") await writeMcp(change, claude, claudeTimeoutMs);
  if (change.binding) commitBinding(change.binding, silentRepair);
}

export interface ApplyResult {
  /** Every file written, and Claude Code's `.claude.json` when its MCP entry was changed. */
  written: string[];
  /** The backups made, each beside its file; the newest BACKUPS_KEPT of each file are kept. */
  backups: string[];
  /** The folders those backups are in, once each, for the result line (CF-30). */
  backupFolders: string[];
  /** `claude` commands to run by hand: `claude` was not found, so Claude Code's MCP entry was left alone and the plugin's files were written but not installed (or removed but not uninstalled). */
  manual: string[];
}

/**
 * Takes the change from `before` to `after` back out of `current`, in place, and leaves every other
 * key alone. False when a key Kepler changed holds something else by now: that one is left as it is.
 */
function undoJson(current: JsonObject, before: JsonObject, after: JsonObject): boolean {
  let clean = true;
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [now, was, wrote] = [current[key], before[key], after[key]];
    if (isDeepStrictEqual(was, wrote) || isDeepStrictEqual(now, was)) continue;
    if (isDeepStrictEqual(now, wrote)) {
      if (was === undefined) delete current[key];
      else current[key] = was;
    } else if (isPlainObject(now) && isPlainObject(was ?? {}) && isPlainObject(wrote ?? {})) {
      clean = undoJson(now, (was ?? {}) as JsonObject, (wrote ?? {}) as JsonObject) && clean;
    } else clean = false;
  }
  return clean;
}

/**
 * Takes a written change back. A file that still holds what was written becomes what it was: its
 * backup, or gone when it was new. One somebody wrote since (`claude` itself, or the user) keeps
 * their changes: only Kepler's are undone. What can't be undone that way is left as it is, with the
 * backup beside it. Best effort.
 */
function restore(change: FileChange, backup: string | null): void {
  const { path } = change;
  const temp = `${path}.kepler-tmp-${process.pid}`;
  try {
    const current = existsSync(path) ? readFileSync(path, "utf8") : null;
    if (current === null || current === change.text) {
      if (backup) {
        copyFileSync(backup, path);
        unlinkSync(backup);
      } else if (current !== null) unlinkSync(path);
      return;
    }
    if (change.raw) return;
    const { value, format } = readJsonObject(path);
    const clean = undoJson(
      value,
      change.before === null ? {} : JSON.parse(change.before),
      JSON.parse(change.after),
    );
    writeFileSync(temp, serializeJson(value, format), { encoding: "utf8", mode: 0o600 });
    renameSync(temp, path);
    if (clean && backup) unlinkSync(backup);
  } catch {
    // Nothing more can be done; the backup, if any, is still next to the file.
    removeQuietly(temp);
  }
}

/**
 * Writes all the changes or none. Every file is checked first, and one that changed since the plan
 * stops everything. Then the files, then Claude Code's MCP entry, then its plugin: the plugin goes
 * last because `claude plugin` itself writes Claude Code's settings.json. If a step fails, the
 * files already written are put back, keeping what somebody else changed in them since, and a
 * removed MCP entry is added back.
 * Without `claude` the MCP entry is skipped, the plugin's files are written but not installed, and
 * the commands to finish by hand are returned in `manual`. Never blocks the caller's loop.
 */
export async function applyChanges(
  changes: Change[],
  { claude, now, onStep, claudeTimeoutMs, silentRepair }: ApplyContext,
): Promise<ApplyResult> {
  const files = changes.filter((c): c is FileChange => c.kind === "file");
  const mcps = changes.filter((c): c is McpChange => c.kind === "mcp");
  const plugins = changes.filter((c): c is PluginChange => c.kind === "plugin");
  for (const change of files) assertUnchanged(change);

  const result: ApplyResult = { written: [], backups: [], backupFolders: [], manual: [] };
  const done: { change: FileChange; backup: string | null }[] = [];
  const mcpDone: McpChange[] = [];
  try {
    for (const change of files) {
      onStep?.("write_config");
      const backup = await writeFile(change, now);
      done.push({ change, backup });
      result.written.push(change.path);
      if (backup) result.backups.push(backup);
    }
    for (const change of mcps) {
      if (!claude) {
        result.manual.push(manualMcpCommand(change));
        continue;
      }
      onStep?.("remove_old");
      await writeMcp(change, claude, claudeTimeoutMs);
      mcpDone.push(change);
      result.written.push(change.path);
    }
    for (const change of plugins) {
      // Worked out before writing: the commands depend on what Claude Code has now.
      const manual = claude ? [] : manualPluginCommands(change);
      onStep?.(change.after ? "install_plugin" : "remove_plugin");
      await writePlugin(change, claude, now, claudeTimeoutMs);
      result.manual.push(...manual);
      if (claude) result.written.push(change.path);
    }
    // Activate only after all client writes succeed, inside the existing rollback boundary.
    for (const change of changes) {
      if (change.binding) commitBinding(change.binding, silentRepair);
      if (change.kind === "revoke") result.written.push(change.path);
    }
  } catch (error) {
    for (const change of mcpDone.reverse()) {
      try {
        await writeMcp({ ...change, before: change.after, after: change.before }, claude);
      } catch {
        // Best effort: the message below still says what failed.
      }
    }
    for (const { change, backup } of done.reverse()) restore(change, backup);
    throw error;
  }
  result.backupFolders = [...new Set(result.backups.map((b) => dirname(b)))];
  return result;
}
