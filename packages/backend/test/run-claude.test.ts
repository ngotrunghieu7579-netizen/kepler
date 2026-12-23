import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { resolveClaudeBin } from "../src/claude-paths.js";
import {
  classifyOutput,
  cmdShimRefusal,
  notInstalled,
  type RunOutcome,
  spawnClaude,
} from "../src/summarize/run-claude.js";
import { freshDataDir } from "./helpers.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const HOUR = 3_600_000;

interface Setup {
  cwd: string;
  log: string;
  env: Record<string, string | undefined>;
}

function setup(mode: string, extra: Record<string, string> = {}): Setup {
  const log = join(freshDataDir(), "fake.log");
  return {
    cwd: freshDataDir(),
    log,
    env: {
      ...process.env,
      KEPLER_CLAUDE_BIN: FAKE,
      KEPLER_CLAUDE_HOME: freshDataDir(),
      FAKE_CLAUDE_MODE: mode,
      FAKE_CLAUDE_LOG: log,
      ...extra,
    },
  };
}

async function run(s: Setup, timeoutMs = 20_000): Promise<RunOutcome> {
  const bin = resolveClaudeBin(s.env, {});
  if (!bin) return notInstalled(s.env).outcome;
  const result = await spawnClaude({
    bin,
    args: ["-p", "--no-session-persistence"],
    cwd: s.cwd,
    env: s.env,
    stdin: "the prompt\nsecond line",
    timeoutMs,
  });
  return result.outcome;
}

function logLines(s: Setup): Record<string, unknown>[] {
  if (!existsSync(s.log)) return [];
  return readFileSync(s.log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

describe("claude run outcomes", () => {
  it("noop: exit 0 with is_error false is ok", async () => {
    const s = setup("noop");
    expect(await run(s)).toEqual({ kind: "ok" });
  });

  it("keeps API credentials out of the child's environment, so billing stays on the subscription", async () => {
    const credentials = {
      ANTHROPIC_API_KEY: "sk-ant-test",
      ANTHROPIC_AUTH_TOKEN: "token-test",
      ANTHROPIC_BASE_URL: "https://proxy.example.test",
      CLAUDE_CODE_USE_BEDROCK: "1",
      CLAUDE_CODE_USE_VERTEX: "1",
    };
    const s = setup("noop", { ...credentials, OTHER_VAR_KEPT: "yes" });
    expect(await run(s)).toEqual({ kind: "ok" });
    const first = logLines(s).find((l) => "argv" in l);
    expect(first?.credentialEnv).toEqual({});
    expect(first?.otherVar).toBe("yes");
  });

  it("limited: a usage-limit message waits one hour", async () => {
    const s = setup("limited");
    const before = Date.now();
    const out = await run(s);
    expect(out.kind).toBe("limited");
    if (out.kind !== "limited") return;
    expect(out.retryAt.getTime() - before).toBeGreaterThan(HOUR - 5_000);
    expect(out.retryAt.getTime() - before).toBeLessThan(HOUR + 60_000);
  });

  it("limited: a reset time in the output is used", async () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600;
    const s = setup("limited", { FAKE_CLAUDE_RESETS_AT: String(resetsAt) });
    const out = await run(s);
    expect(out).toEqual({ kind: "limited", retryAt: new Date(resetsAt * 1000) });
  });

  it("logged_out: waits six hours", async () => {
    const s = setup("logged_out");
    const before = Date.now();
    const out = await run(s);
    expect(out.kind).toBe("not_logged_in");
    if (out.kind !== "not_logged_in") return;
    expect(out.retryAt.getTime() - before).toBeGreaterThan(6 * HOUR - 5_000);
    expect(out.retryAt.getTime() - before).toBeLessThan(6 * HOUR + 60_000);
  });

  it("error: any other failure carries its message", async () => {
    const s = setup("error");
    const out = await run(s);
    expect(out).toMatchObject({ kind: "error" });
    expect(out.kind === "error" && out.message).toMatch(/selected model/);
  });

  it("a KEPLER_CLAUDE_BIN that does not exist is not_installed, and nothing else is tried", async () => {
    const s = setup("noop", { KEPLER_CLAUDE_BIN: join(freshDataDir(), "no-such-claude.mjs") });
    const out = await run(s);
    expect(out.kind).toBe("not_installed");
    expect(logLines(s)).toEqual([]);
  });

  it("a program that cannot be started (ENOENT) is not_installed", async () => {
    const s = setup("noop");
    const out = await spawnClaude({
      bin: { command: join(freshDataDir(), "gone.exe"), prefixArgs: [] },
      args: [],
      cwd: s.cwd,
      env: s.env,
      stdin: "x",
      timeoutMs: 20_000,
    });
    expect(out.outcome.kind).toBe("not_installed");
  });

  it("hang: is killed after timeoutMs and reported as an error", async () => {
    const s = setup("hang");
    const started = Date.now();
    const out = await run(s, 1_500);
    const took = Date.now() - started;
    expect(out).toMatchObject({ kind: "error" });
    expect(out.kind === "error" && out.message).toMatch(/timed out/);
    expect(took).toBeGreaterThanOrEqual(1_400);
    expect(took).toBeLessThan(15_000);
  });
});

describe("spawnClaude", () => {
  it("sends the prompt on stdin and marks the child KEPLER_SUMMARIZER=1 so hooks stay silent", async () => {
    const s = setup("noop");
    await run(s);
    const first = logLines(s)[0];
    expect(first?.stdin).toBe("the prompt\nsecond line");
    expect(first?.summarizerEnv).toBe("1");
  });

  it("refuses a .cmd launcher, without naming config.json", () => {
    const bin = { command: "cmd.exe", prefixArgs: ["/c", "C:\\x\\claude.cmd"] };
    expect(cmdShimRefusal(bin)).toEqual({
      kind: "error",
      message: "Claude Code can't be started from its .cmd file. Choose claude.exe in Settings.",
    });
    expect(cmdShimRefusal({ command: "claude.exe", prefixArgs: [] })).toBeNull();
  });
});

describe("classifyOutput", () => {
  const now = new Date("2026-12-03T10:00:00Z");
  const json = (o: object) => JSON.stringify(o);

  it("exit 0 and is_error false is ok", () => {
    expect(
      classifyOutput({ exitCode: 0, stdout: json({ is_error: false }), stderr: "", now }),
    ).toEqual({ kind: "ok" });
  });

  it("api_error no_credential or a /login hint is not_logged_in", () => {
    const sixHours = new Date(now.getTime() + 6 * HOUR);
    expect(
      classifyOutput({
        exitCode: 1,
        stdout: json({ is_error: true, api_error: "no_credential", result: "x" }),
        stderr: "",
        now,
      }),
    ).toEqual({ kind: "not_logged_in", retryAt: sixHours });
    expect(
      classifyOutput({
        exitCode: 1,
        stdout: json({ is_error: true, result: "Not logged in · Please run /login" }),
        stderr: "",
        now,
      }),
    ).toEqual({ kind: "not_logged_in", retryAt: sixHours });
  });

  it("api_error rate_limit and limit texts are limited, with resetsAt when given", () => {
    const hourLater = new Date(now.getTime() + HOUR);
    expect(
      classifyOutput({
        exitCode: 1,
        stdout: json({ is_error: true, api_error: "rate_limit", result: "slow down" }),
        stderr: "",
        now,
      }),
    ).toEqual({ kind: "limited", retryAt: hourLater });
    for (const result of [
      "You have reached your weekly usage limit",
      "Limit reached",
      "rate limit hit",
    ]) {
      expect(
        classifyOutput({ exitCode: 1, stdout: json({ is_error: true, result }), stderr: "", now })
          .kind,
      ).toBe("limited");
    }
    const resetsAt = Math.floor(now.getTime() / 1000) + 7200;
    expect(
      classifyOutput({
        exitCode: 1,
        stdout: json({ is_error: true, result: "usage limit", rate_limit_info: { resetsAt } }),
        stderr: "",
        now,
      }),
    ).toEqual({ kind: "limited", retryAt: new Date(resetsAt * 1000) });
  });

  it("a reset time in the past or unparseable falls back to one hour", () => {
    const hourLater = new Date(now.getTime() + HOUR);
    for (const resetsAt of [1, "soon", null]) {
      expect(
        classifyOutput({
          exitCode: 1,
          stdout: json({ is_error: true, result: "usage limit", resetsAt }),
          stderr: "",
          now,
        }),
      ).toEqual({ kind: "limited", retryAt: hourLater });
    }
  });

  it("any other failure is an error with a message", () => {
    expect(
      classifyOutput({
        exitCode: 1,
        stdout: json({ is_error: true, result: "boom" }),
        stderr: "",
        now,
      }),
    ).toEqual({ kind: "error", message: "boom" });
    expect(classifyOutput({ exitCode: 1, stdout: "", stderr: "it broke", now })).toMatchObject({
      kind: "error",
      message: expect.stringContaining("it broke"),
    });
    expect(classifyOutput({ exitCode: 0, stdout: "not json", stderr: "", now }).kind).toBe("error");
    expect(
      classifyOutput({ exitCode: 1, stdout: json({ is_error: false }), stderr: "", now }).kind,
    ).toBe("error");
  });

  it("a network error is a wait (offline), never a usage limit; other text stays an error (G-5)", () => {
    const kind = (result: string) =>
      classifyOutput({ exitCode: 1, stdout: json({ is_error: true, result }), stderr: "", now })
        .kind;
    expect(kind("API Error: read ECONNRESET")).toBe("offline");
    expect(kind("API Error: Connection error.")).toBe("offline");
    expect(kind("getaddrinfo ENOTFOUND api.anthropic.com")).toBe("offline");
    expect(kind("socket hang up (connection reset by peer)")).toBe("error");
    expect(kind("Request failed, resets the stream")).toBe("error");
    expect(
      classifyOutput({ exitCode: 1, stdout: "", stderr: "TypeError: fetch failed", now }).kind,
    ).toBe("offline");
  });

  it("reads the reset time after 'limit reached|<epoch>'", () => {
    const resetsAt = Math.floor(now.getTime() / 1000) + 5 * 3600;
    expect(
      classifyOutput({
        exitCode: 1,
        stdout: json({ is_error: true, result: `Claude AI usage limit reached|${resetsAt}` }),
        stderr: "",
        now,
      }),
    ).toEqual({ kind: "limited", retryAt: new Date(resetsAt * 1000) });
  });

  it("exit 0 needs a result object: {} and unrelated JSON are errors", () => {
    for (const stdout of ["{}", json({ hello: "world" }), "[]"]) {
      expect(classifyOutput({ exitCode: 0, stdout, stderr: "", now }).kind).toBe("error");
    }
    expect(
      classifyOutput({
        exitCode: 0,
        stdout: json({ type: "result", result: "x" }),
        stderr: "",
        now,
      }),
    ).toEqual({ kind: "ok" });
  });

  it("does not look at subtype, which is always success", () => {
    expect(
      classifyOutput({
        exitCode: 1,
        stdout: json({ is_error: true, subtype: "success", result: "boom" }),
        stderr: "",
        now,
      }).kind,
    ).toBe("error");
  });
});
