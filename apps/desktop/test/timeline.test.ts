import type { SessionView } from "@kepler/backend/protocol";
import { describe, expect, it } from "vitest";
import {
  filterSessions,
  flatten,
  formatLength,
  groupByDay,
  sessionStatus,
} from "../src/renderer/src/sheets/timeline";
import { parseTranscript } from "../src/renderer/src/sheets/transcript-model";

/** A session that started at this local time (the Date constructor reads local time). */
function at(id: string, when: Date, over: Partial<SessionView> = {}): SessionView {
  return {
    id,
    client: "claude-code",
    projectId: null,
    cwd: null,
    title: `Session ${id}`,
    startedAt: when.toISOString(),
    endedAt: null,
    summaryMemoryId: null,
    archived: false,
    summarized: false,
    summaryState: "not_summarized",
    ...over,
  };
}

// 2 December 2026 is a Wednesday.
describe("groupByDay", () => {
  it("labels today and yesterday in local time across midnight", () => {
    const now = new Date(2026, 11, 3, 0, 5); // Thursday 3 December, five past midnight
    const justBefore = at("a", new Date(2026, 11, 2, 23, 55));
    const justAfter = at("b", new Date(2026, 11, 3, 0, 1));
    const earlier = at("c", new Date(2026, 11, 2, 8, 0));
    const groups = groupByDay([justAfter, justBefore, earlier], now, "en-GB");
    expect(groups.map((g) => g.label)).toEqual(["Today", "Yesterday"]);
    expect(groups[0]?.sessions.map((s) => s.id)).toEqual(["b"]);
    expect(groups[1]?.sessions.map((s) => s.id)).toEqual(["a", "c"]);
  });

  it("moves on at midnight: the same session is today, then yesterday", () => {
    const session = at("a", new Date(2026, 11, 2, 23, 55));
    expect(groupByDay([session], new Date(2026, 11, 2, 23, 59), "en-GB")[0]?.label).toBe("Today");
    expect(groupByDay([session], new Date(2026, 11, 3, 0, 0), "en-GB")[0]?.label).toBe("Yesterday");
    expect(groupByDay([session], new Date(2026, 11, 4, 0, 0), "en-GB")[0]?.label).toMatch(
      /^Wednesday,? 2 December$/,
    );
  });

  it("calls yesterday by calendar day across the month and the year", () => {
    const now = new Date(2027, 0, 1, 9, 0);
    const groups = groupByDay([at("a", new Date(2026, 11, 31, 22, 0))], now, "en-GB");
    expect(groups[0]?.label).toBe("Yesterday");
  });

  it("adds the year to a day in another year", () => {
    const now = new Date(2027, 5, 1, 9, 0);
    const label = groupByDay([at("a", new Date(2026, 11, 2, 10, 0))], now, "en-GB")[0]?.label;
    expect(label).toMatch(/^Wednesday,? 2 December 2026$/);
  });

  it("keys a day by its local date", () => {
    const groups = groupByDay([at("a", new Date(2026, 11, 2, 23, 59))], new Date(2026, 11, 3));
    expect(groups[0]?.day).toBe("2026-12-02");
  });

  it("keeps newest first even when the input is not sorted", () => {
    const now = new Date(2026, 11, 3, 12, 0);
    const groups = groupByDay(
      [at("old", new Date(2026, 11, 1, 9, 0)), at("new", new Date(2026, 11, 3, 9, 0))],
      now,
    );
    expect(groups.map((g) => g.sessions[0]?.id)).toEqual(["new", "old"]);
  });
});

describe("flatten", () => {
  it("puts a heading before each day's sessions", () => {
    const now = new Date(2026, 11, 3, 12, 0);
    const items = flatten(
      groupByDay(
        [
          at("a", new Date(2026, 11, 3, 9, 0)),
          at("b", new Date(2026, 11, 3, 8, 0)),
          at("c", new Date(2026, 11, 2, 8, 0)),
        ],
        now,
      ),
    );
    expect(items.map((i) => (i.type === "day" ? i.label : i.session.id))).toEqual([
      "Today",
      "a",
      "b",
      "Yesterday",
      "c",
    ]);
  });
});

describe("sessionStatus", () => {
  const state = (summaryState: SessionView["summaryState"]) =>
    sessionStatus(at("a", new Date(), { summaryState }));
  it("maps the host's states to the five the page speaks", () => {
    expect(state("summarized")).toBe("summarized");
    expect(state("not_summarized")).toBe("not_summarized");
    expect(state("failed")).toBe("failed");
    expect(state("waiting_for_claude")).toBe("waiting_for_claude");
    expect(state("queued")).toBe("queued");
    expect(state("running")).toBe("queued");
  });
});

describe("filterSessions", () => {
  const rows = [
    at("a", new Date(2026, 11, 3), { projectId: "p1" }),
    at("b", new Date(2026, 11, 3), { projectId: null, client: "claude-desktop" }),
    at("c", new Date(2026, 11, 3), { archived: true }),
  ];
  it("filters by client, by project and by About me", () => {
    expect(filterSessions(rows, { client: "claude-desktop" }).map((s) => s.id)).toEqual(["b"]);
    expect(filterSessions(rows, { project: "p1" }).map((s) => s.id)).toEqual(["a"]);
    expect(filterSessions(rows, { project: null }).map((s) => s.id)).toEqual(["b", "c"]);
    expect(filterSessions(rows, {}).length).toBe(3);
  });
  it("shows only archived ones, or only active ones", () => {
    expect(filterSessions(rows, { archived: true }).map((s) => s.id)).toEqual(["c"]);
    expect(filterSessions(rows, { archived: false }).map((s) => s.id)).toEqual(["a", "b"]);
  });
});

describe("formatLength", () => {
  const span = (minutes: number) =>
    formatLength(
      new Date(2026, 11, 3, 9, 0).toISOString(),
      new Date(2026, 11, 3, 9, minutes).toISOString(),
    );
  it("says minutes and hours, and nothing for no length", () => {
    expect(span(0)).toBeNull();
    expect(span(25)).toBe("25 min");
    expect(span(60)).toBe("1 h");
    expect(span(125)).toBe("2 h 5 min");
    expect(formatLength("2026-12-03T09:00:00.000Z", null)).toBeNull();
  });
});

describe("parseTranscript", () => {
  it("splits messages and folds each run of tool steps", () => {
    const text = [
      "User: fix the bug",
      "and be quick",
      "Claude: looking",
      "→ Read(a.ts)",
      "← const a = 1;",
      "→ Bash(pnpm test)",
      "← error: 2 failed",
      "Claude: done",
    ].join("\n");
    const blocks = parseTranscript(text);
    expect(blocks.map((b) => b.type)).toEqual(["user", "claude", "tools", "claude"]);
    expect(blocks[0]).toMatchObject({ type: "user", text: "fix the bug\nand be quick" });
    const tools = blocks[2];
    expect(tools?.type === "tools" && tools.steps).toHaveLength(4);
    expect(tools?.type === "tools" && tools.names).toEqual(["Read", "Bash"]);
  });

  it("marks cut text and earlier conversation as notes", () => {
    const blocks = parseTranscript("User: hi\n[… 500 characters omitted …]\nClaude: hello");
    expect(blocks.map((b) => b.type)).toEqual(["user", "note", "claude"]);
  });

  it("reads a message that a page boundary cut in two", () => {
    const first = "User: a long\nmessage that was cu";
    const second = "t here\nClaude: ok";
    const blocks = parseTranscript(first + second);
    expect(blocks[0]).toMatchObject({ type: "user", text: "a long\nmessage that was cut here" });
  });
});
