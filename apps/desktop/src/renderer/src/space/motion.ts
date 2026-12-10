// How the space moves (space spec §9): the camera, and a slow turn of the whole view while nothing
// is focused (Agreed 2026-12-07). Glides are damped with no overshoot, about 900 ms; the opening settles in from a little farther out, about 1.2 s, once
// per launch. Reduced motion turns glides into cuts and leaves the opening out.
import { useEffect, useState } from "react";

/**
 * camera-controls' smooth time for a glide, in seconds. Its damping is critical (no overshoot) and
 * comes within 2% of the end after about three smooth times: 0.3 s gives about 900 ms, a softer
 * zoom into a planet than the first 600 ms (Agreed 2026-12-07).
 */
const GLIDE_SMOOTH_TIME = 0.3;

/**
 * The system turns slowly on its own while it is the whole view and nobody is steering it: the
 * camera goes round the sun at this many radians a second (a full turn in about 9 minutes). The
 * sun is the only light and sits in the middle, so this looks the same as the system turning.
 * Never with reduced motion.
 */
export const IDLE_TURN_RATE = 0.012;

/** How a glide runs: pass `enableTransition` to camera-controls' moves, `smoothTime` to the controls. */
export function glideOptions(reducedMotion: boolean): {
  smoothTime: number;
  enableTransition: boolean;
} {
  return reducedMotion
    ? { smoothTime: 0, enableTransition: false }
    : { smoothTime: GLIDE_SMOOTH_TIME, enableTransition: true };
}

/** A frame delta (seconds) longer than this is an idle gap, not a slow frame. */
const IDLE_GAP = 0.25;
const NOMINAL_FRAME = 1 / 60;

/**
 * The frame delta the controls should damp by. Fiber's first frame after idling carries the whole
 * idle time as its delta, which would end any glide in one frame; that frame counts as one frame.
 */
export function frameDelta(delta: number): number {
  return delta > IDLE_GAP ? NOMINAL_FRAME : delta;
}

/** The opening: the camera starts this many times the home distance out and settles in. */
export const OPENING = { fromScale: 1.4, durationMs: 1200 } as const;

/** The camera's distance `elapsedMs` into the opening: eases out (cubic), exactly home at the end. */
export function openingDistance(home: number, elapsedMs: number): number {
  const t = Math.min(1, Math.max(0, elapsedMs / OPENING.durationMs));
  if (t === 1) return home;
  const eased = 1 - (1 - t) ** 3;
  return home * (OPENING.fromScale + (1 - OPENING.fromScale) * eased);
}

/** One opening in progress. `startedAt` is set on its first frame. */
export interface OpeningRun {
  startedAt: number | null;
}

/**
 * One frame of the opening: moves the camera to where the opening is at `nowMs` (no damping, so it
 * ends exactly at home and nothing is drawn after it). Returns whether it goes on.
 * Time comes from the clock, not the frame delta, so a slow first frame doesn't skip it.
 */
export function stepOpening(
  run: OpeningRun,
  controls: { dollyTo(distance: number, enableTransition: boolean): unknown },
  nowMs: number,
  home: number,
): boolean {
  run.startedAt ??= nowMs;
  const elapsed = nowMs - run.startedAt;
  controls.dollyTo(openingDistance(home, elapsed), false);
  return elapsed < OPENING.durationMs;
}

/** Whether the opening is still to play this launch, and taking it when it does. */
export interface OpeningGate {
  pending(reducedMotion: boolean): boolean;
  /** True once: the opening plays now. Never with reduced motion. */
  claim(reducedMotion: boolean): boolean;
}

export function createOpeningGate(): OpeningGate {
  let played = false;
  return {
    pending: (reducedMotion) => !reducedMotion && !played,
    claim(reducedMotion) {
      if (reducedMotion || played) return false;
      played = true;
      return true;
    },
  };
}

/** This launch's opening. The window loads once per launch; a canvas that remounts doesn't replay it. */
export const launchOpening = createOpeningGate();

const REDUCED = "(prefers-reduced-motion: reduce)";

/** Whether Windows asks for less motion (Settings → Accessibility → Animation effects). Follows changes. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia?.(REDUCED).matches ?? false);
  useEffect(() => {
    const query = window.matchMedia?.(REDUCED);
    if (!query) return;
    const changed = () => setReduced(query.matches);
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);
  return reduced;
}
