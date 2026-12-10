// Whether `claude` is there and signed in, for first-run setup and Settings → Summaries.
// App-only (the MCP server never imports this folder): Claude does not check its own sign-in.
// It runs `claude auth status`, which reads the local login and sends no request, so it costs
// nothing from the subscription. It is the same program, with the same environment, as the
// summarizer's.
import { execFile, spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { basename, extname, isAbsolute } from "node:path";
import { z } from "zod";
import {
  type ClaudeBin,
  codexHome,
  desktopConfigCandidates,
  findClaudePath,
  resolveClaudeBin,
} from "../claude-paths.js";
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
  /** The login: true or false as `claude auth status` says, null when it wasn't found or couldn't be read. */
  signedIn: boolean | null;
  /** Claude Desktop is on this PC: one of its config files exists (it writes one the first time it starts). */
  desktopFound: boolean;
  /** Codex is on this PC: its folder (~/.codex, or KEPLER_CODEX_HOME) exists. */
  codexFound: boolean;
  /** Found as a .cmd or .bat file, which the summarizer refuses: it needs `claude.exe`. It isn't run, so `signedIn` is null. */
  cmdShim: boolean;
}

/** What one run of `claude auth status` gave. Null when it didn't run to the end in time. */
export type ClaudeProbe = (
  bin: ClaudeBin,
  env: Record<string, string | undefined>,
  timeoutMs: number,
) => Promise<{ stdout: string; exitCode: number | null } | null>;

export interface ClaudeStatusOptions {
  /** Where `claude` is looked for. Default: the process environment. */
  env?: Record<string, string | undefined>;
  /** Replaces the run, for tests. */
  run?: ClaudeProbe;
  /** Default 8 s, under the window's 10 s limit for a call. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_OUTPUT_CHARS = 100_000;

const isShim = (bin: ClaudeBin) =>
  [bin.command, ...bin.prefixArgs].some((a) => /\.(cmd|bat)$/i.test(a));

const probe: ClaudeProbe = (bin, env, timeoutMs) =>
  new Promise((resolve) => {
    let stdout = "";
    let done = false;
    const finish = (value: { stdout: string; exitCode: number | null } | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const child = spawn(bin.command, [...bin.prefixArgs, "auth", "status"], {
      env,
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
  const path = findClaudePath(env, config);
  const bin = resolveClaudeBin(env, config);
  const desktopFound = desktopConfigCandidates(env).some((c) => c.exists);
  const codexFound = existsSync(codexHome(env));
  if (!bin || !path)
    return {
      found: false,
      path: null,
      chosen: false,
      desktopFound,
      codexFound,
      signedIn: null,
      cmdShim: false,
    };
  const chosen = !env.KEPLER_CLAUDE_BIN?.trim() && path === config.claudePath;
  // The summarizer refuses a .cmd shim before spawning it (`cmd /c` mangles arguments), so this
  // doesn't run one either: it says what it found and that it can't tell.
  if (isShim(bin))
    return { found: true, path, chosen, desktopFound, codexFound, signedIn: null, cmdShim: true };
  let signedIn: boolean | null = null;
  try {
    const result = await (options.run ?? probe)(
      bin,
      childEnv(env),
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    if (result) signedIn = loggedIn(result.stdout);
  } catch {
    // Not knowing is an answer: the window says it couldn't check.
  }
  return { found: true, path, chosen, desktopFound, codexFound, signedIn, cmdShim: false };
}

export const claudePathInput = z.object({ path: z.string().trim().min(1).nullable() });
export type ClaudePathInput = z.input<typeof claudePathInput>;

/** What `<path> --version` prints, or null when it didn't run to the end in a few seconds. */
export type VersionProbe = (path: string) => Promise<string | null>;

const versionOf: VersionProbe = (path) =>
  new Promise((resolve) => {
    execFile(
      path,
      ["--version"],
      { timeout: 10_000, windowsHide: true, encoding: "utf8" },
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
): Promise<void> {
  const { path } = claudePathInput.parse(raw);
  if (path !== null) {
    const isFile = existsSync(path) && statSync(path).isFile();
    if (!isAbsolute(path) || !isFile) throw new KeplerError("invalid", `${path} is not a file.`);
    if (extname(path).toLowerCase() !== ".exe" || !/^claude/i.test(basename(path)))
      throw new KeplerError("invalid", "Choose claude.exe, the Claude Code program.");
    if (!/claude code/i.test((await version(path)) ?? ""))
      throw new KeplerError("invalid", `${path} doesn't answer as Claude Code. Choose claude.exe.`);
  }
  writeClaudePath(store.dataDir, path);
}
