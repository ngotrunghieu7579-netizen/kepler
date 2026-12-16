// A debugging aid for the dev checks (main/dev-checks.ts) and the e2e tests: `window.__keplerSpace`
// lets a check put the camera at a distance and find where a body is on the screen, so it can zoom
// to a level and move a real pointer over a moon. It reads and moves nothing else and holds no data.
// It exists from the first render whenever WebGL is here (App), so its absence means no WebGL; the
// space fills it in once drawn. Kept free of three.js: the main chunk imports it.
export interface DevHook {
  /** Puts the camera at this distance from the sun (a cut), at the home angles. */
  place?: (distance: number) => void;
  /**
   * The moons the scene has: each one's id, where it is (world x, z) at the frame the hook is
   * called, its title, and whether a memory it depends on has evolved since (the hollow ring).
   */
  moons?: () => {
    id: string;
    x: number;
    z: number;
    title: string;
    dependencyChanged: boolean;
  }[];
  /** Where a world point (x, z) is in the window (client pixels), or null behind the camera. */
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
