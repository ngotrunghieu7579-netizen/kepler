import type { SessionView } from "@kepler/backend/protocol";
import { describe, expect, it } from "vitest";
import {
  filterSessions,
  flatten,
  formatLength,
  groupByDay,
  groupByPeriod,
  lastActive,
  rowWhen,
  sessionStatus,
  startOfWeek,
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
    // Claude Code and Claude Desktop are one agent: either id finds both.
    expect(filterSessions(rows, { client: "claude-desktop" }).map((s) => s.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(filterSessions(rows, { client: "claude-code" }).map((s) => s.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(filterSessions(rows, { client: "codex" })).toEqual([]);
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

describe("groupByPeriod (the Sessions sheet's groups)", () => {
  const labels = (now: Date, dates: Date[]) =>
    groupByPeriod(
      dates.map((d, i) => at(`s${i}`, d)),
      now,
      "en-GB",
    ).map((g) => [g.label, g.sessions.map((s) => s.id).join(",")]);

  it("starts the calendar week on Monday", () => {
    // Sunday 6 December 2026: the week began on Monday 30 November.
    expect(startOfWeek(new Date(2026, 11, 6, 23, 0))).toEqual(new Date(2026, 10, 30));
    expect(startOfWeek(new Date(2026, 10, 30, 0, 5))).toEqual(new Date(2026, 10, 30));
  });

  it("says Earlier this week from Monday, and Last week for the calendar week before", () => {
    // Thursday 3 December 2026.
    const now = new Date(2026, 11, 3, 12, 0);
    expect(
      labels(now, [
        new Date(2026, 11, 3, 9, 0), // today
        new Date(2026, 11, 2, 9, 0), // yesterday
        new Date(2026, 10, 30, 9, 0), // Monday: this week
        new Date(2026, 10, 29, 23, 0), // Sunday, four days ago: last week, not "this week"
        new Date(2026, 10, 23, 9, 0), // last week's Monday
        new Date(2026, 10, 22, 9, 0), // before it: the month
      ]),
    ).toEqual([
      ["Today", "s0"],
      ["Yesterday", "s1"],
      ["Earlier this week", "s2"],
      ["Last week", "s3,s4"],
      ["November", "s5"],
    ]);
  });

  it("on a Monday, yesterday is Yesterday, not Last week", () => {
    const monday = new Date(2026, 11, 7, 8, 0);
    expect(labels(monday, [new Date(2026, 11, 6, 20, 0), new Date(2026, 11, 5, 20, 0)])).toEqual([
      ["Yesterday", "s0"],
      ["Last week", "s1"],
    ]);
  });

  it("names a month in another year with its year, across the year's end", () => {
    // Friday 1 January 2027: last week runs from Monday 21 December 2026.
    const now = new Date(2027, 0, 1, 10, 0);
    expect(
      labels(now, [
        new Date(2026, 11, 31, 22, 0), // yesterday, in the old year
        new Date(2026, 11, 28, 9, 0), // this week's Monday, in the old year
        new Date(2026, 11, 21, 9, 0), // last week
        new Date(2026, 11, 2, 9, 0), // December 2026
      ]),
    ).toEqual([
      ["Yesterday", "s0"],
      ["Earlier this week", "s1"],
      ["Last week", "s2"],
      ["December 2026", "s3"],
    ]);
  });

  it("keys months by year and month, so two Decembers stay apart", () => {
    const now = new Date(2026, 11, 20, 10, 0);
    const groups = groupByPeriod(
      [at("a", new Date(2026, 11, 1, 9, 0)), at("b", new Date(2025, 11, 1, 9, 0))],
      now,
      "en-GB",
    );
    expect(groups.map((g) => [g.key, g.label])).toEqual([
      ["2026-12", "December"],
      ["2025-12", "December 2025"],
    ]);
  });
});

describe("row and rail times", () => {
  const now = new Date(2026, 11, 3, 12, 0);

  it("a row says the time today and yesterday, else a short day", () => {
    expect(rowWhen(new Date(2026, 11, 3, 9, 5).toISOString(), now, "en-GB")).toBe("9:05");
    expect(rowWhen(new Date(2026, 11, 2, 21, 0).toISOString(), now, "en-GB")).toBe("21:00");
    expect(rowWhen(new Date(2026, 10, 30, 9, 0).toISOString(), now, "en-GB")).toBe("Mon 30 Nov");
    expect(rowWhen(new Date(2025, 10, 30, 9, 0).toISOString(), now, "en-GB")).toBe(
      "Sun, 30 Nov 2025",
    );
  });

  it("a project's last activity counts calendar days", () => {
    expect(lastActive(new Date(2026, 11, 3, 11, 50).toISOString(), now)).toBe("10 min ago");
    expect(lastActive(new Date(2026, 11, 3, 9, 0).toISOString(), now)).toBe("3 h ago");
    // 13 hours ago, but on yesterday's date.
    expect(lastActive(new Date(2026, 11, 2, 23, 0).toISOString(), now)).toBe("Yesterday");
    expect(lastActive(new Date(2026, 10, 29, 9, 0).toISOString(), now)).toBe("4 days ago");
  });
});
