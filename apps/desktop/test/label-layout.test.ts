import type { SpaceScene } from "@kepler/backend/protocol";
import { describe, expect, it } from "vitest";
import {
  cardPoint,
  type LabelCandidate,
  type LabelSide,
  labelPin,
  labelSize,
  placeLabels,
  planCandidates,
  sunObstacle,
} from "../src/renderer/src/space/label-layout";

const VIEW = { width: 1000, height: 700 };
const box = (
  id: string,
  x: number,
  y: number,
  priority: LabelCandidate["priority"] = 4,
  w = 80,
  h = 20,
): LabelCandidate => ({ id, kind: "moon", priority, x, y, width: w, height: h });

describe("placeLabels", () => {
  it("keeps the higher priority of two overlapping labels", () => {
    const placed = placeLabels([box("low", 100, 100, 4), box("high", 120, 105, 2)], VIEW);
    expect([...placed]).toEqual(["high"]);
  });

  it("keeps the lower id when priorities are equal", () => {
    const placed = placeLabels([box("b", 100, 100), box("a", 110, 100)], VIEW);
    expect([...placed]).toEqual(["a"]);
  });

  it("keeps labels that only touch or sit apart", () => {
    const placed = placeLabels([box("a", 0, 0), box("b", 80, 0), box("c", 0, 20)], VIEW);
    expect(new Set(placed)).toEqual(new Set(["a", "b", "c"]));
  });

  it("drops a label that leaves the viewport, even partly", () => {
    const placed = placeLabels(
      [box("left", -5, 10), box("right", 950, 10), box("below", 10, 690), box("in", 10, 10)],
      VIEW,
    );
    expect([...placed]).toEqual(["in"]);
  });

  it("lets a dropped label never block the next one", () => {
    // b overlaps a (dropped), c overlaps only b: c is placed.
    const placed = placeLabels([box("a", 0, 0, 1), box("b", 70, 0, 2), box("c", 140, 0, 3)], VIEW);
    expect(new Set(placed)).toEqual(new Set(["a", "c"]));
  });

  it("never covers an obstacle, even one reaching past the window", () => {
    const obstacles = [{ x: -50, y: -50, width: 200, height: 200 }];
    const placed = placeLabels([box("on", 100, 100), box("off", 300, 100)], VIEW, { obstacles });
    expect([...placed]).toEqual(["off"]);
  });

  it("tries a label's other places in order before dropping it, and says which it took", () => {
    const sides = new Map<string, LabelSide>();
    const moved = {
      ...box("p", 100, 100, 2),
      alternates: [
        { x: 105, y: 95, side: "above" as const }, // still on a
        { x: 300, y: 100, side: "right" as const },
        { x: 0, y: 300, side: "left" as const },
      ],
    };
    const placed = placeLabels([box("a", 110, 100, 1), moved], VIEW, { sides });
    expect(new Set(placed)).toEqual(new Set(["a", "p"]));
    expect([...sides]).toEqual([["p", "right"]]);
  });

  it("keeps a label in its own place when that is clear", () => {
    const sides = new Map<string, LabelSide>();
    const label = {
      ...box("p", 100, 100, 2),
      alternates: [{ x: 100, y: 40, side: "above" as const }],
    };
    expect([...placeLabels([label], VIEW, { sides })]).toEqual(["p"]);
    expect(sides.size).toBe(0);
  });

  it("places 5,000 candidates in under 16 ms", () => {
    const many: LabelCandidate[] = [];
    for (let i = 0; i < 5000; i++) {
      many.push(box(`m${String(i).padStart(4, "0")}`, (i * 37) % 900, (i * 91) % 650, 4));
    }
    placeLabels(many, VIEW); // warm up
    // The best of five, so one pause of a busy machine does not count. A shared CI machine (several
    // test workers on a small virtual Mac) gets twice the frame; a real slowdown is far past both.
    let took = Number.POSITIVE_INFINITY;
    let placed = new Set<string>();
    for (let run = 0; run < 5; run++) {
      const start = performance.now();
      placed = placeLabels(many, VIEW);
      took = Math.min(took, performance.now() - start);
    }
    expect(took).toBeLessThan(process.env.CI ? 32 : 16);
    expect(placed.size).toBeGreaterThan(0);
  });
});

describe("labelSize", () => {
  it("grows with the text, and a moon title stops at its widest", () => {
    expect(labelSize("planet", "Garden").width).toBeLessThan(
      labelSize("planet", "Hanoi trip").width,
    );
    expect(labelSize("moon", "x".repeat(400)).width).toBe(labelSize("moon", "y".repeat(500)).width);
    expect(labelSize("moon", "a").height).toBeGreaterThan(0);
  });
});

describe("planCandidates", () => {
  const scene = {
    sun: { radius: 1, band: { inner: 0, outer: 3 } },
    planets: [
      {
        projectId: "p1",
        name: "Garden",
        ramp: "sage",
        surface: null,
        x: 10,
        z: 0,
        radius: 1,
        band: { inner: 1, outer: 3 },
        memoryCount: 2,
        description: "",
        orbit: 0,
        orbitRadius: 5,
        angle: 0,
        tier: 0,
        sessionCount: 0,
        lastActiveAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    moons: [
      {
        id: "near",
        projectId: "p1",
        title: "Tomatoes",
        kind: "note",
        pinned: false,
        x: 11,
        z: 1,
        createdAt: "2026-12-01T00:00:00.000Z",
        ring: 0,
        ringKind: "note",
        slot: 0,
        slots: 1,
      },
      {
        id: "pin",
        projectId: "p1",
        title: "Beds",
        kind: "fact",
        pinned: true,
        x: 9,
        z: 1,
        createdAt: "2026-12-01T00:00:00.000Z",
        ring: 0,
        ringKind: "note",
        slot: 0,
        slots: 1,
      },
      {
        id: "about",
        projectId: null,
        title: "Me",
        kind: "fact",
        pinned: false,
        x: 2,
        z: 0,
        createdAt: "2026-12-01T00:00:00.000Z",
        ring: 0,
        ringKind: "note",
        slot: 0,
        slots: 1,
      },
    ],
    arcs: [],
    extent: 13,
  } as unknown as SpaceScene;

  // A flat projector: x,z of the world straight onto the screen, 10 px per unit.
  const project = (x: number, _y: number, z: number) => ({
    x: 500 + x * 10,
    y: 350 + z * 10,
    scale: 10,
  });
  const plan = (over: Partial<Parameters<typeof planCandidates>[0]> = {}) =>
    planCandidates({ scene, project, ...over });
  const ids = (c: LabelCandidate[]) => c.map((x) => x.id).sort();

  it("has the sun and every planet, and never a moon: memory titles are only in the hover card", () => {
    const got = plan();
    expect(ids(got)).toEqual(["planet:p1", "sun"]);
    expect(got.find((c) => c.id === "sun")?.priority).toBe(1);
    expect(got.find((c) => c.id === "planet:p1")?.priority).toBe(2);
  });

  it("keeps About me's name when a planet's would cover it", () => {
    const over = plan().map((c) => ({ ...c, x: 100, y: 100, alternates: undefined }));
    expect([...placeLabels(over, { width: 800, height: 600 })]).toEqual(["sun"]);
  });

  it("puts a boosted body's label under its drawn edge", () => {
    const plain = plan().find((c) => c.id === "sun");
    const boosted = plan({ boost: 3 }).find((c) => c.id === "sun");
    // The sun's radius is 1 at 10 px per unit: tripled, its edge is 20 px lower.
    expect((boosted?.y ?? 0) - (plain?.y ?? 0)).toBeCloseTo(20);
  });

  it("gives a planet's name other places, above then beside its body, and the sun's none", () => {
    const got = plan();
    const planet = got.find((c) => c.id === "planet:p1");
    expect(planet?.alternates?.map((a) => a.side)).toEqual(["above", "right", "left"]);
    // The planet is at x 600, radius 10 px: beside it, the name clears the body by the gap.
    const [above, right, left] = planet?.alternates ?? [];
    expect(above?.y).toBeLessThan(planet?.y ?? 0);
    expect(right?.x).toBe(600 + 10 + 6);
    expect((left?.x ?? 0) + (planet?.width ?? 0)).toBe(600 - 10 - 6);
    expect(got.find((c) => c.id === "sun")?.alternates).toBeUndefined();
  });

  it("pins a name beside its body by its near edge, so its real width can't reach the body", () => {
    const b = { x: 100, y: 50, width: 80 };
    expect(labelPin(b, "below")).toEqual({ x: 140, y: 50, translate: "-50% 0" });
    expect(labelPin(b, "right")).toEqual({ x: 100, y: 50, translate: "0 0" });
    expect(labelPin(b, "left")).toEqual({ x: 180, y: 50, translate: "-100% 0" });
  });

  it("keeps planet names off the sun's disc but never blocks About me's own name", () => {
    // A planet right beside the sun: its name would fall on the disc.
    const near = {
      ...scene,
      planets: scene.planets.map((p) => ({ ...p, x: 0, z: -1.2 })),
    } as SpaceScene;
    const input = { scene: near, project, boost: 2 };
    const sun = sunObstacle(input);
    expect(sun).not.toBeNull();
    const sides = new Map<string, LabelSide>();
    const placed = placeLabels(
      planCandidates(input),
      { width: 1000, height: 700 },
      {
        obstacles: sun ? [sun] : [],
        sides,
      },
    );
    expect(placed.has("sun")).toBe(true);
    expect(placed.has("planet:p1")).toBe(true);
    expect([...sides]).toEqual([["planet:p1", "above"]]);
  });

  it("drops what is behind the camera", () => {
    // The projector says null for a point behind the camera.
    const behind = (x: number, y: number, z: number) => (x > 5 ? null : project(x, y, z));
    expect(ids(plan({ project: behind }))).toEqual(["sun"]);
  });

  it("places the hover card just above the body's drawn top edge", () => {
    const at = cardPoint({ kind: "planet", radius: 0.5 }, { x: 100, y: 200, scale: 10 }, 2);
    expect(at).toEqual({ x: 100, y: 200 - 10 - 8 });
    // Moons are never boosted.
    expect(cardPoint({ kind: "moon", radius: 0.06 }, { x: 0, y: 100, scale: 10 }, 5).y).toBeCloseTo(
      100 - 0.6 - 8,
    );
    // A name placed above its planet: the card goes above the name.
    const named = { kind: "planet", radius: 0.5, height: 20 } as const;
    expect(cardPoint(named, { x: 100, y: 200, scale: 10 }, 2, "above").y).toBe(
      200 - 10 - 6 - 20 - 8,
    );
  });
});
