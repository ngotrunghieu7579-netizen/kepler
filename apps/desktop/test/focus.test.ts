// Focusing the space: a click on a planet or the sun, and the keys that step between them. The
// pointer finds the body (picking.ts), the gesture becomes actions (gesture-actions.ts) and the
// reducer keeps the focus (app-state.ts); the camera's own part is in camera.test.ts.
import { PerspectiveCamera, Raycaster } from "three";
import { describe, expect, it } from "vitest";
import { gestureActions } from "../src/renderer/src/space/gesture-actions";
import { moonGesture, type PickBody, pickBody } from "../src/renderer/src/space/picking";
import {
  type Action,
  type AppState,
  appReducer,
  focusedProjectId,
  initialState,
} from "../src/renderer/src/state/app-state";

const bodies: PickBody[] = [
  { hit: { kind: "sun" }, x: 0, z: 0, radius: 1 },
  { hit: { kind: "planet", projectId: "near" }, x: 0, z: -10, radius: 1 },
  { hit: { kind: "planet", projectId: "far" }, x: 0, z: -20, radius: 2 },
];

/** A ray from (x, 0, 5) along -z. */
const ray = (x: number) => {
  const r = new Raycaster();
  r.set({ x, y: 0, z: 5 } as never, { x: 0, y: 0, z: -1 } as never);
  return r;
};

const run = (state: AppState, ...actions: Action[]) => actions.reduce(appReducer, state);

describe("pickBody", () => {
  it("finds the sun or planet the ray hits, and the nearest of several", () => {
    expect(pickBody(ray(0), bodies)).toEqual({ kind: "sun" });
    const noSun = bodies.slice(1);
    expect(pickBody(ray(0), noSun)).toEqual({ kind: "planet", projectId: "near" });
    expect(pickBody(ray(1.5), noSun)).toEqual({ kind: "planet", projectId: "far" });
  });

  it("misses beside a body and behind the ray", () => {
    expect(pickBody(ray(5), bodies)).toBeNull();
    expect(pickBody(ray(0.99), [bodies[0] as PickBody])).toEqual({ kind: "sun" });
    expect(pickBody(ray(1.01), [bodies[0] as PickBody])).toBeNull();
    const behind = new Raycaster();
    behind.set({ x: 0, y: 0, z: -50 } as never, { x: 0, y: 0, z: -1 } as never);
    expect(pickBody(behind, bodies)).toBeNull();
  });

  it("works with a camera-made ray, looking down at a planet", () => {
    const camera = new PerspectiveCamera(40, 1, 0.1, 500);
    camera.position.set(8, 30, 8);
    camera.lookAt(8, 0, 8);
    camera.updateMatrixWorld();
    const r = new Raycaster();
    r.setFromCamera({ x: 0, y: 0 } as never, camera);
    expect(
      pickBody(r, [{ hit: { kind: "planet", projectId: "p" }, x: 8, z: 8, radius: 1.2 }]),
    ).toEqual({
      kind: "planet",
      projectId: "p",
    });
  });
});

describe("what a click on a body does", () => {
  const at = { x: 10, y: 20 };

  it("a moon wins over the planet behind it; a body only counts with no moon", () => {
    const planet = { kind: "planet", projectId: "p1" } as const;
    expect(moonGesture("m1", 0, planet)).toEqual({ type: "select", id: "m1" });
    expect(moonGesture(null, 0, planet)).toEqual({ type: "focus", body: planet });
    expect(moonGesture(null, 0, { kind: "sun" })).toEqual({ type: "focus", body: { kind: "sun" } });
    // Empty space only closes a menu; a right click on a planet is not a menu.
    expect(moonGesture(null, 0, null)).toEqual({ type: "closeMenu" });
    expect(moonGesture(null, 2, planet)).toEqual({ type: "closeMenu" });
  });

  it("clicking a planet focuses it, and the sun focuses About me", () => {
    const base = initialState(true, true);
    const click = (body: Parameters<typeof moonGesture>[2]) =>
      run(base, ...gestureActions(moonGesture(null, 0, body), at));
    const planet = click({ kind: "planet", projectId: "p3" });
    expect(planet.focus).toEqual({ kind: "planet", projectId: "p3" });
    expect(focusedProjectId(planet)).toBe("p3");
    expect(click({ kind: "sun" }).focus).toEqual({ kind: "sun" });
  });

  it("explicit project navigation leaves List while empty gestures do nothing", () => {
    const withPanel = run(initialState(true, true), { type: "selectMemory", id: "m1" });
    const onPlanet = run(
      withPanel,
      ...gestureActions(moonGesture(null, 0, { kind: "planet", projectId: "p1" }), at),
    );
    expect(onPlanet.selectedMemoryId).toBeNull();
    const onNothing = run(withPanel, ...gestureActions(moonGesture(null, 0), at));
    expect(onNothing.selectedMemoryId).toBe("m1");
  });

  it("a click on a moon opens List without moving the camera", () => {
    const s = run(initialState(true, true), ...gestureActions({ type: "select", id: "m9" }, at));
    expect(s).toMatchObject({
      sheet: "list",
      selectedMemoryId: "m9",
      nav: { to: { kind: "system" } },
    });
  });
});

describe("keys and Esc around the focus", () => {
  const planets = ["a", "b", "c"];
  const base = run(initialState(true, true), { type: "setPlanetOrder", ids: planets });

  it("Esc steps a planet out to the system", () => {
    const s = run(base, { type: "focusProject", id: "b" });
    expect(run(s, { type: "escape" }).focus).toEqual({ kind: "system" });
  });

  it("] from the last planet wraps to the first", () => {
    const last = run(base, { type: "focusProject", id: "c" });
    expect(focusedProjectId(run(last, { type: "stepPlanet", dir: 1 }))).toBe("a");
  });

  it("Home from a focused moon goes to the system", () => {
    const s = run(base, { type: "focusProject", id: "b" }, { type: "selectMemory", id: "m1" });
    const home = run(s, { type: "home" });
    expect(home.focus).toEqual({ kind: "system" });
    expect(home.selectedMemoryId).toBeNull();
    expect(home.nav).toMatchObject({ to: { kind: "system" }, home: true });
  });
});
