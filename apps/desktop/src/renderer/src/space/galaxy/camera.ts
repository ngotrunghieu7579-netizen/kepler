import type { Body, Galaxy, Selection } from "./dynamics";
export interface XY {
  x: number;
  y: number;
}
interface XYZ extends XY {
  z: number;
}
export interface View extends XYZ {
  pitch: number;
  yaw: number;
  k: number;
  lock?: string | null;
  anchors?: [string, number][];
}
export interface Aim extends Partial<XYZ> {
  id?: string;
  amount?: number;
}
export interface Motion {
  position: XY;
  last: XY;
  at: number;
  speed: number;
}
export interface Hit {
  node: Body;
  amount: number;
  tier: number;
}
interface Disc extends XYZ {
  extent: number;
}
export interface Goal extends XYZ {
  d: number;
  offset: number;
  pitch: number;
  yaw: number;
  fit: number;
  route: string;
  subject: Body | null;
  maxK: number;
  reach: number;
  center: XYZ;
  tracked: XYZ;
  anchors?: [string, number][];
}
export interface Lens extends Goal {
  moving: boolean;
  scale?: number;
  flight?: Flight | null;
  follow: XYZ | null;
}
interface Flight {
  from: Lens;
  elapsed: number;
  duration: number;
  lift: number;
}
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));
export const rad = Math.PI / 180;
export const fov = 34;
export const focal = (h: number) => (0.5 * h) / Math.tan(fov * rad * 0.5);
export const cameraPitch = 20;
export const systemDistance = focal(285);
export const controls = (): View => ({ y: 0, yaw: 0, pitch: cameraPitch, k: 1, x: 0, z: 0 });
// Project the pointer into the horizontal plane through the current subject.
// Zoom uses this intersection even when the view is off-centre.
export function planePoint(lens: Goal, h: number, x: number, y: number) {
  const pitch = lens.pitch * rad,
    f = focal(h);
  const depth = lens.d / Math.max(0.24, 1 + y / f / Math.tan(pitch));
  const u = (x * depth) / f,
    v = (y * depth) / f / Math.sin(pitch);
  const c = Math.cos(lens.yaw),
    s = Math.sin(lens.yaw);
  return { x: u * c + v * s, z: v * c - u * s };
}
// Dragging turns the near side of the galaxy with the pointer. The zoom
// target and any moving bodies contributing to it keep their weights.
export function orbit(view: View, dx: number, width: number): View {
  const radiansPerPixel = Math.PI / clamp(width, 620, 1180);
  return { ...view, yaw: view.yaw - dx * radiansPerPixel };
}
// Use physical pointer speed, not the number of input events. Small
// corrections stay one-to-one. The gain plateaus on a fast flick.
export function inputGain(speed: number) {
  const u = clamp((speed - 0.12) / 1.15, 0, 1);
  return 1 + 0.29 * u * u * (3 - 2 * u);
}
export function travel(pointer: Motion, next: XY, now: number) {
  const elapsed = clamp(now - pointer.at, 4, 110);
  const dx = next.x - pointer.last.x;
  const speed = Math.abs(dx) / elapsed;
  pointer.speed += (speed - pointer.speed) * (1 - Math.exp(-elapsed / 34));
  const gain = inputGain(pointer.speed);
  pointer.at = now;
  pointer.last = next;
  pointer.position = { x: pointer.position.x + dx * gain, y: pointer.position.y };
  return pointer.position;
}
export function scrollFactor(delta: number, interval: number, pinch: boolean) {
  const step = delta * (pinch ? 0.0095 : 0.00139);
  const speed = (Math.abs(step) * 310) / clamp(interval, 6, 180);
  return Math.exp(-clamp(step * inputGain(speed), -0.36, 0.36));
}

// Use projected separation to decide which members of a family can be
// distinguished. A direct hit always wins over a nearby suggestion.
export function nearby(
  nodes: Body[],
  x: number,
  y: number,
  extent: number,
  exact: string | null = null,
  parent: Body | null = null,
): Hit | null {
  let best = null,
    score = 0;
  for (const n of nodes) {
    if (n.culled || n.opacity < 0.42 || !Number.isFinite(n.sx)) continue;
    const star = n.type === "star",
      planet = n.type === "topic",
      rock = n.type === "asteroid";
    const tier = star ? 0 : planet || rock ? 1 : 2;
    const root = n.root ?? n;
    if (parent && n.parent !== parent) continue;
    const direct = exact === n.id;
    const system = root.extent * root.scale;
    const resolved = system > extent * 0.29;
    if (!direct && tier > 0 && !resolved) continue;
    if (!direct && tier === 2 && n.parent!.scale * n.parent!.zone < Math.max(31, extent * 0.07))
      continue;
    const radius = star
      ? resolved
        ? 32
        : clamp(extent * 0.115, 54, 104)
      : planet
        ? clamp(extent * 0.069, 26, 64)
        : clamp(extent * 0.04, 16, 34);
    const gap = Math.max(0, Math.hypot(n.sx - x, n.sy - y) - n.px);
    const u = clamp(1 - gap / radius, 0, 1);
    if (!direct && !u) continue;
    const pull = direct ? 1 : u * u * (3 - 2 * u);
    const priority = direct ? 4 + tier : pull * (star && resolved ? 0.5 : tier === 2 ? 1.18 : 1);
    if (priority > score) {
      best = { node: n, amount: pull, tier };
      score = priority;
    }
  }
  return best;
}

// Positions are offsets from the active overview, project, or topic.
// Transfer a growing share of the pivot to the pointer's target as the
// view closes in, and give it all back at the fitted distance.
export function pivotWeight(k: number) {
  return 1 - Math.max(1, k) ** -1.42;
}

export function zoomTarget(lens: Lens, goal: Goal, h: number, pointer: XY, body?: Body): Aim {
  if (body) return { id: body.id };
  const hit = planePoint(lens, h, pointer.x, pointer.y);
  const dx = lens.x - goal.center.x + hit.x,
    dz = lens.z - goal.center.z + hit.z;
  const limit = Math.min(1, goal.reach / Math.max(0.0001, Math.hypot(dx, dz)));
  return { x: dx * limit, y: lens.y - goal.center.y, z: dz * limit };
}

export function zoomPivot(view: View, factor: number, goal: Goal, aim: Aim): View {
  const k = clamp(view.k * factor, 1, goal.maxK);
  if (k === view.k) return view;
  const now = pivotWeight(view.k),
    next = pivotWeight(k);
  const result: View = { ...view, k };
  // Keep the remaining share of the old pivot attached to its moving
  // parent. Otherwise a planet can leave the frame during a handoff to a
  // moon because the old position was frozen in world space.
  if (!next) return { ...result, x: 0, y: 0, z: 0, lock: null, anchors: [] };
  const zoomIn = k > view.k;
  const pull = zoomIn ? (next - now) / (1 - now) : 0;
  const retain = zoomIn ? 1 - pull : next / now;
  const amount = aim.id ? (aim.amount ?? 1) : 0;
  for (const key of axes) {
    result[key] = (view[key] ?? 0) * retain + (aim[key] ?? 0) * (1 - amount) * pull;
  }
  const weights = new Map((view.anchors ?? []).map(([id, weight]) => [id, weight * retain]));
  if (zoomIn) {
    if (aim.id) weights.set(aim.id, (weights.get(aim.id) ?? 0) + pull * amount);
    result.lock = aim.id ?? null;
  }
  result.anchors = [...weights].filter(([, weight]) => weight > 1e-7);
  return result;
}

// Convert the current point along a glide into the starting pose of a gesture.
// This also cancels the rest of the glide without first jumping to its end.
export function takeControl(view: View, lens: Lens, goal: Goal): View {
  if (!lens) return view;
  return {
    pitch: lens.pitch,
    yaw: lens.yaw,
    k: clamp(goal.fit / lens.d, 0.001, goal.maxK),
    x: lens.x - goal.center.x,
    y: lens.y - goal.center.y,
    z: lens.z - goal.center.z,
  };
}
// Fit a collection of horizontal discs in the viewing frustum. Their
// support function gives exact left, right, near and far extents at any yaw.
function frame(roots: Disc[], angle: number, yaw: number, fw: number, fh: number) {
  const c = Math.cos(yaw),
    s = Math.sin(yaw);
  const sn = Math.sin(angle),
    cs = Math.cos(angle);
  let left = Infinity,
    right = -Infinity,
    near = -Infinity,
    far = Infinity;
  for (const n of roots) {
    const u = n.x * c - n.z * s,
      v = n.x * s + n.z * c,
      r = n.extent;
    left = Math.min(left, u - r);
    right = Math.max(right, u + r);
    far = Math.min(far, v - r);
    near = Math.max(near, v + r);
  }
  const u = (left + right) * 0.5;
  const y = roots.reduce((sum, n) => sum + n.y, 0) / roots.length;
  // Balance the near and far edges after perspective foreshortening.
  // At grazing angles a tall viewport is width-limited. Never move the
  // target beyond the object just to fill unused vertical space.
  const center = (near + far) * 0.5;
  const v = center + (near - far) * 0.5 * Math.min(0.39, cs / (fh * sn));
  let distance = 0;
  for (const n of roots) {
    const a = n.x * c - n.z * s - u,
      b = n.x * s + n.z * c - v;
    const vertical = b * sn - (n.y - y) * cs,
      toward = b * cs + (n.y - y) * sn;
    distance = Math.max(
      distance,
      toward + Math.abs(a) * fw + n.extent * Math.hypot(fw, cs),
      toward + vertical * fh + n.extent * Math.abs(fh * sn + cs),
      toward - vertical * fh + n.extent * Math.abs(fh * sn - cs),
    );
  }
  return { x: u * c + v * s, y, z: v * c - u * s, d: distance };
}

// Only a selected pair needs a fit that changes with orientation. Otherwise
// turning the camera never changes the pivot or moves the camera closer.
export function cameraGoal(
  scene: Galaxy,
  request: View,
  w: number,
  h: number,
  focus: string | null,
  topic: string | null | undefined,
  inspection: string | null,
  selected: Selection,
  reader = 0,
): Goal {
  const project = scene.byId.get(focus ?? ""),
    planet = scene.byId.get(topic ?? ""),
    item = scene.byId.get(inspection ?? "");
  const pair = Array.isArray(selected)
    ? selected.map((id) => scene.byId.get(id)).filter((v): v is Body => !!v)
    : [];
  const subject = item ?? (pair.length === 2 ? null : (planet ?? project ?? null));
  const yaw = request.yaw;
  const left = !reader && !project && !item && w > 712 ? 240 : 0;
  const available = Math.max(112, w - left - reader);
  const f = focal(h);
  const fw = f / Math.max(82, available * 0.46 - 18);
  const fh = f / Math.max(70, h * 0.46 - 65);
  const angle = request.pitch * rad;
  const disc = (n: Pick<Disc, "x" | "z" | "extent">, rise: number) => ({
    x: n.x,
    z: n.z,
    d: n.extent * Math.max(Math.hypot(fw, 0.82), fh * rise + 0.76),
  });
  let base: { x: number; y?: number; z: number; d: number };
  if (!item && pair.length === 2)
    base = frame(
      pair.map((n) => ({ x: n.x, y: n.y, z: n.z, extent: 23 })),
      angle,
      yaw,
      fw * 1.25,
      fh * 1.25,
    );
  else if (!subject)
    base = scene.core
      ? disc({ x: 0, z: 0, extent: scene.span }, 0.67)
      : frame(scene.roots, angle, yaw, fw, fh);
  else if (item)
    base = {
      x: item.x,
      z: item.z,
      d:
        (f * item.r) /
        (Math.min(available, h) * (item.core ? 0.104 : scene.system ? 0.105 : 0.187)),
    };
  else if (scene.system)
    base = { x: 0, z: 0, d: systemDistance * Math.max(1, (1.63 * h) / available) };
  else if (planet) base = { x: planet.x, z: planet.z, d: Math.max(fw * 23, fh * 17, 38) };
  else if (topic === null) base = disc({ ...subject, extent: 83 }, 0.5);
  else base = disc(subject, 0.5);
  const near = subject ? subject.r * 2.06 : 1;
  const maxK = Math.max(1, Math.min(project ? 3 : 2, base.d / near));
  const route = item
    ? "inspect/" + item.id
    : pair.length === 2
      ? "link/" + pair.map((n) => n.id).join("/")
      : topic === null && project
        ? "belt/" + project.id
        : (subject?.id ?? "galaxy");
  const center = { x: base.x, y: base.y ?? subject?.y ?? 0, z: base.z };
  const tracked = { x: 0, y: 0, z: 0 };
  for (const [id, weight] of request.anchors ?? []) {
    const target = scene.byId.get(id);
    if (target) for (const axis of axes) tracked[axis] += (target[axis] - center[axis]) * weight;
  }
  const reach =
    pair.length === 2 && !item
      ? base.d / fw
      : item
        ? item.r * 2.7
        : planet
          ? 23
          : topic === null && project
            ? 83
            : (project?.extent ?? scene.span);
  return {
    center,
    anchors: request.anchors,
    tracked,
    reach,
    x: center.x + request.x + tracked.x,
    y: center.y + (request.y ?? 0) + tracked.y,
    z: center.z + request.z + tracked.z,
    d: Math.max(near, base.d / request.k),
    yaw,
    pitch: request.pitch,
    offset: (w - available) * 0.5 - left,
    subject,
    route,
    maxK,
    fit: base.d,
  };
}

const follow = (n: Body | null) => n && { x: n.x, y: n.y, z: n.z };
const axes = ["x", "y", "z"] as const;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => t * t * (3 - 2 * t);
const shortTurn = (a: number, b: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a));
export function journey(start: Lens, goal: Goal): Flight {
  const n = goal.subject;
  const x = n?.prevX == null ? goal.x : goal.x + n.prevX - n.x;
  const z = n?.prevZ == null ? goal.z : goal.z + n.prevZ - n.z;
  const gap = Math.hypot(start.x - x, start.z - z);
  const span = Math.max(start.d, goal.d);
  const duration = clamp(
    1.02 + 0.14 * Math.abs(Math.log(goal.d / start.d)) + (0.22 * gap) / span,
    1.08,
    1.85,
  );
  return {
    from: { ...start, flight: undefined },
    elapsed: 0,
    duration,
    lift: Math.max(0, 1.6 * gap - 0.66 * span),
  };
}
function flightStep(flight: Flight, goal: Goal, dt: number): Lens {
  flight.elapsed += dt;
  const progress = clamp(flight.elapsed / flight.duration, 0, 1);
  if (progress >= 1) return { ...goal, follow: follow(goal.subject), moving: false };
  const a = flight.from,
    t = ease(progress);
  const distance = a.d * (goal.d / a.d) ** t;
  // Use scale-aware translation. A linear move in world coordinates
  // would send a small moon off screen halfway into a large zoom.
  const blend = Math.abs(goal.d - a.d) < 0.001 ? t : (distance - a.d) / (goal.d - a.d);
  // Let the selected object move toward the centre early in a long
  // approach. Reverse the same curve when returning to the wider view.
  const ratio = (a.d - goal.d) / Math.max(a.d, goal.d);
  const pan = blend + 0.7 * ratio * (ratio > 0 ? (1 - blend) * t : blend * (1 - t));
  const result = { ...goal, flight, moving: true, follow: follow(goal.subject) };
  for (const key of axes) {
    const from = a[key] + (a.subject && a.follow ? a.subject[key] - a.follow[key] : 0);
    result[key] = mix(from, goal[key], pan);
  }
  result.d = distance + flight.lift * 16 * t * t * (1 - t) * (1 - t);
  result.yaw = mix(a.yaw, shortTurn(a.yaw, goal.yaw), t);
  result.pitch = mix(a.pitch, goal.pitch, t);
  result.offset = mix(a.offset, goal.offset, t);
  return result;
}
export function approach(
  current: Lens | null,
  goal: Goal,
  dt: number,
  cut: boolean,
  gesture = false,
): Lens {
  const result = { ...goal, follow: follow(goal.subject), moving: false };
  if (!current || cut) return result;
  const step = clamp(dt, 0, 0.1);
  const flight = current.route !== goal.route ? journey(current, goal) : current.flight;
  if (flight && !gesture) return flightStep(flight, goal, step);
  const f = 1 - Math.exp(-step * (gesture ? 48 : 16));
  for (const key of [...axes, "d", "yaw", "pitch", "offset"] as const) {
    let a = current[key];
    if (
      (key === "x" || key === "y" || key === "z") &&
      goal.subject &&
      current.subject === goal.subject &&
      current.follow
    )
      a += goal.subject[key] - current.follow[key];
    if (
      (key === "x" || key === "y" || key === "z") &&
      goal.anchors &&
      current.anchors === goal.anchors
    )
      a += goal.tracked[key] - current.tracked[key];
    const b = key === "yaw" ? shortTurn(a, goal[key]) : goal[key];
    if (Math.abs(b - a) < 0.00001) continue;
    result.moving = true;
    result[key] = mix(a, b, f);
  }
  return result;
}
