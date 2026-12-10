// The home screen's legend and latest saves (HomeOverlay.tsx): what each body is, in orbit order,
// and what was saved in the last day.
import type { SpaceScene } from "@kepler/backend/protocol";
import { describe, expect, it } from "vitest";
import { latestSaves, legendRows, NEW_FOR_MS } from "../src/renderer/src/space/HomeOverlay";

const now = Date.parse("2026-12-07T12:00:00Z");
const ago = (ms: number) => new Date(now - ms).toISOString();
const hour = 60 * 60 * 1000;

const scene = {
  sun: { memoryCount: 5, lastActiveAt: ago(3 * hour) },
  planets: [
    { projectId: "far", name: "Far", ramp: "sage", orbit: 2, memoryCount: 9, lastActiveAt: null },
    {
      projectId: "near",
      name: "Near",
      ramp: "iris",
      orbit: 1,
      memoryCount: 3,
      lastActiveAt: ago(2 * hour),
    },
  ],
  moons: [
    { id: "a", projectId: "near", title: "A", createdAt: ago(2 * hour) },
    { id: "b", projectId: null, title: "B", createdAt: ago(1 * hour) },
    { id: "c", projectId: "near", title: "C", createdAt: ago(NEW_FOR_MS + hour) },
    { id: "d", projectId: "near", title: "D", createdAt: ago(5 * hour) },
  ],
} as unknown as SpaceScene;

describe("legendRows", () => {
  it("lists About me first, then the planets from the sun outward", () => {
    expect(legendRows(scene, now).map((r) => r.id)).toEqual(["sun", "near", "far"]);
  });

  it("counts what is new today per body, and nothing older than a day", () => {
    const rows = legendRows(scene, now);
    expect(rows.map((r) => r.newToday)).toEqual([1, 2, 0]);
    expect(rows.map((r) => r.memories)).toEqual([5, 3, 9]);
  });
});

describe("latestSaves", () => {
  it("keeps the last day's memories, newest first", () => {
    expect(latestSaves(scene, now).map((m) => m.id)).toEqual(["b", "a", "d"]);
  });
});
