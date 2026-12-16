import { type Camera, Vector3 } from "three";
import type { Galaxy } from "./dynamics";

// The galaxy's answers to the dev hook (../dev-hook.ts): its moons, and where a point is in the window.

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
