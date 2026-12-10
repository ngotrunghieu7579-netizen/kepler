// What the moons are drawn from. Their places come only from the scene (SceneMoon.x and z): the
// back end lays them in rings by kind around their body.
import type { ProjectRamp, SceneMoon, ScenePlanet } from "@kepler/backend/protocol";

/** A moon's radius in world units (the sun's is 1): a little under the prototype's, so its rings stay close in. */
export const MOON_RADIUS = 0.02;
/** A memory saved in the last day: its moon is this much larger, and bright (the prototype's). */
export const NEW_SCALE = 1.36;
/** A memory counts as new for this long after it was saved. */
export const NEW_FOR_MS = 24 * 60 * 60 * 1000;
/** A pinned memory's moon is this much larger. */
export const PINNED_SCALE = 1.45;
/** Moons differ a little in size, by a fixed amount from their id: up to this share either way. */
export const SIZE_SPREAD = 0.15;

/** A fixed number in [0, 1) from an id (FNV-1a): the same every time. */
function unitFromId(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 4294967296;
}

export interface MoonInstances {
  ids: string[];
  /** x, y, z per moon: on the plane, y = 0. */
  positions: Float32Array;
  radii: Float32Array;
  /** The centre of each moon's planet (the sun's for About me), for the distance fade. */
  centres: Float32Array;
  /** The ramp the moon takes its colour from, or null for About me (and a moon without a planet). */
  ramps: (ProjectRamp | null)[];
  /** The moon's project (null for About me), for "this planet's moons are focused". */
  projects: (string | null)[];
  /** Saved in the last day. */
  fresh: boolean[];
}

export function moonInstances(
  planets: readonly ScenePlanet[],
  moons: readonly SceneMoon[],
  now: number = Date.now(),
): MoonInstances {
  const byProject = new Map(planets.map((p) => [p.projectId, p]));
  const n = moons.length;
  const out: MoonInstances = {
    ids: new Array<string>(n),
    positions: new Float32Array(n * 3),
    radii: new Float32Array(n),
    centres: new Float32Array(n * 3),
    ramps: new Array<ProjectRamp | null>(n),
    projects: new Array<string | null>(n),
    fresh: new Array<boolean>(n),
  };
  moons.forEach((moon, i) => {
    const planet = moon.projectId === null ? undefined : byProject.get(moon.projectId);
    out.ids[i] = moon.id;
    out.positions.set([moon.x, 0, moon.z], i * 3);
    const size = 1 + SIZE_SPREAD * (2 * unitFromId(moon.id) - 1);
    const fresh = now - Date.parse(moon.createdAt) < NEW_FOR_MS;
    out.fresh[i] = fresh;
    out.radii[i] =
      (moon.pinned ? MOON_RADIUS * PINNED_SCALE : MOON_RADIUS) * size * (fresh ? NEW_SCALE : 1);
    out.centres.set(planet ? [planet.x, 0, planet.z] : [0, 0, 0], i * 3);
    out.ramps[i] = planet ? planet.ramp : null;
    out.projects[i] = planet ? planet.projectId : null;
  });
  return out;
}
