// The quality tiers (space spec §11): what each draws, how Auto steps down from the frames the
// space draws anyway, and that a manual setting is never overridden.
import { describe, expect, it } from "vitest";
import {
  createFrameMeter,
  effectiveTier,
  pickTier,
  TIERS,
  WINDOW,
} from "../src/renderer/src/space/quality";

const frames = (ms: number, n = 60) => Array.from({ length: n }, () => ms);

describe("TIERS", () => {
  it("draw what the spec says", () => {
    expect(TIERS.high).toMatchObject({ textureSize: 2048, shadows: "soft", ao: true });
    expect(TIERS.balanced).toMatchObject({ textureSize: 1024, shadows: "contact", ao: false });
    expect(TIERS.low).toMatchObject({ textureSize: 1024, shadows: "none", ao: false });
  });

  it("lower the pixel ratio as the tier drops, never below 1", () => {
    const maxima = [TIERS.high, TIERS.balanced, TIERS.low].map((t) => t.dpr[1]);
    expect(maxima).toEqual([...maxima].sort((a, b) => b - a));
    expect(new Set(maxima).size).toBe(3);
    for (const t of Object.values(TIERS)) expect(t.dpr[0]).toBe(1);
  });
});

describe("pickTier", () => {
  it("auto starts at high and steps down one tier at a 25 ms median", () => {
    expect(pickTier(frames(25), "high")).toBe("balanced");
    expect(pickTier(frames(25), "balanced")).toBe("low");
    expect(pickTier(frames(25), "low")).toBe("low");
  });

  it("stays put at 20 ms or under, and never steps up within a session", () => {
    expect(pickTier(frames(16), "high")).toBe("high");
    expect(pickTier(frames(20), "high")).toBe("high");
    expect(pickTier(frames(4), "balanced")).toBe("balanced");
    expect(pickTier(frames(4), "low")).toBe("low");
  });

  it("judges the median, so a few stutters don't step down and a mostly slow window does", () => {
    const stutter = [...frames(16, 55), ...frames(120, 5)];
    expect(pickTier(stutter, "high")).toBe("high");
    const slow = [...frames(16, 29), ...frames(30, 31)];
    expect(pickTier(slow, "high")).toBe("balanced");
  });

  it("waits for 60 frames, and judges only the last 60", () => {
    expect(pickTier(frames(40, WINDOW - 1), "high")).toBe("high");
    expect(pickTier([...frames(40, 30), ...frames(10)], "high")).toBe("high");
    expect(pickTier([...frames(10, 30), ...frames(40)], "high")).toBe("balanced");
  });
});

describe("effectiveTier", () => {
  it("a manual setting is never overridden", () => {
    for (const manual of ["high", "balanced", "low"] as const) {
      for (const picked of ["high", "balanced", "low"] as const) {
        expect(effectiveTier(manual, picked)).toBe(manual);
      }
    }
  });

  it("auto uses the tier it picked", () => {
    expect(effectiveTier("auto", "high")).toBe("high");
    expect(effectiveTier("auto", "low")).toBe("low");
  });
});

describe("createFrameMeter", () => {
  it("hands over a window of 60 frames and starts the next one empty", () => {
    const meter = createFrameMeter();
    for (let i = 0; i < WINDOW - 1; i++) expect(meter.push(16)).toBeNull();
    expect(meter.push(16)).toHaveLength(WINDOW);
    // After a step down the new tier is judged on fresh frames: one more is not a window.
    expect(meter.push(16)).toBeNull();
  });

  it("does not count an idle gap as a slow frame", () => {
    const meter = createFrameMeter();
    for (let i = 0; i < WINDOW - 1; i++) meter.push(16);
    expect(meter.push(4000)).toBeNull(); // the first frame after the space sat idle
    expect(meter.push(0)).toBeNull();
    expect(meter.push(16)).toEqual(frames(16));
  });

  it("reset throws the partial window away", () => {
    const meter = createFrameMeter();
    for (let i = 0; i < WINDOW - 1; i++) meter.push(40);
    meter.reset();
    expect(meter.push(40)).toBeNull();
  });

  it("a stutter does not cascade from high to low: one window, one step", () => {
    const meter = createFrameMeter();
    let tier = pickTier([], "high");
    let steps = 0;
    for (let i = 0; i < WINDOW; i++) {
      const window = meter.push(25);
      if (window) {
        const next = pickTier(window, tier);
        if (next !== tier) steps++;
        tier = next;
      }
    }
    expect(tier).toBe("balanced");
    expect(steps).toBe(1);
  });
});
