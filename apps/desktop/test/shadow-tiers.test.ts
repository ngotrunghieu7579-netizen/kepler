import type { ScenePlanet } from "@kepler/backend/protocol";
import { describe, expect, it } from "vitest";
import { TIERS } from "../src/renderer/src/space/quality";
import { groundFor, shadowSetup, shadowSignature } from "../src/renderer/src/space/shadow-tiers";

// The shadow tiers (space spec §11): High has soft shadows from the sun, Balanced contact shadows
// under the planets only, Low none. jsdom has no WebGL, so this checks what each tier mounts and
// when the shadows are drawn again; the dev check counts the idle frames in the real window.

const planet = (over: Partial<ScenePlanet>): ScenePlanet => ({
  projectId: "p1",
  name: "Garden",
  ramp: "sage",
  surface: null,
  x: 0,
  z: 0,
  radius: 1,
  band: { inner: 1.5, outer: 2.5 },
  memoryCount: 3,
  description: "",
  orbit: 0,
  orbitRadius: 5,
  angle: 0,
  tier: 0,
  sessionCount: 0,
  lastActiveAt: "2026-12-01T00:00:00.000Z",
  ...over,
});

describe("shadowSetup", () => {
  it("mounts a shadow-casting sun and a shadow plane on High", () => {
    expect(shadowSetup(TIERS.high.shadows)).toEqual({
      sunCasts: true,
      planetsCast: true,
      plane: "shadow-map",
      contact: false,
    });
  });

  it("mounts only the baked contact shadow on Balanced", () => {
    expect(shadowSetup(TIERS.balanced.shadows)).toEqual({
      sunCasts: false,
      planetsCast: false,
      plane: null,
      contact: true,
    });
  });

  it("mounts nothing on Low", () => {
    expect(shadowSetup(TIERS.low.shadows)).toEqual({
      sunCasts: false,
      planetsCast: false,
      plane: null,
      contact: false,
    });
  });
});

describe("groundFor", () => {
  it("lies just under the lowest point of the largest body", () => {
    const ground = groundFor([planet({ radius: 1.6 }), planet({ projectId: "b", radius: 0.4 })]);
    expect(ground.y).toBeLessThan(-1.6);
    expect(ground.y).toBeGreaterThan(-1.8);
  });

  it("never rises above the sun's lowest point, even with no planets", () => {
    expect(groundFor([]).y).toBeLessThan(-1);
  });

  it("reaches past the farthest planet, or the first orbit when there is none", () => {
    const ground = groundFor([planet({ x: 18, z: 0, radius: 1 })]);
    expect(ground.extent).toBeGreaterThan(19);
    expect(groundFor([]).extent).toBeGreaterThan(5);
  });

  it("lies under the bodies at their largest boost", () => {
    const ground = groundFor([planet({ x: 18, z: 0, radius: 0.5 })], 3);
    expect(ground.y).toBeLessThan(-3);
    expect(ground.extent).toBeGreaterThan(19.5);
  });
});

describe("shadowSignature", () => {
  const a = planet({ projectId: "a", x: 4, z: -2, radius: 1.2 });
  const b = planet({ projectId: "b", x: -6, z: 3, radius: 0.5 });

  it("stays the same for the same bodies, so an idle window bakes nothing", () => {
    expect(shadowSignature([a, b], ["a", "b"])).toBe(
      shadowSignature([{ ...a }, { ...b }], ["b", "a"]),
    );
  });

  it("changes when a planet moves, grows or appears", () => {
    const base = shadowSignature([a, b], ["a", "b"]);
    expect(shadowSignature([{ ...a, x: 5 }, b], ["a", "b"])).not.toBe(base);
    expect(shadowSignature([{ ...a, radius: 1.3 }, b], ["a", "b"])).not.toBe(base);
    // b's map arrives: it is drawn, so it casts.
    expect(shadowSignature([a, b], ["a"])).not.toBe(base);
  });

  it("leaves out planets that aren't shown yet", () => {
    expect(shadowSignature([a, b], ["a"])).toBe(shadowSignature([a], ["a"]));
  });
});
