// A planet's colour (space spec §6.1, §10.3): its surface texture is grey, and the grey indexes
// the project's ramp, dark through mid to light. And which surface a project gets: picked from its
// id, with its own turn and offset, unless the project chose one.
//
// Colour space, decided once: the ramp is interpolated in sRGB-ENCODED values (the tokens' own
// channels divided by 255), the way a CSS gradient or a canvas preview mixes them. The shader
// (planet-material.ts) receives the three stops encoded, mixes them with exactly this math, and
// only then decodes the result to linear for lighting. So rampAt(t) here is the shader's colour
// before lighting, and a 2D preview drawn from rampAt matches the planet's tones.
//
// The grey is data, not colour: the WebP maps are loaded with no colour space and sampled raw.
// Their values sit in the manifest's `greyRange` (in bytes); greyToT stretches that range over the
// whole ramp, so the darkest texel is the ramp's dark stop and the brightest its light stop. Then
// liftT moves it toward the light end by the theme's --planet-lift (0 in the dark theme).
// Same steps, same order, in the shader.

/** sRGB-encoded channels, 0 to 1. */
export type Rgb = [number, number, number];

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const mix = (a: Rgb, b: Rgb, f: number): Rgb => [
  a[0] + (b[0] - a[0]) * f,
  a[1] + (b[1] - a[1]) * f,
  a[2] + (b[2] - a[2]) * f,
];

/** The ramp at `t`: piecewise linear, dark at 0, mid at 0.5, light at 1; clamped outside. */
export function rampAt(t: number, [dark, mid, light]: [Rgb, Rgb, Rgb]): Rgb {
  const u = clamp01(t);
  return u < 0.5 ? mix(dark, mid, u * 2) : mix(mid, light, u * 2 - 1);
}

/** A texel's grey (0 to 1, raw) as a place on the ramp, given the textures' grey range in bytes. */
export function greyToT(grey: number, [low, high]: readonly [number, number]): number {
  return clamp01((grey * 255 - low) / (high - low));
}

/** Lifts a place on the ramp toward its light end: `lift` 0 leaves it, 1 makes it all light. */
export function liftT(t: number, lift: number): number {
  return clamp01(lift + (1 - lift) * clamp01(t));
}

/** FNV-1a: a small, stable 32-bit hash of an id. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** The largest tilt of a planet's axis, in radians: enough that two planets on one map differ. */
const MAX_TILT = 0.35;
/** The largest vertical shift of a map, in texture heights: small, so the poles stay poles. */
const MAX_LIFT = 0.04;

export interface Surface {
  /** The texture's name in the manifest. */
  name: string;
  /** The tilt of the planet's axis, in radians, from -MAX_TILT to MAX_TILT. */
  rotation: number;
  /** The map's shift: around the planet (0 to 1, a full turn) and up or down (small). */
  offset: [number, number];
}

/**
 * The surface of a project's planet. The project's own choice wins when it is one of `names`;
 * otherwise the id picks one. The tilt and offset always come from the id, so two projects on
 * the same map still look different, and a chosen map keeps the planet's turn.
 */
export function surfaceFor(projectId: string, surface: string | null, names: string[]): Surface {
  const h = hash(projectId);
  // Independent-looking fractions from the one hash: each takes different bits, mixed again.
  const part = (salt: number) => hash(`${salt}:${h}`) / 2 ** 32;
  const name =
    surface !== null && names.includes(surface) ? surface : (names[h % names.length] ?? "");
  return {
    name,
    rotation: (part(1) * 2 - 1) * MAX_TILT,
    offset: [part(2), (part(3) * 2 - 1) * MAX_LIFT],
  };
}
