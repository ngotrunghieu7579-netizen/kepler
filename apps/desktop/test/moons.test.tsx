import { BufferGeometry, InstancedMesh, Matrix4, PerspectiveCamera, Raycaster } from "three";
import { describe, expect, it } from "vitest";
import {
  CLICK_DRAG_PX,
  createClickTracker,
  moonGesture,
  PICK_SCALE,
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

  it("is not a click when held long, or released by another button", () => {
    const t = createClickTracker();
    t.down(0, 5, 5, 0);
    expect(t.up(0, 5, 5, 900)).toBe(false);
    t.down(0, 5, 5, 0);
    expect(t.up(2, 5, 5, 50)).toBe(false);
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
