import { BufferGeometry, InstancedMesh, Matrix4, PerspectiveCamera, Raycaster } from "three";
import { describe, expect, it } from "vitest";
import {
  CLICK_DRAG_PX,
  createClickTracker,
  createDragTracker,
  createHoverWriter,
  moonGesture,
  PICK_SCALE,
  type PickBody,
  pickBodyAt,
  pickMoon,
} from "../src/renderer/src/space/picking";

// Picking works on spheres a little larger than the moons, not on the mesh's triangles.

function meshOf(spots: { id: string; at: [number, number, number]; radius?: number }[]) {
  const mesh = new InstancedMesh(new BufferGeometry(), undefined, spots.length);
  mesh.userData.moonIds = spots.map((s) => s.id);
  const m = new Matrix4();
  spots.forEach((s, i) => {
    const r = s.radius ?? 0.09;
    m.makeScale(r, r, r).setPosition(...s.at);
    mesh.setMatrixAt(i, m);
  });
  mesh.count = spots.length;
  return mesh;
}

/** A ray from the origin along -z. */
const ray = (x = 0, y = 0) => {
  const r = new Raycaster();
  r.set({ x, y, z: 0 } as never, { x: 0, y: 0, z: -1 } as never);
  return r;
};

describe("pickMoon", () => {
  const mesh = meshOf([{ id: "a", at: [0, 0, -10] }]);

  it("hits within 2.2 times the moon's radius and misses outside", () => {
    expect(PICK_SCALE).toBe(2.2);
    expect(pickMoon(ray(0.19, 0), mesh)).toBe("a");
    expect(pickMoon(ray(0.2, 0), mesh)).toBeNull();

    expect(pickMoon(ray(0, 0.5), mesh)).toBeNull();
  });

  it("takes the nearest to the ray's origin when two overlap", () => {
    const two = meshOf([
      { id: "far", at: [0, 0, -12] },
      { id: "near", at: [0.05, 0, -9] },
    ]);
    expect(pickMoon(ray(), two)).toBe("near");
  });

  it("takes the moon right under the pointer over a nearer one it only grazes", () => {
    const two = meshOf([
      { id: "behind", at: [0, 0, -12] },
      { id: "grazed", at: [0.15, 0, -9] },
    ]);
    expect(pickMoon(ray(), two)).toBe("behind");
  });

  it("ignores a moon behind the ray", () => {
    expect(pickMoon(ray(), meshOf([{ id: "b", at: [0, 0, 10] }]))).toBeNull();
  });

  it("skips moons the caller says are not shown", () => {
    expect(pickMoon(ray(), mesh, PICK_SCALE, () => false)).toBeNull();
    expect(pickMoon(ray(), mesh, PICK_SCALE, (i) => i === 0)).toBe("a");
  });

  it("only looks at the moons that are counted", () => {
    const m = meshOf([{ id: "a", at: [0, 0, -10] }]);
    m.count = 0;
    expect(pickMoon(ray(), m)).toBeNull();
  });

  it("never picks a moon hidden behind a body, only one in front of it (SP-10)", () => {
    // A planet of radius 1 at 8 along the ray: its surface is 7 away.
    const body = pickBodyAt(ray(), [
      { hit: { kind: "planet", projectId: "p" }, x: 0, z: -8, radius: 1 } as PickBody,
    ]);
    expect(body).toEqual({ hit: { kind: "planet", projectId: "p" }, distance: 7 });
    const far = meshOf([{ id: "behind", at: [0, 0, -10] }]);
    expect(pickMoon(ray(), far, PICK_SCALE, undefined, body?.distance)).toBeNull();
    const near = meshOf([{ id: "front", at: [0, 0, -6.5] }]);
    expect(pickMoon(ray(), near, PICK_SCALE, undefined, body?.distance)).toBe("front");
    // Both: the one in front wins, the hidden one is never a candidate.
    const both = meshOf([
      { id: "behind", at: [0, 0, -10] },
      { id: "front", at: [0.15, 0, -6.5] },
    ]);
    expect(pickMoon(ray(), both, PICK_SCALE, undefined, body?.distance)).toBe("front");
  });

  it("works with a camera-made ray", () => {
    const camera = new PerspectiveCamera(40, 1, 0.1, 500);
    camera.position.set(0, 0, 10);
    camera.updateMatrixWorld();
    const r = new Raycaster();
    r.setFromCamera({ x: 0, y: 0 } as never, camera);
    expect(pickMoon(r, meshOf([{ id: "c", at: [0, 0, 0] }]))).toBe("c");
  });
});

describe("the click tracker", () => {
  it("counts a press and release in place as a click", () => {
    const t = createClickTracker();
    t.down(0, 100, 100, 1000);
    expect(t.up(0, 102, 101, 1100)).toBe(true);
  });

  it("is not a click after a drag, which turns the camera", () => {
    const t = createClickTracker();
    t.down(0, 100, 100, 1000);
    expect(t.up(0, 100 + CLICK_DRAG_PX + 1, 100, 1100)).toBe(false);
    t.down(2, 100, 100, 2000);
    expect(t.up(2, 140, 100, 2100)).toBe(false);
  });

  it("is a click however long it was held, but not when released by another button (SP-22)", () => {
    const t = createClickTracker();
    t.down(0, 5, 5, 0);
    expect(t.up(0, 5, 5, 900)).toBe(true);
    t.down(0, 5, 5, 0);
    expect(t.up(2, 5, 5, 50)).toBe(false);
  });

  it("a mostly vertical move is a drag, not a click, by the same threshold (SP-22)", () => {
    const t = createClickTracker();
    t.down(0, 100, 100, 0);
    expect(t.up(0, 103, 130, 50)).toBe(false);
    const d = createDragTracker();
    d.down(100, 100);
    expect(d.move(103, 130, 1)).toBe("start");
    expect(d.dragging()).toBe(true);
  });
});

describe("the view's drag (SP-21, SP-22)", () => {
  it("starts past the click threshold in any direction, then turns", () => {
    const d = createDragTracker();
    d.down(0, 0);
    expect(d.move(3, 0, 1)).toBe("none");
    expect(d.dragging()).toBe(false);
    expect(d.move(0, CLICK_DRAG_PX + 1, 1)).toBe("start");
    expect(d.move(10, 10, 1)).toBe("turn");
  });

  it("ends when no button is held any more, though the release was missed", () => {
    const d = createDragTracker();
    d.down(0, 0);
    d.move(20, 0, 1);
    expect(d.move(40, 0, 0)).toBe("none");
    expect(d.dragging()).toBe(false);
    expect(d.move(60, 0, 1)).toBe("none");
  });

  it("ends on a cancelled pointer or a lost window focus, and a move without a press does nothing", () => {
    const d = createDragTracker();
    expect(d.move(10, 0, 1)).toBe("none");
    d.down(0, 0);
    d.move(20, 0, 1);
    d.end();
    expect(d.dragging()).toBe(false);
    expect(d.move(40, 0, 1)).toBe("none");
  });
});

describe("what a click on the space does", () => {
  it("a left click on a moon selects it; on empty space it clears the selection", () => {
    expect(moonGesture("m1", 0)).toEqual({ type: "select", id: "m1" });
    expect(moonGesture(null, 0)).toEqual({ type: "clear" });
  });

  it("a right click on a moon opens its menu; on empty space it only closes one", () => {
    expect(moonGesture("m1", 2)).toEqual({ type: "menu", id: "m1" });
    expect(moonGesture(null, 2)).toEqual({ type: "closeMenu" });
  });

  it("the middle button does nothing", () => {
    expect(moonGesture("m1", 1)).toEqual({ type: "none" });
  });
});

describe("the hover under a still pointer (SP-20)", () => {
  const writer = () => {
    const writes: [string | null, unknown][] = [];
    const w = createHoverWriter((moon, body) => writes.push([moon, body]));
    return { w, writes };
  };
  const planet = (projectId: string) => ({ kind: "planet" as const, projectId });

  it("a move always writes; a pick again writes only when what is under the pointer changed", () => {
    const { w, writes } = writer();
    w.moved("m1", null);
    w.repicked("m1", null);
    w.repicked("m1", null);
    expect(writes).toEqual([["m1", null]]);
    // The moon went round, away from the pointer: its card goes.
    w.repicked(null, planet("p1"));
    w.repicked(null, planet("p1"));
    expect(writes).toEqual([
      ["m1", null],
      [null, planet("p1")],
    ]);
    w.moved(null, planet("p1"));
    expect(writes).toHaveLength(3);
  });

  it("never takes away a card shown by something else while nothing changed under the pointer", () => {
    const { w, writes } = writer();
    // The pointer rests on empty space; then a name is focused from the keyboard (not a write here).
    w.moved(null, null);
    for (let i = 0; i < 10; i++) w.repicked(null, null);
    expect(writes).toEqual([[null, null]]);
  });

  it("after the pointer left, the next pick writes", () => {
    const { w, writes } = writer();
    w.moved(null, { kind: "sun" });
    w.forget();
    w.repicked(null, { kind: "sun" });
    expect(writes).toHaveLength(2);
  });
});
