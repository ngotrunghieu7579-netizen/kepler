// The space's camera and motion, in node: the limits, the glides, the opening and the frames the
// canvas asks for. jsdom has no WebGL, so nothing here draws; the camera is the real
// camera-controls driving a real three.js camera, as the canvas runs it.
import type { SpaceScene } from "@kepler/backend/protocol";
import CameraControlsImpl from "camera-controls";
import * as THREE from "three";
import { beforeAll, describe, expect, it } from "vitest";
import {
  applyLimits,
  bodyView,
  CAMERA,
  clampPolar,
  configureControls,
  glideTo,
  limitsFor,
  moonView,
  PANEL,
  panelFraction,
  placeCamera,
  SpaceControls,
  systemView,
  viewOf,
} from "../src/renderer/src/space/camera";
import {
  createOpeningGate,
  frameDelta,
  glideOptions,
  OPENING,
  type OpeningRun,
  openingDistance,
  stepOpening,
} from "../src/renderer/src/space/motion";
import { planetsBySize, refocusFor, viewForNav } from "../src/renderer/src/space/nav-view";
import type { Nav } from "../src/renderer/src/state/app-state";

const deg = (d: number) => (d * Math.PI) / 180;
const FRAME_MS = 1000 / 60;

beforeAll(() => {
  // camera-controls keeps a DOMRect for its element, which node doesn't have. Nothing here
  // reads it: these controls are never connected to an element.
  globalThis.DOMRect ??= class {
    x = 0;
    y = 0;
    width = 0;
    height = 0;
    top = 0;
    left = 0;
    right = 0;
    bottom = 0;
  } as unknown as typeof DOMRect;
  CameraControlsImpl.install({ THREE });
});

function makeControls(reducedMotion = false) {
  const camera = new THREE.PerspectiveCamera(CAMERA.fov, 16 / 10, 0.1, 1000);
  const controls = new SpaceControls(camera);
  configureControls(controls, reducedMotion);
  return { camera, controls };
}

describe("camera limits", () => {
  it("camera limits fix the tilt, never the turn", () => {
    expect(CAMERA.polarAngle).toBeCloseTo(deg(62));
    expect(CAMERA.polarRange[0]).toBeCloseTo(deg(62));
    expect(CAMERA.polarRange[1]).toBeCloseTo(deg(62));

    expect(clampPolar(deg(5))).toBeCloseTo(deg(62));
    expect(clampPolar(deg(95))).toBeCloseTo(deg(62));
    expect(clampPolar(deg(50))).toBeCloseTo(deg(62));
  });

  it("the input map turns and zooms around the sun, and never pans", () => {
    const { controls } = makeControls();
    const { ACTION } = CameraControlsImpl;
    expect(controls.mouseButtons.left).toBe(ACTION.ROTATE);
    expect(controls.mouseButtons.right).toBe(ACTION.ROTATE);
    expect(controls.mouseButtons.wheel).toBe(ACTION.DOLLY);
    expect(controls.dollyToCursor).toBe(false);
    const actions = [
      ...Object.values(controls.mouseButtons),
      ...Object.values(controls.touches),
    ] as number[];
    for (const pan of [ACTION.TRUCK, ACTION.SCREEN_PAN, ACTION.OFFSET]) {
      expect(actions.some((a) => (a & pan) === pan)).toBe(false);
    }
    expect(controls.minAzimuthAngle).toBe(Number.NEGATIVE_INFINITY);
    expect(controls.maxAzimuthAngle).toBe(Number.POSITIVE_INFINITY);
  });

  it("the configured controls hold the tilt and the distance, and keep the sun in the middle", () => {
    const { controls } = makeControls();
    placeCamera(controls, CAMERA.distance.home);
    controls.update(FRAME_MS / 1000);
    expect(controls.polarAngle).toBeCloseTo(deg(62));
    expect(controls.azimuthAngle).toBeCloseTo(0);
    expect(controls.distance).toBeCloseTo(CAMERA.distance.home);

    // All the way around: a turn past half a circle is kept, not clamped.
    controls.rotateTo(deg(200), deg(5), false);
    controls.update(FRAME_MS / 1000);
    expect(controls.azimuthAngle).toBeCloseTo(deg(200));
    expect(controls.polarAngle).toBeCloseTo(deg(62));
    expect(controls.getTarget(new THREE.Vector3()).length()).toBeCloseTo(0);

    controls.rotateTo(deg(-120), deg(95), false);
    controls.update(FRAME_MS / 1000);
    expect(controls.azimuthAngle).toBeCloseTo(deg(-120));
    expect(controls.polarAngle).toBeCloseTo(deg(62));

    controls.dollyTo(CAMERA.distance.max * 3, false);
    controls.update(FRAME_MS / 1000);
    expect(controls.distance).toBeCloseTo(CAMERA.distance.max);
    controls.dollyTo(0.5, false);
    controls.update(FRAME_MS / 1000);
    expect(controls.distance).toBeCloseTo(CAMERA.distance.min);
    // Close enough for a moon's view (3.5), which the panel's room shifts but never clamps.
    expect(CAMERA.distance.min).toBeLessThanOrEqual(3);
  });

  it("the distances leave room for the opening and the whole system", () => {
    const { min, max, home } = CAMERA.distance;
    expect(0 < min && min < home && home < max).toBe(true);
    expect(max).toBeGreaterThanOrEqual(OPENING.fromScale * home);
  });
});

/** Runs the controls frame by frame until `ms`, recording the distance to the end point. */
function glide(controls: SpaceControls, camera: THREE.Camera, to: THREE.Vector3, ms: number) {
  const left: { at: number; distance: number }[] = [];
  for (let t = 0; t <= ms; t += FRAME_MS) {
    controls.update(FRAME_MS / 1000);
    left.push({ at: t, distance: camera.position.distanceTo(to) });
  }
  return left;
}

describe("glides", () => {
  it("glide about 900 ms, damped, with no overshoot", () => {
    const { camera, controls } = makeControls();
    placeCamera(controls, CAMERA.distance.home);
    controls.update(FRAME_MS / 1000);
    const options = glideOptions(false);
    expect(options.enableTransition).toBe(true);
    expect(controls.smoothTime).toBe(options.smoothTime);

    controls.setLookAt(10, 14, 24, 10, 0, 10, options.enableTransition);
    const end = new THREE.Vector3(10, 14, 24);
    const start = camera.position.distanceTo(end);
    const left = glide(controls, camera, end, 1500);

    // Still on its way at 450 ms, all but there by 900 ms.
    const at = (ms: number) => left.find((l) => l.at >= ms)?.distance ?? Number.NaN;
    expect(at(450)).toBeGreaterThan(start * 0.05);
    expect(at(900)).toBeLessThan(start * 0.03);
    // Never past the end and back: the distance to it only shrinks.
    for (let i = 1; i < left.length; i++) {
      expect(left[i]?.distance).toBeLessThanOrEqual((left[i - 1]?.distance ?? 0) + 1e-9);
    }
  });

  it("reduced motion turns glides into cuts and skips the opening", () => {
    const cut = glideOptions(true);
    expect(cut.enableTransition).toBe(false);

    const { camera, controls } = makeControls(true);
    placeCamera(controls, CAMERA.distance.home);
    controls.update(FRAME_MS / 1000);
    controls.setLookAt(10, 14, 24, 10, 0, 10, cut.enableTransition);
    controls.update(FRAME_MS / 1000);
    expect(camera.position.distanceTo(new THREE.Vector3(10, 14, 24))).toBeLessThan(1e-6);

    const gate = createOpeningGate();
    expect(gate.pending(true)).toBe(false);
    expect(gate.claim(true)).toBe(false);
  });

  it("a frame after a long idle moves the camera by one frame, not the whole way", () => {
    // Fiber's first frame after idling carries the whole idle time as its delta; a glide must not
    // become a cut because of it.
    expect(frameDelta(30)).toBeCloseTo(1 / 60);
    expect(frameDelta(1 / 60)).toBeCloseTo(1 / 60);
    expect(frameDelta(1 / 30)).toBeCloseTo(1 / 30);

    const { camera, controls } = makeControls();
    placeCamera(controls, CAMERA.distance.home);
    controls.update(FRAME_MS / 1000);
    const end = new THREE.Vector3(10, 14, 24);
    controls.setLookAt(10, 14, 24, 10, 0, 10, true);
    const start = camera.position.distanceTo(end);
    controls.update(30);
    expect(camera.position.distanceTo(end)).toBeGreaterThan(start * 0.5);
  });
});

describe("the opening", () => {
  it("settles in from 1.4 times the home distance over about 1.2 s", () => {
    const home = CAMERA.distance.home;
    expect(OPENING.fromScale).toBe(1.4);
    expect(OPENING.durationMs).toBe(1200);
    expect(openingDistance(home, 0)).toBeCloseTo(1.4 * home);
    expect(openingDistance(home, 1200)).toBe(home);
    expect(openingDistance(home, 5000)).toBe(home);
    // Eases out: most of the way early, never past home.
    expect(openingDistance(home, 600)).toBeLessThan(home * 1.1);
    let last = Number.POSITIVE_INFINITY;
    for (let t = 0; t <= 1300; t += 10) {
      const d = openingDistance(home, t);
      expect(d).toBeLessThanOrEqual(last);
      expect(d).toBeGreaterThanOrEqual(home);
      last = d;
    }
  });

  it("plays once per launch", () => {
    const gate = createOpeningGate();
    expect(gate.pending(false)).toBe(true);
    expect(gate.claim(false)).toBe(true);
    expect(gate.pending(false)).toBe(false);
    expect(gate.claim(false)).toBe(false);
  });
});

/**
 * Fiber's on-demand loop, as the canvas runs it: invalidate() asks for one frame; a frame runs
 * the opening (useFrame, before the controls), then the controls' update with the frame delta.
 * drei's CameraControls calls invalidate() on the controls' update, wake, control and
 * transitionstart events; the same wiring is made here.
 */
function demandLoop(controls: SpaceControls) {
  let wanted = false;
  let now = 0;
  const invalidations: number[] = [];
  const invalidate = () => {
    wanted = true;
    invalidations.push(now);
  };
  for (const type of ["update", "wake", "control", "transitionstart"] as const) {
    controls.addEventListener(type, invalidate);
  }
  let opening: OpeningRun | null = null;
  return {
    invalidate,
    invalidations,
    startOpening() {
      opening = { startedAt: null };
      invalidate();
    },
    /** Runs the loop until `until` ms, a 60 Hz display. */
    run(until: number) {
      let last = now;
      for (; now <= until; now += FRAME_MS) {
        if (!wanted) continue;
        wanted = false;
        if (opening && !stepOpening(opening, controls, now, CAMERA.distance.home)) opening = null;
        controls.update(frameDelta((now - last) / 1000));
        last = now;
      }
    },
  };
}

describe("frames", () => {
  it("the canvas requests no frames while idle", () => {
    const { camera, controls } = makeControls();
    const loop = demandLoop(controls);
    // Mounted under the List sheet: placed for the opening, one frame drawn.
    placeCamera(controls, OPENING.fromScale * CAMERA.distance.home);
    loop.invalidate();
    loop.run(2000);
    expect(loop.invalidations.filter((t) => t > 100)).toEqual([]);

    // The sheet closes: the opening plays, then nothing more is drawn.
    const opened = 2000;
    loop.startOpening();
    loop.run(opened + OPENING.durationMs + 2000);
    const during = loop.invalidations.filter((t) => t >= opened && t <= opened + 1200);
    expect(during.length).toBeGreaterThan(30);
    const after = loop.invalidations.filter((t) => t > opened + OPENING.durationMs + 100);
    expect(after).toEqual([]);
    expect(camera.position.length()).toBeCloseTo(CAMERA.distance.home, 5);
  });

  it("reduced motion draws the space once and then nothing", () => {
    const { controls } = makeControls(true);
    const loop = demandLoop(controls);
    placeCamera(controls, CAMERA.distance.home);
    loop.invalidate();
    loop.run(1500);
    expect(loop.invalidations.filter((t) => t > 100)).toEqual([]);
  });
});

describe("limits by the system's extent", () => {
  it("an empty or tiny system gives the plan's floor, never NaN (Review focus 5)", () => {
    for (const extent of [0, 2, Number.NaN, -3]) {
      const { distance, panRadius } = limitsFor(extent);
      expect(distance.home, String(extent)).toBe(46);
      expect(distance.max).toBe(66);
      expect(distance.min).toBe(CAMERA.distance.min);
      expect(Number.isFinite(panRadius)).toBe(true);
      expect(panRadius).toBeGreaterThan(0);
    }
  });

  it("a big system gets home 3.4 times its extent, max 1.45 times home, and a pan radius past it", () => {
    const { distance, panRadius } = limitsFor(40);
    expect(distance.home).toBeCloseTo(136);
    expect(distance.max).toBeCloseTo(197.2);
    // The opening starts at 1.4 × home and is never clamped.
    expect(distance.max).toBeGreaterThanOrEqual(1.4 * distance.home);
    expect(panRadius).toBeCloseTo(44);
    expect(distance.home).toBeLessThan(distance.max);
  });

  it("systemView looks at the sun from the home distance", () => {
    expect(systemView(0)).toEqual({ target: [0, 0, 0], distance: 46 });
    expect(systemView(40).distance).toBeCloseTo(136);
  });
});

describe("bodyView", () => {
  it("with the whole window, looks straight at the body, from at least 3.2 times its band", () => {
    const view = bodyView({ x: 7, z: -4, band: { inner: 1.5, outer: 3 } });
    expect(view.target).toEqual([7, 0, -4]);
    expect(view.distance).toBeGreaterThanOrEqual(9.6);
    expect(view.distance).toBeLessThan(11);
  });

  it("frames the body and its rings in the room the side list leaves (16:9 and 4:3)", () => {
    for (const [width, height] of [
      [1600, 900],
      [1024, 768],
    ] as const) {
      const body = { x: 7, z: -4, band: { inner: 1.2, outer: 3 } };
      const azimuth = 0.7;
      const fraction = panelFraction(width);
      const view = bodyView(
        body,
        limitsFor(20).distance,
        { fraction, aspect: width / height },
        azimuth,
      );
      const camera = new THREE.PerspectiveCamera(CAMERA.fov, width / height, 0.1, 1000);
      const [tx, , tz] = view.target;
      const spherical = new THREE.Spherical(view.distance, CAMERA.polarAngle, azimuth);
      camera.position.setFromSpherical(spherical).add(new THREE.Vector3(tx, 0, tz));
      camera.lookAt(tx, 0, tz);
      camera.updateMatrixWorld();
      const room = (1 - fraction) * width;
      for (let a = 0; a < 2 * Math.PI; a += Math.PI / 8) {
        const p = new THREE.Vector3(
          body.x + Math.cos(a) * body.band.outer,
          0,
          body.z + Math.sin(a) * body.band.outer,
        ).project(camera);
        const x = (p.x * 0.5 + 0.5) * width;
        const y = (0.5 - p.y * 0.5) * height;
        expect(x, `${width}x${height} at ${a}`).toBeGreaterThan(0);
        expect(x, `${width}x${height} at ${a}`).toBeLessThan(room);
        expect(y).toBeGreaterThan(0);
        expect(y).toBeLessThan(height);
      }
      // The body sits near the middle of that room.
      const c = new THREE.Vector3(body.x, 0, body.z).project(camera);
      expect(Math.abs((c.x * 0.5 + 0.5) * width - room / 2)).toBeLessThan(width * 0.05);
    }
  });

  it("stays within the limits, for the smallest planet and the largest band", () => {
    const { min, max } = limitsFor(0).distance;
    const tiny = bodyView({ x: 0, z: 0, band: { inner: 0.1, outer: 0.2 } });
    expect(tiny.distance).toBe(min);
    const huge = bodyView({ x: 0, z: 0, band: { inner: 20, outer: 60 } });
    expect(huge.distance).toBe(max);
    for (const outer of [0, 1.2, 4, 10, 25]) {
      const d = bodyView({ x: 1, z: 1, band: { inner: 0, outer } }).distance;
      expect(d).toBeGreaterThanOrEqual(min);
      expect(d).toBeLessThanOrEqual(max);
    }
  });
});

describe("moonView", () => {
  const camera = (view: ReturnType<typeof moonView>, azimuth: number, aspect: number) => {
    const cam = new THREE.PerspectiveCamera(CAMERA.fov, aspect, 0.1, 1000);
    const polar = CAMERA.polarAngle;
    const [tx, ty, tz] = view.target;
    cam.position.set(
      tx + view.distance * Math.sin(polar) * Math.sin(azimuth),
      ty + view.distance * Math.cos(polar),
      tz + view.distance * Math.sin(polar) * Math.cos(azimuth),
    );
    cam.lookAt(tx, ty, tz);
    cam.updateMatrixWorld();
    cam.updateProjectionMatrix();
    return cam;
  };

  it("sits 3.5 from the moon, with no room for a panel it is centred", () => {
    const view = moonView({ x: 4, z: 9 }, { fraction: 0, aspect: 1.6 }, 0);
    expect(view.distance).toBe(3.5);
    expect(view.target[0]).toBeCloseTo(4);
    expect(view.target[2]).toBeCloseTo(9);
  });

  it("keeps the moon in the middle of what the panel leaves, at any turn of the camera", () => {
    const aspect = 1.6;
    const fraction = panelFraction(1280);
    expect(fraction).toBeCloseTo((PANEL.width + PANEL.margin) / 1280);
    for (const azimuth of [0, 0.7, Math.PI, -2.1]) {
      const moon = { x: 6, z: -3 };
      const view = moonView(moon, { fraction, aspect }, azimuth);
      const ndc = new THREE.Vector3(moon.x, 0, moon.z).project(camera(view, azimuth, aspect));
      // The panel covers ndc x from 1 - 2 * fraction to 1: the moon is in the middle of the rest.
      expect(ndc.x).toBeCloseTo(-fraction, 5);
      expect(ndc.x).toBeLessThan(1 - 2 * fraction);
      expect(ndc.y).toBeCloseTo(0, 1);
    }
  });

  it("limits how much of the window the panel can take, so a narrow window doesn't fly off", () => {
    expect(panelFraction(300)).toBeLessThanOrEqual(0.8);
    expect(panelFraction(0)).toBe(0);
    expect(
      Number.isFinite(
        moonView({ x: 0, z: 0 }, { fraction: panelFraction(0), aspect: 0 }, 0).target[0],
      ),
    ).toBe(true);
  });

  it("viewOf clamps a distance into the limits", () => {
    expect(viewOf([1, 0, 2], 1, { min: 3, max: 66 }).distance).toBe(3);
  });
});

describe("gliding to a view", () => {
  const settle = (controls: SpaceControls, ms = 3000) => {
    for (let t = 0; t <= ms; t += FRAME_MS) controls.update(FRAME_MS / 1000);
  };
  const target = (controls: SpaceControls) => controls.getTarget(new THREE.Vector3());

  it("moves the look-at point and the distance, and keeps the turn and tilt the user chose", () => {
    const { controls } = makeControls();
    applyLimits(controls, 20);
    placeCamera(controls, CAMERA.distance.home);
    controls.rotateTo(deg(120), deg(30), false);
    settle(controls, 100);
    glideTo(controls, { target: [8, 0, -5], distance: 10 }, false);
    settle(controls);
    expect(target(controls).toArray()).toEqual([
      expect.closeTo(8, 3),
      expect.closeTo(0, 3),
      expect.closeTo(-5, 3),
    ]);
    expect(controls.distance).toBeCloseTo(10, 3);
    expect(controls.azimuthAngle).toBeCloseTo(deg(120), 3);
    expect(controls.polarAngle).toBeCloseTo(deg(62), 3);
  });

  it("Home turns back to the home angles too", () => {
    const { controls } = makeControls();
    placeCamera(controls, 12);
    controls.rotateTo(deg(120), deg(30), false);
    settle(controls, 100);
    glideTo(controls, { target: [0, 0, 0], distance: 46 }, false, true);
    settle(controls);
    expect(controls.azimuthAngle).toBeCloseTo(0, 3);
    expect(controls.polarAngle).toBeCloseTo(deg(62), 3);
  });

  it("glides in about 900 ms with no overshoot, and cuts with reduced motion", () => {
    const smooth = makeControls();
    applyLimits(smooth.controls, 20);
    placeCamera(smooth.controls, 46);
    smooth.controls.update(FRAME_MS / 1000);
    glideTo(smooth.controls, { target: [10, 0, 10], distance: 12 }, false);
    const left: number[] = [];
    for (let t = 0; t <= 1500; t += FRAME_MS) {
      smooth.controls.update(FRAME_MS / 1000);
      left.push(Math.abs(smooth.controls.distance - 12));
    }
    expect(left[Math.round(900 / FRAME_MS)]).toBeLessThan(34 * 0.03);
    for (let i = 1; i < left.length; i++)
      expect(left[i]).toBeLessThanOrEqual((left[i - 1] ?? 0) + 1e-9);

    const cut = makeControls(true);
    applyLimits(cut.controls, 20);
    placeCamera(cut.controls, 46);
    cut.controls.update(FRAME_MS / 1000);
    glideTo(cut.controls, { target: [10, 0, 10], distance: 12 }, true);
    cut.controls.update(FRAME_MS / 1000);
    expect(cut.controls.distance).toBeCloseTo(12, 5);
    expect(target(cut.controls).x).toBeCloseTo(10, 5);
  });

  it("a glide rests: the controls stop asking for updates once there", () => {
    const { controls } = makeControls();
    applyLimits(controls, 20);
    placeCamera(controls, 46);
    controls.update(FRAME_MS / 1000);
    glideTo(controls, { target: [-7, 0, 3], distance: 3.5 }, false);
    settle(controls);
    let updates = 0;
    for (let i = 0; i < 120; i++) if (controls.update(FRAME_MS / 1000)) updates++;
    expect(updates).toBe(0);
  });

  it("reduced motion turns the drag's smoothing off as well", () => {
    expect(makeControls(true).controls.draggingSmoothTime).toBe(0);
    expect(makeControls(false).controls.draggingSmoothTime).toBeGreaterThan(0);
  });
});

describe("limits applied to the controls", () => {
  it("a bigger system raises the maximum and keeps the camera where it is", () => {
    const { controls } = makeControls();
    placeCamera(controls, 46);
    controls.update(FRAME_MS / 1000);
    applyLimits(controls, 40);
    expect(controls.maxDistance).toBeCloseTo(197.2);
    expect(controls.minDistance).toBe(CAMERA.distance.min);
    expect(controls.distance).toBeCloseTo(46);
  });

  it("the look-at point cannot leave the system", () => {
    const { controls } = makeControls();
    applyLimits(controls, 10);
    controls.moveTo(500, 0, -500, false);
    controls.update(FRAME_MS / 1000);
    const at = controls.getTarget(new THREE.Vector3());
    expect(at.x).toBeCloseTo(14);
    expect(at.z).toBeCloseTo(-14);
  });
});

describe("where an errand sends the camera", () => {
  const scene = {
    extent: 20,
    sun: { radius: 1, band: { inner: 1.5, outer: 3 } },
    planets: [
      { projectId: "a", x: 6, z: 2, radius: 1.2, memoryCount: 10, band: { inner: 2, outer: 4 } },
      { projectId: "b", x: -9, z: 3, radius: 1.2, memoryCount: 30, band: { inner: 2, outer: 5 } },
      {
        projectId: "c",
        x: 2,
        z: -8,
        radius: 0.5,
        memoryCount: 1,
        band: { inner: 0.8, outer: 1.3 },
      },
    ],
    moons: [{ id: "m1", x: 6.5, z: 2.5 }],
  } as unknown as SpaceScene;
  const frame = { azimuth: 0, width: 1280, height: 800 };
  const nav = (to: Nav["to"], home = false): Nav => ({ seq: 1, to, home });

  it("the system, the sun, a planet, a moon", () => {
    expect(viewForNav(nav({ kind: "system" }), scene, frame)).toEqual(systemView(20));
    // A body is framed in the room its side list leaves: the look-at point is to its right.
    const sun = viewForNav(nav({ kind: "sun" }), scene, frame);
    expect(sun?.distance).toBeGreaterThanOrEqual(9.6);
    expect(sun?.target[0]).toBeGreaterThan(0);
    expect(sun?.target[2]).toBeCloseTo(0);
    const planet = viewForNav(nav({ kind: "planet", projectId: "b" }), scene, frame);
    expect(planet?.target[0]).toBeGreaterThan(-9);
    expect(planet?.target[2]).toBeCloseTo(3);
    const moon = viewForNav(nav({ kind: "moon", id: "m1" }), scene, frame);
    expect(moon?.distance).toBe(3.5);
    // The look-at point is to the right of the moon, to leave it in the room the panel leaves.
    expect(moon?.target[0]).toBeGreaterThan(6.5);
  });

  it("in a planet view, a memory of that body keeps the body's framing; another body's moves", () => {
    const focused = {
      ...scene,
      moons: [
        { id: "m1", projectId: "a", x: 6.5, z: 2.5 },
        { id: "me", projectId: null, x: 1.6, z: 0 },
      ],
    } as unknown as SpaceScene;
    const onA = { kind: "planet", projectId: "a" } as const;
    const planetA = viewForNav(nav(onA), focused, frame, onA);
    expect(viewForNav(nav({ kind: "moon", id: "m1" }), focused, frame, onA)).toEqual(planetA);
    // About me's memory while a planet is focused: the camera goes to that moon.
    expect(viewForNav(nav({ kind: "moon", id: "me" }), focused, frame, onA)?.distance).toBe(3.5);
    // The sun's view keeps its framing for its own memories, and not for a planet's.
    const sun = { kind: "sun" } as const;
    expect(viewForNav(nav({ kind: "moon", id: "me" }), focused, frame, sun)).toEqual(
      viewForNav(nav(sun), focused, frame, sun),
    );
    expect(viewForNav(nav({ kind: "moon", id: "m1" }), focused, frame, sun)?.distance).toBe(3.5);
  });

  it("a memory of another body moves a planet view to that body; its own, or the system, stay", () => {
    const onA = { kind: "planet", projectId: "a" } as const;
    expect(refocusFor(onA, { projectId: "a" })).toBeNull();
    expect(refocusFor(onA, { projectId: "b" })).toEqual({ kind: "planet", projectId: "b" });
    expect(refocusFor(onA, { projectId: null })).toEqual({ kind: "sun" });
    expect(refocusFor({ kind: "sun" }, { projectId: null })).toBeNull();
    expect(refocusFor({ kind: "sun" }, { projectId: "a" })).toEqual(onA);
    expect(refocusFor({ kind: "system" }, { projectId: "a" })).toBeNull();
    expect(refocusFor(onA, undefined)).toBeNull();
  });

  it("without a scene the system is home; nothing else has a place", () => {
    expect(viewForNav(nav({ kind: "system" }), null, frame)).toEqual({
      target: [0, 0, 0],
      distance: 46,
    });
    expect(viewForNav(nav({ kind: "sun" }), null, frame)).toBeNull();
    expect(viewForNav(nav({ kind: "moon", id: "m1" }), null, frame)).toBeNull();
  });

  it("a planet or memory that isn't in the scene (archived meanwhile) sends the camera nowhere", () => {
    expect(viewForNav(nav({ kind: "planet", projectId: "gone" }), scene, frame)).toBeNull();
    expect(viewForNav(nav({ kind: "moon", id: "gone" }), scene, frame)).toBeNull();
  });

  it("an empty system (a fresh install) gives finite views", () => {
    const empty = {
      extent: 0,
      sun: { radius: 1, band: { inner: 1.5, outer: 2.2 } },
      planets: [],
      moons: [],
    } as unknown as SpaceScene;
    for (const to of [{ kind: "system" }, { kind: "sun" }] as const) {
      const view = viewForNav(nav(to), empty, frame);
      expect(view && [...view.target, view.distance].every(Number.isFinite)).toBe(true);
    }
  });

  it("steps through the planets largest first, ties by memory count then id", () => {
    expect(planetsBySize(scene.planets)).toEqual(["b", "a", "c"]);
    const tie = [
      { projectId: "y", radius: 1, memoryCount: 5 },
      { projectId: "x", radius: 1, memoryCount: 5 },
      { projectId: "z", radius: 1, memoryCount: 9 },
    ] as unknown as SpaceScene["planets"];
    expect(planetsBySize(tie)).toEqual(["z", "x", "y"]);
  });
});
