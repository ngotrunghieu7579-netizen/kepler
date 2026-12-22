// The "Claude Code" provider: one locked-down `claude -p` on the user's subscription. No tools, no
// MCP servers, no hooks, no user settings, no saved transcript; the prompt goes in on stdin.
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ClaudeBin, resolveClaudeBin } from "../claude-paths.js";
import { readConfig, type SummarizerConfig } from "../config.js";
import { appendLog } from "../logs.js";
import { cmdShimRefusal, notInstalled, spawnClaude } from "../summarize/run-claude.js";
import { DEFAULT_TIMEOUT_MS, notReadyAt, parseReply } from "./shared.js";
import type { AskProvider, AskResult, Usage } from "./types.js";

type Env = Record<string, string | undefined>;

/**
 * The one folder every run starts in: neutral, so no project's CLAUDE.md or settings apply, and
 * fixed, so the capture sweep can tell these runs from the user's sessions and skip them.
 */
export function aiRunDir(dataDir: string): string {
  return join(dataDir, "ai");
}

export interface ClaudeCodeOptions {
  env?: Env;
  /** Tests inject this to avoid `where claude`. */
  resolveBin?: (env: Env, config: SummarizerConfig) => ClaudeBin | null;
}

/**
 * The CLI has a --json-schema flag, but whether it works with `--tools ""` in one turn is not
 * verified, so the schema goes in the system prompt and the reply is parsed like any other.
 */
const withSchema = (system: string, schema: unknown): string =>
  `${system}\n\nReply with only one JSON value that matches this JSON Schema, with no other text and no code fence:\n${JSON.stringify(schema)}`;

/** What the CLI says when the request had already left. */
const SENT = /ECONNRESET|socket hang up|request timed out/i;

/** Haiku adds one code fence now and then. */
function unfence(text: string): string {
  const s = text.trim();
  return /^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```$/.exec(s)?.[1]?.trim() ?? s;
}

function usageOf(parsed: Record<string, unknown> | null): Usage {
  const u = (parsed?.usage ?? {}) as Record<string, unknown>;
  const n = (key: string): number => (typeof u[key] === "number" ? (u[key] as number) : 0);
  return {
    input: n("input_tokens") + n("cache_creation_input_tokens") + n("cache_read_input_tokens"),
    output: n("output_tokens"),
  };
}

export function claudeCodeProvider(options: ClaudeCodeOptions = {}): AskProvider {
  return async (input) => {
    const env: Env = options.env ?? process.env;
    const { dataDir, model } = input;
    const created: string[] = [];
    const failed = (detail: string): AskResult => ({ kind: "failed", detail });
    try {
      const bin = (options.resolveBin ?? resolveClaudeBin)(env, readConfig(dataDir).summarizer);
      if (!bin) {
        const { outcome, detail } = notInstalled(env);
        appendLog(dataDir, "ai.log", `${input.task} not_installed ${detail}`);
        return notReadyAt("not_installed", (outcome as { retryAt: Date }).retryAt);
      }
      const refused = cmdShimRefusal(bin);
      // Our own fixed sentence, safe to pass on.
      if (refused?.kind === "error") return failed(refused.message);

      const dir = aiRunDir(dataDir);
      mkdirSync(dir, { recursive: true });
      const stamp = `${process.pid}-${Date.now()}-${randomBytes(4).toString("hex")}`;
      const mcp = join(dir, `mcp-${stamp}.json`);
      const settings = join(dir, `settings-${stamp}.json`);
      created.push(mcp, settings);
      writeFileSync(mcp, JSON.stringify({ mcpServers: {} }));
      writeFileSync(settings, JSON.stringify({ disableAllHooks: true }));

      const run = await spawnClaude({
        bin,
        args: [
          "-p",
          "--model",
          model,
          "--strict-mcp-config",
          "--mcp-config",
          mcp,
          "--settings",
          settings,
          "--setting-sources",
          "project,local",
          "--tools",
          "",
          "--permission-mode",
          "dontAsk",
          "--no-session-persistence",
          "--output-format",
          "json",
          "--system-prompt",
          withSchema(input.system, input.schema),
        ],
        cwd: dir,
        // As with the SDKs, the job queue does the retrying.
        env: { ...env, CLAUDE_CODE_MAX_RETRIES: "0" },
        stdin: input.prompt,
        timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      });
      const { outcome, parsed } = run;
      // The exit code, cost and turns only: the CLI's messages can quote the request.
      appendLog(dataDir, "ai.log", `${input.task} ${outcome.kind} ${run.detail}`);
      switch (outcome.kind) {
        case "ok":
          break;
        case "not_logged_in":
          return notReadyAt("signed_out", outcome.retryAt);
        case "error":
          return failed(
            outcome.message.startsWith("claude timed out")
              ? "Claude Code took too long and was stopped."
              : "Claude Code could not complete the run.",
          );
        case "offline":
          // A connection that broke, or the CLI's own timeout, may have reached Claude.
          if (SENT.test(String(parsed?.result ?? ""))) return failed("Claude Code's call failed.");
          return notReadyAt("offline", outcome.retryAt);
        default:
          return notReadyAt(outcome.kind, outcome.retryAt);
      }
      const usage = usageOf(parsed);
      if (parsed?.stop_reason === "refusal")
        return { kind: "refused", detail: "Claude Code declined to answer.", usage };
      if (parsed?.stop_reason === "max_tokens")
        return { kind: "cut_off", detail: "Claude Code's reply was cut off.", usage };
      const text = typeof parsed?.result === "string" ? unfence(parsed.result) : "";
      return parseReply("Claude Code", text, usage);
    } catch {
      return failed("Claude Code could not be run.");
    } finally {
      for (const file of created) {
        try {
          rmSync(file, { force: true });
        } catch {
          // Best effort: a locked file must not replace the outcome.
        }
      }
    }
  };
}

export const claudeCode: AskProvider = claudeCodeProvider();
