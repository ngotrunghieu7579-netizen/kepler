import { cameraPitch, rad, systemDistance } from "./camera";
import { align, type Galaxy, hash, orbit, plane, position } from "./dynamics";

export const topicLimit = 24;
export const looseLimit = (topics: number) => (topics ? 12 : 60);

// ID determines material independently of position, name and current mass.
const ramps = [
  "deep-ocean",
  "glacier",
  "mauve",
  "steel-teal",
  "iris",
  "slate-blue",
  "sage",
] as const;
export function identity(id: string) {
  const seed = hash("topic/v1/" + id);
  return {
    seed,
    ramp: ramps[Math.floor(seed * ramps.length)]!,
    map: Math.floor(hash("relief/" + id) * 6),
  };
}

// Stable, independent sequences for layout and matter. No global random state.
export function sequence(key: string) {
  let state = hash(key) * 4294967296;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

// One inclined volume, with the same world coordinates at every viewport size.
export function fieldPoint(u: number, v: number, lift: number) {
  return { x: 192 * u, y: 29 * u - 10 * v + lift, z: 135 * v };
}

export function arrangeSystem(scene: Galaxy) {
  const root = scene.roots[0]!;
  root.r = 18;
  scene.relief = 1;
  const pitch = cameraPitch * rad,
    c = Math.cos(pitch),
    s = Math.sin(pitch);
  const occupied: { x: number; y: number; r: number }[] = [];
  // Best-candidate sampling in the volume. Test the opening sightline for
  // overlap, then keep the actual 3D sites through rotation, zoom and resize.
  for (const n of scene.nodes) {
    if (n === root) continue;
    const rand = sequence("place/" + n.id);
    const mass = Math.min(1, Math.log2(1 + (n.topic?.list.length ?? 0)) / 6);
    n.r = n.topic ? 2.95 + 1.7 * rand() + mass * 2.65 : 1.04 + rand() * 0.65;
    n.zone = n.r * 1.6;
    // Low-eccentricity paths share the same focus and orbital direction.
    // Vary inclination slightly about the system's tilted plane.
    const tilt = plane(8.7 + (rand() - 0.5) * 4, 1.27 + (rand() - 0.5) * 0.4);
    align(tilt, 1);
    n.plane = tilt;
    const axis = rand() * 2 * Math.PI;
    const eccentricity = 0.015 + 0.034 * rand();
    let path: ReturnType<typeof orbit> | undefined;
    let best = -Infinity,
      site = { x: 0, y: 0, r: 0 };
    for (let i = 0; i < 96; i++) {
      const a = rand() * Math.PI * 2;
      const radius = n.topic ? 126 + rand() * 54 : 142 + rand() * 43;
      n.path = orbit(radius, a, eccentricity, axis, 145, 630);
      position(n, 0);
      const k = 1 / (1 - (n.y * s + n.z * c) / systemDistance);
      const x = n.x * k,
        y = (n.y * c - n.z * s) * k;
      if (Math.abs(y) > 96 || Math.abs(x) > 192) continue;
      // Preserve a central clearing even for bodies projected from the far side.
      const distance = Math.hypot(x, y);
      if (distance < (n.topic ? 64 : 48)) continue;
      let gap = Infinity;
      for (const p of occupied) gap = Math.min(gap, Math.hypot(x - p.x, y - p.y) - p.r);
      const score = Math.min(gap, n.topic ? 83 : 19) + rand() * 4 + Math.min(distance, 98) * 0.038;
      if (score > best) {
        best = score;
        path = n.path;
        site = { x, y, r: (n.topic ? 5 : 1.6) * k };
      }
    }
    if (path) n.path = path;
    position(n, 0);
    occupied.push(site);
  }
  scene.topics.sort(
    (a, b) =>
      b.pairs.length - a.pairs.length ||
      a.from.id.localeCompare(b.from.id) ||
      a.to.id.localeCompare(b.to.id),
  );
  // Label the largest topics first without moving a planet when its count changes.
  const ranked = root.planets.slice().sort((a, b) => b.topic!.list.length - a.topic!.list.length);
  ranked.forEach((n, i) => {
    n.quiet = i >= 8;
  });
}
