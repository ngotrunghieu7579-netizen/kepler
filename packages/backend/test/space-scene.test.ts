// The scene the window draws (spec §4): one orbit per project, oldest closest to the sun; planets
// in six size tiers; moons in rings by kind; and what is near a memory. Vectors are synthetic,
// written straight into memory_vec.
import { describe, expect, it } from "vitest";
import { type Store, writeTx } from "../src/db/open.js";
import { linkMemories } from "../src/ops/links.js";
import { saveMemory, updateMemory } from "../src/ops/memory.js";
import { deleteMemoryForever } from "../src/ops-app-only/memory.js";
import {
  memoryNeighbours,
  type SceneMoon,
  type ScenePlanet,
  type SpaceScene,
  spaceScene,
} from "../src/ops-app-only/space.js";
import { angleFromId } from "../src/space/hash.js";
import {
  FIRST_ORBIT_MIN,
  KIND_GAP,
  kindRings,
  ORBIT_GAP,
  ORBIT_STEP_MIN,
  orbitRadii,
  RING_ORDER,
  ROW_STEP,
  ringCapacity,
  TIER_RADII,
  tierOf,
} from "../src/space/orbits.js";
import { freshStore, saved } from "./helpers.js";

const T = "2026-12-01T00:00:00.000Z";

/** mulberry32, so the synthetic vectors are the same on every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function unit(v: number[]): Float32Array {
  const n = Math.hypot(...v);
  return Float32Array.from(v.map((x) => x / n));
}

/** A unit vector with cosine `cos` to axis 0 (the rest on axis 1). */
function atCosine(cos: number): Float32Array {
  const v = new Array<number>(384).fill(0);
  v[0] = cos;
  v[1] = Math.sqrt(1 - cos * cos);
  return unit(v);
}

function addProject(
  store: Store,
  id: string,
  opts: { archived?: boolean; createdAt?: string } = {},
): void {
  writeTx(store, () =>
    store.db
      .prepare(
        `insert into project (id, slug, name, color, archived, created_by, created_at, updated_at)
         values (?, ?, ?, 'sage', ?, 'user', ?, ?)`,
      )
      .run(
        id,
        id,
        `Project ${id}`,
        opts.archived ? 1 : 0,
        opts.createdAt ?? T,
        opts.createdAt ?? T,
      ),
  );
}

interface Mem {
  id: string;
  projectId?: string | null;
  kind?: string;
  archived?: boolean;
  pinned?: boolean;
  createdAt?: string;
  vector?: Float32Array | null;
}

function addMemory(store: Store, m: Mem): void {
  writeTx(store, () => {
    store.db
      .prepare(
        `insert into memory (id, title, body, kind, scope, project_id, source, pinned, archived, created_at, updated_at)
         values (?, ?, 'b', ?, ?, ?, 'user', ?, ?, ?, ?)`,
      )
      .run(
        m.id,
        `Title ${m.id}`,
        m.kind ?? "note",
        m.projectId ? "project" : "general",
        m.projectId ?? null,
        m.pinned ? 1 : 0,
        m.archived ? 1 : 0,
        m.createdAt ?? T,
        m.createdAt ?? T,
      );
    if (m.vector) {
      const { rowid } = store.db.prepare("select rowid from memory where id = ?").get(m.id) as {
        rowid: number;
      };
      store.db
        .prepare("insert into memory_vec (rowid, embedding) values (?, ?)")
        .run(BigInt(rowid), Buffer.from(m.vector.buffer, m.vector.byteOffset, m.vector.byteLength));
    }
  });
}

/** Projects a, b, c (created in that order) and About me, `perBody` notes each. */
function seed(store: Store, perBody = 6): Mem[] {
  const mems: Mem[] = [];
  for (const [i, p] of ["a", "b", "c"].entries()) {
    addProject(store, p, { createdAt: `2026-12-0${i + 1}T00:00:00.000Z` });
  }
  for (const p of [null, "a", "b", "c"]) {
    for (let i = 0; i < perBody; i++) {
      mems.push({ id: `m-${p ?? "general"}-${String(i).padStart(2, "0")}`, projectId: p });
    }
  }
  for (const m of mems) addMemory(store, m);
  return mems;
}

const planetOf = (scene: SpaceScene, id: string): ScenePlanet => {
  const p = scene.planets.find((x) => x.projectId === id);
  if (!p) throw new Error(`no planet ${id}`);
  return p;
};
const moonOf = (scene: SpaceScene, id: string): SceneMoon => {
  const m = scene.moons.find((x) => x.id === id);
  if (!m) throw new Error(`no moon ${id}`);
  return m;
};
/** Distance of a moon from the planet (or the sun, at the origin) it belongs to. */
const fromBody = (scene: SpaceScene, m: SceneMoon): number => {
  const c = m.projectId ? planetOf(scene, m.projectId) : { x: 0, z: 0 };
  return Math.hypot(m.x - c.x, m.z - c.z);
};

describe("tiers", () => {
  it("six tiers, stepping up at 3, 10, 25, 60 and 150 memories", () => {
    const at = (n: number) => tierOf(n);
    expect([0, 2, 3, 9, 10, 24, 25, 59, 60, 149, 150, 10_000].map(at)).toEqual([
      0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5,
    ]);
  });

  it("every planet is smaller than the sun, and each tier bigger than the last", () => {
    expect(TIER_RADII).toHaveLength(6);
    for (let i = 1; i < TIER_RADII.length; i++) {
      expect(TIER_RADII[i] as number).toBeGreaterThan(TIER_RADII[i - 1] as number);
    }
    expect(Math.max(...TIER_RADII)).toBeLessThan(1);
  });
});

describe("kind rings", () => {
  const moon = (id: string, kind: string, pinned = false, createdAt = T) => ({
    id,
    kind: kind as never,
    pinned,
    createdAt,
  });

  it("go Pinned, decisions, facts, preferences, events, notes, from the body out; empty kinds take no ring", () => {
    const { places } = kindRings(0.3, [
      moon("n", "note"),
      moon("f", "fact"),
      moon("p", "note", true),
      moon("d", "decision"),
    ]);
    const ringOf = new Map(places.map((p) => [p.id, p]));
    expect(RING_ORDER).toEqual(["pinned", "decision", "fact", "preference", "event", "note"]);
    expect(["p", "d", "f", "n"].map((id) => ringOf.get(id)?.ring)).toEqual([0, 1, 2, 3]);
    expect(ringOf.get("p")?.ringKind).toBe("pinned");
    const d = (id: string) => ringOf.get(id)?.distance as number;
    expect(d("p")).toBeLessThan(d("d"));
    expect(d("d")).toBeLessThan(d("n"));
  });

  it("leave session summaries out", () => {
    expect(kindRings(0.3, [moon("s", "session_summary")]).places).toEqual([]);
  });

  it("put the oldest first and spread a ring evenly", () => {
    const { places } = kindRings(0.3, [
      moon("late", "fact", false, "2026-12-03T00:00:00.000Z"),
      moon("early", "fact", false, "2026-12-01T00:00:00.000Z"),
      moon("mid", "fact", false, "2026-12-02T00:00:00.000Z"),
    ]);
    expect(places.map((p) => [p.id, p.slot, p.slots])).toEqual([
      ["early", 0, 3],
      ["mid", 1, 3],
      ["late", 2, 3],
    ]);
    const gap = (places[1]?.angle as number) - (places[0]?.angle as number);
    expect(gap).toBeCloseTo((2 * Math.PI) / 3);
  });

  it("spill a full ring into another of the same kind", () => {
    const first = 0.3 * 1.9;
    const cap = ringCapacity(first);
    const many = Array.from({ length: cap + 2 }, (_, i) =>
      moon(`f${String(i).padStart(3, "0")}`, "fact"),
    );
    const { places, band } = kindRings(0.3, many);
    expect(places.filter((p) => p.ring === 0)).toHaveLength(cap);
    expect(places.filter((p) => p.ring === 1)).toHaveLength(2);
    expect(places.every((p) => p.ringKind === "fact")).toBe(true);
    expect(band.outer).toBeGreaterThan(Math.max(...places.map((p) => p.distance)));
    expect(band.inner).toBeLessThan(first);
  });

  it("keep a kind's rows close and leave a wider gap before the next kind", () => {
    const cap = ringCapacity(0.57);
    const facts = Array.from({ length: cap + 1 }, (_, i) => moon(`f${i}`, "fact"));
    const { places } = kindRings(0.3, [...facts, moon("n", "note")]);
    const at = (ring: number) => places.find((p) => p.ring === ring)?.distance as number;
    expect(at(1) - at(0)).toBeCloseTo(ROW_STEP);
    expect(at(2) - at(1)).toBeCloseTo(ROW_STEP + KIND_GAP);
    expect(KIND_GAP).toBeGreaterThan(0);
  });

  it("set a kind's second row half a place round, a brick pattern rather than a spiral", () => {
    const cap = ringCapacity(0.57);
    const facts = Array.from({ length: 2 * cap }, (_, i) =>
      moon(`f${String(i).padStart(3, "0")}`, "fact"),
    );
    const { places } = kindRings(0.3, facts);
    const first = places.find((p) => p.ring === 0 && p.slot === 0) as { angle: number };
    const second = places.find((p) => p.ring === 1 && p.slot === 0) as {
      angle: number;
      slots: number;
    };
    expect(first.angle).toBeCloseTo(0);
    expect(second.angle).toBeCloseTo(Math.PI / second.slots);
  });

  it("nudge each moon a little off its place, never into a neighbour or out of the band", () => {
    const kinds = ["decision", "fact", "preference", "event", "note"];
    const many = Array.from({ length: 400 }, (_, i) => moon(`m${i}`, kinds[i % 5] as string));
    const { places, band } = kindRings(0.5, many);
    const pts = places.map((p) => ({
      x: Math.cos(p.at.angle) * p.at.distance,
      z: Math.sin(p.at.angle) * p.at.distance,
      d: p.at.distance,
    }));
    expect(places.some((p) => p.at.distance !== p.distance)).toBe(true);
    // Plain moons are at most 0.02 × 1.15 across their radius (moon-data.ts).
    let nearest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < pts.length; i++)
      for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i] as { x: number; z: number };
        const b = pts[j] as { x: number; z: number };
        nearest = Math.min(nearest, Math.hypot(a.x - b.x, a.z - b.z));
      }
    expect(nearest).toBeGreaterThan(2 * 0.02 * 1.15);
    for (const p of pts) {
      expect(p.d).toBeGreaterThan(band.inner);
      expect(p.d).toBeLessThan(band.outer);
    }
  });

  it("a body with no moons has a band at its surface", () => {
    expect(kindRings(0.26, []).band).toEqual({ inner: 0.26, outer: 0.26 });
  });
});

describe("orbits", () => {
  it("the first orbit clears the sun's band, and neighbours clear each other's bands", () => {
    const { radii, extent } = orbitRadii(2, [1, 3, 0.5]);
    expect(radii[0]).toBe(Math.max(FIRST_ORBIT_MIN, 2 + 1 + ORBIT_GAP));
    expect((radii[1] as number) - (radii[0] as number)).toBeCloseTo(1 + 3 + ORBIT_GAP);
    expect((radii[2] as number) - (radii[1] as number)).toBeCloseTo(3 + 0.5 + ORBIT_GAP);
    expect(extent).toBeCloseTo((radii[2] as number) + 0.5);
  });

  it("are never closer than the minimum step", () => {
    const { radii } = orbitRadii(1, [0.2, 0.2, 0.2]);
    expect((radii[1] as number) - (radii[0] as number)).toBe(ORBIT_STEP_MIN);
  });

  it("no bands touch for random systems", () => {
    const r = rng(3);
    for (let trial = 0; trial < 200; trial++) {
      const bands = Array.from({ length: 1 + Math.floor(r() * 20) }, () => 0.2 + r() * 4);
      const sun = 1 + r() * 3;
      const { radii } = orbitRadii(sun, bands);
      expect((radii[0] as number) - (bands[0] as number)).toBeGreaterThan(sun);
      for (let i = 1; i < bands.length; i++) {
        const inner = (radii[i - 1] as number) + (bands[i - 1] as number);
        const outer = (radii[i] as number) - (bands[i] as number);
        expect(outer).toBeGreaterThan(inner);
      }
    }
  });
});

describe("spaceScene", () => {
  it("an empty store is the sun alone", () => {
    const scene = spaceScene(freshStore());
    expect(scene.planets).toEqual([]);
    expect(scene.moons).toEqual([]);
    expect(scene.sun).toEqual({
      radius: 1,
      band: { inner: 1, outer: 1 },
      memoryCount: 0,
      sessionCount: 0,
      lastActiveAt: null,
    });
    expect(scene.extent).toBe(1);
  });

  it("puts one project on each orbit, the oldest closest, at its id's angle", () => {
    const s = freshStore();
    seed(s);
    const scene = spaceScene(s);
    expect(scene.planets.map((p) => [p.projectId, p.orbit])).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 2],
    ]);
    const [a, b, c] = scene.planets as [ScenePlanet, ScenePlanet, ScenePlanet];
    expect(a.orbitRadius).toBeLessThan(b.orbitRadius);
    expect(b.orbitRadius).toBeLessThan(c.orbitRadius);
    for (const p of scene.planets) {
      expect(p.angle).toBe(angleFromId(p.projectId));
      expect(Math.hypot(p.x, p.z)).toBeCloseTo(p.orbitRadius);
    }
    expect(scene.extent).toBeCloseTo(c.orbitRadius + c.band.outer);
  });

  it("sizes each planet by its tier", () => {
    const s = freshStore();
    seed(s, 3);
    for (let i = 0; i < 9; i++) addMemory(s, { id: `extra-${i}`, projectId: "b" });
    const scene = spaceScene(s);
    expect(planetOf(scene, "a")).toMatchObject({ memoryCount: 3, tier: 1, radius: TIER_RADII[1] });
    expect(planetOf(scene, "b")).toMatchObject({ memoryCount: 12, tier: 2, radius: TIER_RADII[2] });
  });

  it("session summaries are not moons and don't grow the planet, but are counted as sessions", () => {
    const s = freshStore();
    seed(s, 2);
    addMemory(s, {
      id: "sum-1",
      projectId: "a",
      kind: "session_summary",
      createdAt: "2026-12-09T00:00:00.000Z",
    });
    addMemory(s, { id: "sum-2", projectId: null, kind: "session_summary" });
    const scene = spaceScene(s);
    expect(scene.moons.some((m) => m.id.startsWith("sum-"))).toBe(false);
    expect(planetOf(scene, "a")).toMatchObject({ memoryCount: 2, sessionCount: 1 });
    expect(planetOf(scene, "a").lastActiveAt).toBe("2026-12-09T00:00:00.000Z");
    expect(scene.sun).toMatchObject({ memoryCount: 2, sessionCount: 1 });
  });

  it("moons sit in their body's band, About me's around the sun", () => {
    const s = freshStore();
    seed(s);
    const scene = spaceScene(s);
    expect(scene.moons).toHaveLength(24);
    for (const m of scene.moons) {
      const band = m.projectId ? planetOf(scene, m.projectId).band : scene.sun.band;
      const d = fromBody(scene, m);
      expect(d).toBeGreaterThan(band.inner);
      expect(d).toBeLessThan(band.outer);
    }
    expect(moonOf(scene, "m-general-00").projectId).toBeNull();
    expect(scene.sun.band.inner).toBeGreaterThan(1);
  });

  it("a pinned memory moves to the innermost ring", () => {
    const s = freshStore();
    seed(s);
    writeTx(s, () => s.db.prepare("update memory set pinned = 1 where id = 'm-a-03'").run());
    const scene = spaceScene(s);
    expect(moonOf(scene, "m-a-03")).toMatchObject({ ring: 0, ringKind: "pinned", pinned: true });
    expect(moonOf(scene, "m-a-00")).toMatchObject({ ring: 1, ringKind: "note" });
  });

  it("archived memories, archived projects and their memories are absent; the orbits close up", () => {
    const s = freshStore();
    seed(s);
    const before = planetOf(spaceScene(s), "b").orbitRadius;
    writeTx(s, () => {
      s.db.prepare("update project set archived = 1 where id = 'a'").run();
      s.db.prepare("update memory set archived = 1 where id = 'm-b-00'").run();
    });
    const scene = spaceScene(s);
    expect(scene.planets.map((p) => [p.projectId, p.orbit])).toEqual([
      ["b", 0],
      ["c", 1],
    ]);
    expect(planetOf(scene, "b").orbitRadius).toBeLessThan(before);
    expect(scene.moons.some((m) => m.projectId === "a" || m.id === "m-b-00")).toBe(false);
  });

  it("deleting a memory forever removes its moon", () => {
    const s = freshStore();
    seed(s);
    writeTx(s, () => s.db.prepare("update memory set archived = 1 where id = 'm-c-02'").run());
    deleteMemoryForever(s, { id: "m-c-02" });
    expect(spaceScene(s).moons.some((m) => m.id === "m-c-02")).toBe(false);
  });

  it("a new project takes a new outer orbit; the others keep theirs", () => {
    const s = freshStore();
    seed(s);
    const before = spaceScene(s);
    addProject(s, "d", { createdAt: "2026-12-09T00:00:00.000Z" });
    const after = spaceScene(s);
    for (const id of ["a", "b", "c"]) {
      expect(planetOf(after, id)).toEqual(planetOf(before, id));
    }
    expect(planetOf(after, "d")).toMatchObject({ orbit: 3, tier: 0, memoryCount: 0 });
    expect(after.extent).toBeGreaterThan(before.extent);
  });
});

describe("arcs", () => {
  function link(s: Store, from: string, to: string, kind = "related"): void {
    writeTx(s, () =>
      s.db
        .prepare(
          "insert into link (from_id, to_id, to_type, kind, created_by, created_at) values (?, ?, 'memory', ?, 'user', ?)",
        )
        .run(from, to, kind, T),
    );
  }

  it("need 3 explicit links between two projects", () => {
    const s = freshStore();
    seed(s);
    link(s, "m-a-00", "m-b-00");
    link(s, "m-b-01", "m-a-01"); // the other direction counts
    expect(spaceScene(s).arcs).toEqual([]);
    link(s, "m-a-02", "m-b-02", "supersedes");
    expect(spaceScene(s).arcs).toEqual([{ a: "a", b: "b", links: 3 }]);
  });

  it("skip links inside a project, with About me, to archived memories and to sessions", () => {
    const s = freshStore();
    seed(s);
    link(s, "m-a-00", "m-b-00");
    link(s, "m-a-01", "m-b-01");
    link(s, "m-a-02", "m-a-03"); // same project
    link(s, "m-a-03", "m-general-00"); // About me has no planet to arc to
    link(s, "m-a-04", "m-b-04");
    writeTx(s, () => s.db.prepare("update memory set archived = 1 where id = 'm-b-04'").run());
    expect(spaceScene(s).arcs).toEqual([]);
    writeTx(s, () => s.db.prepare("update memory set archived = 0 where id = 'm-b-04'").run());
    expect(spaceScene(s).arcs).toEqual([{ a: "a", b: "b", links: 3 }]);
  });

  it("order each pair a < b and list pairs separately", () => {
    const s = freshStore();
    seed(s);
    for (const i of [0, 1, 2]) link(s, `m-c-0${i}`, `m-a-0${i}`);
    for (const i of [0, 1, 2, 3]) link(s, `m-b-0${i}`, `m-c-0${i}`);
    expect(spaceScene(s).arcs).toEqual([
      { a: "a", b: "c", links: 3 },
      { a: "b", b: "c", links: 4 },
    ]);
  });
});

describe("memoryNeighbours", () => {
  it("lists explicit links and similar memories above 0.55", () => {
    const s = freshStore();
    addProject(s, "p");
    addMemory(s, { id: "me", projectId: "p", vector: atCosine(1) });
    addMemory(s, { id: "near", projectId: "p", vector: atCosine(0.9) });
    addMemory(s, { id: "near-general", vector: atCosine(0.8) });
    addMemory(s, { id: "edge-in", vector: atCosine(0.6) });
    addMemory(s, { id: "edge-out", vector: atCosine(0.5) });
    addMemory(s, { id: "linked-out", vector: atCosine(0.95) });
    addMemory(s, { id: "linked-in", vector: atCosine(0.1) });
    addMemory(s, { id: "archived", vector: atCosine(0.99), archived: true });
    addMemory(s, { id: "summary", kind: "session_summary", vector: atCosine(0.98) });
    addMemory(s, { id: "no-vector" });
    writeTx(s, () => {
      const ins = s.db.prepare(
        "insert into link (from_id, to_id, to_type, kind, created_by, created_at) values (?, ?, ?, ?, 'user', ?)",
      );
      ins.run("me", "linked-out", "memory", "related", T);
      ins.run("linked-in", "me", "memory", "derived_from", T);
      ins.run("me", "archived", "memory", "related", T); // not in the scene
      ins.run("me", "some-session", "session", "related", T); // not a memory
    });

    const n = memoryNeighbours(s, "me");
    expect([...n.explicit].sort((x, y) => (x.id < y.id ? -1 : 1))).toEqual([
      { id: "linked-in", kind: "derived_from" },
      { id: "linked-out", kind: "related" },
    ]);
    expect(n.similar.map((x) => x.id)).toEqual(["near", "near-general", "edge-in"]);
    for (const x of n.similar) expect(x.similarity).toBeGreaterThanOrEqual(0.55);
    expect(n.similar[0]?.similarity).toBeCloseTo(0.9, 3);
    expect(n.similar.map((x) => x.similarity)).toEqual(
      [...n.similar.map((x) => x.similarity)].sort((x, y) => y - x),
    );
  });

  it("gives at most 6 similar, and none for a memory with no vector", () => {
    const s = freshStore();
    addMemory(s, { id: "me", vector: atCosine(1) });
    for (let i = 0; i < 9; i++) addMemory(s, { id: `s${i}`, vector: atCosine(0.9 - i * 0.01) });
    addMemory(s, { id: "bare" });
    const n = memoryNeighbours(s, "me");
    expect(n.similar.map((x) => x.id)).toEqual(["s0", "s1", "s2", "s3", "s4", "s5"]);
    expect(memoryNeighbours(s, "bare")).toEqual({ explicit: [], similar: [] });
  });

  it("ineligible near hits (summaries, archived) do not starve the list", () => {
    const s = freshStore();
    addMemory(s, { id: "me", vector: atCosine(1) });
    for (let i = 0; i < 150; i++) {
      addMemory(s, {
        id: `sum${i}`,
        kind: "session_summary",
        vector: atCosine(0.99 - i * 0.0005),
      });
      addMemory(s, { id: `arc${i}`, archived: true, vector: atCosine(0.9 - i * 0.0005) });
    }
    for (let i = 0; i < 8; i++) addMemory(s, { id: `ok${i}`, vector: atCosine(0.8 - i * 0.02) });
    expect(memoryNeighbours(s, "me").similar.map((x) => x.id)).toEqual([
      "ok0",
      "ok1",
      "ok2",
      "ok3",
      "ok4",
      "ok5",
    ]);
  });

  it("answers not_found for a missing memory", () => {
    expect(() => memoryNeighbours(freshStore(), "nope")).toThrow(/No memory/);
  });
});

describe("a store of 5,000 memories", () => {
  it("answers in under 300 ms", () => {
    const s = freshStore();
    const projects = Array.from({ length: 12 }, (_, i) => `p${String(i).padStart(2, "0")}`);
    const PER = 5_000 / 13;
    const kinds = ["fact", "preference", "decision", "event", "note"];
    writeTx(s, () => {
      const db = s.db;
      const addP = db.prepare(
        "insert into project (id, slug, name, color, created_by, created_at, updated_at) values (?, ?, ?, 'sage', 'user', ?, ?)",
      );
      for (const p of projects) addP.run(p, p, p, T, T);
      const addM = db.prepare(
        `insert into memory (id, title, body, kind, scope, project_id, source, pinned, created_at, updated_at)
         values (?, ?, 'b', ?, ?, ?, 'user', ?, ?, ?)`,
      );
      const bodies: (string | null)[] = [null, ...projects];
      for (let i = 0; i < 5_000; i++) {
        const project = bodies[Math.floor(i / PER)] ?? null;
        addM.run(
          `mem-${String(i).padStart(5, "0")}`,
          `Title ${i}`,
          kinds[i % kinds.length],
          project ? "project" : "general",
          project,
          i % 17 === 0 ? 1 : 0,
          T,
          T,
        );
      }
      const addL = db.prepare(
        "insert into link (from_id, to_id, to_type, kind, created_by, created_at) values (?, ?, 'memory', 'related', 'user', ?)",
      );
      for (let i = 0; i < 300; i++)
        addL.run(
          `mem-${String(i).padStart(5, "0")}`,
          `mem-${String(i + 1_000).padStart(5, "0")}`,
          T,
        );
    });

    spaceScene(s); // warm the statement cache
    const t0 = performance.now();
    const scene = spaceScene(s);
    const ms = performance.now() - t0;
    expect(scene.moons).toHaveLength(5_000);
    expect(scene.planets).toHaveLength(12);
    expect(ms).toBeLessThan(300);
  });
});

it("marks a moon whose dependency evolved", async () => {
  const store = freshStore();
  const base = saved(
    await saveMemory(
      store,
      "claude-code",
      { title: "Auth uses sessions", body: "a" },
      { vectorCheck: false },
    ),
  ).id;
  const dep = saved(
    await saveMemory(
      store,
      "claude-code",
      { title: "Logout clears the cookie", body: "b" },
      { vectorCheck: false },
    ),
  ).id;
  linkMemories(store, "claude-code", { from: dep, to: base, kind: "depends_on" });
  updateMemory(store, "claude-code", {
    id: base,
    body: "Tokens",
    change: "evolution",
    reason: "Moved to tokens",
  });
  const moons = spaceScene(store).moons;
  expect(moons.find((m) => m.id === dep)?.dependencyChanged).toBe(true);
  expect(moons.find((m) => m.id === base)).not.toHaveProperty("dependencyChanged");
});
