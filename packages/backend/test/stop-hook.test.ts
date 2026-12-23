import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { stopHook } from "../src/hook/stop.js";
import { runKepler } from "./cli.js";
import { freshDataDir } from "./helpers.js";

const user = (content: unknown, more = {}) => ({ type: "user", message: { content }, ...more });
const use = (name: string, input = {}) => ({
  type: "assistant",
  message: { content: [{ type: "tool_use", name, input }] },
});
const result = user([{ type: "tool_result", content: "ok" }]);

function transcript(...entries: object[]): string {
  const file = join(freshDataDir(), "t.jsonl");
  writeFileSync(file, `${entries.map((e) => JSON.stringify(e)).join("\n")}\n{"type":"assis`);
  return file;
}

it.each([
  ["an edit", [use("Edit"), result, use("Read"), result]],
  ["a commit", [use("Bash", { command: "cd x && git commit -m y" }), result]],
  ["a subagent", [use("Agent"), result]],
])("asks for a handoff update after a turn with %s", (_name, turn) => {
  const out = stopHook({ transcript_path: transcript(user("Do it"), ...turn) }, {});
  expect(JSON.parse(out).hookSpecificOutput).toEqual({
    hookEventName: "Stop",
    additionalContext: expect.stringContaining("handoff_update"),
  });
});

it("lets a turn that changed nothing end, whatever earlier turns did", () => {
  const file = transcript(user("Do it"), use("Edit"), result, user("Thanks"), use("Read"), result);
  expect(stopHook({ transcript_path: file }, {})).toBe("");
});

it("never continues a turn twice, answers a script, or fails", () => {
  const transcript_path = transcript(user("Do it"), use("Edit"));
  expect(stopHook({ transcript_path, stop_hook_active: true }, {})).toBe("");
  expect(stopHook({ transcript_path }, { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" })).toBe("");
  expect(stopHook({ transcript_path }, { KEPLER_SUMMARIZER: "1" })).toBe("");
  expect(stopHook({ transcript_path: "C:/nowhere/x.jsonl" }, {})).toBe("");
});

it("runs as `kepler hook stop`", () => {
  const run = (stdin: string) =>
    runKepler(["hook", "stop"], {
      dataDir: freshDataDir(),
      stdin,
      env: { CLAUDE_CODE_ENTRYPOINT: "cli", KEPLER_SUMMARIZER: "" },
    });
  const file = transcript(user("Do it"), use("Write"));
  expect(run(JSON.stringify({ transcript_path: file })).stdout).toContain("handoff_update");
  expect(run("not json")).toMatchObject({ code: 0, stdout: "", stderr: "" });
});
