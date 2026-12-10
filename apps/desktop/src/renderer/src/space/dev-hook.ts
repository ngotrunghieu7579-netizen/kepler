// A debugging aid for the dev checks (main/dev-checks.ts): `window.__keplerSpace` lets the check put
// the camera at a distance and find where a body is on the screen, so it can zoom to a level and
// move a real pointer over a moon. It reads and moves nothing else and holds no data.
export interface DevHook {
  /** Puts the camera at this distance from the sun (a cut), at the home angles. */
  place?: (distance: number) => void;
  /** Where a world point on the plane (x, z) is in the window (client pixels), or null behind the camera. */
  /** The moons the scene has: where each is (world x, z) and its title. */
  moons?: () => { x: number; z: number; title: string }[];
  point?: (x: number, z: number) => { x: number; y: number } | null;
  /** The planets the scene has: where each is (world x, z), its radius and name. */
  planets?: () => { id: string; name: string; x: number; z: number; radius: number }[];
  /**
   * What the camera controls are doing, for finding a camera that keeps asking for frames: how
   * many of each event they sent, and how far each spring is from its end.
   */
  diagnose?: () => Record<string, unknown>;
}

export function devHook(): DevHook {
  const w = window as unknown as { __keplerSpace?: DevHook };
  w.__keplerSpace ??= {};
  return w.__keplerSpace;
}
