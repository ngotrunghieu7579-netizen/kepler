import { type Camera, Vector3 } from "three";
import type { Galaxy } from "./galaxy/dynamics";

// A debugging aid for the dev checks (main/dev-checks.ts) and the e2e tests: `window.__keplerSpace`
// lets a check put the camera at a distance and find where a body is on the screen, so it can zoom
// to a level and move a real pointer over a moon. It reads and moves nothing else and holds no data.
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

/** The galaxy's memories (moons in a topic, asteroids in a belt) for `moons()`. */
export function galaxyMoons(scene: Galaxy, changed: ReadonlySet<string>) {
  return scene.nodes
    .filter((n) => n.type === "moon" || n.type === "asteroid")
    .map((n) => ({
      id: n.id,
      x: n.x,
      z: n.z,
      title: n.title,
      dependencyChanged: changed.has(n.id),
    }));
}

/**
 * `point()` for the galaxy. Its bodies are not on one plane, so a point given by a body's x and z
 * (as `moons()` gives them) is projected at that body's height; any other point at height 0.
 * `size` is the canvas's box in the window, as fiber measures it.
 */
export function galaxyPoint(
  scene: Galaxy,
  camera: Camera,
  size: { width: number; height: number; left: number; top: number },
  x: number,
  z: number,
) {
  let y = 0,
    nearest = 1e-3;
  for (const n of scene.nodes) {
    const d = Math.hypot(n.x - x, n.z - z);
    if (d < nearest) {
      nearest = d;
      y = n.y;
    }
  }
  camera.updateMatrixWorld();
  const v = new Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse);
  if (-v.z <= 0) return null;
  v.applyMatrix4(camera.projectionMatrix);
  return {
    x: size.left + (1 + v.x) * size.width * 0.5,
    y: size.top + (1 - v.y) * size.height * 0.5,
  };
}
