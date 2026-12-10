import { describe, expect, it } from "vitest";
import {
  firstUnusedRamp,
  sinceLabel,
  sortForTiles,
  statsByProject,
  swatchSize,
  tileSize,
} from "../src/renderer/src/sheets/projects-model";

describe("projects model", () => {
  it("counts memories and sessions per project and takes the newest activity", () => {
    const stats = statsByProject(
      [
        { projectId: "a", updatedAt: "2026-12-01T00:00:00.000Z" },
        { projectId: "a", updatedAt: "2026-12-03T00:00:00.000Z" },
        { projectId: null, updatedAt: "2026-11-01T00:00:00.000Z" },
      ],
      [
        { projectId: "a", startedAt: "2026-12-04T00:00:00.000Z", endedAt: null },
        { projectId: null, startedAt: "2026-12-05T00:00:00.000Z", endedAt: null },
      ],
    );
    expect(stats.get("a")).toEqual({
      memories: 2,
      sessions: 1,
      lastActivity: "2026-12-04T00:00:00.000Z",
    });
    // About me is memories only: an unfiled session is not its.
    expect(stats.get(null)).toEqual({
      memories: 1,
      sessions: 0,
      lastActivity: "2026-11-01T00:00:00.000Z",
    });
  });

  it("sizes tiles by the log of the memory count, so tiers differ but never explode", () => {
    expect([0, 3, 10, 40, 500].map(tileSize)).toEqual([1, 1, 2, 3, 3]);
    expect(swatchSize(0)).toBe(36);
    expect(swatchSize(10)).toBeGreaterThan(swatchSize(1));
    expect(swatchSize(1_000_000)).toBe(84);
  });

  it("sorts the biggest first and ties by name", () => {
    const sorted = sortForTiles([
      { name: "b", memoryCount: 2 },
      { name: "a", memoryCount: 2 },
      { name: "c", memoryCount: 9 },
    ]);
    expect(sorted.map((p) => p.name)).toEqual(["c", "a", "b"]);
  });

  it("finds the first ramp no active project uses, and none when all are used", () => {
    expect(firstUnusedRamp([])).toBe("slate-blue");
    expect(
      firstUnusedRamp([
        { color: "slate-blue", archived: false },
        { color: "sage", archived: true },
      ]),
    ).toBe("sage");
    const all = (
      [
        "slate-blue",
        "sage",
        "mauve",
        "steel-teal",
        "dusty-rose",
        "iris",
        "deep-ocean",
        "plum",
        "moss",
        "glacier",
      ] as const
    ).map((color) => ({ color, archived: false }));
    expect(firstUnusedRamp(all)).toBeNull();
  });

  it("says when something last happened in words, then a date", () => {
    const now = Date.parse("2026-12-04T15:00:00");
    expect(sinceLabel("2026-12-04T01:00:00", now)).toBe("today");
    expect(sinceLabel("2026-12-03T23:00:00", now)).toBe("yesterday");
    expect(sinceLabel("2026-12-01T10:00:00", now)).toBe("3 days ago");
    expect(sinceLabel("2026-11-02T10:00:00", now)).toMatch(/\d/);
  });
});
