// The overview boost (space spec §5): as the camera pulls back over a growing system, the sun and
// every planet are drawn larger by one shared factor, so the smallest planet stays readable while
// the tiers and the sun's lead hold. Close in, the factor is 1 and every body is its true size.
// Moons are never boosted; they fade out with distance (lod.ts) before the boost starts.
//
// The factor follows the camera's distance only, so it changes only in frames that are drawn
// anyway (a zoom, a glide); an idle window still draws nothing. It is kept here, outside React:
// the bodies read it in their own frame step, and React hears only of 10% steps (the shadows are
// baked for one size, so they are drawn again only then).
import type { SpaceScene } from "@kepler/backend/protocol";
import { VIEW } from "./spring-camera";

/** The smallest planet's on-screen diameter the boost aims for, in CSS pixels. */
export const MIN_PLANET_PX = 10;
/** Boosted bodies keep at least this share of the gap between them. */
const CLEARANCE = 0.7;
/** The sun's radius, the unit of the scene. */
const SUN_RADIUS = 1;

/**
 * The largest boost that keeps every body clear of its neighbours: the sun and the first planet,
 * and each pair of neighbouring orbits even when they line up. Never under 1.
 */
export function boostCap(scene: Pick<SpaceScene, "planets">): number {
  let cap = Number.POSITIVE_INFINITY;
  let inner = { orbit: 0, radius: SUN_RADIUS };
  for (const p of [...scene.planets].sort((a, b) => a.orbitRadius - b.orbitRadius)) {
    cap = Math.min(cap, (CLEARANCE * (p.orbitRadius - inner.orbit)) / (p.radius + inner.radius));
    inner = { orbit: p.orbitRadius, radius: p.radius };
  }
  return Number.isFinite(cap) ? Math.max(1, cap) : 1;
}

/**
 * The boost at a camera `distance` from what it looks at, in a canvas `viewportHeight` CSS pixels
 * tall, for a system whose smallest planet has `smallestRadius`: what brings that planet to
 * MIN_PLANET_PX, between 1 and `cap`.
 */
export function overviewBoost({
  distance,
  viewportHeight,
  smallestRadius,
  cap,
}: {
  distance: number;
  viewportHeight: number;
  smallestRadius: number;
  cap: number;
}): number {
  if (!(distance > 0 && viewportHeight > 0 && smallestRadius > 0)) return 1;
  // The space's camera's own field of view (SP-24: it was the old camera's 40°).
  const pxPerUnit = viewportHeight / (2 * distance * Math.tan((VIEW.fov * Math.PI) / 360));
  const want = MIN_PLANET_PX / (2 * smallestRadius * pxPerUnit);
  return Math.min(Math.max(1, cap), Math.max(1, want));
}

/** The boost's step for what is baked (the shadows): 10% apart. */
export const boostStep = (boost: number): number => Math.round(Math.log(boost) / Math.log(1.1));

type Listener = () => void;

/** The current boost: written once per drawn frame, read by the bodies, steps told to React. */
function createBodyScale() {
  let value = 1;
  let step = 0;
  const listeners = new Set<Listener>();
  return {
    get: () => value,
    step: () => step,
    set(next: number) {
      value = next;
      const s = boostStep(next);
      if (s === step) return;
      step = s;
      for (const listener of listeners) listener();
    },
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const bodyScale = createBodyScale();
