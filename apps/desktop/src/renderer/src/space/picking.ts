// Picking moons. The instanced mesh's own raycast tests every triangle of every instance, far too
// much for a pointer move over thousands of moons; this tests one sphere per moon, a little larger
// than the moon so a small target is easy to hit (space spec §12), and the one nearest to the ray's
// origin wins. A moon the pointer is right on (its drawn disc) wins over one whose larger hit
// sphere only grazes the pointer, so in close rings the moon under the pointer is the one picked.
// Pure: it reads the mesh's matrices and ids, nothing else.
import { type InstancedMesh, type Raycaster, Sphere, Vector3 } from "three";

/** The hit sphere is this many times the moon's radius. */
export const PICK_SCALE = 2.2;

const sphere = new Sphere();
const hit = new Vector3();

/**
 * The id of the moon the ray hits, or null. `accept` skips instances that are not shown (a moon
 * faded out by distance can't be hovered or clicked). Moon ids are `mesh.userData.moonIds`.
 */
export function pickMoon(
  raycaster: Raycaster,
  mesh: InstancedMesh,
  hitScale: number = PICK_SCALE,
  accept?: (index: number) => boolean,
): string | null {
  const ids = mesh.userData.moonIds as string[] | undefined;
  if (!ids) return null;
  const a = mesh.instanceMatrix.array;
  const { ray } = raycaster;
  // [0]: hits on the moon itself; [1]: hits on the larger sphere only.
  const best = [-1, -1];
  const bestDistance = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const count = Math.min(mesh.count, ids.length);
  for (let i = 0; i < count; i++) {
    if (accept && !accept(i)) continue;
    const o = i * 16;
    // The matrices are a uniform scale and a translation: the radius is the first element.
    const radius = a[o] as number;
    sphere.center.set(a[o + 12] as number, a[o + 13] as number, a[o + 14] as number);
    sphere.radius = radius * hitScale;
    if (ray.intersectSphere(sphere, hit) === null) continue;
    // Behind the ray's origin is not a hit.
    if (hit.sub(ray.origin).dot(ray.direction) < 0) continue;
    const on = ray.distanceSqToPoint(sphere.center) <= radius * radius ? 0 : 1;
    const distance = sphere.center.distanceTo(ray.origin);
    if (distance < (bestDistance[on] as number)) {
      bestDistance[on] = distance;
      best[on] = i;
    }
  }
  const picked = (best[0] as number) >= 0 ? (best[0] as number) : (best[1] as number);
  return picked < 0 ? null : (ids[picked] ?? null);
}

/** Further than this between press and release is a drag (which turns the camera), not a click. */
export const CLICK_DRAG_PX = 4;
/** Held longer than this (ms) is not a click either. */
export const CLICK_MAX_MS = 500;

export interface ClickTracker {
  down(button: number, x: number, y: number, at: number): void;
  /** Whether this release ends a click: same button, hardly moved, quick. */
  up(button: number, x: number, y: number, at: number): boolean;
}

export function createClickTracker(): ClickTracker {
  let start: { button: number; x: number; y: number; at: number } | null = null;
  return {
    down(button, x, y, at) {
      start = { button, x, y, at };
    },
    up(button, x, y, at) {
      const s = start;
      start = null;
      if (!s || s.button !== button) return false;
      return Math.hypot(x - s.x, y - s.y) <= CLICK_DRAG_PX && at - s.at <= CLICK_MAX_MS;
    },
  };
}

/** The sun or a planet, as the pointer finds it. */
export type BodyHit = { kind: "sun" } | { kind: "planet"; projectId: string };

/** A body to test a ray against: where it is on the plane and how big. */
export interface PickBody {
  hit: BodyHit;
  x: number;
  z: number;
  radius: number;
}

const bodySphere = new Sphere();

/**
 * The sun or planet the ray hits, or null; the nearest to the ray's origin when it passes through
 * more than one. The sphere is the body's own: what is drawn is what is clicked.
 */
export function pickBody(
  raycaster: Raycaster,
  bodies: readonly PickBody[],
  /** The overview boost (body-scale.ts): bodies are drawn, and so clicked, this much larger. */
  scale = 1,
): BodyHit | null {
  const { ray } = raycaster;
  let best: BodyHit | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const body of bodies) {
    bodySphere.center.set(body.x, 0, body.z);
    bodySphere.radius = body.radius * scale;
    if (ray.intersectSphere(bodySphere, hit) === null) continue;
    if (hit.sub(ray.origin).dot(ray.direction) < 0) continue;
    const distance = bodySphere.center.distanceTo(ray.origin);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = body.hit;
    }
  }
  return best;
}

export type MoonGesture =
  | { type: "select"; id: string }
  /** A click on the sun or a planet, with no moon in the way. */
  | { type: "focus"; body: BodyHit }
  | { type: "clear" }
  | { type: "menu"; id: string }
  | { type: "closeMenu" }
  | { type: "none" };

/**
 * What a click does, given the moon under it (or none), the sun or planet under it (or none) and
 * the button: 0 left, 2 right. A moon wins over the body it orbits.
 */
export function moonGesture(
  hit: string | null,
  button: number,
  body: BodyHit | null = null,
): MoonGesture {
  if (button === 0) {
    if (hit !== null) return { type: "select", id: hit };
    return body === null ? { type: "clear" } : { type: "focus", body };
  }
  if (button === 2) return hit === null ? { type: "closeMenu" } : { type: "menu", id: hit };
  return { type: "none" };
}
