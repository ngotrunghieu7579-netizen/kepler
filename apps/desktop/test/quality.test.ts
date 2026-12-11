// The quality tiers (space spec §11): what each draws, how Auto steps down from the frames the
// space draws anyway, and that a manual setting is never overridden.
import { describe, expect, it } from "vitest";
import {
  autoMeasures,
  createFrameMeter,
  effectiveTier,
  isSoftwareRenderer,
  pickTier,
  refreshInterval,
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

describe("pickTier against the display's own beat (SP-14)", () => {
  /** Frames on a display's beat with ±1 ms of jitter, and every `late`-th one a beat late. */
  const beat = (hz: number, late = 0) =>
    Array.from({ length: WINDOW }, (_, i) => {
      const interval = 1000 / hz;
      const jitter = ((i * 7) % 5) / 2 - 1;
      return (late && i % late === 0 ? 2 * interval : interval) + jitter;
    });

  it("a 50 or 48 Hz display drawing on its beat is not slow", () => {
    expect(pickTier(beat(50), "high")).toBe("high");
    expect(pickTier(beat(48), "high")).toBe("high");
    expect(pickTier(beat(48, 5), "high")).toBe("high");
  });

  it("the display's interval is the fastest frames', never slower than 48 Hz", () => {
    expect(refreshInterval(beat(50))).toBeCloseTo(19, 0);
    expect(refreshInterval(frames(100))).toBeCloseTo(1000 / 48, 5);
    expect(refreshInterval(frames(2))).toBeCloseTo(1000 / 240, 5);
  });

  it("still steps down on a fast display drawing slowly, and on a slow machine", () => {
    expect(pickTier(frames(25), "high")).toBe("balanced");
    expect(
      pickTier(
        beat(144, 1).map((ms) => ms + 18),
        "high",
      ),
    ).toBe("balanced");
    expect(pickTier(frames(120), "high")).toBe("balanced");
  });
});

describe("Auto when the setting can't be read (SP-15)", () => {
  it("measures under Auto and under an unread setting, never under a manual one", () => {
    expect(autoMeasures("auto")).toBe(true);
    expect(autoMeasures(null)).toBe(true);
    for (const manual of ["high", "balanced", "low"] as const) {
      expect(autoMeasures(manual)).toBe(false);
    }
  });
});

describe("a software renderer (SP-16)", () => {
  it("is known by its name", () => {
    expect(
      isSoftwareRenderer("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader)"),
    ).toBe(true);
    expect(isSoftwareRenderer("ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11)")).toBe(
      true,
    );
    expect(isSoftwareRenderer("llvmpipe (LLVM 15.0.7, 256 bits)")).toBe(true);
    expect(isSoftwareRenderer("ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0)")).toBe(
      false,
    );
    expect(isSoftwareRenderer("ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11)")).toBe(false);
    expect(isSoftwareRenderer("")).toBe(false);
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

  describe("a machine under 4 fps (SP-14)", () => {
    it("counts a long frame the frame before asked for, and steps down", () => {
      const meter = createFrameMeter();
      // The orbits move: every frame asks for the next. The first one after a pause is dropped.
      expect(meter.push(4000, true)).toBeNull();
      let window: number[] | null = null;
      for (let i = 0; i < WINDOW; i++) window = meter.push(300, true);
      expect(window).toEqual(frames(300));
      expect(pickTier(window ?? [], "high")).toBe("balanced");
    });

    it("still drops the first long frame after a pause, even when it asks for the next", () => {
      const meter = createFrameMeter();
      for (let i = 0; i < WINDOW - 1; i++) meter.push(16, false);
      expect(meter.push(4000, true)).toBeNull();
      expect(meter.push(16, true)).toEqual(frames(16));
    });

    it("one long frame in a fast continuous run does not step down", () => {
      const meter = createFrameMeter();
      let window: number[] | null = null;
      for (let i = 0; i < WINDOW; i++) window = meter.push(i === 30 ? 5000 : 16, true);
      expect(window).toHaveLength(WINDOW);
      expect(pickTier(window ?? [], "high")).toBe("high");
    });

    it("reset forgets that the last frame asked for the next", () => {
      const meter = createFrameMeter();
      meter.push(16, true);
      meter.reset();
      for (let i = 0; i < WINDOW - 1; i++) meter.push(16, false);
      expect(meter.push(400, true)).toBeNull();
    });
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
