import { describe, expect, it } from "vitest";
import {
  addedSeries,
  agentOf,
  agentStats,
  chartTop,
  clientsById,
  kindCounts,
  sumRange,
} from "../src/renderer/src/sheets/project-stats";

// Noon on 11 December 2026, local time.
const NOW = new Date(2026, 11, 11, 12);
const at = (daysAgo: number, hour = 10) => new Date(2026, 11, 11 - daysAgo, hour).toISOString();

const row = (
  daysAgo: number,
  source: "claude-code" | "claude-desktop" | "codex" | "summarizer" | "user",
  sessionId: string | null = null,
) => ({
  source,
  sessionId,
  createdAt: at(daysAgo),
  updatedAt: at(daysAgo),
});

describe("agentOf", () => {
  const clients = clientsById([{ id: "s-codex", client: "codex" }]);
  it("names the agent that saved it, and You for the person", () => {
    expect(agentOf(row(0, "claude-desktop"), clients)).toBe("claude-desktop");
    expect(agentOf(row(0, "user"), clients)).toBe("you");
  });
  it("gives a summary to its session's client, or Claude Code without a session", () => {
    expect(agentOf(row(0, "summarizer", "s-codex"), clients)).toBe("codex");
    expect(agentOf(row(0, "summarizer"), clients)).toBe("claude-code");
  });
});

describe("addedSeries", () => {
  const rows = [
    row(0, "claude-code"),
    row(0, "codex"),
    row(6, "claude-desktop"),
    row(7, "claude-code"),
    row(40, "user"),
  ];
  it("is daily for 7 days, oldest first, today last", () => {
    const series = addedSeries(rows, new Map(), 7, NOW);
    expect(series).toHaveLength(7);
    expect(series[6]?.total).toBe(2);
    expect(series[6]?.counts).toEqual({ "claude-code": 1, "claude-desktop": 0, codex: 1 });
    expect(series[0]?.total).toBe(1); // six days ago
    expect(series[0]?.from.getDate()).toBe(5);
  });
  it("is weekly for 90 days: 13 bars, the newest one shorter", () => {
    const series = addedSeries(rows, new Map(), 90, NOW);
    expect(series).toHaveLength(13);
    expect(series.at(-1)?.days).toBe(6);
    expect(series.reduce((n, b) => n + b.total, 0)).toBe(4); // You is not stacked
  });
  it("counts a memory saved just after midnight on its own local day", () => {
    const late = {
      source: "claude-code" as const,
      sessionId: null,
      createdAt: new Date(2026, 11, 11, 0, 30).toISOString(),
    };
    expect(addedSeries([late], new Map(), 7, NOW)[6]?.total).toBe(1);
  });
});

describe("totals", () => {
  const rows = [row(1, "claude-code"), row(8, "claude-code"), row(9, "user")];
  it("sums a period and the one before it", () => {
    expect(sumRange(rows, 7, NOW)).toBe(1);
    expect(sumRange(rows, 7, NOW, 1)).toBe(2);
  });
  it("keeps the chart's gridlines on whole numbers", () => {
    expect([0, 3, 4, 5, 13].map(chartTop)).toEqual([4, 4, 4, 8, 16]);
  });
});

describe("agentStats and kindCounts", () => {
  it("counts memories and sessions per agent, busiest first", () => {
    const stats = agentStats(
      [row(0, "claude-code"), row(1, "claude-code"), row(2, "user")],
      [{ id: "a", client: "codex", startedAt: at(3) }],
    );
    expect(stats.map((s) => [s.agent, s.memories, s.sessions])).toEqual([
      ["claude-code", 2, 0],
      ["you", 1, 0],
      ["codex", 0, 1],
    ]);
  });
  it("orders kinds by count", () => {
    expect(kindCounts([{ kind: "fact" }, { kind: "note" }, { kind: "fact" }])).toEqual([
      { kind: "fact", count: 2 },
      { kind: "note", count: 1 },
    ]);
  });
});
