import type { SessionRowView } from "@kepler/backend/protocol";
import { describe, expect, it } from "vitest";
import { buildList } from "../src/renderer/src/sheets/sessions/list-model";
import { resumeCommand } from "../src/renderer/src/sheets/sessions/ReadingPane";
import {
  baseName,
  parseSteps,
  splitTarget,
  stepsSentence,
} from "../src/renderer/src/sheets/sessions/tool-steps";

describe("tool steps", () => {
  it("pairs each call with its result, and marks a failed one", () => {
    expect(
      parseSteps([
        "→ Read(src/app/main.ts)",
        "← 120 lines",
        "→ Bash(pnpm test)",
        "← error: 1 failed",
        "→ mcp__kepler__memory_save(Decision: one accent)",
      ]),
    ).toEqual([
      { name: "Read", args: "src/app/main.ts", result: "120 lines", failed: false },
      { name: "Bash", args: "pnpm test", result: "1 failed", failed: true },
      { name: "memory_save", args: "Decision: one accent", result: "", failed: false },
    ]);
  });

  it("pairs the results of calls made together in order", () => {
    expect(parseSteps(["→ Read(a.ts)", "→ Grep(x)", "← 8 lines", "← 2 matches"])).toEqual([
      { name: "Read", args: "a.ts", result: "8 lines", failed: false },
      { name: "Grep", args: "x", result: "2 matches", failed: false },
    ]);
  });

  it("keeps a result whose call was on the page before as a step of its own", () => {
    expect(parseSteps(["← done"])).toEqual([{ name: "", args: "", result: "done", failed: false }]);
  });

  it("says a run in one sentence, each tool once in the order first used", () => {
    const steps = parseSteps([
      "→ Read(a.ts)",
      "→ Grep(foo)",
      "→ Read(b.ts)",
      "→ Bash(pnpm lint)",
      "→ mcp__plugin_kepler_kepler__memory_save(x)",
    ]);
    expect(stepsSentence(steps)).toBe(
      "Read 2 files, searched once, ran 1 command and saved a memory to Memento",
    );
    expect(stepsSentence(parseSteps(["→ Grep(a)", "→ Grep(b)"]))).toBe("Searched twice");
    expect(stepsSentence(parseSteps(["→ Frobnicate(a)"]))).toBe("Used Frobnicate once");
  });

  it("drops an MCP prefix from a tool's name", () => {
    expect(baseName("mcp__kepler__memory_save")).toBe("memory_save");
    expect(baseName("mcp__plugin_kepler_kepler__doc_read")).toBe("doc_read");
    expect(baseName("Read")).toBe("Read");
  });

  it("splits a file's folder from its name, so the name is what stays whole", () => {
    const [read, grep] = parseSteps(["→ Read(apps/desktop/src/x.ts)", "→ Grep(TODO)"]);
    expect(splitTarget(read as never)).toEqual({ lead: "apps/desktop/src/", main: "x.ts" });
    expect(splitTarget(grep as never)).toEqual({ lead: "", main: "TODO" });
  });
});

describe("the resume command", () => {
  const row = (over: Partial<SessionRowView>) =>
    ({ id: "abc", client: "claude-code", cwd: "C:\\work", ...over }) as SessionRowView;

  it("is offered for Claude Code and Codex sessions Kepler captured", () => {
    expect(resumeCommand(row({}))).toBe("claude --resume abc");
    expect(resumeCommand(row({ client: "codex" }))).toBe("codex resume abc");
  });

  it("is not offered when the id is Kepler's own or the agent has no resume", () => {
    // Saved through Kepler's tools: no folder, and the id is one Kepler made.
    expect(resumeCommand(row({ cwd: null }))).toBeNull();
    expect(resumeCommand(row({ parentSessionId: "root" }))).toBeNull();
    expect(resumeCommand(row({ client: "claude-desktop" }))).toBeNull();
    expect(resumeCommand(row({ client: "cursor" }))).toBeNull();
  });
});

describe("the list's lines", () => {
  const s = (id: string, startedAt: Date) =>
    ({
      id,
      client: "claude-code",
      projectId: null,
      cwd: null,
      title: id,
      startedAt: startedAt.toISOString(),
      endedAt: null,
      summaryMemoryId: null,
      archived: false,
      summarized: true,
      summaryState: "summarized",
    }) as SessionRowView;
  const now = new Date(2026, 11, 3, 12, 0);
  const sessions = [s("a", new Date(2026, 11, 3, 9, 0)), s("b", new Date(2026, 11, 2, 9, 0))];

  it("keeps nested agents under the parent date and recovers from cycles", () => {
    const root = s("root", new Date(2026, 11, 2));
    const child = { ...s("child", now), parentSessionId: "root" };
    const leaf = { ...s("leaf", now), parentSessionId: "child" };
    const build = (list: SessionRowView[]) =>
      buildList(list, now, new Set(), new Set(["root", "child", "leaf"])).items.map((i) => i.key);
    expect(build([leaf, child, root])).toEqual(["group-yesterday", "root", "child", "leaf"]);
    expect(build([leaf, { ...child, parentSessionId: "leaf" }]).sort()).toEqual([
      "child",
      "group-today",
      "leaf",
    ]);
  });

  it("puts a heading before each group, and leaves a closed group's rows out", () => {
    const open = buildList(sessions, now, new Set(), new Set());
    expect(open.items.map((i) => i.key)).toEqual(["group-today", "a", "group-yesterday", "b"]);
    const closed = buildList(sessions, now, new Set(["today"]), new Set());
    expect(closed.items.map((i) => i.key)).toEqual(["group-today", "group-yesterday", "b"]);
    // A closed group's rows can still be shown in the pane.
    expect(closed.rows.has("a")).toBe(true);
  });
});

describe("runs split by the agent's text", () => {
  it("gives a result back to the run whose call was waiting for it", async () => {
    const { joinRuns } = await import("../src/renderer/src/sheets/sessions/TranscriptView");
    const { parseTranscript } = await import("../src/renderer/src/sheets/transcript-model");
    const joined = joinRuns(
      parseTranscript("→ memory_save(x)\nClaude: Saved it.\n← saved\nUser: thanks"),
    );
    expect(joined.map((j) => j.block.type)).toEqual(["tools", "claude", "user"]);
    const run = joined[0]?.block;
    expect(run?.type === "tools" && parseSteps(run.steps)).toEqual([
      { name: "memory_save", args: "x", result: "saved", failed: false },
    ]);
  });
});
