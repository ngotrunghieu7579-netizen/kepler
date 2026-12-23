// Whether `claude` is there and signed in, for first-run setup and Settings → Summaries.
// App-only (the MCP server never imports this folder): Claude does not check its own sign-in.
// It runs `claude auth status`, which reads the local login and sends no request, so it costs
// nothing from the subscription. It is the same program, with the same environment and settings
// files, as the summarizer's. A second run asks as the user's own Claude Code would be: it tells
// "signed out" from "works, but only with a key", which the summarizer never uses.
import { execFile, spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { basename, extname, isAbsolute } from "node:path";
import { z } from "zod";
import { type ClaudeBin, codexHome, desktopPresence, locateClaude } from "../claude-paths.js";
import { readConfig, writeClaudePath } from "../config.js";
import type { Store } from "../db/open.js";
import { KeplerError } from "../errors.js";
import { childEnv, killTree } from "../summarize/run-claude.js";

export interface ClaudeStatus {
  /** `claude` was found (KEPLER_CLAUDE_BIN, `summarizer.claudePath`, `where claude`, or where it is usually installed). */
  found: boolean;
  /** The file that was found, null when none was. */
  path: string | null;
  /** It was found because the user chose it (`summarizer.claudePath`). */
  chosen: boolean;
  /** The login a summary would use: true or false as `claude auth status` says, null when it wasn't found or couldn't be read. */
  signedIn: boolean | null;
  /** Not signed in, though Claude Code works for the user: with an API key or a cloud provider. */
  keyOnly?: true;
  /** Claude Desktop is on this PC: one of its config files exists, or its install does (`desktopPresence`). */
  desktopFound: boolean;
  /** Claude Desktop is installed (MSIX) but has never started: Connect asks to open it once first. */
  desktopNeedsFirstStart: boolean;
  /** Codex is on this PC: its folder (~/.codex, or KEPLER_CODEX_HOME) exists. */
  codexFound: boolean;
  /**
   * Always false now: an npm `.cmd` shim is read to the program it wraps and run directly
   * (`viaShim`); one that can't be read counts as not found. Kept for the current window.
   * @deprecated
   */
  cmdShim: boolean;
  /** `path` is an npm `.cmd` shim, run through the program it wraps. */
  viaShim: boolean;
}

/** What one run of `claude auth status` gave. Null when it didn't run to the end in time. */
export type ClaudeProbe = (
  bin: ClaudeBin,
  env: Record<string, string | undefined>,
  timeoutMs: number,
  args: readonly string[],
) => Promise<{ stdout: string; exitCode: number | null } | null>;

export interface ClaudeStatusOptions {
  /** Where `claude` is looked for. Default: the process environment. */
  env?: Record<string, string | undefined>;
  /** Replaces the run, for tests. */
  run?: ClaudeProbe;
  /** Replaces the search for `claude` (which runs `where claude`), for tests. */
  locate?: typeof locateClaude;
  /** Default 5 s: with `where claude` (3 s at most) it fits the window's 10 s limit for a call. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_OUTPUT_CHARS = 100_000;

const STATUS = ["auth", "status"];
/** With the settings files the summarizer reads, so a key kept in the user's settings doesn't count. */
const SUMMARIZER_STATUS = ["--setting-sources", "project,local", ...STATUS];

const isShim = (bin: ClaudeBin) =>
  [bin.command, ...bin.prefixArgs].some((a) => /\.(cmd|bat)$/i.test(a));

const probe: ClaudeProbe = (bin, env, timeoutMs, args) =>
  new Promise((resolve) => {
    let stdout = "";
    let done = false;
    const finish = (value: { stdout: string; exitCode: number | null } | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const child = spawn(bin.command, [...bin.prefixArgs, ...args], {
      env: { ...env, ...bin.env },
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const timer = setTimeout(() => {
      killTree(child);
      finish(null);
    }, timeoutMs);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => {
      if (stdout.length < MAX_OUTPUT_CHARS) stdout += d;
    });
    child.on("error", () => finish(null));
    child.on("close", (exitCode) => finish({ stdout, exitCode }));
  });

/** `loggedIn` from the output, whatever the exit code, or null when it isn't there. Nothing else is read. */
function loggedIn(stdout: string): boolean | null {
  try {
    const parsed: unknown = JSON.parse(stdout);
    const value = (parsed as { loggedIn?: unknown } | null)?.loggedIn;
    return typeof value === "boolean" ? value : null;
  } catch {
    return null;
  }
}

/** Never throws: anything that goes wrong reading the login is `signedIn: null`. */
export async function claudeStatus(
  store: Pick<Store, "dataDir">,
  options: ClaudeStatusOptions = {},
): Promise<ClaudeStatus> {
  const env = options.env ?? process.env;
  const config = readConfig(store.dataDir).summarizer;
  // One `where claude`, off the host's loop (CF-20, CF-37).
  const location = await (options.locate ?? locateClaude)(env, config);
  const desktop = desktopPresence(env);
  const desktopFound = desktop.found;
  const codexFound = existsSync(codexHome(env));
  const base = { desktopFound, desktopNeedsFirstStart: desktop.needsFirstStart, codexFound };
  if (!location)
    return {
      found: false,
      path: null,
      chosen: false,
      ...base,
      signedIn: null,
      cmdShim: false,
      viaShim: false,
    };
  const chosen = location.source === "chosen";
  let signedIn: boolean | null = null;
  let keyOnly = false;
  // A shim's program is run directly (never through cmd.exe), so it can be asked like any other.
  if (!isShim(location.bin)) {
    // Not knowing is an answer: the window says it couldn't check.
    const ask = async (runEnv: Record<string, string | undefined>, args: readonly string[]) => {
      try {
        const result = await (options.run ?? probe)(
          location.bin,
          { ...runEnv, ...location.bin.env },
          options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          args,
        );
        return result && loggedIn(result.stdout);
      } catch {
        return null;
      }
    };
    // Both at once: one after the other could pass the window's 10 s limit for a call.
    const [summarizer, own] = await Promise.all([
      ask(childEnv(env), SUMMARIZER_STATUS),
      ask(env, STATUS),
    ]);
    signedIn = summarizer;
    keyOnly = summarizer === false && own === true;
  }
  return {
    found: true,
    path: location.path,
    chosen,
    ...base,
    signedIn,
    ...(keyOnly ? { keyOnly } : {}),
    cmdShim: false,
    viaShim: location.shim !== null,
  };
}

export const claudePathInput = z.object({ path: z.string().trim().min(1).nullable() });
export type ClaudePathInput = z.input<typeof claudePathInput>;

/** What `<path> --version` prints, or null when it didn't run to the end in a few seconds. */
export type VersionProbe = (path: string) => Promise<string | null>;

const versionOf: VersionProbe = (path) =>
  new Promise((resolve) => {
    // 6 s: the call that asks has the window's 10 s in all (CF-37).
    execFile(
      path,
      ["--version"],
      { timeout: 6_000, windowsHide: true, encoding: "utf8" },
      (error, stdout) => resolve(error ? null : stdout),
    );
  });

/**
 * Remembers where Claude Code is (`summarizer.claudePath`), for a PC where Kepler can't find it by
 * itself; null forgets it. Only a `claude*.exe` that says it is Claude Code (`--version` prints
 * "… (Claude Code)") is taken: the summarizer can't run a .cmd, and Connect runs this program.
 */
export async function setClaudePath(
  store: Pick<Store, "dataDir">,
  raw: ClaudePathInput,
  version: VersionProbe = versionOf,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  const { path } = claudePathInput.parse(raw);
  // On a Mac the program is plain `claude`, with no extension.
  const program = platform === "win32" ? "claude.exe" : "claude";
  if (path !== null) {
    const isFile = existsSync(path) && statSync(path).isFile();
    if (!isAbsolute(path) || !isFile) throw new KeplerError("invalid", `${path} is not a file.`);
    const ext = extname(path).toLowerCase();
    if ((platform === "win32" ? ext !== ".exe" : ext !== "") || !/^claude/i.test(basename(path)))
      throw new KeplerError("invalid", `Choose ${program}, the Claude Code program.`);
    if (!/claude code/i.test((await version(path)) ?? ""))
      throw new KeplerError("invalid", `${path} doesn't answer as Claude Code. Choose ${program}.`);
  }
  writeClaudePath(store.dataDir, path);
}
