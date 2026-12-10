// The camera over the space (space spec §5): it turns all the way around what it looks at at one
// fixed tilt (Agreed 2026-12-07: no vertical steering), and zooms in and out. It never pans by hand:
// what it looks at is the sun, or the body the app glides to (a planet, a memory's moon). Angles
// in radians; distances in world units, where the sun's radius is 1.
//
// The views below are pure and know only the bands and positions the scene gives.
import CameraControlsImpl from "camera-controls";
import { Box3, Vector3 } from "three";
import { frameDelta, glideOptions } from "./motion";

const deg = (d: number) => (d * Math.PI) / 180;

export const CAMERA = {
  /** Vertical field of view, degrees. Narrow enough that the plane doesn't bend at the edges. */
  fov: 40,
  /** From straight down (0) to the horizon (90°): low over the plane, so the system reads as 3D. */
  polarAngle: deg(62),
  /** The tilt is fixed: a drag only turns the system round (Agreed 2026-12-07). */
  polarRange: [deg(62), deg(62)],
  /**
   * Builder: home frames a system of one or two orbits above the dock; max leaves room for the
   * opening (1.4 × home) and a little more. min lets a memory's view (3.5) stand unclamped.
   * These are the floors of `limitsFor`: a bigger system raises home and max.
   */
  distance: { min: 3, max: 66, home: 46 },
} as const;

const clamp = (value: number, [lo, hi]: readonly [number, number]) =>
  Math.min(hi, Math.max(lo, value));

export const clampPolar = (angle: number) => clamp(angle, CAMERA.polarRange);

export interface View {
  target: [number, number, number];
  distance: number;
}

export interface DistanceLimits {
  min: number;
  max: number;
  home: number;
}

/** The limits for a system whose farthest band edge is `extent` from the sun. A broken extent counts as none. */
export function limitsFor(extent: number): { distance: DistanceLimits; panRadius: number } {
  const e = Number.isFinite(extent) && extent > 0 ? extent : 0;
  return {
    distance: {
      min: CAMERA.distance.min,
      // Home: the near edge of the outermost orbit clears the dock at the home tilt. Max: the
      // opening starts at 1.4 × home and must not be clamped.
      max: Math.max(CAMERA.distance.max, e * 3.4 * MAX_OVER_HOME),
      home: Math.max(CAMERA.distance.home, e * 3.4),
    },
    panRadius: e + 4,
  };
}

/** How much farther than home the camera may zoom out. */
const MAX_OVER_HOME = 1.45;

/** How far a canvas must see for a system of this extent: the farthest camera plus the system. */
export function farFor(extent: number): number {
  const e = Number.isFinite(extent) && extent > 0 ? extent : 0;
  return Math.max(500, limitsFor(e).distance.max + e + 10);
}

const clampDistance = (distance: number, { min, max }: { min: number; max: number }) =>
  Math.min(max, Math.max(min, distance));

export const viewOf = (
  target: [number, number, number],
  distance: number,
  limits: { min: number; max: number },
): View => ({ target, distance: clampDistance(distance, limits) });

/** The whole system, the sun in the middle. */
export function systemView(extent: number): View {
  return { target: [0, 0, 0], distance: limitsFor(extent).distance.home };
}

/** The window around the space: the side list's or panel's share of its width, and its aspect. */
export interface Room {
  fraction: number;
  aspect: number;
}

const NO_ROOM: Room = { fraction: 0, aspect: 16 / 9 };
const TAN_HALF_FOV = Math.tan((CAMERA.fov * Math.PI) / 360);
/** The body and its rings fill at most this share of the room they're given. */
const FILL = 0.8;

/**
 * A planet or the sun with its moon rings (the planet view): close enough that the rings fill the
 * room the side list leaves, never closer than 3.2 times the band's edge. The camera looks a
 * little to the right of the body (along the camera's right at `azimuth`), so the body sits in the
 * middle of that room.
 */
export function bodyView(
  body: { x: number; z: number; band: { inner: number; outer: number } },
  limits: { min: number; max: number } = limitsFor(0).distance,
  room: Room = NO_ROOM,
  azimuth = 0,
): View {
  const edge = Math.max(body.band.outer, 0.5);
  const aspect = Number.isFinite(room.aspect) && room.aspect > 0 ? room.aspect : NO_ROOM.aspect;
  const across = Math.max(0.2, (1 - room.fraction) * aspect);
  const distance = clampDistance(
    Math.max(edge * 3.2, edge / (FILL * TAN_HALF_FOV * Math.min(1, across))),
    limits,
  );
  return {
    target: shiftRight([body.x, body.z], room.fraction * distance * TAN_HALF_FOV * aspect, azimuth),
    distance,
  };
}

/** A point on the plane, moved `by` along the camera's right at `azimuth`. */
function shiftRight([x, z]: [number, number], by: number, azimuth: number): View["target"] {
  return [x + Math.cos(azimuth) * by, 0, z - Math.sin(azimuth) * by];
}

/** The reading panel: its width and its gap to the window's edge, in pixels (ReadingPanel.module.css). */
export const PANEL = { width: 420, margin: 16 } as const;

/** The share of the window's width the panel covers, never more than 0.8. */
export function panelFraction(viewportWidth: number): number {
  if (!(viewportWidth > 0)) return 0;
  return Math.min(0.8, (PANEL.width + PANEL.margin) / viewportWidth);
}

/**
 * One memory's moon, from 3.5, with the panel's room accounted for: the camera looks a little to
 * the right of the moon (along the camera's right at `azimuth`), so the moon sits in the middle of
 * the part of the window the panel leaves. `fraction` is the panel's share of the window's width.
 */
export function moonView(
  moon: { x: number; z: number },
  room: { fraction: number; aspect: number },
  azimuth: number,
  limits: { min: number; max: number } = limitsFor(0).distance,
): View {
  const distance = clampDistance(3.5, limits);
  const aspect = Number.isFinite(room.aspect) ? Math.max(0, room.aspect) : 0;
  return {
    target: shiftRight([moon.x, moon.z], room.fraction * distance * TAN_HALF_FOV * aspect, azimuth),
    distance,
  };
}

/** camera-controls with the space's frame timing: an idle gap counts as one frame (motion.ts). */
export class SpaceControls extends CameraControlsImpl {
  override update(delta: number): boolean {
    return super.update(frameDelta(delta));
  }
}

/**
 * The limits and the input map (spec §5, Agreed 2026-12-05, tilt fixed 2026-12-07): drag (left
 * or right button) turns around the sun, sideways only; the wheel zooms toward the sun. No pan: the sun stays in the middle. On touch, one
 * finger turns and two zoom.
 */
export function configureControls(controls: CameraControlsImpl, reducedMotion: boolean): void {
  const { ACTION } = CameraControlsImpl;
  controls.minPolarAngle = CAMERA.polarRange[0];
  controls.maxPolarAngle = CAMERA.polarRange[1];
  controls.minAzimuthAngle = Number.NEGATIVE_INFINITY;
  controls.maxAzimuthAngle = Number.POSITIVE_INFINITY;
  controls.smoothTime = glideOptions(reducedMotion).smoothTime;
  // A drag follows the pointer closely; with reduced motion it follows exactly.
  controls.draggingSmoothTime = reducedMotion ? 0 : DRAGGING_SMOOTH_TIME;
  // Zoom toward the sun, not the pointer, so the sun never leaves the middle.
  controls.dollyToCursor = false;
  controls.mouseButtons.left = ACTION.ROTATE;
  controls.mouseButtons.middle = ACTION.DOLLY;
  controls.mouseButtons.right = ACTION.ROTATE;
  controls.mouseButtons.wheel = ACTION.DOLLY;
  controls.touches.one = ACTION.TOUCH_ROTATE;
  controls.touches.two = ACTION.TOUCH_DOLLY;
  controls.touches.three = ACTION.TOUCH_DOLLY;
  // No input moves the focus; only the app's own glides do (focus, memories, Home).
  applyLimits(controls, 0);
}

/** camera-controls' own default for a drag. */
const DRAGGING_SMOOTH_TIME = 0.125;

/**
 * The distance limits and the boundary of what the camera may look at, for a system of this
 * extent. Moves nothing: a camera farther out than the new maximum stays until it is next zoomed.
 */
export function applyLimits(controls: CameraControlsImpl, extent: number): DistanceLimits {
  const { distance, panRadius } = limitsFor(extent);
  controls.minDistance = distance.min;
  controls.maxDistance = distance.max;
  // The target (the sun, a planet, a moon) stays over the system; nothing pans it away.
  controls.setBoundary(
    new Box3(new Vector3(-panRadius, -1, -panRadius), new Vector3(panRadius, 1, panRadius)),
  );
  return distance;
}

/**
 * Glides (or cuts, with reduced motion) to a view, keeping the turn and tilt the user has;
 * `resetAngles` turns back to the home angles too (Home).
 */
export function glideTo(
  controls: CameraControlsImpl,
  view: View,
  reducedMotion: boolean,
  resetAngles = false,
): Promise<unknown> {
  const { enableTransition } = glideOptions(reducedMotion);
  const [x, y, z] = view.target;
  return Promise.all([
    controls.moveTo(x, y, z, enableTransition),
    controls.dollyTo(view.distance, enableTransition),
    resetAngles ? controls.rotateTo(0, CAMERA.polarAngle, enableTransition) : undefined,
  ]);
}

/** Puts the camera at `distance` from the sun, at the home angles, looking at the sun. */
export function placeCamera(
  controls: CameraControlsImpl,
  distance: number,
  enableTransition = false,
): Promise<void> {
  const height = distance * Math.cos(CAMERA.polarAngle);
  const out = distance * Math.sin(CAMERA.polarAngle);
  return controls.setLookAt(0, height, out, 0, 0, 0, enableTransition);
}
