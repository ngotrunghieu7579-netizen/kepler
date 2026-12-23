// After connecting, check for real that a client can reach Kepler (CF-3): read the command the
// client's config now holds, start it the way the client would (same command, args and env), do
// the MCP handshake and call `memory_stats`, a read-only tool. Nothing is written to the store.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { killTree } from "../summarize/run-claude.js";
import type { ConfigAgent } from "../types.js";
import { readAgentEntry } from "./agents.js";
import { isPlainObject, readJsonObject } from "./apply.js";
import { pluginHookCommands, readInstalledPlugin } from "./claude-plugin.js";

type Env = Record<string, string | undefined>;

/** What a client starts for Kepler's MCP server. */
export interface McpCommand {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export type VerifyCode = "program_missing" | "verify_failed" | "verify_timeout" | "plugin_missing";

export type VerifyResult = { ok: true } | { ok: false; code: VerifyCode; detail: string };

/** The limit for one check, start to answer. */
export const VERIFY_TIMEOUT_MS = 15_000;

export interface VerifyOptions {
  timeoutMs?: number;
  /** The environment the client itself has; the entry's env goes on top. Default: this process's. */
  baseEnv?: Env;
  /** For tests: starts the child instead of `spawn`. */
  spawnChild?: typeof spawn;
  /** For tests: ends the child's process tree instead of `killTree`. */
  killTree?: (child: ChildProcess) => void;
}

/** The programs and scripts a command names by absolute path that don't exist. */
function missingFiles(cmd: McpCommand): string[] {
  const named = [cmd.command, ...cmd.args.filter((a) => /\.(js|mjs|cjs|exe)$/i.test(a))];
  return named.filter((p) => isAbsolute(p) && !existsSync(p));
}

/**
 * Starts `cmd`, does the MCP handshake and calls `memory_stats`. Kills only the process it started.
 * Never rejects.
 */
export function verifyMcpCommand(
  cmd: McpCommand,
  {
    timeoutMs = VERIFY_TIMEOUT_MS,
    baseEnv = process.env,
    spawnChild = spawn,
    killTree: endTree = killTree,
  }: VerifyOptions = {},
): Promise<VerifyResult> {
  const missing = missingFiles(cmd);
  if (missing.length > 0)
    return Promise.resolve({
      ok: false,
      code: "program_missing",
      detail: `missing: ${missing.join(", ")}`,
    });
  return new Promise((done) => {
    let finished = false;
    let stderr = "";
    let child: ReturnType<typeof spawn>;
    const finish = (result: VerifyResult) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        child.stdin?.end();
      } catch {
        // Already closed.
      }
      // A child that has already exited is not ended: Windows may have given its PID to another process.
      if (child.exitCode === null && child.signalCode === null) endTree(child);
      done(result);
    };
    try {
      child = spawnChild(cmd.command, cmd.args, {
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...baseEnv, ...cmd.env },
      });
    } catch (error) {
      done({ ok: false, code: "verify_failed", detail: (error as Error).message });
      return;
    }
    // A server that dies mid-handshake makes the pipe fail later (EPIPE), on the stream: without a
    // listener that is an uncaught exception in the host. The close handler reports the failure.
    child.stdin?.on("error", () => {});
    const timer = setTimeout(
      () => finish({ ok: false, code: "verify_timeout", detail: stderr.slice(0, 2000) }),
      timeoutMs,
    );
    const send = (message: unknown) => {
      try {
        child.stdin?.write(`${JSON.stringify(message)}\n`);
      } catch {
        // The close handler reports it.
      }
    };
    let buffer = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (!line) continue;
        let message: { id?: unknown; result?: unknown; error?: unknown };
        try {
          message = JSON.parse(line);
        } catch {
          continue; // not protocol: the client would choke on it too, but the answer may still come
        }
        if (message.id === 1) {
          if (message.error || !message.result) {
            finish({ ok: false, code: "verify_failed", detail: JSON.stringify(message.error) });
            return;
          }
          send({ jsonrpc: "2.0", method: "notifications/initialized" });
          send({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "memory_stats", arguments: {} },
          });
        } else if (message.id === 2) {
          const result = message.result as { isError?: boolean } | undefined;
          if (message.error || !result || result.isError) {
            finish({
              ok: false,
              code: "verify_failed",
              detail: JSON.stringify(message.error ?? message.result).slice(0, 2000),
            });
          } else finish({ ok: true });
          return;
        }
      }
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (d: string) => {
      if (stderr.length < 20_000) stderr += d;
    });
    child.on("error", (error) =>
      finish({ ok: false, code: "verify_failed", detail: error.message }),
    );
    child.on("close", (code) =>
      finish({
        ok: false,
        code: "verify_failed",
        detail: `exited with ${code} before answering. ${stderr.slice(0, 2000)}`,
      }),
    );
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "kepler-connect-check", version: "1" },
      },
    });
  });
}

/** The quoted programs and scripts in a hook command (`"<node>" "<kepler.js>" hook …`). */
function hookFiles(command: string): string[] {
  return [...command.matchAll(/"([^"]+\.(?:exe|js))"/gi)].map((m) => m[1] as string);
}

/**
 * Claude Code: Kepler's plugin is installed and turned on, the programs its hooks run exist, and the
 * MCP server in Claude Code's installed copy of the plugin (the files it actually runs) answers.
 */
export async function verifyClaudeCode(
  claudeHome: string,
  options: VerifyOptions = {},
): Promise<VerifyResult> {
  const plugin = readInstalledPlugin(claudeHome);
  if (!plugin?.enabled || !plugin.content)
    return {
      ok: false,
      code: "plugin_missing",
      detail: plugin ? "installed but turned off or unreadable" : "not installed",
    };
  const missing = pluginHookCommands(plugin.content)
    .flatMap(hookFiles)
    .filter((f) => isAbsolute(f) && !existsSync(f));
  if (missing.length > 0)
    return { ok: false, code: "program_missing", detail: `hooks run ${missing.join(", ")}` };
  const entry = plugin.content.mcpServers.kepler;
  return verifyMcpCommand({ command: entry.command, args: entry.args, env: entry.env }, options);
}

/** Claude Desktop: the entry in the config file it reads answers. */
export async function verifyDesktop(
  configPath: string,
  options: VerifyOptions = {},
): Promise<VerifyResult> {
  let entry: unknown;
  try {
    const servers = readJsonObject(configPath).value.mcpServers;
    entry = isPlainObject(servers) ? servers.kepler : undefined;
  } catch (error) {
    return { ok: false, code: "verify_failed", detail: (error as Error).message };
  }
  if (!isPlainObject(entry) || typeof entry.command !== "string")
    return { ok: false, code: "verify_failed", detail: "no kepler entry in the config" };
  const args = Array.isArray(entry.args) ? entry.args.filter((a) => typeof a === "string") : [];
  const env = isPlainObject(entry.env)
    ? (Object.fromEntries(
        Object.entries(entry.env).filter(([, v]) => typeof v === "string"),
      ) as Record<string, string>)
    : {};
  return verifyMcpCommand({ command: entry.command, args, env }, options);
}

/** A config agent (connect/agents.ts): the `kepler` entry its own config file now holds answers. */
export async function verifyAgent(
  agent: ConfigAgent,
  env: Env = process.env,
  options: VerifyOptions = {},
): Promise<VerifyResult> {
  const entry = readAgentEntry(agent, env);
  if (!entry || typeof entry.command !== "string")
    return { ok: false, code: "verify_failed", detail: "no kepler entry in the config" };
  const args = Array.isArray(entry.args) ? entry.args.filter((a) => typeof a === "string") : [];
  const entryEnv = isPlainObject(entry.env)
    ? (Object.fromEntries(
        Object.entries(entry.env).filter(([, v]) => typeof v === "string"),
      ) as Record<string, string>)
    : {};
  return verifyMcpCommand({ command: entry.command, args, env: entryEnv }, options);
}

/** Codex: config.toml is TOML, so the command checked is the one this build just wrote there. */
export function verifyCodex(cmd: McpCommand, options: VerifyOptions = {}): Promise<VerifyResult> {
  return verifyMcpCommand(cmd, options);
}
