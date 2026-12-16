// The space, as the app draws it (spec §4). App-only (the MCP server never imports this folder).
// Computed from the live data on every call: one orbit per project, oldest closest to the sun,
// planets sized in six tiers, moons in rings by kind. Nothing is stored and nothing waits for a job.

import type { Db } from "../db/connection.js";
import { dependencyChanged } from "../db/dependencies.js";
import type { Store } from "../db/open.js";
import { type Membership, type Topic, topicRows } from "../db/topics.js";
import { KeplerError } from "../errors.js";
import { nearestVectors } from "../search/vector.js";
import { angleFromId } from "../space/hash.js";
import {
  type Band,
  kindRings,
  orbitRadii,
  type RingKind,
  SUN_FIRST_ROW,
  TIER_RADII,
  type Tier,
  tierOf,
} from "../space/orbits.js";
import type { LinkKind, MemoryKind, ProjectRamp } from "../types.js";

export type { Band, RingKind, Tier } from "../space/orbits.js";

export interface ScenePlanet {
  projectId: string;
  name: string;
  description: string;
  ramp: ProjectRamp;
  surface: string | null;
  /** 0 is the orbit closest to the sun (the oldest active project). */
  orbit: number;
  orbitRadius: number;
  angle: number;
  x: number;
  z: number;
  tier: Tier;
  radius: number;
  band: Band;
  /** Active memories, session summaries not counted: what the tier is from. */
  memoryCount: number;
  /** Active session summaries of the project. */
  sessionCount: number;
  /** The newest change to the project or any of its active memories. */
  lastActiveAt: string;
}

export interface SceneMoon {
  id: string;
  projectId: string | null;
  title: string;
  kind: MemoryKind;
  pinned: boolean;
  createdAt: string;
  /** 0 is the body's innermost ring. */
  ring: number;
  ringKind: RingKind;
  slot: number;
  slots: number;
  x: number;
  z: number;
  /** A memory it depends on has evolved since (the hollow ring). Absent otherwise. */
  dependencyChanged?: true;
}

/** Two projects with at least 3 explicit links between their memories, `a` < `b`. */
export interface ProjectArc {
  a: string;
  b: string;
  links: number;
}

export interface SpaceScene {
  galaxy?: {
    topics: Topic[];
    members: Membership[];
    /** Secondary topics (issue #29): navigation only, never a second place in the scene. */
    refs: Membership[];
    links: [string, string][];
  };
  /** About me. Its moons are the general memories. */
  sun: {
    radius: 1;
    band: Band;
    memoryCount: number;
    sessionCount: number;
    lastActiveAt: string | null;
  };
  planets: ScenePlanet[];
  moons: SceneMoon[];
  arcs: ProjectArc[];
  /** The farthest band edge from the sun. */
  extent: number;
}

export interface MemoryNeighbours {
  explicit: { id: string; kind: LinkKind }[];
  similar: { id: string; similarity: number }[];
}

/** `memoryNeighbours` lists memories at least this similar. */
const SIMILAR_MIN = 0.55;
const SIMILAR_MAX = 6;
/**
 * KNN runs before the visibility filters (archived memories, session summaries), and summaries sit
 * close to each other, so ask for as many as sqlite-vec allows (4096); the walk stops at the first
 * hit under SIMILAR_MIN or at 6 shown.
 */
const SIMILAR_FETCH = 4096;
/** Projects with this many explicit links between them get an arc. */
const ARC_MIN_LINKS = 3;

export interface ActiveMemory {
  id: string;
  rowid: number;
  projectId: string | null;
}

/**
 * The memories the space shows: not archived, not a session summary, not in an archived project.
 */
export function activeSceneMemories(db: Db): ActiveMemory[] {
  return db
    .prepare(
      `select m.id, m.rowid as rowid, m.project_id as projectId
       from memory m left join project p on p.id = m.project_id
       where m.archived = 0 and m.kind != 'session_summary'
         and (m.project_id is null or p.archived = 0)
       order by m.id`,
    )
    .all() as ActiveMemory[];
}

/**
 * What the window draws. Reads only, in one transaction: another process may write between the
 * reads otherwise, and the pieces would disagree.
 */
export function spaceScene(store: Store): SpaceScene {
  return store.db.transaction(() => buildScene(store))();
}

interface MemoryRow {
  id: string;
  projectId: string | null;
  title: string;
  kind: MemoryKind;
  pinned: number;
  createdAt: string;
  updatedAt: string;
}

function buildScene(store: Store): SpaceScene {
  const { db } = store;
  const projects = db
    .prepare(
      `select id, name, description, color, surface, updated_at as updatedAt from project
       where archived = 0 order by created_at, rowid`,
    )
    .all() as {
    id: string;
    name: string;
    description: string;
    color: ProjectRamp;
    surface: string | null;
    updatedAt: string;
  }[];
  const rows = db
    .prepare(
      `select m.id, m.project_id as projectId, m.title, m.kind, m.pinned,
              m.created_at as createdAt, m.updated_at as updatedAt
       from memory m left join project p on p.id = m.project_id
       where m.archived = 0 and (m.project_id is null or p.archived = 0)
       order by m.id`,
    )
    .all() as MemoryRow[];

  /** Per body (null = the sun): its moons, its summaries' count, its newest change. */
  const bodies = new Map<string | null, { moons: MemoryRow[]; sessions: number; last: string }>();
  const bodyOf = (key: string | null) => {
    let b = bodies.get(key);
    if (!b) {
      b = { moons: [], sessions: 0, last: "" };
      bodies.set(key, b);
    }
    return b;
  };
  for (const r of rows) {
    const b = bodyOf(r.projectId);
    if (r.kind === "session_summary") b.sessions++;
    else b.moons.push(r);
    if (r.updatedAt > b.last) b.last = r.updatedAt;
  }
  const ringInput = (list: MemoryRow[]) =>
    list.map((m) => ({ id: m.id, kind: m.kind, pinned: m.pinned === 1, createdAt: m.createdAt }));

  const sunBody = bodyOf(null);
  const sunRings = kindRings(1, ringInput(sunBody.moons), SUN_FIRST_ROW);
  const sunBand = sunBody.moons.length > 0 ? sunRings.band : { inner: 1, outer: 1 };

  const laid = projects.map((p) => {
    const b = bodyOf(p.id);
    const tier = tierOf(b.moons.length);
    const radius = TIER_RADII[tier];
    return { p, b, tier, radius, rings: kindRings(radius, ringInput(b.moons)) };
  });
  const { radii, extent } = orbitRadii(
    sunBand.outer,
    laid.map((l) => l.rings.band.outer),
  );

  const byId = new Map(rows.map((r) => [r.id, r]));
  const moons: SceneMoon[] = [];
  const addMoons = (
    centre: { x: number; z: number },
    projectId: string | null,
    places: ReturnType<typeof kindRings>["places"],
  ) => {
    for (const place of places) {
      const m = byId.get(place.id) as MemoryRow;
      moons.push({
        id: m.id,
        projectId,
        title: m.title,
        kind: m.kind,
        pinned: m.pinned === 1,
        createdAt: m.createdAt,
        ring: place.ring,
        ringKind: place.ringKind,
        slot: place.slot,
        slots: place.slots,
        x: centre.x + Math.cos(place.at.angle) * place.at.distance,
        z: centre.z + Math.sin(place.at.angle) * place.at.distance,
      });
    }
  };
  addMoons({ x: 0, z: 0 }, null, sunRings.places);

  const planets: ScenePlanet[] = laid.map(({ p, b, tier, radius, rings }, orbit) => {
    const orbitRadius = radii[orbit] as number;
    const angle = angleFromId(p.id);
    const x = Math.cos(angle) * orbitRadius;
    const z = Math.sin(angle) * orbitRadius;
    addMoons({ x, z }, p.id, rings.places);
    return {
      projectId: p.id,
      name: p.name,
      description: p.description,
      ramp: p.color,
      surface: p.surface,
      orbit,
      orbitRadius,
      angle,
      x,
      z,
      tier,
      radius,
      band: rings.band,
      memoryCount: b.moons.length,
      sessionCount: b.sessions,
      lastActiveAt: [b.last, p.updatedAt].sort().at(-1) as string, // ISO times sort as text
    };
  });
  moons.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const changed = dependencyChanged(
    db,
    moons.map((m) => m.id),
  );
  for (const m of moons) if (changed.has(m.id)) m.dependencyChanged = true;

  return {
    sun: {
      radius: 1,
      band: sunBand,
      memoryCount: sunBody.moons.length,
      sessionCount: sunBody.sessions,
      lastActiveAt: sunBody.last === "" ? null : sunBody.last,
    },
    planets,
    moons,
    galaxy: galaxyData(db, planets, moons),
    arcs: projectArcs(store),
    extent,
  };
}

function galaxyData(db: Db, planets: ScenePlanet[], moons: SceneMoon[]) {
  const active = new Set(moons.map((m) => m.id));
  const projects = new Set(planets.map((p) => p.projectId));
  const { topics, members, refs } = topicRows(db);
  const rows = db
    .prepare(
      "select distinct min(from_id,to_id) as a,max(from_id,to_id) as b from link where to_type='memory' and from_id<>to_id order by a,b",
    )
    .all() as { a: string; b: string }[];
  const shown = topics.filter((t) => t.projectId === null || projects.has(t.projectId));
  const visible = new Set(shown.map((t) => t.id));
  return {
    topics: shown,
    members: members.filter((m) => active.has(m.memoryId)),
    refs: refs.filter((r) => active.has(r.memoryId) && visible.has(r.topicId)),
    links: rows
      .filter((l) => active.has(l.a) && active.has(l.b))
      .map(({ a, b }): [string, string] => [a, b]),
  };
}

/** Project pairs with at least 3 explicit links between their memories, both ends in the scene. */
function projectArcs(store: Store): ProjectArc[] {
  const { db } = store;
  const project = new Map(activeSceneMemories(db).map((m) => [m.id, m.projectId]));
  const rows = db.prepare("select from_id, to_id from link where to_type = 'memory'").all() as {
    from_id: string;
    to_id: string;
  }[];
  const counts = new Map<string, ArcCount>();
  for (const l of rows) {
    const from = project.get(l.from_id);
    const to = project.get(l.to_id);
    if (!from || !to || from === to) continue; // missing, About me, or the same project
    const [a, b] = from < to ? [from, to] : [to, from];
    const key = `${a}\u0000${b}`;
    const arc = counts.get(key);
    if (arc) arc.links++;
    else counts.set(key, { a, b, links: 1 });
  }
  return [...counts.values()]
    .filter((c) => c.links >= ARC_MIN_LINKS)
    .sort((x, y) => (x.a < y.a ? -1 : x.a > y.a ? 1 : x.b < y.b ? -1 : x.b > y.b ? 1 : 0));
}
type ArcCount = ProjectArc;

/**
 * What the reading panel lights in the scene around a memory: the memories it links to or is
 * linked from, and up to 6 close in meaning (similarity of 0.55 or more) that it doesn't link to.
 * Only what the scene shows. Reads only.
 */
export function memoryNeighbours(store: Store, id: string): MemoryNeighbours {
  if (typeof id !== "string" || id === "")
    throw new KeplerError("invalid", "A memory id is needed.");
  return store.db.transaction(() => neighboursOf(store, id))();
}

function neighboursOf(store: Store, id: string): MemoryNeighbours {
  const { db } = store;
  const self = db.prepare("select rowid from memory where id = ?").get(id) as
    | { rowid: number }
    | undefined;
  if (!self) throw new KeplerError("not_found", `No memory with id ${id}.`);

  const active = activeSceneMemories(db);
  const idOf = new Map(active.map((m) => [m.rowid, m.id]));
  const shown = new Set(idOf.values());

  const links = db
    .prepare(
      `select to_id as other, kind from link where from_id = ? and to_type = 'memory'
       union
       select from_id as other, kind from link where to_id = ?`,
    )
    .all(id, id) as { other: string; kind: LinkKind }[];
  const explicit = links
    .filter((l) => l.other !== id && shown.has(l.other))
    .map((l) => ({ id: l.other, kind: l.kind }))
    .sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0,
    );
  const linked = new Set(links.map((l) => l.other));

  const row = db
    .prepare("select embedding from memory_vec where rowid = ?")
    .get(BigInt(self.rowid)) as { embedding: Buffer } | undefined;
  const similar: MemoryNeighbours["similar"] = [];
  if (row) {
    const query = new Float32Array(new Uint8Array(row.embedding).buffer);
    for (const n of nearestVectors(db, query, SIMILAR_FETCH)) {
      const other = idOf.get(n.rowid);
      if (other === undefined || other === id || linked.has(other)) continue;
      if (n.similarity < SIMILAR_MIN) break; // nearest first: the rest are further
      similar.push({ id: other, similarity: n.similarity });
      if (similar.length === SIMILAR_MAX) break;
    }
  }
  return { explicit, similar };
}
