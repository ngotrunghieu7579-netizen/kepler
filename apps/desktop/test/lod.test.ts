import { describe, expect, it } from "vitest";
import * as lod from "../src/renderer/src/space/lod";

const { moonOpacity } = lod;

// How moons fade in with the camera's distance to their planet (space spec §4 and §6.2).

describe("moonOpacity", () => {
  it("is 0 beyond 34 and 1 under 24", () => {
    expect(moonOpacity(40)).toBe(0);
    expect(moonOpacity(34)).toBe(0);
    expect(moonOpacity(24)).toBe(1);
    expect(moonOpacity(20)).toBe(1);
    expect(moonOpacity(0)).toBe(1);
  });

  it("rises smoothly and never falls as the camera comes closer", () => {
    let last = 0;
    for (let d = 34; d >= 24; d -= 0.25) {
      const now = moonOpacity(d);
      expect(now).toBeGreaterThanOrEqual(last);
      last = now;
    }
    expect(moonOpacity(29)).toBeCloseTo(0.5, 5);
  });

  it("titles never show by distance: there is no title range", () => {
    expect("TITLE_RANGE" in lod).toBe(false);
  });
});
