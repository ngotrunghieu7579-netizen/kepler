// Maps the active shared store to one world-space hierarchy. References
// into the backend response are read-only. Only scene nodes move per frame.
import type { ProjectRamp, SceneMoon, SpaceScene } from "@kepler/backend/protocol";
import { projectStarIndex } from "./stellar";
import { arrangeSystem, looseLimit, topicLimit } from "./system";
export interface Topic {
  id: string;
  name: string;
  slot: number;
  /** Moons whose home is this topic: the only ones that orbit it. */
  list: SceneMoon[];
  /** Moons listed here too (secondary topics, issue #29). They orbit their home, not here. */
  also: SceneMoon[];
}
export interface Star {
  id: string;
  name: string;
  description: string;
  sessionCount: number;
  projectId: string | null;
  i: number;
  ramp?: ProjectRamp;
  memories: SceneMoon[];
  topics: Topic[];
  free: SceneMoon[];
}
type XYZ = [number, number, number];
interface Plane {
  angle: number;
  c: number;
  s: number;
  x: XYZ;
  y: XYZ;
  z: XYZ;
}
type Path = ReturnType<typeof orbit>;
export interface Body {
  quiet?: boolean;
  id: string;
  title: string;
  type: "star" | "topic" | "moon" | "asteroid";
  star: Star;
  topic?: Topic;
  root: Body;
  parent?: Body;
  core: boolean;
  planets: Body[];
  rings: Plane[];
  zone: number;
  path?: Path;
  plane?: Plane;
  belt?: { a: number; zone: number; speed: number; plane: Plane };
  r: number;
  x: number;
  y: number;
  z: number;
  prevX?: number;
  prevZ?: number;
  homeX: number;
  homeY: number;
  homeZ: number;
  extent: number;
  reserve: number;
  sx: number;
  sy: number;
  px: number;
  depth: number;
  opacity: number;
  scale: number;
  haze: number;
  culled: boolean;
  mesh: boolean;
}
const common = () => ({
  core: false,
  planets: [] as Body[],
  rings: [] as Plane[],
  zone: 0,
  x: 0,
  y: 0,
  z: 0,
  homeX: 0,
  homeY: 0,
  homeZ: 0,
  extent: 0,
  reserve: 0,
  sx: 0,
  sy: 0,
  px: 0,
  depth: 0,
  opacity: 1,
  scale: 1,
  haze: 0,
  culled: true,
  mesh: false,
});
export interface Pair {
  from: Body;
  to: Body;
}
export interface Stream extends Pair {
  pairs: Pair[];
}
export interface Galaxy {
  system?: boolean;
  nodes: Body[];
  roots: Body[];
  byId: Map<string, Body>;
  core?: Body;
  edges: Stream[];
  topics: Stream[];
  pairs: Pair[];
  span: number;
  turn: number;
  relief: number;
}
export type Selection = string | [string, string] | null;

export function build(data: SpaceScene): Star[] {
  const personal: Star = {
    id: "personal",
    name: "About me",
    description: "Personal memories",
    projectId: null,
    i: 3,
    sessionCount: data.sun.sessionCount,
    topics: [],
    memories: [],
    free: [],
  };
  const stars: Star[] = [
    personal,
    ...data.planets.map((p, i) => ({
      ...p,
      id: p.projectId,
      i: projectStarIndex(i),
      topics: [],
      memories: [],
      free: [],
    })),
  ];
  const owners = new Map(stars.map((s) => [s.projectId, s]));
  const topics = new Map<string, Topic>();
  for (const row of data.galaxy?.topics ?? []) {
    const topic = { ...row, list: [], also: [] };
    topics.set(row.id, topic);
    owners.get(row.projectId)?.topics.push(topic);
  }
  const assignments = new Map(data.galaxy?.members.map((m) => [m.memoryId, m.topicId]));
  for (const row of [...data.moons].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  )) {
    const star = owners.get(row.projectId);
    if (!star) continue;
    star.memories.push(row);
    const topic = topics.get(assignments.get(row.id) ?? "");
    if (topic && star.topics.includes(topic)) topic.list.push(row);
    else star.free.push(row);
  }
  // Secondary topics add a way to reach a moon, never a second node: only within its own star.
  const moons = new Map(data.moons.map((m) => [m.id, m]));
  for (const ref of data.galaxy?.refs ?? []) {
    const moon = moons.get(ref.memoryId);
    const topic = topics.get(ref.topicId);
    if (moon && topic && owners.get(moon.projectId)?.topics.includes(topic)) topic.also.push(moon);
  }
  return stars;
}
const tau = 2 * Math.PI;
export function hash(key: string) {
  let h = 2166136261;
  for (const c of key) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h / 4294967296;
}

// Nested low-eccentricity two-body motion. All children of one primary
// share its gravitational parameter. The eccentric anomaly enforces equal areas.
export function orbit(
  a: number,
  phase: number,
  e: number,
  apsis: number,
  scale: number,
  year: number,
) {
  const rate = (tau / year) * (scale / a) ** 1.5;
  return {
    a,
    phase,
    e,
    rate,
    cs: Math.cos(apsis),
    sn: Math.sin(apsis),
    minor: Math.sqrt(1 - e * e),
  };
}
export function eccentricAnomaly(mean: number, e: number) {
  let E = mean;
  for (let i = 0; i < 3; i++) E -= (E - e * Math.sin(E) - mean) / (1 - e * Math.cos(E));
  return E;
}
// One unit of relief is the Natural preset. Each plane is an orthonormal
// frame. Inclination rotates the orbit about a fixed line through its focus,
// preserving its radius, anomaly and period at every slider position.
export const defaultDepth = 1.6;
export const orbitalSpeed = 2;

const radians = Math.PI / 180;
export function plane(degrees: number, node: number): Plane {
  return {
    x: [1, 0, 0],
    y: [0, 1, 0],
    z: [0, 0, 1],
    angle: degrees * radians,
    c: Math.cos(node),
    s: Math.sin(node),
  };
}
export function align(frame: Plane, relief: number, parent?: Plane) {
  const { c, s } = frame;
  const cos = Math.cos(frame.angle * relief),
    sin = Math.sin(frame.angle * relief);
  const x: XYZ = [c * c + s * s * cos, s * sin, c * s * (1 - cos)];
  const y: XYZ = [-s * sin, cos, c * sin];
  const z: XYZ = [c * s * (1 - cos), -c * sin, s * s + c * c * cos];
  if (parent) {
    for (const v of [x, y, z]) {
      const [a, b, d] = v;
      for (let i = 0; i < 3; i++) v[i] = a * parent.x[i]! + b * parent.y[i]! + d * parent.z[i]!;
    }
  }
  Object.assign(frame, { x, y, z });
}

export function position(n: Body, time: number) {
  if (!n.parent || !n.path || !n.plane) return;
  const { a, phase, e, rate, cs, sn, minor } = n.path;
  const E = eccentricAnomaly((phase + time * rate) % tau, e);
  const u = a * (Math.cos(E) - e),
    v = a * minor * Math.sin(E);
  const across = u * cs - v * sn,
    along = v * cs + u * sn;
  const { x, z } = n.plane;
  n.x = n.parent.x + across * x[0] + along * z[0];
  n.y = n.parent.y + across * x[1] + along * z[1];
  n.z = n.parent.z + across * x[2] + along * z[2];
}

// Star heights are constant in the turning cluster. Each bridge interpolates
// those same heights. Its wisps taper at both ends.
export function streamHeight(a: Body, b: Body, t: number) {
  return a.homeY + (b.homeY - a.homeY) * t;
}

const step = 27,
  first = 82,
  excursion = 1.45;
export const lane = (slot: number) => first + step * slot;
const starSpacing = 806;
const anchors = [
  [-811, 204],
  [262, -811],
  [650, 571],
  [0, 0],
];
function place(star: Star, roots: Body[], links: (string | undefined)[][], extent: number) {
  // Preserve the composition of the small reference. Grow outward near
  // linked neighbours. Leave room for the first twelve topics before expanding.
  const key = star.i;
  const reserve = Math.max(extent, lane(Math.max(star.topics.length, 12) - 1) + 14);
  const neighbors: Body[] = [];
  for (const [a, b] of links) {
    if (a === star.id || b === star.id) {
      const other = roots.find((n) => n.id === (a === star.id ? b : a));
      if (other) neighbors.push(other);
    }
  }
  let pick = star.projectId === null ? [0, 0] : key === 3 ? undefined : anchors[key];
  const fits = ([x = 0, z = 0]: number[]) =>
    roots.every((n) => Math.hypot(n.x - x, n.z - z) >= reserve + n.reserve + 4);
  if (!pick || !fits(pick)) {
    let best = Infinity;
    for (const n of roots) {
      for (let i = 0; i < 64; i++) {
        const angle = (i * tau) / 64 + hash(star.id);
        const dist = Math.max(starSpacing, reserve + n.reserve + 12);
        const candidate = [n.x + dist * Math.cos(angle), n.z + dist * Math.sin(angle)];
        if (!fits(candidate)) continue;
        const [x = 0, z = 0] = candidate;
        const score =
          Math.hypot(x * 0.77, z) * 0.56 +
          neighbors.reduce((total, j) => total + Math.hypot(j.x - x, j.z - z), 0);
        if (score < best) {
          best = score;
          pick = candidate;
        }
      }
    }
  }
  return { x: pick?.[0] ?? 0, y: 0, z: pick?.[1] ?? 0, reserve };
}

function satellite(
  parent: Body,
  type: Body["type"],
  id: string,
  title: string,
  r: number,
  path: Path,
  tilt: Plane,
  topic?: Topic,
): Body {
  const root = parent.root ?? parent;
  return {
    ...common(),
    parent,
    type,
    id,
    title,
    r,
    path,
    root,
    star: root.star,
    topic,
    plane: tilt,
  };
}

function populate(root: Body, nodes: Body[]) {
  const { star } = root;
  const year = 38 + hash("year" + star.id) * 8;
  const seed = hash("phase" + star.id) * tau;
  root.planets = [];
  for (const topic of star.topics) {
    const { slot, list } = topic;
    const a = lane(slot);
    const phase = seed + slot * 2.39996323;
    const apsis = hash("apsis" + star.id + slot) * tau;
    // The full radial excursion is bounded even at the outermost lane.
    const path = orbit(a, phase - apsis, excursion / a, apsis, first, year);
    const radius = Math.min(5.65, 3.55 + 0.79 * Math.log2(1 + list.length));
    const tilt = 3 + 9 * ((hash("plane:" + star.id) + slot * 0.618033989) % 1);
    const axis = seed + slot * 2.39996323;
    const planet = satellite(
      root,
      "topic",
      topic.id,
      topic.name,
      radius,
      path,
      plane(tilt, axis),
      topic,
    );
    planet.zone = 11.6;
    root.planets.push(planet);
    nodes.push(planet);
    // Moons sharing a lane share its plane as well, so they cannot intersect.
    const rings = Array.from({ length: Math.min(3, list.length) }, (_, i) =>
      plane(
        5 + 15 * hash("moon" + i + "/" + slot + star.id),
        (hash("node" + slot + "/" + i + star.id) - 0.5) * 1.95,
      ),
    );
    planet.rings = rings;
    const count = Math.ceil(list.length / 3);
    const r = Math.min(0.71, Math.sin(Math.PI / Math.max(count, 2)) * 6.3);
    for (const [i, row] of list.entries()) {
      // Three narrow moon lanes. Additional memories share a lane at
      // equal intervals, so even a large topic stays inside its zone.
      const ring = i % 3,
        distance = 7.45 + ring * 1.65;
      const population = Math.ceil((list.length - ring) / 3);
      const angle = phase + ring * 2.26 + (Math.floor(i / 3) * tau) / population;
      const moonPath = orbit(distance, angle, 0, 0, 7.45, 12 + hash(star.id + slot) * 3);
      nodes.push(satellite(planet, "moon", row.id, row.title, r, moonPath, rings[ring]!, topic));
    }
  }
  if (!star.free.length) return;
  const a = 53,
    zone = 5,
    speed = year * (a / first) ** 1.5;
  root.belt = { a, zone, speed, plane: plane(4 + hash(star.id) * 3, seed) };
  for (const [i, row] of star.free.entries()) {
    const angle = seed + i * 2.39996323;
    const path = orbit(a + zone * (hash(row.id) * 2 - 1), angle, 0.012, 0.12, a, speed);
    nodes.push(satellite(root, "asteroid", row.id, row.title, 1.52, path, root.belt.plane));
  }
}

function collect(edges: Stream[], from: Body | undefined, to: Body | undefined, pair: Pair) {
  if (!from || !to || from === to) return;
  let edge = edges.find(
    (e) => (e.from === from && e.to === to) || (e.from === to && e.to === from),
  );
  if (!edge) {
    edge = { from, to, pairs: [] };
    edges.push(edge);
  }
  edge.pairs.push(pair);
}

export function layout(
  stars: Star[],
  links: [string, string][] = [],
  mode: "full" | "galaxy" | "system" = "full",
): Galaxy {
  const nodes: Body[] = [],
    roots: Body[] = [],
    edges: Stream[] = [],
    topics: Stream[] = [],
    pairs: Pair[] = [];
  const owner = new Map<string, string>();
  // Only explicit links are eligible to influence placement.
  for (const s of stars) for (const id of s.memories.map((m) => m.id)) owner.set(id, s.id);
  const associations = links.map(([a, b]) => [owner.get(a), owner.get(b)]);
  // All project paths are relative to the personal cloud at the origin.
  const sorted = stars
    .slice()
    .sort((a, b) => Number(b.projectId === null) - Number(a.projectId === null));
  for (const star of sorted) {
    const extent = Math.max(68, ...star.topics.map((t) => lane(t.slot) + 14));
    const r =
      (12 + 1.62 * Math.log2(1 + star.memories.length)) * (star.projectId === null ? 0.86 : 1);
    const root = {
      ...common(),
      type: "star",
      id: star.id,
      title: star.name,
      star,
      extent,
      core: star.projectId === null,
      r: star.projectId === null ? 31 : Math.min(25, r),
      ...place(star, roots, associations, extent),
    } as Body;
    root.root = root;
    root.homeX = root.x;
    root.homeZ = root.z;
    // Keep a low aspect ratio even in a dense galaxy. Heights are stable
    // through growth and edits, independent of how many projects are shown.
    root.homeY = root.core
      ? 0
      : ([-65, 98, -35][star.i] ??
        (hash("level/" + star.id) * 2 - 1) *
          Math.min(210, 74 + 0.045 * Math.hypot(root.x, root.z)));
    nodes.push(root);
    roots.push(root);
    if (mode === "system") {
      root.x = root.y = root.z = root.homeX = root.homeY = root.homeZ = 0;
    }
    if (mode === "galaxy") root.planets = [];
    else if (mode === "system") {
      // The project sun is both the pivot and the single light source.
      root.extent = 200;
      const add = (type: Body["type"], id: string, title: string, topic?: Topic, parent = root) => {
        const node: Body = { ...common(), type, id, title, star, root, parent, topic, r: 1 };
        nodes.push(node);
        return node;
      };
      for (const t of [...star.topics]
        .sort((a, b) => a.slot - b.slot || a.id.localeCompare(b.id))
        .slice(0, topicLimit))
        root.planets.push(add("topic", t.id, t.name, t));
      for (const [i, row] of star.free.slice(0, looseLimit(star.topics.length)).entries())
        add("asteroid", row.id, row.title).quiet =
          star.topics.length > 0 || (star.free.length > 6 && i >= 3);
    } else populate(root, nodes);
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const representative = new Map<string, Body>();
  if (mode !== "full")
    for (const root of roots) {
      if (mode === "galaxy") {
        for (const row of root.star.memories) representative.set(row.id, root);
      } else {
        for (const row of root.star.free.slice(0, looseLimit(root.star.topics.length))) {
          const n = byId.get(row.id);
          if (n) representative.set(row.id, n);
        }
      }
      for (const planet of root.planets)
        for (const row of planet.topic!.list) representative.set(row.id, planet);
    }
  const seen = new Set<string>();
  const aggregates = new Map<string, Stream>();
  for (const [a, b] of links) {
    if (mode === "system") {
      const from = representative.get(a),
        to = representative.get(b);
      if (!from || !to || from === to) continue;
      const key = a < b ? a + "\0" + b : b + "\0" + a;
      if (seen.has(key)) continue;
      seen.add(key);
      const group = from.id < to.id ? from.id + "\0" + to.id : to.id + "\0" + from.id;
      let edge = aggregates.get(group);
      if (!edge) {
        edge = { from, to, pairs: [] };
        aggregates.set(group, edge);
        topics.push(edge);
      }
      edge.pairs.push({ from, to });
      continue;
    }
    if (mode !== "full") {
      const from = representative.get(a),
        to = representative.get(b);
      if (from && to && from !== to) collect(edges, from, to, { from, to });
      continue;
    }
    const from = byId.get(a),
      to = byId.get(b);
    if (!from || !to || from === to) continue;
    const pair = { from, to };
    pairs.push(pair);
    if (from.root !== to.root) collect(edges, from.root, to.root, pair);
    else if (from.topic && to.topic) collect(topics, from.parent, to.parent, pair);
  }
  const core = roots.find((n) => n.core);
  const span = Math.max(100, ...roots.map((n) => Math.hypot(n.x, n.z) + n.extent));
  const scene: Galaxy = {
    turn: 0,
    relief: -1,
    nodes,
    roots,
    core,
    span,
    byId,
    edges,
    topics,
    pairs,
  };
  if (mode === "system" && roots[0]) {
    scene.system = true;
    arrangeSystem(scene);
  }
  advance(scene, 0, defaultDepth);
  return scene;
}

export function advance(scene: Galaxy, time: number, relief = scene.relief) {
  if (scene.system) {
    for (const n of scene.nodes) position(n, time);
    return;
  }
  relief = Math.max(0, Math.min(2, relief));
  if (relief !== scene.relief) {
    scene.relief = relief;
    for (const root of scene.roots) {
      root.y = root.homeY * relief;
      if (root.belt) align(root.belt.plane, relief);
      for (const planet of root.planets) {
        align(planet.plane!, relief);
        for (const ring of planet.rings) align(ring, relief, planet.plane);
      }
    }
  }
  // Capture the interval's starting pose for the first frame of a click.
  // This keeps flight duration independent of the display refresh rate.
  for (const n of scene.nodes) {
    n.prevX = n.x;
    n.prevZ = n.z;
  }
  // A common angular speed keeps neighbouring stellar families and the
  // explicit-link streams together. The camera has no automatic rotation.
  const angle = scene.core ? time * 0.0028 : 0;
  scene.turn = angle;
  const c = Math.cos(angle),
    s = Math.sin(angle);
  for (const root of scene.roots) {
    root.x = c * root.homeX - s * root.homeZ;
    root.z = s * root.homeX + c * root.homeZ;
  }
  for (const n of scene.nodes) if (n.path) position(n, time);
}

// The selected memory replaces aggregate streams with its precise endpoints.
export function contextual(
  scene: Galaxy,
  focus: string | null,
  topic: string | null,
  selected: Selection,
): Pair[] {
  if (Array.isArray(selected))
    return scene.pairs.filter((e) => selected.includes(e.from.id) && selected.includes(e.to.id));
  if (selected) return scene.pairs.filter((e) => e.from.id === selected || e.to.id === selected);
  if (!focus || topic === null) return [];
  return scene.topics.filter(
    (e) => e.from.root.id === focus && (!topic || e.from.id === topic || e.to.id === topic),
  );
}

export function moonVisible(m: Body) {
  if (!m.parent) return false;
  if (m.parent.culled) return false;
  const distance = (p: Body) => Math.hypot(p.sx - m.sx, p.sy - m.sy);
  const gap = distance(m.parent);
  if (gap < m.parent.px + m.px * 0.65 && m.depth > m.parent.depth) return false;
  return !m.root.planets.some(
    (p) => !p.culled && p !== m.parent && distance(p) < Math.max(gap, p.px + m.px),
  );
}
export function spin(id: string, type: Body["type"]) {
  let seed = 2166136261;
  for (const char of id) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619) >>> 0;
  const t = (seed & 65535) / 65535;
  const period = type === "star" ? 190 + 100 * t : type === "moon" ? 160 + 125 * t : 88 + 78 * t;
  return {
    speed: (Math.PI * 2) / period,
    phase: ((seed >>> 16) / 65536) * 2 * Math.PI,
    tilt: (((seed >>> 8) % 100) / 100 - 0.5) * (type === "star" ? 0.46 : 1.04),
  };
}
