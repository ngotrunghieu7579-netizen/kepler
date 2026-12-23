// The Claude Code provider against the fake `claude`: a locked-down run in its own folder, and each
// way it can end.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { aiRunDir, claudeCodeProvider } from "../src/ai/claude-code.js";
import { freshDataDir } from "./helpers.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));

async function run(
  mode: string,
  result = "",
  extraEnv: Record<string, string> = {},
  timeoutMs?: number,
) {
  const dataDir = freshDataDir();
  const log = join(freshDataDir(), "fake.log");
  const env = {
    ...process.env,
    KEPLER_CLAUDE_BIN: FAKE,
    FAKE_CLAUDE_MODE: mode,
    FAKE_CLAUDE_RESULT: result,
    FAKE_CLAUDE_LOG: log,
    ...extraEnv,
  };
  const answer = await claudeCodeProvider({ env })({
    task: "sorting",
    system: "SYSTEM-TEXT",
    prompt: "PROMPT-TEXT",
    schema: { type: "object", required: ["a"] },
    maxOutput: 100,
    label: "x",
    model: "haiku",
    dataDir,
    ...(timeoutMs ? { timeoutMs } : {}),
  });
  const call = existsSync(log)
    ? JSON.parse(readFileSync(log, "utf8").split("\n")[0] as string)
    : null;
  return { answer, call, dataDir };
}

describe("the Claude Code provider", () => {
  it("runs locked down in one fixed folder, without API credentials, and cleans up", async () => {
    const { answer, call, dataDir } = await run("result", '```json\n{"a":1}\n```', {
      ANTHROPIC_API_KEY: "env-key",
    });
    expect(answer).toEqual({ kind: "ok", reply: { a: 1 }, usage: { input: 0, output: 0 } });
    const argv: string[] = call.argv;
    expect(argv.slice(0, 3)).toEqual(["-p", "--model", "haiku"]);
    expect(argv[argv.indexOf("--tools") + 1]).toBe("");
    for (const flag of ["--strict-mcp-config", "--no-session-persistence"])
      expect(argv).toContain(flag);
    expect(argv[argv.indexOf("--system-prompt") + 1]).toMatch(
      /SYSTEM-TEXT[\s\S]*"required":\["a"\]/,
    );
    expect(argv.join(" ")).not.toContain("PROMPT-TEXT");
    expect(call.stdin).toBe("PROMPT-TEXT");
    expect(call.mcpConfig).toEqual({ mcpServers: {} });
    expect(call.settings).toEqual({ disableAllHooks: true });
    expect(call.credentialEnv).toEqual({});
    expect(call.cwd.toLowerCase().endsWith(aiRunDir(dataDir).toLowerCase())).toBe(true);
    expect(readdirSync(aiRunDir(dataDir))).toEqual([]);
  });

  it.each([
    ["limited", "limited"],
    ["logged_out", "signed_out"],
    ["offline", "offline"],
  ])("%s waits as %s", async (mode, why) => {
    expect((await run(mode)).answer).toMatchObject({ kind: "not_ready", why });
  });

  it("a run that hangs is stopped and counts as a failed try", async () => {
    const { answer } = await run("hang", "", {}, 500);
    expect(answer).toEqual({
      kind: "failed",
      detail: "Claude Code took too long and was stopped.",
    });
  });

  it("claude not found waits as not installed", async () => {
    const { answer } = await run("result", "", {
      KEPLER_CLAUDE_BIN: join(freshDataDir(), "no.exe"),
    });
    expect(answer).toMatchObject({ kind: "not_ready", why: "not_installed" });
  });

  it("a failed run keeps the CLI's words out, and a reply that is not JSON is invalid", async () => {
    const failed = await run("error");
    expect(failed.answer).toEqual({
      kind: "failed",
      detail: "Claude Code could not complete the run.",
    });
    expect(readFileSync(join(failed.dataDir, "logs", "ai.log"), "utf8")).not.toContain(
      "not-a-model",
    );
    expect((await run("result", "Sure!")).answer).toMatchObject({ kind: "invalid" });
  });
});
