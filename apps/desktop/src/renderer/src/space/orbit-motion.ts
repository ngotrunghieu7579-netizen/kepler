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

export function createOrbitClock() {
  /** Seconds of motion so far. */
  let time = 0;
  /**
   * Each planet's pace and where it was when that pace began: its angle is `from + rate × (time
   * − since)`. A new pace (another innermost orbit, a radius that grew) starts from where the
   * planet is, so it never jumps (SP-4).
   */
  let orbits = new Map<string, { rate: number; from: number; since: number }>();
  const turns = new Map<string, Turn>();

  const angleOf = (o: { rate: number; from: number; since: number }) =>
    o.from + o.rate * (time - o.since);

  const recompute = () => {
    turns.clear();
    for (const [id, o] of orbits) {
      const angle = angleOf(o);
      turns.set(id, { cos: Math.cos(angle), sin: Math.sin(angle), angle });
    }
  };

  return {
    /** The planets whose orbits the clock turns. Call when the scene changes. */
    setPlanets(planets: readonly Pick<ScenePlanet, "projectId" | "orbitRadius">[]) {
      const inner = Math.min(...planets.map((p) => p.orbitRadius));
      const next = new Map<string, { rate: number; from: number; since: number }>();
      for (const p of planets) {
        const rate = orbitRate(p.orbitRadius, inner);
        const old = orbits.get(p.projectId);
        if (old && old.rate === rate) next.set(p.projectId, old);
        // A planet already going round keeps its place; a new one starts at the back end's.
        else next.set(p.projectId, { rate, from: old ? angleOf(old) : 0, since: time });
      }
      orbits = next;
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
    /** `at`, written into `out`: for the frame loop, which must not make garbage per moon. */
    into(
      out: { x: number; z: number },
      projectId: string | null,
      x: number,
      z: number,
    ): { x: number; z: number } {
      const t = projectId ? (turns.get(projectId) ?? STILL) : STILL;
      out.x = x * t.cos - z * t.sin;
      out.z = x * t.sin + z * t.cos;
      return out;
    },
    /** For tests: back to the start. */
    reset() {
      time = 0;
      for (const o of orbits.values()) {
        o.from = 0;
        o.since = 0;
      }
      recompute();
    },
  };
}

export const orbitClock = createOrbitClock();
