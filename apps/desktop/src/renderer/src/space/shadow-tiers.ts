// The shadow tiers (space spec §11), as data: what each tier mounts, where the ground the shadows
// fall on lies, and when they are drawn again. Pure; the scene objects are in Shadows.tsx.
//
// Shadows are drawn once and again only when what casts them changes (a planet appears, moves or
// grows, the tier or the theme changes), never per frame, so a glide costs no shadow pass and an
// idle window still draws nothing.
import type { ScenePlanet } from "@kepler/backend/protocol";
import type { TierSpec } from "./quality";
import { SUN_RADIUS } from "./Sun";

/**
 * The layer of what casts a contact shadow: the planets (as well as the default layer, so the
 * camera still sees them). The sun, its halo and the rings stay out of it.
 */
export const CASTER_LAYER = 2;

export interface ShadowSetup {
  /** A shadow-only light at the sun casts (a cube shadow map). */
  sunCasts: boolean;
  /** The planets cast into that map. */
  planetsCast: boolean;
  /** "shadow-map": an invisible plane under the bodies that shows only the sun's shadows. */
  plane: "shadow-map" | null;
  /** A contact shadow under the planets, baked into a texture from below. */
  contact: boolean;
}

export function shadowSetup(shadows: TierSpec["shadows"]): ShadowSetup {
  switch (shadows) {
    case "soft":
      return { sunCasts: true, planetsCast: true, plane: "shadow-map", contact: false };
    case "contact":
      return { sunCasts: false, planetsCast: false, plane: null, contact: true };
    case "none":
      return { sunCasts: false, planetsCast: false, plane: null, contact: false };
  }
}

/** The ground's gap under the lowest body, so no body cuts through it. */
const GAP = 0.05;
/** How far the ground reaches past the farthest body. */
const MARGIN = 3;
/** With no planets, the ground still reaches past where the first orbit would be. */
const EMPTY_REACH = 5;

export interface Ground {
  /** Its height: under the lowest point of the largest body (they are all centred on y = 0). */
  y: number;
  /** Its radius around the sun. */
  extent: number;
}

/**
 * The plane the shadows fall on: under every body at the largest it is drawn (`maxBoost`, the
 * overview boost's cap), wide enough for the whole system.
 */
export function groundFor(planets: readonly ScenePlanet[], maxBoost = 1): Ground {
  let lowest = SUN_RADIUS;
  let farthest = EMPTY_REACH;
  for (const p of planets) {
    lowest = Math.max(lowest, p.radius);
    farthest = Math.max(farthest, Math.hypot(p.x, p.z) + p.radius * maxBoost);
  }
  return { y: -(lowest * maxBoost + GAP), extent: farthest + MARGIN };
}

/**
 * What the shadows depend on: each shown planet's place and size. The same text means the same
 * shadows, so nothing is drawn again. Planets whose map hasn't arrived aren't drawn and cast
 * nothing yet.
 */
export function shadowSignature(
  planets: readonly ScenePlanet[],
  shown: Iterable<string>,
  /** The overview boost's 10% step (body-scale.ts): the bodies are drawn at another size. */
  boostStep = 0,
): string {
  const visible = new Set(shown);
  const bodies = planets
    .filter((p) => visible.has(p.projectId))
    .map((p) => `${p.projectId}:${p.x}:${p.z}:${p.radius}`)
    .sort()
    .join("|");
  return `${boostStep}#${bodies}`;
}
