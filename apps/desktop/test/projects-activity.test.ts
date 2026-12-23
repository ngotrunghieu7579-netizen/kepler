import { describe, expect, it } from "vitest";
import { ago, dailyAdded, STRIP_DAYS } from "../src/renderer/src/sheets/projects/activity";

// A fixed noon, so "days ago" never depends on the time of day the tests run.
const NOW = new Date(2026, 11, 14, 12, 0, 0).getTime();
const at = (daysAgo: number, hour = 9) => new Date(2026, 11, 14 - daysAgo, hour).toISOString();

describe("dailyAdded", () => {
  it("counts memories per local day, oldest first, today last", () => {
    const rows = [
      { projectId: "a", createdAt: at(0), archived: false },
      { projectId: "a", createdAt: at(0, 23), archived: false },
      { projectId: "a", createdAt: at(3), archived: false },
      { projectId: null, createdAt: at(29), archived: false },
    ];
    const out = dailyAdded(rows, NOW);
    const a = out.get("a") ?? [];
    expect(a).toHaveLength(STRIP_DAYS);
    expect(a[STRIP_DAYS - 1]).toBe(2);
    expect(a[STRIP_DAYS - 4]).toBe(1);
    expect(a.reduce((x, y) => x + y, 0)).toBe(3);
    // About me is keyed by null; the 30th day back is the strip's first bar.
    expect(out.get(null)?.[0]).toBe(1);
  });

  it("leaves out older, future and archived memories", () => {
    const out = dailyAdded(
      [
        { projectId: "a", createdAt: at(30), archived: false },
        { projectId: "a", createdAt: at(-2), archived: false },
        { projectId: "a", createdAt: at(1), archived: true },
      ],
      NOW,
    );
    expect(out.size).toBe(0);
  });
});

describe("ago", () => {
  it("is short: today, yesterday, Nd ago, then a date", () => {
    expect(ago(at(0), NOW)).toBe("today");
    expect(ago(at(1), NOW)).toBe("yesterday");
    expect(ago(at(3), NOW)).toBe("3d ago");
    expect(ago(at(6), NOW)).toBe("6d ago");
    expect(ago(at(9), NOW)).not.toMatch(/ago|today/);
  });
});
