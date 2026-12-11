// SP-4: a change of orbit pace (the innermost project archived, a planet's band growing) never
// moves a planet at once: each keeps its place and goes on at its new pace from there.
import { describe, expect, it } from "vitest";
import { createOrbitClock, orbitRate } from "../src/renderer/src/space/orbit-motion";

describe("the orbit clock", () => {
  it("keeps every planet where it is when the paces change", () => {
    const clock = createOrbitClock();
    clock.setPlanets([
      { projectId: "inner", orbitRadius: 4 },
      { projectId: "mid", orbitRadius: 8 },
      { projectId: "outer", orbitRadius: 12 },
    ]);
    clock.advance(3600);
    const before = { mid: clock.angle("mid"), outer: clock.angle("outer") };
    // The innermost project is archived: every pace is measured from the next orbit now.
    clock.setPlanets([
      { projectId: "mid", orbitRadius: 8 },
      { projectId: "outer", orbitRadius: 12 },
    ]);
    expect(clock.angle("mid")).toBeCloseTo(before.mid, 9);
    expect(clock.angle("outer")).toBeCloseTo(before.outer, 9);
    // And it goes on at the new pace.
    clock.advance(10);
    expect(clock.angle("mid")).toBeCloseTo(before.mid + 10 * orbitRate(8, 8), 9);
    expect(clock.angle("outer")).toBeCloseTo(before.outer + 10 * orbitRate(12, 8), 9);
  });

  it("keeps a planet's place when its own orbit grows", () => {
    const clock = createOrbitClock();
    clock.setPlanets([
      { projectId: "a", orbitRadius: 4 },
      { projectId: "b", orbitRadius: 8 },
    ]);
    clock.advance(500);
    const b = clock.at("b", 8, 0);
    clock.setPlanets([
      { projectId: "a", orbitRadius: 4 },
      { projectId: "b", orbitRadius: 9 },
    ]);
    const after = clock.at("b", 8, 0);
    expect(after.x).toBeCloseTo(b.x, 9);
    expect(after.z).toBeCloseTo(b.z, 9);
  });

  it("goes back to the start on reset", () => {
    const clock = createOrbitClock();
    clock.setPlanets([{ projectId: "a", orbitRadius: 4 }]);
    clock.advance(100);
    clock.setPlanets([{ projectId: "a", orbitRadius: 5 }]);
    clock.reset();
    expect(clock.angle("a")).toBe(0);
  });
});
