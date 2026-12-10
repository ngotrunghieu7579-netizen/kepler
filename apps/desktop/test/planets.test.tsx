import type { ScenePlanet } from "@kepler/backend/protocol";
import { type Color, ShaderMaterial } from "three";
import { afterEach, describe, expect, it } from "vitest";
import { planetPlacements } from "../src/renderer/src/space/Planets";
import {
  applyPlanetLook,
  createPlanetMaterials,
  planetLook,
  surfaceKind,
} from "../src/renderer/src/space/planet-material";
import { parseColor, type SceneTheme } from "../src/renderer/src/space/scene-theme";

// The planets (space spec §6.1, the prototype's, Agreed 2026-12-07): one sphere per project, at its
// place on the plane and its size, a procedural surface coloured by the project's ramp tokens,
// which are read again when they change. jsdom has no WebGL, so this checks what the scene is
// built from: placements and the materials' uniforms.

const style = document.createElement("style");
style.textContent = `:root {
  --ramp-sage-dark: #2c3a33;
  --ramp-sage-mid: #62786b;
  --ramp-sage-light: #bcc9c0;
  --ramp-iris-dark: #2e2f45;
  --ramp-iris-mid: #686a93;
  --ramp-iris-light: #c2c3da;
}`;
document.head.append(style);

afterEach(() => document.documentElement.removeAttribute("style"));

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

const THEME: Pick<SceneTheme, "sun"> = { sun: parseColor("#fff3d6") };

const linear = (hex: string) => {
  const { r, g, b } = parseColor(hex);
  const c = (v: number) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return [c(r), c(g), c(b)];
};
const near = (color: Color, want: number[]) => {
  expect(color.r).toBeCloseTo(want[0] ?? 0, 4);
  expect(color.g).toBeCloseTo(want[1] ?? 0, 4);
  expect(color.b).toBeCloseTo(want[2] ?? 0, 4);
};

describe("planetPlacements", () => {
  it("places one planet per scene planet, at its point on the plane and its size", () => {
    const placed = planetPlacements([
      planet({ projectId: "a", x: 4, z: -2, radius: 1.6 }),
      planet({ projectId: "b", x: -7.5, z: 3, radius: 0.45, ramp: "iris" }),
    ]);
    expect(placed).toEqual([
      expect.objectContaining({ projectId: "a", radius: 1.6, position: [4, 0, -2], ramp: "sage" }),
      expect.objectContaining({
        projectId: "b",
        radius: 0.45,
        position: [-7.5, 0, 3],
        ramp: "iris",
      }),
    ]);
  });

  it("places nothing for an empty system", () => {
    expect(planetPlacements([])).toEqual([]);
  });
});

describe("the planet materials", () => {
  it("take their ramp from the project's ramp tokens, and the sun's colour as their light", () => {
    const m = createPlanetMaterials(planetLook("sage", THEME), 1, 1.1);
    near(m.uniforms.c0.value, linear("#2c3a33"));
    near(m.uniforms.c1.value, linear("#62786b"));
    near(m.uniforms.c2.value, linear("#bcc9c0"));
    near(m.uniforms.warm.value, linear("#fff3d6"));
  });

  it("share one set of uniforms between the surface and the atmosphere", () => {
    const m = createPlanetMaterials(planetLook("iris", THEME), 0, 8.4);
    expect(m.surface).toBeInstanceOf(ShaderMaterial);
    expect(m.atmosphere.uniforms).toBe(m.surface.uniforms);
    expect(m.atmosphere.transparent).toBe(true);
    expect(m.atmosphere.depthWrite).toBe(false);
  });

  it("re-read the ramp tokens and update the same uniforms in place, with no recompile", () => {
    const m = createPlanetMaterials(planetLook("sage", THEME), 2, 1.1);
    const before = m.uniforms.c1;
    const version = m.surface.version;
    document.documentElement.style.setProperty("--ramp-sage-mid", "#707070");
    applyPlanetLook(m, planetLook("sage", THEME));
    expect(m.uniforms.c1).toBe(before);
    near(m.uniforms.c1.value, linear("#707070"));
    expect(m.surface.version).toBe(version);
  });

  it("give gas bands, rock or ice by the project's surface", () => {
    expect(surfaceKind("banded-haze")).toBe(0);
    expect(surfaceKind("veiled-cloud")).toBe(0);
    expect(surfaceKind("basalt-plains")).toBe(1);
    expect(surfaceKind("frost-shale")).toBe(2);
  });
});
