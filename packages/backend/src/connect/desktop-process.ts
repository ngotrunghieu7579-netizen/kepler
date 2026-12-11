// Is Claude Desktop running, and restart it (CF-19). Claude Desktop is found by its executable's
// path, never by the name alone: on Windows Claude Code's own program is `claude.exe` too, and
// ending it would end the user's sessions. On a Mac Desktop is `Claude.app/Contents/MacOS/Claude`
// (Claude Code is a lower-case `claude` elsewhere). The process list, the kill and the start are
// injected, so tests use fakes; the real ones are wired only by the app's host (host/index.ts).
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join, sep } from "node:path";

type Env = Record<string, string | undefined>;

export interface ProcessInfo {
  pid: number;
  /** The executable's full path; null when Windows won't say. */
  path: string | null;
}

export interface DesktopProcessDeps {
  /** True when this process may not see or end Claude Desktop (a development build, a sandbox). */
  refused?: boolean;
  /** Whose executables to look for. Default: this machine's. */
  platform?: NodeJS.Platform;
  /** Every process named claude.exe, with its path. */
  list: () => Promise<ProcessInfo[]>;
  /** Ends one process. */
  kill: (pid: number) => Promise<void>;
  /**
   * Works out how to start Claude Desktop again from the executable that was running, before
   * anything is ended. Null when it can't tell (then nothing is ended).
   */
  launcher: (exe: string) => Promise<(() => Promise<void>) | null>;
}

/**
 * What Restart Claude Desktop did. Not restarted:
 *   not_running  Desktop wasn't running: nothing was ended or started.
 *   refused      this isn't the installed app, or Claude's folders are redirected: nothing was touched.
 *   cant_start   Kepler can't tell how to start this Desktop again, so nothing was ended.
 *   not_closed   Desktop's processes were still there after the wait, so it wasn't started beside them.
 *   not_back     Desktop was ended and started, but didn't come back in time.
 */
export type RestartResult =
  | { restarted: true }
  | {
      restarted: false;
      reason: "not_running" | "refused" | "cant_start" | "not_closed" | "not_back";
    };

/**
 * Claude Desktop's own executable: `claude.exe` in its MSIX package folder
 * (`…\WindowsApps\Claude_<version>_<arch>__<publisher>\…`) or in the classic install
 * (`%LOCALAPPDATA%\AnthropicClaude\…`). Never Claude Code's (`.local\bin`, WinGet, npm, or the copy
 * Desktop keeps under `claude-code\`).
 */
export function isClaudeDesktopExe(
  path: string | null,
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === "darwin") return path !== null && MAC_DESKTOP_EXE.test(path);
  if (!path || basename(path).toLowerCase() !== "claude.exe") return false;
  const lower = path.toLowerCase();
  if (lower.includes(`${sep}claude-code${sep}`) || lower.includes("/claude-code/")) return false;
  if (/[\\/]windowsapps[\\/]claude_[^\\/]+[\\/]/i.test(path)) return true;
  const classic = env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "AnthropicClaude").toLowerCase() : null;
  return classic !== null && lower.startsWith(`${classic}${sep}`);
}

/** Claude Desktop's executable inside its app bundle on a Mac (Claude Code's is lower-case `claude`). */
const MAC_DESKTOP_EXE = /\/Claude\.app\/Contents\/MacOS\/Claude$/;

export async function claudeDesktopProcesses(
  deps: DesktopProcessDeps,
  env: Env = process.env,
): Promise<ProcessInfo[]> {
  try {
    return (await deps.list()).filter((p) => isClaudeDesktopExe(p.path, env, deps.platform));
  } catch {
    return [];
  }
}

export async function claudeDesktopRunning(
  deps: DesktopProcessDeps,
  env: Env = process.env,
): Promise<boolean> {
  return (await claudeDesktopProcesses(deps, env)).length > 0;
}

/**
 * Ends exactly the Claude Desktop processes, waits for them to go, starts Desktop again and waits
 * (bounded) to see it back. See RestartResult for each way it can stop.
 */
export async function restartClaudeDesktop(
  deps: DesktopProcessDeps,
  env: Env = process.env,
  {
    waitMs = 5_000,
    backMs = 10_000,
    pollMs = 250,
  }: { waitMs?: number; backMs?: number; pollMs?: number } = {},
): Promise<RestartResult> {
  if (deps.refused) return { restarted: false, reason: "refused" };
  const running = await claudeDesktopProcesses(deps, env);
  if (running.length === 0) return { restarted: false, reason: "not_running" };
  const exe = running[0]?.path as string;
  const launch = await deps.launcher(exe).catch(() => null);
  if (!launch) return { restarted: false, reason: "cant_start" };
  for (const p of running) {
    try {
      await deps.kill(p.pid);
    } catch {
      // Already gone (a child of one ended before it).
    }
  }
  const pause = () => new Promise((done) => setTimeout(done, pollMs));
  const until = Date.now() + waitMs;
  while ((await claudeDesktopProcesses(deps, env)).length > 0) {
    if (Date.now() >= until) return { restarted: false, reason: "not_closed" };
    await pause();
  }
  try {
    await launch();
  } catch {
    return { restarted: false, reason: "not_back" };
  }
  const back = Date.now() + backMs;
  while ((await claudeDesktopProcesses(deps, env)).length === 0) {
    if (Date.now() >= back) return { restarted: false, reason: "not_back" };
    await pause();
  }
  return { restarted: true };
}

/** An MSIX package folder: `…\WindowsApps\<Name>_<Version>_<Arch>_<ResourceId>_<PublisherId>\`. */
const MSIX_FOLDER = /^(.*[\\/]WindowsApps[\\/][^\\/]+__([^\\/]+))[\\/](.+)$/i;

/** The package's folder for an executable inside an MSIX package, or null. */
export function msixPackageRoot(exe: string): string | null {
  return MSIX_FOLDER.exec(exe)?.[1] ?? null;
}

const attr = (tag: string, name: string) =>
  new RegExp(`\\b${name}="([^"]*)"`, "i").exec(tag)?.[1] ?? null;

/**
 * The app id (`<PackageFamilyName>!<Application Id>`) that starts the MSIX app whose executable is
 * `exe`, read from the package's manifest: the family name is the manifest's Identity Name and the
 * folder's publisher id; the application is the one whose Executable is `exe`. Null when it can't
 * tell: Kepler never guesses.
 */
export function msixAppId(exe: string, manifestXml: string): string | null {
  const m = MSIX_FOLDER.exec(exe);
  if (!m) return null;
  const publisherId = m[2] as string;
  const relative = (m[3] as string).replaceAll("/", "\\").toLowerCase();
  const identity = /<Identity\b[^>]*>/i.exec(manifestXml)?.[0];
  const name = identity ? attr(identity, "Name") : null;
  if (!name) return null;
  for (const [tag] of manifestXml.matchAll(/<Application\b[^>]*>/gi)) {
    const executable = attr(tag, "Executable")?.replaceAll("/", "\\").toLowerCase();
    const id = attr(tag, "Id");
    if (id && executable === relative) return `${name}_${publisherId}!${id}`;
  }
  return null;
}

function launcherOf(exe: string): string {
  const app = /^(.*)[\\/]app-[^\\/]+[\\/]claude\.exe$/i.exec(exe);
  const launcher = app ? join(app[1] as string, "claude.exe") : null;
  return launcher && existsSync(launcher) ? launcher : exe;
}

/** Runs a program and gives its output; "" when it fails. Never throws. */
export type RunProgram = (command: string, args: string[]) => Promise<string>;

const runProgram: RunProgram = (command, args) =>
  new Promise<string>((done) => {
    try {
      execFile(command, args, { encoding: "utf8", timeout: 5_000 }, (error, stdout) =>
        done(error ? "" : stdout),
      );
    } catch {
      done("");
    }
  });

/**
 * Claude Desktop's process functions on a Mac: `pgrep -x Claude` lists it (the name is exact and
 * case-sensitive, so Claude Code's `claude` is not matched), `ps` gives each one's path, `osascript`
 * asks it to quit (the way the Dock's Quit does; macOS asks the person once to let Kepler control
 * Claude), and `open -a Claude` starts it again. `run` is injected so tests never start anything.
 */
export function macDesktopProcessDeps(
  allowed: boolean,
  run: RunProgram = runProgram,
): DesktopProcessDeps {
  return {
    refused: !allowed,
    platform: "darwin",
    list: async () => {
      if (!allowed) return [];
      const pids = (await run("pgrep", ["-x", "Claude"]))
        .split(/\s+/)
        .map((s) => Number.parseInt(s, 10))
        .filter((n) => Number.isInteger(n) && n > 0);
      const out: ProcessInfo[] = [];
      for (const pid of pids) {
        const path = (await run("ps", ["-o", "comm=", "-p", String(pid)])).trim();
        out.push({ pid, path: path || null });
      }
      return out;
    },
    // One request quits the whole app, however many of its processes are listed.
    kill: async () => {
      if (!allowed) return;
      await run("osascript", ["-e", 'quit app "Claude"']);
    },
    launcher: async () => (allowed ? async () => void (await run("open", ["-a", "Claude"])) : null),
  };
}

/**
 * The real process functions, for the installed app only. Refused (an empty list, so nothing is
 * ever ended) in a development build or a sandbox: without KEPLER_APP_EXE, or with Claude's folders
 * redirected (KEPLER_CLAUDE_HOME, KEPLER_DESKTOP_CONFIG), so a test window can never see or end the
 * real Claude Desktop.
 */
export function realDesktopProcessDeps(
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
): DesktopProcessDeps {
  const unsandboxed =
    Boolean(env.KEPLER_APP_EXE?.trim()) &&
    !env.KEPLER_CLAUDE_HOME?.trim() &&
    !env.KEPLER_DESKTOP_CONFIG?.trim();
  if (platform === "darwin") return macDesktopProcessDeps(unsandboxed);
  const allowed =
    platform === "win32" &&
    Boolean(env.KEPLER_APP_EXE?.trim()) &&
    !env.KEPLER_CLAUDE_HOME?.trim() &&
    !env.KEPLER_DESKTOP_CONFIG?.trim();
  const powershell = (command: string, extraEnv: Env = {}) =>
    new Promise<string>((done) => {
      execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", command],
        {
          encoding: "utf8",
          timeout: 5_000,
          windowsHide: true,
          env: { ...process.env, ...extraEnv },
        },
        (error, stdout) => done(error ? "" : stdout),
      );
    });
  // Hidden only for explorer.exe: Desktop's own launcher started hidden could open with no window.
  const detached = (command: string, args: string[], hidden: boolean) =>
    new Promise<void>((done, fail) => {
      const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: hidden });
      child.on("error", fail);
      child.on("spawn", () => {
        child.unref();
        done();
      });
    });
  return {
    refused: !allowed,
    list: async () => {
      if (!allowed) return [];
      const stdout = await powershell(
        "Get-CimInstance Win32_Process -Filter \"Name='claude.exe'\" | Select-Object ProcessId,ExecutablePath | ConvertTo-Json -Compress",
      );
      if (!stdout.trim()) return [];
      try {
        const parsed: unknown = JSON.parse(stdout);
        const rows = (Array.isArray(parsed) ? parsed : [parsed]) as {
          ProcessId?: number;
          ExecutablePath?: string | null;
        }[];
        return rows
          .filter((r) => typeof r.ProcessId === "number")
          .map((r) => ({ pid: r.ProcessId as number, path: r.ExecutablePath ?? null }));
      } catch {
        return [];
      }
    },
    kill: async (pid) => {
      if (!allowed) return;
      process.kill(pid);
    },
    launcher: async (exe) => {
      if (!allowed) return null;
      const root = msixPackageRoot(exe);
      if (!root) {
        // The classic install runs from `app-<version>\`; its launcher one folder up picks the newest.
        const launcher = launcherOf(exe);
        return existsSync(launcher) ? () => detached(launcher, [], false) : null;
      }
      // An MSIX app is started through its app id, read from its manifest (only read, never changed):
      // the file in the package's folder, else Windows' own copy through Get-AppxPackage.
      let manifest = "";
      try {
        manifest = readFileSync(join(root, "AppxManifest.xml"), "utf8");
      } catch {
        manifest = await powershell(
          "$p = Get-AppxPackage | Where-Object { $_.InstallLocation -eq $env:KEPLER_MSIX_ROOT } | Select-Object -First 1; if ($p) { (Get-AppxPackageManifest $p).OuterXml }",
          { KEPLER_MSIX_ROOT: root },
        );
      }
      const appId = msixAppId(exe, manifest);
      return appId ? () => detached("explorer.exe", [`shell:AppsFolder\\${appId}`], true) : null;
    },
  };
}
