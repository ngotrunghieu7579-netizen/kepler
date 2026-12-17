import type { SceneMoon, SpaceScene } from "@kepler/backend/protocol";
import { expect, it } from "vitest";
import {
  approach,
  cameraGoal,
  controls,
  orbit,
  travel,
  type View,
  zoomPivot,
} from "../src/renderer/src/space/galaxy/camera";
import {
  advance,
  build,
  contextual,
  defaultDepth,
  layout,
  orbitalSpeed,
} from "../src/renderer/src/space/galaxy/dynamics";
import { indexKnowledge } from "../src/renderer/src/space/knowledge";

const band = { inner: 1, outer: 2 };
const moon = (id: string, projectId: string | null): SceneMoon => ({
  id,
  projectId,
  title: id,
  createdAt: "2026-12-14",
  kind: "note",
  pinned: false,
  x: 0,
  z: 0,
  ring: 0,
  ringKind: "note",
  slot: 0,
  slots: 1,
});

function sampleData(refs: { memoryId: string; topicId: string; actor: string }[] = []) {
  const data: SpaceScene = {
    extent: 10,
    arcs: [],
    sun: { radius: 1, band, memoryCount: 1, sessionCount: 0, lastActiveAt: null },
    planets: [
      {
        projectId: "p",
        name: "One",
        description: "",
        ramp: "sage",
        surface: null,
        orbit: 0,
        orbitRadius: 6,
        angle: 0,
        x: 6,
        z: 0,
        tier: 1,
        radius: 0.3,
        band,
        memoryCount: 3,
        sessionCount: 0,
        lastActiveAt: "2026-12-14",
      },
    ],
    moons: [moon("a", "p"), moon("b", "p"), moon("c", "p"), moon("d", null)],
    galaxy: {
      topics: ["first", "second"].map((id, slot) => ({
        id,
        name: id,
        projectId: "p",
        creator: "user",
        slot,
        aliases: [],
      })),
      members: [
        { memoryId: "a", topicId: "first", actor: "codex" },
        { memoryId: "b", topicId: "second", actor: "user" },
      ],
      refs,
      links: [
        ["a", "d"],
        ["b", "a"],
      ],
    },
  };
  return data;
}
function sample() {
  const data = sampleData();
  return layout(build(data), data.galaxy?.links);
}

it("lists a referenced moon under also without a second node", () => {
  const data = sampleData([{ memoryId: "a", topicId: "second", actor: "codex" }]);
  const stars = build(data);
  const star = stars.find((s) => s.id === "p")!;
  const [first, second] = star.topics;
  expect(second?.also.map((m) => m.id)).toEqual(["a"]);
  expect(second?.list.map((m) => m.id)).toEqual(["b"]);
  expect(first?.list.map((m) => m.id)).toEqual(["a"]);
  const placed = stars.flatMap((s) => [...s.topics.flatMap((t) => t.list), ...s.free]);
  expect(placed.map((m) => m.id).sort()).toEqual(["a", "b", "c", "d"]);
  const scene = layout(stars, data.galaxy?.links);
  for (const id of ["a", "b", "c", "d"])
    expect(scene.nodes.filter((n) => n.id === id)).toHaveLength(1);
});

it("ignores a reference to a topic in another star", () => {
  const stars = build(sampleData([{ memoryId: "d", topicId: "second", actor: "codex" }]));
  for (const s of stars) for (const t of s.topics) expect(t.also).toEqual([]);
});
it("keeps the active cloud, distinct topics, assigned moons, loose memories and actual links", () => {
  const scene = sample();
  const a = scene.byId.get("a")!;
  expect(a.parent?.id).toBe("first");
  expect(a.root.id).toBe("p");
  expect(scene.byId.get("c")?.type).toBe("asteroid");
  expect(scene.byId.get("d")?.parent).toBe(scene.core);
  expect(scene.edges).toHaveLength(1);
  expect(scene.topics).toHaveLength(1);
  expect(contextual(scene, "p", "first", ["a", "d"])).toEqual([
    { from: a, to: scene.byId.get("d") },
  ]);
  expect(contextual(scene, "p", null, ["b", "c"])).toHaveLength(0);
});

it("rotates the camera around the current focus without lateral drift or pitch changes", () => {
  const scene = sample();
  expect(defaultDepth).toBe(1.6);
  expect(orbitalSpeed).toBe(2);
  for (const [project, topic, inspection] of [
    [null, undefined, null],
    ["p", undefined, null],
    ["p", "first", null],
    ["p", "first", "a"],
  ] as const) {
    const frame = (v: View) => cameraGoal(scene, v, 1250, 760, project, topic, inspection, null);
    const v = controls();
    const before = frame(v),
      turned = frame(orbit(v, 200, 800));
    expect(turned.yaw).toBeCloseTo(-Math.PI / 4);
    expect(turned.pitch).toBe(20);
    expect(turned).toMatchObject({ x: before.x, y: before.y, z: before.z, d: before.d });
    expect(approach(null, turned, 0, true).moving).toBe(false);
  }
  const pointer = { last: { x: 4, y: 0 }, position: { x: 4, y: 0 }, at: 0, speed: 0 };
  expect(travel(pointer, { x: 4, y: 200 }, 10).x).toBe(4);
  expect(pointer.speed).toBe(0);
  expect(travel(pointer, { x: 104, y: 200 }, 32).x).toBeGreaterThan(104);
});

it("tracks moving anchors through a turn, then returns zoom to the cloud", () => {
  const scene = sample();
  const frame = (v: View) => cameraGoal(scene, v, 1240, 880, null, undefined, null, null);
  let v = controls();
  for (const id of ["p", "first", "a"]) v = zoomPivot(v, 3, frame(v), { id });
  const rotated = orbit(v, 358, 1200);
  const old = frame(rotated);
  advance(scene, 40);
  expect(frame(rotated).tracked).toEqual(frame(v).tracked);
  expect(frame(rotated).tracked).not.toEqual(old.tracked);
  const home = zoomPivot(rotated, 1 / 27, frame(rotated), {});
  expect(frame(home)).toMatchObject({ x: 0, y: 0, z: 0, yaw: rotated.yaw });
});

it("keeps the inner topic faster, on its own inclined path with its moon", () => {
  const scene = sample();
  const a = scene.byId.get("first")!,
    b = scene.byId.get("second")!,
    m = scene.byId.get("a")!;
  expect(a.path!.rate).toBeGreaterThan(b.path!.rate);
  const dist = (x: typeof a, y: typeof a) => Math.hypot(x.x - y.x, x.y - y.y, x.z - y.z);
  const heights = [];
  for (let t = 0; t < 100; t++) {
    advance(scene, t);
    expect(dist(m, a)).toBeCloseTo(7.45);
    expect(dist(a, a.root) + a.zone).toBeLessThan(dist(b, b.root) - b.zone);
    heights.push(a.y - a.root.y);
  }
  expect(Math.min(...heights)).toBeLessThan(0);
  expect(Math.max(...heights)).toBeGreaterThan(0);
});

it("keeps the active scene local with 100 projects and 10,000 memories", () => {
  const data = sampleData();
  data.planets = Array.from({ length: 100 }, (_, i) => ({
    ...data.planets[0]!,
    projectId: "p" + i,
    memoryCount: 100,
  }));
  data.moons = data.planets.flatMap((p) =>
    Array.from({ length: 100 }, (_, i) => moon(p.projectId + "/" + i, p.projectId)),
  );
  const stars = build(data);
  const links: [string, string][] = [
    ["p0/0", "p1/0"],
    ["p1/0", "p0/0"],
    ["p0/1", "missing"],
  ];
  const index = indexKnowledge(stars, links);
  expect(index.byId.size).toBe(10000);
  expect(index.pairs).toHaveLength(1);
  const overview = layout(stars, [["p0/0", "p1/0"]], "galaxy");
  expect(overview.nodes).toHaveLength(101);
  expect(overview.edges).toHaveLength(1);
  const local = layout([stars[1]!], links, "system");
  expect(local.nodes).toHaveLength(61);
  expect(local.nodes.every((n) => n.star.id === "p0")).toBe(true);
  expect(local.roots[0]?.star.free).toHaveLength(100);
});
it("clamps wheel input without crossing the active scene boundary", () => {
  const data = sampleData();
  const stars = build(data);
  for (const focus of [null, "p"]) {
    const scene = layout(focus ? [stars[1]!] : stars, [], focus ? "system" : "galaxy");
    const request = controls();
    const goal = cameraGoal(scene, request, 1000, 700, focus, undefined, null, null);
    expect(zoomPivot(request, 100, goal, {}).k).toBeLessThanOrEqual(focus ? 3 : 2);
    expect(zoomPivot(request, 0.001, goal, {}).k).toBe(1);
  }
});
it("keeps local orbits stable when a home grows or another topic lists a memory", () => {
  const data = sampleData();
  const local = () => layout([build(data)[1]!], data.galaxy!.links, "system");
  const initial = local();
  const a = initial.byId.get("first")!;
  data.galaxy!.topics[0]!.name = "Renamed";
  data.galaxy!.refs.push({ topicId: "second", memoryId: "a", actor: "codex" });
  const listed = local();
  expect(listed.byId.get("second")!.r).toBe(initial.byId.get("second")!.r);
  data.galaxy!.members.push({ topicId: "first", memoryId: "c", actor: "codex" });
  const grown = local().byId.get("first")!;
  expect(grown.path).toEqual(a.path);
  expect(grown.r).toBeGreaterThan(a.r);
  expect(initial.roots[0]).toMatchObject({ x: 0, y: 0, z: 0 });
  for (const n of initial.roots[0]!.planets) {
    advance(initial, 0);
    const start = [n.x, n.y, n.z];
    const period = (2 * Math.PI) / n.path!.rate;
    for (let i = 1; i <= 128; i++) {
      advance(initial, (period * i) / 128);
      const distance = Math.hypot(n.x, n.y, n.z);
      expect(distance).toBeGreaterThan(119);
      expect(distance).toBeLessThan(190);
      if (i === 64)
        expect(Math.hypot(n.x - start[0]!, n.y - start[1]!, n.z - start[2]!)).toBeGreaterThan(236);
    }
    expect(n.x).toBeCloseTo(start[0]!);
    expect(n.y).toBeCloseTo(start[1]!);
    expect(n.z).toBeCloseTo(start[2]!);
  }
});
it("aggregates distinct home links only and never counts a reverse pair twice", () => {
  const data = sampleData([{ memoryId: "a", topicId: "second", actor: "codex" }]);
  const scene = layout(
    [build(data)[1]!],
    [
      ["a", "b"],
      ["b", "a"],
      ["a", "d"],
    ],
    "system",
  );
  expect(scene.topics).toHaveLength(1);
  expect(scene.topics[0]!.pairs).toHaveLength(1);
});
