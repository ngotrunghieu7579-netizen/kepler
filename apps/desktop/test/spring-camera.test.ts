// The prototype's camera (spring-camera.ts) and the orbits (orbit-motion.ts), in node.
import { afterEach, describe, expect, it } from "vitest";
import { ORBIT_RATE, orbitClock, orbitRate } from "../src/renderer/src/space/orbit-motion";
import {
  type CameraState,
  cameraPosition,
  cutsToGoal,
  deg,
  dragTurn,
  farPlane,
  freshHands,
  goalFor,
  homeDistance,
  homeTurn,
  nearestTurn,
  planetDistance,
  stepCamera,
  VIEW,
  viewShift,
  wheelZoom,
  zeroVelocity,
} from "../src/renderer/src/space/spring-camera";

const FRAME = 1 / 60;

/** Runs the springs from `from` to `to`, frame by frame, recording the distance left. */
function run(from: CameraState, to: CameraState, seconds: number) {
  const cur = { ...from };
  const vel = zeroVelocity();
  const left: number[] = [];
  let resting = -1;
  for (let i = 0; i * FRAME <= seconds; i++) {
    const moving = stepCamera(cur, vel, to, FRAME);
    left.push(Math.abs(to.d - cur.d) + Math.hypot(to.tx - cur.tx, to.tz - cur.tz));
    if (!moving && resting < 0) resting = i;
  }
  return { cur, left, resting };
}

describe("the camera's springs", () => {
  const from: CameraState = { tx: 0, tz: 0, d: 20, az: 0, el: deg(24) };
  const to: CameraState = { tx: 4, tz: -2, d: 4, az: 1, el: deg(14) };

  it("glide smoothly, with no overshoot, and are all but there in about a second", () => {
    const { left } = run(from, to, 3);
    const start = left[0] as number;
    expect(left[Math.round(0.3 / FRAME)]).toBeGreaterThan(start * 0.1);
    expect(left[Math.round(1.2 / FRAME)]).toBeLessThan(start * 0.05);
    for (let i = 1; i < left.length; i++)
      expect(left[i]).toBeLessThanOrEqual((left[i - 1] ?? 0) + 1e-9);
  });

  it("come to rest exactly on the goal, and then ask for no more frames", () => {
    const { cur, resting } = run(from, to, 5);
    expect(resting).toBeGreaterThan(0);
    expect(cur).toEqual(to);
  });

  it("take a stalled frame as a short one", () => {
    const cur = { ...from };
    stepCamera(cur, zeroVelocity(), to, 2);
    expect(cur.d).toBeGreaterThan(to.d);
  });

  it("turn the short way round", () => {
    expect(nearestTurn(3 * Math.PI, 0)).toBeCloseTo(Math.PI);
    expect(nearestTurn(-0.1 + 2 * Math.PI, 0)).toBeCloseTo(-0.1);
  });
});

describe("the camera's views", () => {
  it("frames the whole system from 24° above the plane, and a planet lower, from its lit side", () => {
    const home = goalFor({ kind: "system", extent: 5 }, freshHands(), 1600, 900);
    expect(home.el).toBeCloseTo(deg(24));
    expect(home.tx).toBe(0);
    const planet = goalFor(
      { kind: "planet", x: 3, z: 0, radius: 0.3, bandOuter: 0.6 },
      freshHands(),
      1600,
      900,
    );
    expect(planet.el).toBeCloseTo(deg(14));
    expect(planet.az).toBeCloseTo(Math.atan2(3, 0) + VIEW.focusTurn);
    expect([planet.tx, planet.tz]).toEqual([3, 0]);
    expect(planet.d).toBeCloseTo(planetDistance(0.3, 0.6));
  });

  it("stands farther from a planet whose moons reach far out", () => {
    expect(planetDistance(0.3, 2)).toBeGreaterThan(planetDistance(0.3, 0.6));
  });

  it("stands back far enough that the system fits beside the legend, in any window", () => {
    const wide = homeDistance(5, 1600, 900);
    const narrow = homeDistance(5, 900, 900);
    expect(narrow).toBeGreaterThan(wide);
    expect(homeDistance(8, 1600, 900)).toBeGreaterThan(wide);
  });

  it("zooms with the wheel within its range", () => {
    expect(wheelZoom(1, 100)).toBeGreaterThan(1);
    expect(wheelZoom(1, -100)).toBeLessThan(1);
    expect(wheelZoom(1, 1e6)).toBe(VIEW.zoom.max);
    expect(wheelZoom(1, -1e6)).toBe(VIEW.zoom.min);
    const near = goalFor(
      { kind: "sun", bandOuter: 1.4 },
      { ...freshHands(), zoom: 0.5 },
      1600,
      900,
    );
    const far = goalFor({ kind: "sun", bandOuter: 1.4 }, freshHands(), 1600, 900);
    expect(near.d).toBeCloseTo(far.d * 0.5);
  });

  it("turns sideways with a drag and never tilts", () => {
    expect(dragTurn(10)).toBeCloseTo(-0.06);
    const hands = { ...freshHands(), homeAz: dragTurn(100) };
    expect(goalFor({ kind: "system", extent: 5 }, hands, 1600, 900).el).toBeCloseTo(deg(24));
  });

  it("puts the camera on the sphere round what it looks at", () => {
    const [x, y, z] = cameraPosition({ tx: 1, tz: 2, d: 10, az: 0, el: 0 });
    expect([x, y, z]).toEqual([1, 0, 12]);
  });

  it("moves a body in view left of the side list, and the system a little right of the legend", () => {
    expect(viewShift(true, 1600, 436)).toBe(218);
    expect(viewShift(true, 700, 436)).toBe(0);
    expect(viewShift(false, 1600, 436)).toBe(-30);
    expect(viewShift(false, 1000, 436)).toBe(0);
  });
});

describe("the orbits", () => {
  afterEach(() => orbitClock.reset());

  it("go slower the farther out, as Kepler's third law has it", () => {
    expect(orbitRate(3, 3)).toBe(ORBIT_RATE);
    expect(orbitRate(12, 3)).toBeCloseTo(ORBIT_RATE / 8);
  });

  it("carry a planet and its moons round the sun together, and leave the sun's moons still", () => {
    orbitClock.setPlanets([
      { projectId: "a", orbitRadius: 3 },
      { projectId: "b", orbitRadius: 6 },
    ]);
    orbitClock.advance(10);
    const angle = orbitClock.angle("a");
    expect(angle).toBeCloseTo(ORBIT_RATE * 10);
    const planet = orbitClock.at("a", 3, 0);
    expect(planet.x).toBeCloseTo(3 * Math.cos(angle));
    expect(planet.z).toBeCloseTo(3 * Math.sin(angle));
    const moon = orbitClock.at("a", 3.5, 0);
    expect(Math.hypot(moon.x - planet.x, moon.z - planet.z)).toBeCloseTo(0.5);
    expect(orbitClock.angle("b")).toBeLessThan(angle);
    expect(orbitClock.at(null, 1.3, 0.2)).toEqual({ x: 1.3, z: 0.2 });
  });

  it("stand still until the clock moves", () => {
    orbitClock.setPlanets([{ projectId: "a", orbitRadius: 3 }]);
    expect(orbitClock.at("a", 3, 0)).toEqual({ x: 3, z: 0 });
  });
});

describe("farPlane (SP-12)", () => {
  it("reaches past the whole system from the farthest the camera can stand", () => {
    for (const extent of [3, 30, 90, 140]) {
      for (const [w, h] of [
        [820, 560],
        [1920, 1080],
      ] as const) {
        const farthest = homeDistance(extent, w, h) * VIEW.zoom.max;
        expect(farPlane(extent, w, h)).toBeGreaterThan(farthest + extent);
      }
    }
    expect(farPlane(Number.NaN, 820, 560)).toBe(400);
  });
});

describe("Home's turn (SP-25)", () => {
  const TURN = 2 * Math.PI;

  it("is the whole turn nearest to where the system has turned", () => {
    expect(homeTurn(0)).toBe(0);
    expect(homeTurn(1)).toBe(0);
    expect(homeTurn(-2)).toBeCloseTo(0, 10);
    expect(homeTurn(TURN - 0.5)).toBeCloseTo(TURN, 10);
    expect(homeTurn(3 * TURN + 0.2)).toBeCloseTo(3 * TURN, 10);
  });

  it("brings the camera back to the home angle the short way round", () => {
    const hands = { ...freshHands(), homeAz: 2.5 };
    hands.homeAz = homeTurn(hands.homeAz);
    const goal = goalFor({ kind: "system", extent: 20 }, hands, 1600, 1000);
    // The home angle, seen from where the camera is: less than half a turn back.
    const back = nearestTurn(goal.az, 2.5);
    expect(Math.abs(back - 2.5)).toBeLessThanOrEqual(Math.PI);
    expect(Math.cos(goal.az)).toBeCloseTo(1, 10);
  });
});

describe("a glide under a sheet (SP-28)", () => {
  it("cuts to the goal while dimmed or with reduced motion, and glides otherwise", () => {
    expect(cutsToGoal(true, false)).toBe(true);
    expect(cutsToGoal(false, true)).toBe(true);
    expect(cutsToGoal(false, false)).toBe(false);
  });
});
