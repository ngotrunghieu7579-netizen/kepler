import type { ScenePlanet } from "@kepler/backend/protocol";
import { describe, expect, it } from "vitest";
import {
  bodyScale,
  boostCap,
  boostStep,
  MIN_PLANET_PX,
  overviewBoost,
} from "../src/renderer/src/space/body-scale";
import { CAMERA, limitsFor } from "../src/renderer/src/space/camera";
import { VIEW } from "../src/renderer/src/space/spring-camera";

const planet = (orbitRadius: number, radius: number): ScenePlanet =>
  ({ projectId: `p${orbitRadius}`, orbitRadius, radius }) as ScenePlanet;

/** On-screen diameter in CSS pixels of a body of `radius` at camera `distance`, with the real camera's field of view. */
const px = (radius: number, distance: number, height: number) =>
  (2 * radius * height) / (2 * distance * Math.tan((VIEW.fov * Math.PI) / 360));

describe("the overview boost's field of view (SP-24)", () => {
  it("is the field of view the space's camera draws with, not the old one", () => {
    expect(VIEW.fov).not.toBe(CAMERA.fov);
    const distance = 200;
    const boost = overviewBoost({ distance, viewportHeight: 900, smallestRadius: 0.2, cap: 50 });
    expect(px(0.2 * boost, distance, 900)).toBeCloseTo(MIN_PLANET_PX, 6);
  });
});

describe("the overview boost", () => {
  const roomy = [planet(8, 0.2), planet(14, 0.6), planet(20, 0.33)];

  it("is 1 close in: every body at its true size", () => {
    expect(overviewBoost({ distance: 8, viewportHeight: 900, smallestRadius: 0.2, cap: 10 })).toBe(
      1,
    );
  });

  it("brings the smallest planet to MIN_PLANET_PX far out, when there is room", () => {
    const distance = limitsFor(80).distance.home;
    const boost = overviewBoost({ distance, viewportHeight: 900, smallestRadius: 0.2, cap: 50 });
    expect(boost).toBeGreaterThan(1);
    expect(px(0.2 * boost, distance, 900)).toBeCloseTo(MIN_PLANET_PX);
  });

  it("scales every body alike, so the sun stays the biggest and the tiers keep their order", () => {
    const boost = overviewBoost({
      distance: 300,
      viewportHeight: 900,
      smallestRadius: 0.2,
      cap: boostCap({ planets: roomy }),
    });
    const sun = px(1 * boost, 300, 900);
    const sizes = [0.2, 0.33, 0.6].map((r) => px(r * boost, 300, 900));
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
    expect(Math.max(...sizes)).toBeLessThan(sun);
  });

  it("never lets boosted neighbours touch, even lined up", () => {
    const cap = boostCap({ planets: roomy });
    // Sun (1) and the first planet (0.2) at 8; planets 0.2 and 0.6 at 8 and 14; 0.6 and 0.33 at 14 and 20.
    expect(cap * (1 + 0.2)).toBeLessThan(8);
    expect(cap * (0.2 + 0.6)).toBeLessThan(14 - 8);
    expect(cap * (0.6 + 0.33)).toBeLessThan(20 - 14);
    const boost = overviewBoost({
      distance: 10_000,
      viewportHeight: 900,
      smallestRadius: 0.2,
      cap,
    });
    expect(boost).toBe(cap);
  });

  it("is 1 with no planets, a broken distance or no canvas", () => {
    expect(boostCap({ planets: [] })).toBe(1);
    for (const distance of [0, Number.NaN, -4]) {
      expect(overviewBoost({ distance, viewportHeight: 900, smallestRadius: 0.2, cap: 9 })).toBe(1);
    }
    expect(overviewBoost({ distance: 50, viewportHeight: 0, smallestRadius: 0.2, cap: 9 })).toBe(1);
  });

  it("tells listeners only when it crosses a 10% step", () => {
    let told = 0;
    const stop = bodyScale.subscribe(() => told++);
    bodyScale.set(1);
    bodyScale.set(1.02);
    expect(told).toBe(0);
    bodyScale.set(1.25);
    expect(told).toBe(1);
    expect(bodyScale.step()).toBe(boostStep(1.25));
    bodyScale.set(1);
    stop();
  });
});
