// The camera over the space, as in the approved prototype (Agreed 2026-12-07). Five numbers place
// it: what it looks at (tx, tz, on the plane), how far away it is (d), how far round (az) and how
// high above the plane (el). Each follows its goal on a critically damped spring: a smooth start,
// no overshoot, and a new goal mid-way simply bends the path. The whole system turns slowly while
// it is all in view; a drag turns it by hand, sideways only; the wheel zooms within limits.
//
// The goals come from what the app shows: the whole system, the sun, or a planet (followed as it
// goes round). Pure: no three.js, no React, so it is tested in node.

export const deg = (d: number): number => (d * Math.PI) / 180;

export const SPRING = {
  /** The spring's natural frequency, per second: settled in a little over a second. */
  rate: 5.2,
  /** Frames longer than this are taken as this, so a stall doesn't throw the camera. */
  maxStep: 0.05,
} as const;

export const VIEW = {
  /** Vertical field of view, degrees. */
  fov: 34,
  /** How high above the plane the camera looks from over the whole system and the sun. */
  homeElevation: deg(24),
  /** And over a planet: lower, so it reads as a globe with its moons around it. */
  focusElevation: deg(14),
  /** A planet is seen from this far round from the sun's side, so its lit face shows. */
  focusTurn: 1.45,
  /** The slow turn of the whole system, radians per second. */
  turnRate: 0.012,
  /** A drag turns the view by this much per pixel. */
  dragRate: 0.006,
  /** The wheel's zoom: its range around the view's own distance, and its rate per wheel unit. */
  zoom: { min: 0.45, max: 1.7, rate: 0.0012 },
  /** The sun's view: this many sun radii away, or farther if its moons reach far out. */
  sunDistance: 6.5,
} as const;

export const KEYS = ["tx", "tz", "d", "az", "el"] as const;
export type CameraKey = (typeof KEYS)[number];
export type CameraState = Record<CameraKey, number>;

export const zeroVelocity = (): CameraState => ({ tx: 0, tz: 0, d: 0, az: 0, el: 0 });

/**
 * One step of the springs toward `goal`. Returns whether the camera still moves (false: it has
 * arrived and was snapped exactly onto the goal).
 */
export function stepCamera(
  cur: CameraState,
  vel: CameraState,
  goal: CameraState,
  seconds: number,
  rate: number = SPRING.rate,
): boolean {
  const dt = Math.min(Math.max(seconds, 0), SPRING.maxStep);
  let moving = false;
  for (const k of KEYS) {
    const a = rate * rate * (goal[k] - cur[k]) - 2 * rate * vel[k];
    vel[k] += a * dt;
    cur[k] += vel[k] * dt;
    const scale = k === "az" || k === "el" ? 1e-4 : 1e-4 * Math.max(1, Math.abs(goal.d));
    if (Math.abs(goal[k] - cur[k]) > scale || Math.abs(vel[k]) > scale) moving = true;
  }
  if (!moving) {
    for (const k of KEYS) {
      cur[k] = goal[k];
      vel[k] = 0;
    }
  }
  return moving;
}

/**
 * Whether the camera cuts straight to its goal instead of gliding: with reduced motion, and under
 * a sheet, the palette or a dialog, where the space is dimmed and still (SP-28).
 */
export const cutsToGoal = (dimmed: boolean, reducedMotion: boolean): boolean =>
  dimmed || reducedMotion;

/** `angle` moved by whole turns to within half a turn of `from`: the short way round. */
export function nearestTurn(angle: number, from: number): number {
  let a = angle;
  while (a - from > Math.PI) a -= 2 * Math.PI;
  while (a - from < -Math.PI) a += 2 * Math.PI;
  return a;
}

/**
 * Home's turn: the whole turn nearest to the system's turn `az`, so Home brings the view back to
 * the home angle the short way round, however far it was dragged or has turned by itself (SP-25).
 */
export const homeTurn = (az: number): number => Math.round(az / (2 * Math.PI)) * 2 * Math.PI;

/** The room the window leaves for the system, beside the home screen's legend. */
function usableShare(width: number): number {
  const side = width > 1100 ? 520 : width > 760 ? 440 : 40;
  return Math.max(0.45, (width - side) / width);
}

/**
 * How far the camera stands to see the whole system: its width fits the room beside the legend,
 * its depth fits the window's height. `extent` is the farthest band edge from the sun.
 */
export function homeDistance(extent: number, width: number, height: number): number {
  const e = Math.max(Number.isFinite(extent) ? extent : 0, 2.6) * 0.96;
  const tanH = Math.tan(deg(VIEW.fov / 2));
  const aspect = height > 0 ? width / height : 1;
  return Math.max(e / (tanH * aspect * usableShare(width)), (e * 0.62) / tanH);
}

/**
 * The camera's far plane for a system of this extent (SP-12): the farthest the camera can stand
 * (home, zoomed all the way out) plus the whole system behind what it looks at, with room to
 * spare. Never under 400, the old fixed value.
 */
export function farPlane(extent: number, width: number, height: number): number {
  const e = Number.isFinite(extent) && extent > 0 ? extent : 0;
  return Math.max(400, (homeDistance(e, width, height) * VIEW.zoom.max + e) * 1.25);
}

/** How far the camera stands from a planet: the prototype's, or farther for a wide ring of moons. */
export const planetDistance = (radius: number, bandOuter: number): number =>
  Math.max(radius * 11 + 0.957, bandOuter * 6);

/** How far the camera stands from the sun. */
export const sunDistance = (bandOuter: number): number =>
  Math.max(VIEW.sunDistance, bandOuter * 4.7);

/** What the camera shows now. */
export type CameraFocus =
  | { kind: "system"; extent: number }
  | { kind: "sun"; bandOuter: number }
  | { kind: "planet"; x: number; z: number; radius: number; bandOuter: number };

/** What the user has done to the view: the turns they dragged and the zoom they wheeled. */
export interface CameraHands {
  /** The system view's (and the sun's) turn: it also moves by itself, slowly. */
  homeAz: number;
  /** A planet view's turn, from the sun's side. */
  focusTurn: number;
  zoom: number;
}

export const freshHands = (): CameraHands => ({ homeAz: 0, focusTurn: VIEW.focusTurn, zoom: 1 });

/** The camera's goal for `focus` in a window `width` × `height`. */
export function goalFor(
  focus: CameraFocus,
  hands: CameraHands,
  width: number,
  height: number,
): CameraState {
  if (focus.kind === "planet") {
    return {
      tx: focus.x,
      tz: focus.z,
      d: planetDistance(focus.radius, focus.bandOuter) * hands.zoom,
      az: Math.atan2(focus.x, focus.z) + hands.focusTurn,
      el: VIEW.focusElevation,
    };
  }
  const d =
    focus.kind === "sun" ? sunDistance(focus.bandOuter) : homeDistance(focus.extent, width, height);
  return { tx: 0, tz: 0, d: d * hands.zoom, az: hands.homeAz, el: VIEW.homeElevation };
}

/** The wheel: a new zoom, within its range. */
export const wheelZoom = (zoom: number, deltaY: number): number =>
  Math.min(VIEW.zoom.max, Math.max(VIEW.zoom.min, zoom * Math.exp(deltaY * VIEW.zoom.rate)));

/** A drag of `dx` pixels: the turn it gives (the system follows the pointer). */
export const dragTurn = (dx: number): number => -dx * VIEW.dragRate;

/** The camera's place in the world for a state: on the sphere around what it looks at. */
export function cameraPosition(c: CameraState): [number, number, number] {
  return [
    c.tx + Math.sin(c.az) * Math.cos(c.el) * c.d,
    Math.sin(c.el) * c.d,
    c.tz + Math.cos(c.az) * Math.cos(c.el) * c.d,
  ];
}

/**
 * How far the picture is shifted sideways, in pixels: a body in view moves left of the side list
 * (or the reading panel) on the right; the whole system moves a little right of the legend.
 */
export function viewShift(focused: boolean, width: number, panel: number): number {
  if (focused) return width > 760 ? panel / 2 : 0;
  return width > 1100 ? -30 : 0;
}
