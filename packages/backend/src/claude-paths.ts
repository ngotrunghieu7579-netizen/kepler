import { execFile, execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, extname, join, resolve, sep } from "node:path";
import type { SummarizerConfig } from "./config.js";
import {
  claudeCodeLocations,
  claudeDesktopApps,
  claudeDesktopConfig,
  DESKTOP_CONFIG_NAME,
  homeDir,
  type PlatformContext,
} from "./platform.js";

type Env = Record<string, string | undefined>;

/**
 * Where Claude Code keeps its files: KEPLER_CLAUDE_HOME (tests and sandboxes), else
 * CLAUDE_CONFIG_DIR (Claude Code's own override), else ~/.claude.
 */
export function claudeHome(env: Env = process.env, home: string = homeDir()): string {
  const fromEnv = env.KEPLER_CLAUDE_HOME?.trim() || env.CLAUDE_CONFIG_DIR?.trim();
  if (fromEnv) return fromEnv;
  return join(home, ".claude");
}

/**
 * Where Claude Code keeps `.claude.json` (its user-scope MCP servers, among much else): inside the
 * config folder whenever one is in force (KEPLER_CLAUDE_HOME, which `claude` gets as
 * CLAUDE_CONFIG_DIR, or CLAUDE_CONFIG_DIR itself), else beside ~/.claude in the user folder.
 */
export function claudeJsonFile(env: Env = process.env, home: string = homeDir()): string {
  const configDir = env.KEPLER_CLAUDE_HOME?.trim() || env.CLAUDE_CONFIG_DIR?.trim();
  if (configDir) return join(configDir, ".claude.json");
  return join(home, ".claude.json");
}

/**
 * Where Codex keeps its files: KEPLER_CODEX_HOME (tests and sandboxes), else CODEX_HOME (Codex's
 * own override), else ~/.codex.
 */
export function codexHome(env: Env = process.env, home: string = homeDir()): string {
  const fromEnv = env.KEPLER_CODEX_HOME?.trim() || env.CODEX_HOME?.trim();
  if (fromEnv) return fromEnv;
  return join(home, ".codex");
}

/** Where Codex keeps its live session files: `sessions/YYYY/MM/DD/rollout-<stamp>-<id>.jsonl`. */
export function codexSessionsDir(env: Env = process.env): string {
  return join(codexHome(env), "sessions");
}

/** Where Claude Code keeps one JSONL transcript per session, in a folder per working folder. */
export function claudeProjectsDir(env: Env = process.env): string {
  return join(claudeHome(env), "projects");
}

/**
 * How to start the `claude` program: spawn `command` with `prefixArgs` first, shell off, with `env`
 * added to the child's environment (set when `command` is this app's own runtime acting as Node).
 */
export interface ClaudeBin {
  command: string;
  prefixArgs: string[];
  env?: Record<string, string>;
}

/** Where `claude` was found and how to run it. */
export interface ClaudeLocation {
  /** The file that was found: the program, or the npm `.cmd` shim that wraps it. */
  path: string;
  bin: ClaudeBin;
  /** KEPLER_CLAUDE_BIN, the user's choice (`summarizer.claudePath`), or found on this PC. */
  source: "forced" | "chosen" | "found";
  /** The `.cmd` shim `path` is, read to what it wraps; null when `path` is the program itself. */
  shim: string | null;
}

/** How long `where claude` may take. Short: the app's status call has 10 s in all. */
const WHERE_TIMEOUT_MS = 3_000;

function whereLines(out: string): string[] {
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/** The lines `where claude` prints. Never throws; empty when there is none. Blocks: not for the app's host. */
export function whereClaude(): string[] {
  try {
    const out = execFileSync(process.platform === "win32" ? "where" : "which", ["claude"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: WHERE_TIMEOUT_MS,
      windowsHide: true,
    });
    return whereLines(out);
  } catch {
    return [];
  }
}

/** `whereClaude` without blocking the caller's event loop. Never rejects. */
export function whereClaudeAsync(): Promise<string[]> {
  return new Promise((done) => {
    try {
      execFile(
        process.platform === "win32" ? "where" : "which",
        ["claude"],
        { encoding: "utf8", timeout: WHERE_TIMEOUT_MS, windowsHide: true },
        (error, stdout) => done(error ? [] : whereLines(stdout)),
      );
    } catch {
      done([]);
    }
  });
}

const SCRIPT = /\.(js|cjs|mjs)$/i;

/**
 * This process's own runtime as Node: plain Node in the CLI and the worker; inside the app's host
 * it is Kepler.exe (Electron), which acts as Node only with ELECTRON_RUN_AS_NODE=1.
 */
function runtimeNode(): Pick<ClaudeBin, "command" | "env"> {
  return process.versions.electron
    ? { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } }
    : { command: process.execPath };
}

/** The first `node.exe` (or `node`) on PATH, or null. */
function nodeOnPath(env: Env): string | null {
  for (const entry of (env.PATH ?? env.Path ?? "").split(delimiter)) {
    const dir = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!dir) continue;
    const file = join(dir, process.platform === "win32" ? "node.exe" : "node");
    if (existsSync(file)) return file;
  }
  return null;
}

/**
 * What an npm (or pnpm, yarn) `.cmd` shim runs: the first quoted path in it that is built from the
 * shim's own folder (`%dp0%`, `%~dp0`) and names a program or a script that exists. Node itself,
 * which an npm shim names first when one sits beside it, is skipped. Null when the shim can't be
 * read or names nothing that is there.
 */
export function readShimTarget(shim: string): string | null {
  let text: string;
  try {
    text = readFileSync(shim, "utf8");
  } catch {
    return null;
  }
  const dir = dirname(shim);
  for (const match of text.matchAll(/"([^"]*%~?dp0%?[^"]*)"/gi)) {
    const raw = (match[1] ?? "").replace(/%~dp0|%dp0%/gi, `${dir}${sep}`);
    if (raw.includes("%")) continue; // another variable, which can't be expanded here
    const target = resolve(raw);
    if (/[\\/]node(\.exe)?$/i.test(target)) continue;
    if (!/\.(exe|js|cjs|mjs)$/i.test(target)) continue;
    try {
      if (statSync(target).isFile()) return target;
    } catch {
      // Not there: try the next one.
    }
  }
  return null;
}

/** How to run a script with Node: the Node beside the shim, else one on PATH, else this runtime. */
function nodeBin(script: string, shimDir: string | null, env: Env): ClaudeBin {
  if (shimDir) {
    const beside = join(shimDir, "node.exe");
    if (existsSync(beside)) return { command: beside, prefixArgs: [script] };
    const onPath = nodeOnPath(env);
    if (onPath) return { command: onPath, prefixArgs: [script] };
  }
  return { ...runtimeNode(), prefixArgs: [script] };
}

/**
 * How to run `file`, never through cmd.exe: a `.cmd`/`.bat` shim is read to the program or script
 * it wraps (cmd.exe's `/s` quoting breaks on a path with a space, and it mangles arguments). Null
 * for a shim that can't be read that way.
 */
function toBin(file: string, env: Env): { bin: ClaudeBin; shim: string | null } | null {
  const ext = extname(file).toLowerCase();
  if (ext === ".cmd" || ext === ".bat") {
    const target = readShimTarget(file);
    if (!target) return null;
    if (SCRIPT.test(target)) return { bin: nodeBin(target, dirname(file), env), shim: file };
    return { bin: { command: target, prefixArgs: [] }, shim: file };
  }
  if (SCRIPT.test(file)) return { bin: nodeBin(file, null, env), shim: null };
  return { bin: { command: file, prefixArgs: [] }, shim: null };
}

/** The order candidates are tried in: programs, shims, scripts, then anything else (never on Windows). */
function rank(file: string): number {
  const ext = extname(file).toLowerCase();
  if (ext === ".exe") return 0;
  if (ext === ".cmd" || ext === ".bat") return 1;
  if (SCRIPT.test(file)) return 2;
  return process.platform === "win32" ? -1 : 3;
}

function pick(files: string[], env: Env): Omit<ClaudeLocation, "source"> | null {
  const seen = new Set<string>();
  const ordered = files
    .filter((f) => {
      const key = process.platform === "win32" ? f.toLowerCase() : f;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((f, i) => ({ f, i, r: rank(f) }))
    .filter((c) => c.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i);
  for (const { f } of ordered) {
    const run = toBin(f, env);
    if (run) return { path: f, ...run };
  }
  return null;
}

function attempt(f: () => string[]): string[] {
  try {
    return f();
  } catch {
    return [];
  }
}

/** KEPLER_CLAUDE_BIN or the chosen path, when either settles it; undefined when neither applies. */
function settled(
  env: Env,
  config: Pick<SummarizerConfig, "claudePath">,
): ClaudeLocation | null | undefined {
  const forced = env.KEPLER_CLAUDE_BIN?.trim();
  // Authoritative: set and missing means none, so a typo in a test never runs the real `claude`.
  if (forced) {
    const run = existsSync(forced) ? toBin(forced, env) : null;
    return run ? { path: forced, source: "forced", ...run } : null;
  }
  if (config.claudePath && existsSync(config.claudePath)) {
    const run = toBin(config.claudePath, env);
    if (run) return { path: config.claudePath, source: "chosen", ...run };
  }
  return undefined;
}

/** Folder names in `dir`, newest version first (`2.1.336` after `2.1.99`). Empty when it can't be read. */
function versionFolders(dir: string): string[] {
  const parts = (v: string) => v.split(/[.-]/).map((p) => Number.parseInt(p, 10) || 0);
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^\d+(\.\d+)*/.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => {
        const [pa, pb] = [parts(a), parts(b)];
        for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
          const d = (pb[i] ?? 0) - (pa[i] ?? 0);
          if (d !== 0) return d;
        }
        return 0;
      });
  } catch {
    return [];
  }
}

/** `claude.exe` directly in `dir` or one folder down (Claude Desktop keeps it under a build hash). */
function claudeExeIn(dir: string): string | null {
  const direct = join(dir, "claude.exe");
  if (existsSync(direct)) return direct;
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const nested = join(dir, e.name, "claude.exe");
      if (existsSync(nested)) return nested;
    }
  } catch {
    // Not there.
  }
  return null;
}

/**
 * Where Claude Code is installed when `where claude` (`which` on a Mac) can't see it: on Windows the
 * app was started before the installer added it to PATH (Windows hands a program the PATH it had at
 * sign-in); on a Mac an app started from the Dock has launchd's PATH, not the shell's. The usual
 * places are in `claudeCodeLocations` (platform.ts). On Windows, after them:
 *   %LOCALAPPDATA%\Claude-Data\claude_*\claude-code\<newest>\…\claude.exe  (the copy inside Claude
 *   Desktop, MSIX), then %APPDATA%\Claude\claude-code\<newest>\…  (Claude Desktop, classic)
 * Claude Desktop's copy is the same Claude Code and reads the same ~/.claude (its marketplace list
 * matched the installed one on 2026-12-05; a full connect through it was not tried).
 * Only files that exist are returned. Every path comes from `env` and `home`, so a test's own
 * folders find nothing of this machine's.
 */
export function knownClaudeLocations(
  env: Env,
  home: string = homeDir(),
  platform: NodeJS.Platform = process.platform,
): string[] {
  const out = claudeCodeLocations({ platform, env, home });
  if (platform === "win32") {
    const desktopCopies: string[] = [];
    if (env.LOCALAPPDATA) {
      const data = join(env.LOCALAPPDATA, "Claude-Data");
      for (const name of subfolders(data, /^claude_/i))
        desktopCopies.push(join(data, name, "claude-code"));
    }
    if (env.APPDATA) desktopCopies.push(join(env.APPDATA, "Claude", "claude-code"));
    for (const root of desktopCopies) {
      for (const version of versionFolders(root)) {
        const exe = claudeExeIn(join(root, version));
        if (exe) {
          out.push(exe);
          break;
        }
      }
    }
  }
  return out.filter((p) => existsSync(p));
}

/**
 * Finds `claude`: KEPLER_CLAUDE_BIN, then config.claudePath, then every file `where claude` prints
 * and every place it is usually installed (`knownClaudeLocations`), together: a real `.exe` first,
 * then an npm `.cmd` shim read to what it wraps, then a script. Null when none of them can be run.
 * KEPLER_CLAUDE_BIN is authoritative: when it is set and the file is missing the answer is
 * null, so a typo in a test can never launch the user's real `claude`.
 * `where` and `known` are parameters so tests never depend on this PC. Blocks on `where`: the
 * app's host uses `locateClaude`.
 */
export function findClaude(
  env: Env,
  config: Pick<SummarizerConfig, "claudePath">,
  where: () => string[] = whereClaude,
  known: (env: Env) => string[] = knownClaudeLocations,
): ClaudeLocation | null {
  const early = settled(env, config);
  if (early !== undefined) return early;
  const found = pick([...attempt(where), ...attempt(() => known(env))], env);
  return found ? { ...found, source: "found" } : null;
}

/** `findClaude` with `where claude` run once and without blocking. Never rejects. */
export async function locateClaude(
  env: Env,
  config: Pick<SummarizerConfig, "claudePath">,
  where: () => Promise<string[]> | string[] = whereClaudeAsync,
  known: (env: Env) => string[] = knownClaudeLocations,
): Promise<ClaudeLocation | null> {
  const early = settled(env, config);
  if (early !== undefined) return early;
  let lines: string[];
  try {
    lines = await where();
  } catch {
    lines = [];
  }
  const found = pick([...lines, ...attempt(() => known(env))], env);
  return found ? { ...found, source: "found" } : null;
}

/** How to run the `claude` that `findClaude` finds, or null. */
export function resolveClaudeBin(
  env: Env,
  config: Pick<SummarizerConfig, "claudePath">,
  where: () => string[] = whereClaude,
  known: (env: Env) => string[] = knownClaudeLocations,
): ClaudeBin | null {
  return findClaude(env, config, where, known)?.bin ?? null;
}

/** The file `resolveClaudeBin` would run (or the shim that wraps it), or null. */
export function findClaudePath(
  env: Env,
  config: Pick<SummarizerConfig, "claudePath">,
  where: () => string[] = whereClaude,
  known: (env: Env) => string[] = knownClaudeLocations,
): string | null {
  return findClaude(env, config, where, known)?.path ?? null;
}

export interface DesktopConfigCandidate {
  path: string;
  exists: boolean;
  /** Null when the file does not exist. */
  mtimeMs: number | null;
}

const DESKTOP_CONFIG = DESKTOP_CONFIG_NAME;

function subfolders(dir: string, prefix: RegExp): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && prefix.test(e.name))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

function describeFile(path: string): DesktopConfigCandidate {
  try {
    return { path, exists: true, mtimeMs: statSync(path).mtimeMs };
  } catch {
    return { path, exists: false, mtimeMs: null };
  }
}

/**
 * Where Claude Desktop's config file may live. KEPLER_DESKTOP_CONFIG gives the only one.
 * Otherwise: existing files first, newest first, then the rest in this order:
 *   %LOCALAPPDATA%\Claude-Data\claude_*\            (this PC's MSIX build)
 *   %LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\Claude\
 *   %APPDATA%\Claude\                               (always offered)
 * On a Mac there is one place: ~/Library/Application Support/Claude/.
 */
export function desktopConfigCandidates(
  env: Env = process.env,
  home: string = homeDir(),
  platform: NodeJS.Platform = process.platform,
): DesktopConfigCandidate[] {
  const override = env.KEPLER_DESKTOP_CONFIG?.trim();
  if (override) return [describeFile(override)];
  if (platform !== "win32") {
    const only = claudeDesktopConfig({ platform, env, home });
    return only ? [describeFile(only)] : [];
  }

  const paths: string[] = [];
  const local = env.LOCALAPPDATA;
  if (local) {
    const data = join(local, "Claude-Data");
    for (const name of subfolders(data, /^claude_/i)) paths.push(join(data, name, DESKTOP_CONFIG));
    const packages = join(local, "Packages");
    for (const name of subfolders(packages, /^Claude_/i)) {
      paths.push(join(packages, name, "LocalCache", "Roaming", "Claude", DESKTOP_CONFIG));
    }
  }
  if (env.APPDATA) paths.push(join(env.APPDATA, "Claude", DESKTOP_CONFIG));

  const all = paths.map(describeFile);
  const existing = all.filter((c) => c.exists).sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0));
  return [...existing, ...all.filter((c) => !c.exists)];
}

/**
 * Whether Claude Desktop is on this PC, and which config file Connect writes.
 *   config: its newest existing config file (`desktopConfigCandidates`).
 *   createAt: no config yet, but Desktop is installed and the folder it reads is known: on a Mac
 *     ~/Library/Application Support/Claude/ (Claude.app in /Applications or ~/Applications); the MSIX
 *     build's `%LOCALAPPDATA%\Claude-Data\claude_*\` (seen on this PC, 2026-12-03), or the classic
 *     build's `%APPDATA%\Claude\` (its install, `%LOCALAPPDATA%\AnthropicClaude\`, or that folder,
 *     exists). Connect creates the file there.
 *   needsFirstStart: the MSIX package is installed (`%LOCALAPPDATA%\Packages\Claude_*`) but has
 *     never started, so the folder it will read is not known yet.
 * KEPLER_DESKTOP_CONFIG (tests, sandboxes) counts only when that file exists.
 */
export interface DesktopPresence {
  found: boolean;
  config: string | null;
  createAt: string | null;
  needsFirstStart: boolean;
}

export function desktopPresence(
  env: Env = process.env,
  home: string = homeDir(),
  platform: NodeJS.Platform = process.platform,
): DesktopPresence {
  const none = { config: null, createAt: null, needsFirstStart: false };
  const live = desktopConfigCandidates(env, home, platform).find((c) => c.exists);
  if (live) return { ...none, found: true, config: live.path };
  if (env.KEPLER_DESKTOP_CONFIG?.trim()) return { ...none, found: false };
  if (platform !== "win32") {
    // A Mac: Desktop installed (in either Applications folder), or its support folder there.
    const ctx: PlatformContext = { platform, env, home };
    const config = claudeDesktopConfig(ctx);
    const installed =
      claudeDesktopApps(ctx).some((app) => existsSync(app)) ||
      (config !== null && existsSync(dirname(config)));
    return installed && config
      ? { ...none, found: true, createAt: config }
      : { ...none, found: false };
  }
  const local = env.LOCALAPPDATA;
  if (local) {
    const data = join(local, "Claude-Data");
    const msix = subfolders(data, /^claude_/i)[0];
    if (msix) return { ...none, found: true, createAt: join(data, msix, DESKTOP_CONFIG) };
  }
  const classicInstalled =
    (local && existsSync(join(local, "AnthropicClaude"))) ||
    (env.APPDATA && existsSync(join(env.APPDATA, "Claude")));
  if (classicInstalled && env.APPDATA)
    return { ...none, found: true, createAt: join(env.APPDATA, "Claude", DESKTOP_CONFIG) };
  if (local && subfolders(join(local, "Packages"), /^Claude_/i).length > 0)
    return { ...none, found: true, needsFirstStart: true };
  return { ...none, found: false };
}

/**
 * Git Bash, which Claude Code on Windows runs shell-form hook commands in, found the way Claude Code
 * finds it: CLAUDE_CODE_GIT_BASH_PATH (in the environment, or in `env` of Claude Code's own
 * settings.json, `settingsEnv`), else `bin\bash.exe` of a Git for Windows: the one whose `git.exe`
 * or `bash.exe` is on PATH (`<Git>\cmd\git.exe`, `<Git>\bin\bash.exe`), the usual install folders
 * (%ProgramFiles%, %ProgramFiles(x86)%, %LOCALAPPDATA%\Programs), or the folder Git for Windows
 * records in the registry (`registryGitDirs`). Never a bare `bash` elsewhere on PATH: that can be
 * WSL's System32\bash.exe. Null when there is none.
 */
export function findGitBash(
  env: Env = process.env,
  options: { settingsEnv?: Env; registryGitDirs?: string[] } = {},
): string | null {
  const forced =
    env.CLAUDE_CODE_GIT_BASH_PATH?.trim() || options.settingsEnv?.CLAUDE_CODE_GIT_BASH_PATH?.trim();
  if (forced) return existsSync(forced) ? forced : null;
  const gitDirs: string[] = [];
  for (const entry of (env.PATH ?? env.Path ?? "").split(delimiter)) {
    const dir = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!dir || !existsSync(join(dir, "git.exe"))) continue;
    // `<Git>\cmd` or `<Git>\bin`, or `<Git>\mingw64\bin`.
    gitDirs.push(join(dir, ".."), join(dir, "..", ".."));
  }
  for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramW6432])
    if (base) gitDirs.push(join(base, "Git"));
  if (env.LOCALAPPDATA) gitDirs.push(join(env.LOCALAPPDATA, "Programs", "Git"));
  gitDirs.push(...(options.registryGitDirs ?? []));
  for (const dir of gitDirs) {
    const bash = join(dir, "bin", "bash.exe");
    if (existsSync(bash)) return bash;
  }
  return null;
}

/**
 * The folders Git for Windows records as its install (HKLM and HKCU `SOFTWARE\GitForWindows`,
 * `InstallPath`). Never throws; empty off Windows or when there is none.
 */
export function registryGitDirs(): Promise<string[]> {
  if (process.platform !== "win32") return Promise.resolve([]);
  const query = (hive: string) =>
    new Promise<string | null>((done) => {
      try {
        execFile(
          "reg",
          ["query", `${hive}\\SOFTWARE\\GitForWindows`, "/v", "InstallPath"],
          { encoding: "utf8", timeout: 3_000, windowsHide: true },
          (error, stdout) =>
            done(
              error ? null : (/InstallPath\s+REG_\w+\s+(.+)/i.exec(stdout)?.[1]?.trim() ?? null),
            ),
        );
      } catch {
        done(null);
      }
    });
  return Promise.all([query("HKLM"), query("HKCU")]).then((dirs) =>
    dirs.filter((d): d is string => Boolean(d)),
  );
}
