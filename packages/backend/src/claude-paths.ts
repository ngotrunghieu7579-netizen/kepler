import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, extname, join } from "node:path";
import type { SummarizerConfig } from "./config.js";

type Env = Record<string, string | undefined>;

/** Where Claude Code keeps its files: KEPLER_CLAUDE_HOME (tests), else ~/.claude. */
export function claudeHome(env: Env = process.env): string {
  const fromEnv = env.KEPLER_CLAUDE_HOME?.trim();
  if (fromEnv) return fromEnv;
  return join(env.USERPROFILE || env.HOME || homedir(), ".claude");
}

/**
 * Where Codex keeps its files: KEPLER_CODEX_HOME (tests and sandboxes), else CODEX_HOME (Codex's
 * own override), else ~/.codex.
 */
export function codexHome(env: Env = process.env): string {
  const fromEnv = env.KEPLER_CODEX_HOME?.trim() || env.CODEX_HOME?.trim();
  if (fromEnv) return fromEnv;
  return join(env.USERPROFILE || env.HOME || homedir(), ".codex");
}

/** Where Codex keeps its live session files: `sessions/YYYY/MM/DD/rollout-<stamp>-<id>.jsonl`. */
export function codexSessionsDir(env: Env = process.env): string {
  return join(codexHome(env), "sessions");
}

/** Where Claude Code keeps one JSONL transcript per session, in a folder per working folder. */
export function claudeProjectsDir(env: Env = process.env): string {
  return join(claudeHome(env), "projects");
}

/** How to start the `claude` program: spawn `command` with `prefixArgs` first, shell off. */
export interface ClaudeBin {
  command: string;
  prefixArgs: string[];
}

/** The lines `where claude` prints. Never throws; empty when there is none. */
export function whereClaude(): string[] {
  try {
    const out = execFileSync(process.platform === "win32" ? "where" : "which", ["claude"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
      windowsHide: true,
    });
    return out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function toBin(file: string, env: Env): ClaudeBin {
  const ext = extname(file).toLowerCase();
  // Node 24 refuses to spawn a .cmd or .bat without a shell (EINVAL), so go through cmd.exe.
  if (ext === ".cmd" || ext === ".bat") {
    return { command: env.ComSpec || "cmd.exe", prefixArgs: ["/d", "/s", "/c", file] };
  }
  if (ext === ".mjs" || ext === ".js" || ext === ".cjs") {
    return { command: process.execPath, prefixArgs: [file] };
  }
  return { command: file, prefixArgs: [] };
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
 * Where Claude Code is installed when `where claude` can't see it: the app was started before the
 * installer added it to PATH (Windows hands a program the PATH it had at sign-in), or it was never
 * on PATH. Every path comes from `env`, so a test's empty env finds nothing on this PC. In order:
 *   %USERPROFILE%\.local\bin\claude.exe            (the native installer)
 *   %LOCALAPPDATA%\Microsoft\WinGet\Links\claude.exe (winget)
 *   %APPDATA%\npm\claude.cmd                        (npm install -g)
 *   %LOCALAPPDATA%\Claude-Data\claude_*\claude-code\<newest>\…\claude.exe  (the copy inside Claude
 *   Desktop, MSIX), then %APPDATA%\Claude\claude-code\<newest>\…  (Claude Desktop, classic)
 * Claude Desktop's copy is the same Claude Code and reads the same ~/.claude (its marketplace list
 * matched the installed one on 2026-12-05; a full connect through it was not tried).
 */
export function knownClaudeLocations(env: Env): string[] {
  if (process.platform !== "win32") return [];
  const out: string[] = [];
  const home = env.USERPROFILE;
  if (home) out.push(join(home, ".local", "bin", "claude.exe"));
  if (env.LOCALAPPDATA)
    out.push(join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", "claude.exe"));
  if (env.APPDATA) out.push(join(env.APPDATA, "npm", "claude.cmd"));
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
  return out.filter((p) => existsSync(p));
}

/**
 * Finds `claude`: KEPLER_CLAUDE_BIN, then config.claudePath, then `where claude` (the first
 * .exe, else the first .cmd, else the first line), then the places it is usually installed
 * (`knownClaudeLocations`). Null when none of them exists.
 * KEPLER_CLAUDE_BIN is authoritative: when it is set and the file is missing the answer is
 * null, so a typo in a test can never launch the user's real `claude`.
 * `where` and `known` are parameters so tests never depend on this PC.
 */
export function resolveClaudeBin(
  env: Env,
  config: Pick<SummarizerConfig, "claudePath">,
  where: () => string[] = whereClaude,
  known: (env: Env) => string[] = knownClaudeLocations,
): ClaudeBin | null {
  const path = findClaudePath(env, config, where, known);
  return path ? toBin(path, env) : null;
}

/** The file `resolveClaudeBin` would run, or null. */
export function findClaudePath(
  env: Env,
  config: Pick<SummarizerConfig, "claudePath">,
  where: () => string[] = whereClaude,
  known: (env: Env) => string[] = knownClaudeLocations,
): string | null {
  const forced = env.KEPLER_CLAUDE_BIN?.trim();
  if (forced) return existsSync(forced) ? forced : null;
  if (config.claudePath && existsSync(config.claudePath)) return config.claudePath;
  const ext = (l: string) => extname(l).toLowerCase();
  const pickFrom = (lines: string[]) =>
    lines.find((l) => ext(l) === ".exe") ?? lines.find((l) => ext(l) === ".cmd") ?? lines[0];
  const attempt = (f: () => string[]) => {
    try {
      return f();
    } catch {
      return [];
    }
  };
  return pickFrom(attempt(where)) ?? pickFrom(attempt(() => known(env))) ?? null;
}

export interface DesktopConfigCandidate {
  path: string;
  exists: boolean;
  /** Null when the file does not exist. */
  mtimeMs: number | null;
}

const DESKTOP_CONFIG = "claude_desktop_config.json";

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
 */
export function desktopConfigCandidates(env: Env = process.env): DesktopConfigCandidate[] {
  const override = env.KEPLER_DESKTOP_CONFIG?.trim();
  if (override) return [describeFile(override)];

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
 * Git Bash, which Claude Code on Windows runs hook commands in, found the way Claude Code finds it:
 * CLAUDE_CODE_GIT_BASH_PATH, else `bin\bash.exe` of the Git for Windows whose `git.exe` is on PATH
 * (`<Git>\cmd\git.exe` → `<Git>\bin\bash.exe`). Never a bare `bash` on PATH: that can be WSL's
 * System32\bash.exe. Null when there is none.
 */
export function findGitBash(env: Env = process.env): string | null {
  const forced = env.CLAUDE_CODE_GIT_BASH_PATH?.trim();
  if (forced) return existsSync(forced) ? forced : null;
  for (const entry of (env.PATH ?? env.Path ?? "").split(delimiter)) {
    if (!entry || !existsSync(join(entry, "git.exe"))) continue;
    const bash = join(entry, "..", "bin", "bash.exe");
    if (existsSync(bash)) return bash;
  }
  return null;
}
