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
  /**
   * How far along the ray the nearest body's surface is (pickBodyAt): a moon wholly behind it is
   * hidden by it and can't be picked (SP-10).
   */
  maxDistance: number = Number.POSITIVE_INFINITY,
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
    // The moon's near side is beyond the body's surface: the body hides it.
    if (hit.copy(sphere.center).sub(ray.origin).dot(ray.direction) - radius > maxDistance) continue;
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

/**
 * Further than this between press and release, in any direction, is a drag (which turns the
 * camera), not a click. One threshold for both, so every press is one or the other (SP-22).
 */
export const CLICK_DRAG_PX = 4;

/** Whether a pointer that moved this far from where it was pressed is dragging. */
export const isDrag = (dx: number, dy: number): boolean => Math.hypot(dx, dy) > CLICK_DRAG_PX;

export interface ClickTracker {
  down(button: number, x: number, y: number, at: number): void;
  /** Whether this release ends a click: same button, hardly moved. However long it was held. */
  up(button: number, x: number, y: number, at: number): boolean;
}

export function createClickTracker(): ClickTracker {
  let start: { button: number; x: number; y: number } | null = null;
  return {
    down(button, x, y) {
      start = { button, x, y };
    },
    up(button, x, y) {
      const s = start;
      start = null;
      if (!s || s.button !== button) return false;
      return !isDrag(x - s.x, y - s.y);
    },
  };
}

/** What a pointer move does to the view's drag. */
export type DragStep = "none" | "start" | "turn";

export interface DragTracker {
  down(x: number, y: number): void;
  /** A move with these buttons held: no button held ends the drag (a release missed). */
  move(x: number, y: number, buttons: number): DragStep;
  /** The drag ends: a release, a cancelled pointer, the window losing focus (SP-21). */
  end(): void;
  dragging(): boolean;
}

/** The view's drag: it starts once the pointer has moved past the click threshold, any way. */
export function createDragTracker(): DragTracker {
  let start: { x: number; y: number; moved: boolean } | null = null;
  return {
    down(x, y) {
      start = { x, y, moved: false };
    },
    move(x, y, buttons) {
      if (!start) return "none";
      if (buttons === 0) {
        start = null;
        return "none";
      }
      if (start.moved) return "turn";
      if (!isDrag(x - start.x, y - start.y)) return "none";
      start.moved = true;
      return "start";
    },
    end() {
      start = null;
    },
    dragging: () => start?.moved === true,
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
  return pickBodyAt(raycaster, bodies, scale)?.hit ?? null;
}

/**
 * `pickBody`, with how far along the ray the body's surface is: the nearest surface wins, and a
 * moon behind it is hidden (pickMoon's `maxDistance`, SP-10).
 */
export function pickBodyAt(
  raycaster: Raycaster,
  bodies: readonly PickBody[],
  scale = 1,
): { hit: BodyHit; distance: number } | null {
  const { ray } = raycaster;
  let best: BodyHit | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const body of bodies) {
    bodySphere.center.set(body.x, 0, body.z);
    bodySphere.radius = body.radius * scale;
    if (ray.intersectSphere(bodySphere, hit) === null) continue;
    const distance = hit.sub(ray.origin).dot(ray.direction);
    if (distance < 0) continue;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = body.hit;
    }
  }
  return best === null ? null : { hit: best, distance: bestDistance };
}

const sameBody = (a: BodyHit | null, b: BodyHit | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.kind === b.kind &&
    (a.kind === "sun" || (b.kind === "planet" && a.projectId === b.projectId)));

/**
 * Writes the canvas's hover. A pointer move always writes what is under it. A pick again under a
 * still pointer (SP-20) writes only when that changed, so it never takes away a card that
 * something else showed since (a name or a list row focused from the keyboard).
 */
export function createHoverWriter(write: (moon: string | null, body: BodyHit | null) => void) {
  let last: { moon: string | null; body: BodyHit | null } | null = null;
  return {
    moved(moon: string | null, body: BodyHit | null): void {
      last = { moon, body };
      write(moon, body);
    },
    repicked(moon: string | null, body: BodyHit | null): void {
      if (last && last.moon === moon && sameBody(last.body, body)) return;
      last = { moon, body };
      write(moon, body);
    },
    /** The pointer left, or a drag began: the next pick under a still pointer writes. */
    forget(): void {
      last = null;
    },
  };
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
