import type { SceneMoon, ScenePlanet } from "@kepler/backend/protocol";
import { describe, expect, it } from "vitest";
import {
  MOON_RADIUS,
  moonInstances,
  PINNED_SCALE,
  SIZE_SPREAD,
} from "../src/renderer/src/space/moon-data";

// What the moons are drawn from: the scene's own positions, nothing else (a fixed layout may
// replace placement by meaning later without touching the moons).

const planet = (projectId: string, x: number, z: number): ScenePlanet => ({
  projectId,
  name: projectId,
  ramp: "sage",
  surface: null,
  x,
  z,
  radius: 1,
  band: { inner: 1, outer: 2 },
  memoryCount: 1,
  description: "",
  orbit: 0,
  orbitRadius: 5,
  angle: 0,
  tier: 0,
  sessionCount: 0,
  lastActiveAt: "2026-12-01T00:00:00.000Z",
});
const moon = (id: string, over: Partial<SceneMoon> = {}): SceneMoon => ({
  id,
  projectId: "p",
  title: id,
  kind: "note",
  pinned: false,
  x: 5,
  z: -3,
  createdAt: "2026-12-01T00:00:00.000Z",
  ring: 0,
  ringKind: "note",
  slot: 0,
  slots: 1,
  ...over,
});

describe("moonInstances", () => {
  it("takes each moon's place from the scene, on the plane", () => {
    const set = moonInstances([planet("p", 4, -2)], [moon("a"), moon("b", { x: -1, z: 2 })]);
    expect(set.ids).toEqual(["a", "b"]);
    expect([...set.positions]).toEqual([5, 0, -3, -1, 0, 2]);
  });

  it("makes pinned moons larger, even the smallest pinned than the largest plain one", () => {
    const ids = Array.from({ length: 200 }, (_, i) => `m${i}`);
    const plain = moonInstances(
      [],
      ids.map((id) => moon(id)),
    );
    const pinned = moonInstances(
      [],
      ids.map((id) => moon(id, { pinned: true })),
    );
    expect(Math.min(...pinned.radii)).toBeGreaterThan(Math.max(...plain.radii));
    expect(PINNED_SCALE).toBe(1.45);
  });

  it("varies sizes a little, the same every time", () => {
    const ids = Array.from({ length: 200 }, (_, i) => `m${i}`);
    const radii = [
      ...moonInstances(
        [],
        ids.map((id) => moon(id)),
      ).radii,
    ];
    expect(Math.min(...radii)).toBeGreaterThanOrEqual(MOON_RADIUS * (1 - SIZE_SPREAD) - 1e-6);
    expect(Math.max(...radii)).toBeLessThanOrEqual(MOON_RADIUS * (1 + SIZE_SPREAD) + 1e-6);
    expect(Math.max(...radii) - Math.min(...radii)).toBeGreaterThan(MOON_RADIUS * SIZE_SPREAD);
    expect([
      ...moonInstances(
        [],
        ids.map((id) => moon(id)),
      ).radii,
    ]).toEqual(radii);
  });

  it("knows each moon's planet centre; About me and unknown projects fall back to the sun", () => {
    const set = moonInstances(
      [planet("p", 4, -2)],
      [moon("a"), moon("b", { projectId: null }), moon("c", { projectId: "gone" })],
    );
    expect([...set.centres]).toEqual([4, 0, -2, 0, 0, 0, 0, 0, 0]);
    expect(set.ramps).toEqual(["sage", null, null]);
  });
});
