// The planets' material (space spec §3, §6.1), as in the approved prototype (Agreed 2026-12-07):
// a procedural surface on the sphere, banded, rocky or icy, mapped onto the project's three-stop
// ramp, and lit only by the sun at the centre: a soft terminator, a warm key in the sun's colour,
// a low floor so the night side still reads, and a fresnel rim in the ramp's light tone on the
// side that faces the light. A thin additive shell outside it is the atmosphere.
//
// The surface and the atmosphere share one set of uniforms, so a token change updates both in
// place with no recompile. Colours come from the tokens only.
import type { ProjectRamp } from "@kepler/backend/protocol";
import { AdditiveBlending, BackSide, type Color, type IUniform, ShaderMaterial } from "three";
import { rampColors } from "../theme/tokens";
import { BODY_VERTEX, NOISE } from "./Sun";
import { parseColor, type SceneTheme, sceneColor } from "./scene-theme";

/** The three kinds of surface: gas bands, rock with dark basins, ice with bright caps. */
export type SurfaceKind = 0 | 1 | 2;

const BANDED = new Set(["banded-haze", "veiled-cloud"]);
const ICY = new Set(["frost-shale", "streaked-quartz"]);

/** The kind of surface a planet shows, from the surface name the project has (ramp.ts surfaceFor). */
export function surfaceKind(name: string): SurfaceKind {
  if (BANDED.has(name)) return 0;
  if (ICY.has(name)) return 2;
  return 1;
}

export interface PlanetUniforms {
  [name: string]: IUniform<unknown>;
  c0: IUniform<Color>;
  c1: IUniform<Color>;
  c2: IUniform<Color>;
  /** The sun's light: its core colour. */
  warm: IUniform<Color>;
  kind: IUniform<number>;
  /** Where in the noise this planet's surface is: two planets of a kind never look the same. */
  seed: IUniform<number>;
  /** 1 lights the planet from within (unused by the app; kept as the prototype's). */
  glow: IUniform<number>;
}

const SURFACE_FRAGMENT = /* glsl */ `
  uniform vec3 c0;
  uniform vec3 c1;
  uniform vec3 c2;
  uniform vec3 warm;
  uniform float kind;
  uniform float seed;
  uniform float glow;
  varying vec3 vObj;
  varying vec3 vWN;
  varying vec3 vWP;
  varying vec3 vVN;
  varying vec3 vVD;
  ${NOISE}
  void main() {
    vec3 n = vObj;
    float v;
    if (kind < 0.5) {
      float w = fbm(n * 3.0 + seed) * 2.2;
      v = 0.5 + 0.28 * sin(n.y * 11.0 + w) + 0.22 * (fbm(vec3(n.y * 9.0, n.x * 1.2 + seed, n.z * 1.2)) - 0.5);
    } else if (kind < 1.5) {
      float c = fbm(n * 2.6 + seed);
      v = smoothstep(0.42, 0.58, c) * 0.55 + fbm(n * 11.0 + seed) * 0.45;
    } else {
      float c = fbm(n * 4.5 + seed + fbm(n * 2.0) * 1.5);
      v = c * 0.8 + 0.25 * smoothstep(0.55, 0.9, abs(n.y)) + (fbm(n * 16.0) - 0.5) * 0.2;
    }
    v = clamp(v, 0.0, 1.0);
    vec3 alb = v < 0.5 ? mix(c0, c1, v * 2.0) : mix(c1, c2, (v - 0.5) * 2.0);
    vec3 L = normalize(-vWP);
    vec3 N = normalize(vWN);
    float ndl = dot(N, L);
    float diff = smoothstep(-0.12, 0.9, ndl);
    float fres = pow(1.0 - clamp(dot(normalize(vVN), normalize(vVD)), 0.0, 1.0), 2.6);
    vec3 lit = alb * (0.12 + diff * 1.4 * warm) + c2 * fres * clamp(ndl + 0.45, 0.0, 1.0) * 0.95;
    vec3 self = alb * 0.95 + c2 * fres * 1.1;
    gl_FragColor = vec4(mix(lit, self, glow), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const ATMOSPHERE_FRAGMENT = /* glsl */ `
  uniform vec3 c2;
  uniform float glow;
  varying vec3 vVN;
  varying vec3 vVD;
  varying vec3 vWN;
  varying vec3 vWP;
  void main() {
    float f = pow(1.0 - abs(dot(normalize(vVN), normalize(vVD))), 4.0) * 0.7;
    float l = clamp(dot(normalize(vWN), normalize(-vWP)) + 0.4, 0.0, 1.0);
    float a = f * mix(l * 0.75 + 0.08, 0.9, glow);
    gl_FragColor = vec4(c2 * a, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** The atmosphere's shell, as a share of the planet's radius. */
export const ATMOSPHERE_SCALE = 1.05;

/** What a planet looks like: its ramp, dark to light, and the sun's light on it. */
export interface PlanetLook {
  ramp: [Color, Color, Color];
  warm: Color;
}

/** Reads a project's ramp tokens and the sun's colour now. Call again after the tokens change. */
export function planetLook(ramp: ProjectRamp, theme: Pick<SceneTheme, "sun">): PlanetLook {
  const stops = rampColors(ramp);
  return {
    ramp: [
      sceneColor(parseColor(stops.dark)),
      sceneColor(parseColor(stops.mid)),
      sceneColor(parseColor(stops.light)),
    ],
    warm: sceneColor(theme.sun),
  };
}

export interface PlanetMaterials {
  surface: ShaderMaterial;
  atmosphere: ShaderMaterial;
  uniforms: PlanetUniforms;
}

/** A planet's surface and atmosphere, sharing their uniforms. */
export function createPlanetMaterials(
  look: PlanetLook,
  kind: SurfaceKind,
  seed: number,
): PlanetMaterials {
  const uniforms: PlanetUniforms = {
    c0: { value: look.ramp[0].clone() },
    c1: { value: look.ramp[1].clone() },
    c2: { value: look.ramp[2].clone() },
    warm: { value: look.warm.clone() },
    kind: { value: kind },
    seed: { value: seed },
    glow: { value: 0 },
  };
  const surface = new ShaderMaterial({
    uniforms,
    vertexShader: BODY_VERTEX,
    fragmentShader: SURFACE_FRAGMENT,
  });
  const atmosphere = new ShaderMaterial({
    uniforms,
    vertexShader: BODY_VERTEX,
    fragmentShader: ATMOSPHERE_FRAGMENT,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
    side: BackSide,
  });
  return { surface, atmosphere, uniforms };
}

/** New tokens (or a new ramp for the project): the same materials, new colours. */
export function applyPlanetLook(materials: PlanetMaterials, look: PlanetLook): void {
  const u = materials.uniforms;
  u.c0.value.copy(look.ramp[0]);
  u.c1.value.copy(look.ramp[1]);
  u.c2.value.copy(look.ramp[2]);
  u.warm.value.copy(look.warm);
}

/** A planet's seed, from its place in the orbit order (the prototype's i × 7.3 + 1.1). */
export const planetSeed = (orbit: number): number => orbit * 7.3 + 1.1;
