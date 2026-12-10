import { describe, expect, it } from "vitest";
import { greyToT, liftT, rampAt, surfaceFor } from "../src/renderer/src/space/ramp";

// A project's planet: its grey texture indexes the project's ramp (space spec §6.1, §10.3), and its
// surface is picked from its id (or the project's override). The shader does the same math.
const DARK: [number, number, number] = [0.1, 0.2, 0.3];
const MID: [number, number, number] = [0.4, 0.5, 0.6];
const LIGHT: [number, number, number] = [0.8, 0.9, 1];
const RAMP = [DARK, MID, LIGHT] as [typeof DARK, typeof MID, typeof LIGHT];

const close = (a: number[], b: number[]) =>
  a.forEach((v, i) => {
    expect(v).toBeCloseTo(b[i] ?? 0, 6);
  });

describe("rampAt", () => {
  it("is dark at 0, mid at 0.5 and light at 1", () => {
    close(rampAt(0, RAMP), DARK);
    close(rampAt(0.5, RAMP), MID);
    close(rampAt(1, RAMP), LIGHT);
  });

  it("is linear between the stops", () => {
    close(rampAt(0.25, RAMP), [0.25, 0.35, 0.45]);
    close(rampAt(0.75, RAMP), [0.6, 0.7, 0.8]);
  });

  it("clamps outside 0 to 1", () => {
    close(rampAt(-1, RAMP), DARK);
    close(rampAt(2, RAMP), LIGHT);
  });
});

describe("greyToT", () => {
  it("spreads the textures' grey range over the whole ramp", () => {
    expect(greyToT(40 / 255, [40, 216])).toBeCloseTo(0, 6);
    expect(greyToT(216 / 255, [40, 216])).toBeCloseTo(1, 6);
    expect(greyToT(128 / 255, [40, 216])).toBeCloseTo(0.5, 6);
    expect(greyToT(0, [40, 216])).toBe(0);
    expect(greyToT(1, [40, 216])).toBe(1);
  });
});

describe("liftT", () => {
  it("moves a place toward the light end, leaving the light end where it is", () => {
    expect(liftT(0, 0)).toBe(0);
    expect(liftT(0.5, 0)).toBe(0.5);
    expect(liftT(0, 0.4)).toBeCloseTo(0.4, 6);
    expect(liftT(0.5, 0.4)).toBeCloseTo(0.7, 6);
    expect(liftT(1, 0.4)).toBe(1);
  });
});

describe("surfaceFor", () => {
  const NAMES = ["basalt-plains", "regolith-mare", "dust-basins", "banded-haze", "veiled-cloud"];

  it("is stable for an id", () => {
    const a = surfaceFor("p-123", null, NAMES);
    expect(surfaceFor("p-123", null, NAMES)).toEqual(a);
    expect(NAMES).toContain(a.name);
  });

  it("spreads ids over the surfaces, each with its own turn and offset", () => {
    const picks = Array.from({ length: 60 }, (_, i) => surfaceFor(`project-${i}`, null, NAMES));
    expect(new Set(picks.map((p) => p.name)).size).toBeGreaterThan(2);
    expect(new Set(picks.map((p) => p.rotation)).size).toBeGreaterThan(30);
    expect(new Set(picks.map((p) => p.offset[0])).size).toBeGreaterThan(30);
    for (const p of picks) {
      expect(Number.isFinite(p.rotation)).toBe(true);
      expect(p.offset[0]).toBeGreaterThanOrEqual(0);
      expect(p.offset[0]).toBeLessThan(1);
    }
  });

  it("honours an override in the set, with the id's own turn and offset", () => {
    const auto = surfaceFor("p-123", null, NAMES);
    const other = NAMES.find((n) => n !== auto.name) ?? "";
    const picked = surfaceFor("p-123", other, NAMES);
    expect(picked.name).toBe(other);
    expect(picked.rotation).toBe(auto.rotation);
    expect(picked.offset).toEqual(auto.offset);
  });

  it("ignores an override that isn't in the set", () => {
    expect(surfaceFor("p-123", "jupiter", NAMES)).toEqual(surfaceFor("p-123", null, NAMES));
  });
});

describe("the shader's grey range", () => {
  it("is the manifest's", async () => {
    const { readFileSync } = await import("node:fs");
    const { MOON_GREY_RANGE } = await import("../src/renderer/src/space/moon-material");
    const manifest = JSON.parse(
      readFileSync(
        new URL("../src/renderer/public/textures/manifest.json", import.meta.url),
        "utf8",
      ),
    );
    expect([...MOON_GREY_RANGE]).toEqual(manifest.greyRange.moonDetail);
  });
});
