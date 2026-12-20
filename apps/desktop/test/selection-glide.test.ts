import { describe, expect, it } from "vitest";
import { spring } from "../src/renderer/src/components/SelectionGlide";

describe("selection motion", () => {
  it("arrives at the same position even if a frame is dropped", () => {
    const direct = spring(15, 120, 94, 0.1);
    const first = spring(15, 120, 94, 0.024);
    const after = spring(first.position, first.speed, 94, 0.076);
    expect(after.position).toBeCloseTo(direct.position, 8);
    expect(after.speed).toBeCloseTo(direct.speed, 8);
  });

  it("carries momentum when another arrow key reverses the destination", () => {
    const moving = spring(0, 0, 100, 0.05);
    expect(moving.speed).toBeGreaterThan(0);
    const reverse = spring(moving.position, moving.speed, 0, 0);
    expect(reverse.position).toBeCloseTo(moving.position);
    expect(reverse.speed).toBeCloseTo(moving.speed);
    expect(spring(reverse.position, reverse.speed, 0, 0.04).speed).toBeLessThan(0);
  });

  it("settles without bouncing past a stationary target", () => {
    let state = { position: 0, speed: 0 };
    for (let i = 0; i < 24; i++) {
      state = spring(state.position, state.speed, 160, 1 / 60);
      expect(state.position).toBeLessThanOrEqual(160);
      expect(state.speed).toBeGreaterThanOrEqual(0);
    }
    expect(state.position).toBeCloseTo(160, 1);
    expect(state.speed).toBeLessThan(5);
  });
});
