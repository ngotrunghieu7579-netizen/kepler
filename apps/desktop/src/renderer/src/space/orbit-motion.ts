// The planets go round the sun (Agreed 2026-12-07, the prototype's motion): each at its own pace,
// slower the farther out it is (Kepler's third law), and each turns slowly on its axis. The back
// end gives every planet and moon a fixed place; this module turns those places round the sun by
// how far each orbit has gone since the app started. One clock for the whole scene, advanced only
// in drawn frames, so every reader in a frame (the planets, the moons, the labels, picking, the
// camera) sees the same positions. Under reduced motion the clock never moves: the places are the
// back end's.
import type { ScenePlanet } from "@kepler/backend/protocol";

/** The innermost orbit's angular speed, radians per second (the prototype's 0.035). */
export const ORBIT_RATE = 0.035;
/** A planet's turn on its own axis, radians per second. */
export const SPIN_RATE = 0.12;
/** The sun's surface drifts at this many units of its noise per second (the prototype's 12 × 0.006). */
export const SUN_FLOW = 12;

/** Angular speed of an orbit of radius `r`, when the innermost one is `inner`. */
export const orbitRate = (r: number, inner: number): number =>
  r > 0 && inner > 0 ? ORBIT_RATE * (inner / r) ** 1.5 : 0;

interface Turn {
  cos: number;
  sin: number;
  angle: number;
}

const STILL: Turn = { cos: 1, sin: 0, angle: 0 };

function createOrbitClock() {
  /** Seconds of motion so far. */
  let time = 0;
  let rates = new Map<string, number>();
  const turns = new Map<string, Turn>();

  const recompute = () => {
    turns.clear();
    for (const [id, rate] of rates) {
      const angle = rate * time;
      turns.set(id, { cos: Math.cos(angle), sin: Math.sin(angle), angle });
    }
  };

  return {
    /** The planets whose orbits the clock turns. Call when the scene changes. */
    setPlanets(planets: readonly Pick<ScenePlanet, "projectId" | "orbitRadius">[]) {
      const inner = Math.min(...planets.map((p) => p.orbitRadius));
      rates = new Map(planets.map((p) => [p.projectId, orbitRate(p.orbitRadius, inner)]));
      recompute();
    },
    /** Moves the clock on by `seconds`. */
    advance(seconds: number) {
      if (seconds <= 0) return;
      time += seconds;
      recompute();
    },
    time: () => time,
    /** How far the planet has gone round (radians, the same way as the scene's angles). */
    angle: (projectId: string | null) => (projectId ? (turns.get(projectId) ?? STILL).angle : 0),
    /**
     * Where a fixed place `x, z` of a body (the planet itself or one of its moons) is now. The sun
     * and its moons (`projectId` null) never move.
     */
    at(projectId: string | null, x: number, z: number): { x: number; z: number } {
      const t = projectId ? (turns.get(projectId) ?? STILL) : STILL;
      return { x: x * t.cos - z * t.sin, z: x * t.sin + z * t.cos };
    },
    /** For tests: back to the start. */
    reset() {
      time = 0;
      recompute();
    },
  };
}

export const orbitClock = createOrbitClock();
