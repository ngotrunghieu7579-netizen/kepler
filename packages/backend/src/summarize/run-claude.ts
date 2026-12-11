import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ClaudeBin, resolveClaudeBin } from "../claude-paths.js";
import type { SummarizerConfig } from "../config.js";
import type { Store } from "../db/open.js";
import { appendLog } from "../logs.js";
import { SUMMARIZER_SYSTEM } from "./prompt.js";

/**
 * Variables that make `claude -p` bill an API account (or a cloud provider) instead of the
 * subscription. The summarizer must always use the subscription (Decision 1), so the child
 * never gets them. An `apiKeyHelper` in the user's settings does not apply: the run uses
 * `--setting-sources project,local`, which leaves the user's settings out.
 */
const BILLING_ENV = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
];

export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, KEPLER_SUMMARIZER: "1" };
  // Windows variable names are case-insensitive, and a spread copy keeps the original case.
  for (const key of Object.keys(out)) if (BILLING_ENV.includes(key.toUpperCase())) delete out[key];
  return out;
}

export type RunOutcome =
  | { kind: "ok" }
  | { kind: "not_installed" | "not_logged_in" | "limited" | "offline"; retryAt: Date }
  | { kind: "error"; message: string };

type Env = Record<string, string | undefined>;

const HOUR_MS = 3_600_000;
const NOT_READY_WAIT_MS = 6 * HOUR_MS;
const LIMITED_FALLBACK_MS = HOUR_MS;
/**
 * Offline, or Claude's servers unreachable: a wait, not a failed try (core functionalities §9,
 * "Summaries wait and retry"). A narrow list of connection errors; the real CLI's offline output
 * was not seen, so anything else still counts as an attempt.
 */
const OFFLINE =
  /\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH)\b|fetch failed|connection error|unable to connect|network error/i;
const OFFLINE_WAIT_MS = 5 * 60_000;
/** Output beyond this is dropped: the result JSON is small. */
const MAX_OUTPUT_CHARS = 5_000_000;
/** After the kill, wait this long for the process to close before giving up on it. */
const KILL_GRACE_MS = 5_000;

/** The tools the summarizer may call. The server in summarizer mode registers only these. */
export const ALLOWED_TOOLS = [
  "mcp__kepler__memory_search",
  "mcp__kepler__memory_save",
  "mcp__kepler__memory_link",
  "mcp__kepler__session_write_summary",
];

export interface RunClaudeOptions {
  store: Pick<Store, "dataDir">;
  sessionId: string;
  /** The prompt. It goes to stdin, which is then closed. */
  stdin: string;
  config: SummarizerConfig;
  env?: Env;
  /** The kepler.js that runs `kepler mcp` for this run. The caller passes its own script (the worker's). */
  keplerScript: string;
  /** Tests inject this to avoid `where claude`. */
  resolveBin?: (env: Env, config: SummarizerConfig) => ClaudeBin | null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The last line of stdout that parses as a JSON object (the CLI prints exactly one). */
function parseResult(stdout: string): Record<string, unknown> | null {
  const lines = stdout.split(/\r?\n/).filter((l) => l.trim() !== "");
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const v: unknown = JSON.parse(lines[i] as string);
      if (isObject(v)) return v;
    } catch {
      // not this line
    }
  }
  return null;
}

/** A reset time from the output (epoch seconds or ms, or a date string), when it is in the future. */
function resetTime(parsed: Record<string, unknown>, now: Date): Date | null {
  const info = isObject(parsed.rate_limit_info) ? parsed.rate_limit_info : {};
  const text = typeof parsed.result === "string" ? parsed.result : "";
  const inText = /limit reached\s*\|\s*(\d{10,13})/i.exec(text)?.[1];
  const raw = parsed.resetsAt ?? info.resetsAt ?? (inText ? Number(inText) : undefined);
  let date: Date | null = null;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    date = new Date(raw < 1e12 ? raw * 1000 : raw);
  } else if (typeof raw === "string" && raw.trim() !== "") {
    const t = Date.parse(raw);
    if (!Number.isNaN(t)) date = new Date(t);
  }
  return date && date.getTime() > now.getTime() ? date : null;
}

/**
 * Turns the process result into an outcome. Looks at `is_error`, `api_error`, `result` and
 * the exit code, never at `subtype` (always "success"). The usage-limit shape is not verified
 * against a real limit, so it matches the text too.
 */
export function classifyOutput(r: {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  now: Date;
}): RunOutcome {
  const parsed = parseResult(r.stdout);
  const notReady = (kind: "not_logged_in" | "limited", ms: number): RunOutcome => ({
    kind,
    retryAt: new Date(r.now.getTime() + ms),
  });
  if (!parsed) {
    const detail = r.stderr.trim() || r.stdout.trim().slice(0, 500) || "no output";
    if (/not logged in|\/login/i.test(detail)) return notReady("not_logged_in", NOT_READY_WAIT_MS);
    if (OFFLINE.test(detail))
      return { kind: "offline", retryAt: new Date(r.now.getTime() + OFFLINE_WAIT_MS) };
    return { kind: "error", message: `claude exited with ${r.exitCode} and no JSON: ${detail}` };
  }
  const isError = parsed.is_error === true;
  const isResult = parsed.type === "result" || typeof parsed.is_error === "boolean";
  if (r.exitCode === 0 && !isError) {
    return isResult
      ? { kind: "ok" }
      : { kind: "error", message: "claude printed JSON that is not a result object" };
  }

  const text = typeof parsed.result === "string" ? parsed.result : "";
  if (isError) {
    if (parsed.api_error === "no_credential" || /not logged in|\/login/i.test(text)) {
      return notReady("not_logged_in", NOT_READY_WAIT_MS);
    }
    if (parsed.api_error === "rate_limit" || /usage limit|rate limit|limit reached/i.test(text)) {
      const reset = resetTime(parsed, r.now);
      return reset ? { kind: "limited", retryAt: reset } : notReady("limited", LIMITED_FALLBACK_MS);
    }
  }
  if (OFFLINE.test(`${text}\n${r.stderr}`)) {
    return { kind: "offline", retryAt: new Date(r.now.getTime() + OFFLINE_WAIT_MS) };
  }
  return {
    kind: "error",
    message: text || `claude exited with ${r.exitCode} (is_error ${String(isError)})`,
  };
}

/** Kills the process and everything it started. */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    try {
      const k = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      k.on("error", () => child.kill());
      return;
    } catch {
      // fall through
    }
  }
  child.kill("SIGKILL");
}

function buildArgs(config: SummarizerConfig, files: { mcp: string; settings: string }): string[] {
  return [
    "-p",
    "--model",
    config.model,
    "--strict-mcp-config",
    "--mcp-config",
    files.mcp,
    "--settings",
    files.settings,
    "--setting-sources",
    "project,local",
    "--tools",
    "",
    "--allowedTools",
    ALLOWED_TOOLS.join(","),
    "--permission-mode",
    "dontAsk",
    "--no-session-persistence",
    "--output-format",
    "json",
    "--system-prompt",
    SUMMARIZER_SYSTEM,
  ];
}

/**
 * Runs one headless `claude -p` for a session and says how it went. It never throws.
 * The run has only Kepler's MCP server in summarizer mode, no built-in tools, no hooks and no
 * saved transcript, so it cannot be captured or summarized in turn.
 */
export async function runClaude(options: RunClaudeOptions): Promise<RunOutcome> {
  const { store, sessionId, config } = options;
  const env: Env = options.env ?? process.env;
  const dataDir = store.dataDir;
  const started = Date.now();
  const finish = (outcome: RunOutcome, detail: string): RunOutcome => {
    const extra = "retryAt" in outcome ? ` retryAt=${outcome.retryAt.toISOString()}` : "";
    const msg = outcome.kind === "error" ? ` message=${JSON.stringify(outcome.message)}` : "";
    appendLog(
      dataDir,
      "summarizer.log",
      `session=${sessionId} outcome=${outcome.kind}${extra}${msg} ${detail} ms=${Date.now() - started}`,
    );
    return outcome;
  };

  const createdFiles: string[] = [];
  try {
    const bin = (options.resolveBin ?? resolveClaudeBin)(env, config);
    if (!bin) {
      const why = env.KEPLER_CLAUDE_BIN?.trim()
        ? `KEPLER_CLAUDE_BIN is set but ${env.KEPLER_CLAUDE_BIN} does not exist`
        : "claude was not found";
      return finish(
        { kind: "not_installed", retryAt: new Date(Date.now() + NOT_READY_WAIT_MS) },
        why,
      );
    }

    // `cmd /c` cuts an argument at its first newline and mangles < > & |, which would silently
    // truncate the system prompt. Fail closed rather than run with half the rules. (resolveClaudeBin
    // reads an npm shim to the program it wraps, so only an injected resolver gets here.)
    if ([bin.command, ...bin.prefixArgs].some((a) => /\.(cmd|bat)$/i.test(a))) {
      return finish(
        {
          kind: "error",
          message:
            "Claude Code can't be started from its .cmd file. Choose claude.exe in Settings.",
        },
        "cmd shim refused",
      );
    }
    if (!options.keplerScript?.trim()) {
      return finish(
        { kind: "error", message: "no kepler script given for the summarizer's MCP server" },
        "no keplerScript",
      );
    }

    const dir = join(dataDir, "summarizer");
    mkdirSync(dir, { recursive: true });
    // Per-run files: the config carries the session id, and runs may overlap.
    const stamp = `${String(sessionId).replace(/[^A-Za-z0-9_-]/g, "_")}-${process.pid}-${Date.now()}-${randomBytes(4).toString("hex")}`;
    const files = {
      mcp: join(dir, `mcp-${stamp}.json`),
      settings: join(dir, `settings-${stamp}.json`),
    };
    createdFiles.push(files.mcp, files.settings);
    writeFileSync(
      files.mcp,
      JSON.stringify(
        {
          mcpServers: {
            kepler: {
              command: process.execPath,
              args: [options.keplerScript, "mcp"],
              env: {
                // Inside the installed app this process is Kepler.exe acting as Node; so is its child.
                ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
                KEPLER_DATA_DIR: dataDir,
                KEPLER_SUMMARIZER_SESSION: sessionId,
                KEPLER_SUMMARIZER: "1",
              },
            },
          },
        },
        null,
        2,
      ),
    );
    writeFileSync(files.settings, JSON.stringify({ disableAllHooks: true }));

    return await new Promise<RunOutcome>((resolve) => {
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      let settled = false;
      const settle = (outcome: RunOutcome, detail: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(graceTimer);
        resolve(finish(outcome, detail));
      };
      let graceTimer: NodeJS.Timeout | undefined;

      // The one place a summary goes online (the Claude subscription): the app lists these lines.
      appendLog(
        dataDir,
        "network.log",
        `summary of session ${String(sessionId).replace(/\s+/g, " ")} via claude -p`,
      );
      const child = spawn(bin.command, [...bin.prefixArgs, ...buildArgs(config, files)], {
        cwd: dir,
        env: { ...childEnv(env), ...bin.env },
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });

      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
        graceTimer = setTimeout(
          () => settle({ kind: "error", message: timeoutMessage() }, "killed"),
          KILL_GRACE_MS,
        );
      }, config.timeoutMs);
      const timeoutMessage = () => `claude timed out after ${config.timeoutMs} ms and was stopped`;

      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (d: string) => {
        if (stdout.length < MAX_OUTPUT_CHARS) stdout += d;
      });
      child.stderr?.on("data", (d: string) => {
        if (stderr.length < MAX_OUTPUT_CHARS) stderr += d;
      });
      child.stdin?.on("error", () => {
        // The program may exit before reading the prompt: the exit code says why.
      });
      child.stdin?.end(options.stdin);

      child.on("error", (e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") {
          settle(
            { kind: "not_installed", retryAt: new Date(Date.now() + NOT_READY_WAIT_MS) },
            `spawn ${e.code}`,
          );
        } else {
          settle({ kind: "error", message: `could not start claude: ${e.message}` }, "spawn error");
        }
      });
      child.on("close", (code) => {
        if (timedOut) {
          settle({ kind: "error", message: timeoutMessage() }, `exit=${code}`);
          return;
        }
        const outcome = classifyOutput({ exitCode: code, stdout, stderr, now: new Date() });
        const parsed = parseResult(stdout);
        const cost =
          parsed && typeof parsed.total_cost_usd === "number" ? parsed.total_cost_usd : "?";
        const turns = parsed && typeof parsed.num_turns === "number" ? parsed.num_turns : "?";
        settle(outcome, `exit=${code} cost=${cost} turns=${turns}`);
      });
    });
  } catch (e) {
    return finish({ kind: "error", message: `summarizer run failed: ${String(e)}` }, "threw");
  } finally {
    for (const f of createdFiles) {
      try {
        rmSync(f, { force: true });
      } catch {
        // Best effort: a locked file (EBUSY/EPERM on Windows) must not replace the outcome.
      }
    }
  }
}
