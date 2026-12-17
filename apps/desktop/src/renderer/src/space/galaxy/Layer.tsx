import { useFrame, useLoader, useThree } from "@react-three/fiber";
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TextureLoader, Vector3 } from "three";
import { placeRing } from "../DependencyRings";
import { devHook } from "../dev-hook";
import { TIERS } from "../quality";
import { useEffectiveTier } from "../quality-store";
import {
  clearSpaceRects,
  notify as notifyRects,
  SUN,
  setBodyRect,
  setPlanetIds,
} from "../screen-rects";
import { approach, cameraGoal, focal, type Goal, rad, type View } from "./camera";
import { galaxyMoons, galaxyPoint } from "./dev-points";
import { advance, type Body, type Galaxy, moonVisible, orbitalSpeed } from "./dynamics";
import { FieldLight, type FrameState } from "./Field";
import { clamp, Globe, smooth, surfaceMaps } from "./Globe";
import { Matter } from "./Matter";
import { frameChain } from "./Runtime";

type Rect = [number, number, number, number, number?];
export interface API extends FrameState {
  field: RefObject<HTMLDivElement | null>;
  systemTimes: RefObject<Map<string, number>>;
  goal: RefObject<Goal | null>;
  still: boolean;
  paused: boolean;
  buttons: RefObject<Map<string, HTMLButtonElement>>;
  drag: RefObject<{ moved?: boolean } | null>;
  tip: RefObject<HTMLDivElement | null>;
  request: View;
  inspection: string | null;
  /** The hollow rings (DependencyRings), by memory id: placed here with the points. */
  rings: RefObject<Map<string, HTMLSpanElement>>;
}
// Reserve the actual rendered
// bounds, including the header and bottom controls, before placing a label.
const labelBounds = new WeakMap<
  HTMLElement,
  { w: number; content: string | null; width: number; height: number }
>();
function localLabel(el: HTMLElement, n: Body, w: number, h: number, r: number, placed: Rect[]) {
  const x = n.sx,
    y = n.sy;
  let bounds = labelBounds.get(el);
  if (!bounds || bounds.w !== w || el.textContent !== bounds.content) {
    el.hidden = false;
    bounds = { w, content: el.textContent, width: el.offsetWidth, height: el.offsetHeight };
    labelBounds.set(el, bounds);
  }
  const { width, height } = bounds;
  const gap = r + 8;
  const spots = [
    [x - width / 2, y + gap],
    [x + gap, y - height / 2],
    [x - width - gap, y - height / 2],
    [x - width / 2, y - height - gap],
  ] as const;
  for (const i of x > w * 0.76 ? [2, 1, 0, 3] : [1, 2, 0, 3]) {
    const [l, t] = spots[i]!;
    if (l < 10 || l + width > w - 10 || t < 74 || t + height > h - 74) continue;
    if (
      placed.some(
        (p) => l < p[2] + 3 && l + width + 3 > p[0] && t < p[3] + 3 && t + height + 3 > p[1],
      )
    )
      continue;
    placed.push([l, t, l + width, t + height]);
    el.hidden = false;
    el.style.left = r + l - x + "px";
    el.style.top = r + t - y + "px";
    return;
  }
  el.hidden = true;
}
function labelNode(
  n: Body,
  title: HTMLElement,
  w: number,
  h: number,
  x: number,
  y: number,
  r: number,
  placed: Rect[],
  focus: boolean,
  zoom: number,
) {
  const primary = n.type === "star";
  const visible = primary || focus || zoom > 2.2;
  const size = primary ? 14 : 12;
  const length = Math.min(220, n.title.length * size * 0.53 + 10);
  if (!visible || (!primary && r < 4) || r > 60) {
    title.hidden = true;
    return;
  }
  const gap = r + 10;
  const spots: [number, number][] = [
    [gap, -10],
    [-gap - length, -10],
    [-length / 2, gap],
    [-length / 2, -gap - 20],
  ];
  const order = primary ? [0, 1, 2, 3] : [2, 3, 0, 1];
  const last = Number(title.dataset.position);
  if (order.includes(last)) order.unshift(...order.splice(order.indexOf(last), 1));
  let choice: Rect | null = null;
  for (const i of order) {
    const l = x + spots[i]![0],
      t = y + spots[i]![1];
    if (l < 3 || l + length > w - 3 || t < 6 || t + 22 > h - 3) continue;
    if (t < 53 && l < 235) continue;
    if (t > h - 87 && l < w / 2 + 270 && l + length > w / 2 - 270) continue;
    if (placed.some((p) => l < p[2] + 3 && l + length + 3 > p[0] && t < p[3] + 3 && t + 23 > p[1]))
      continue;
    choice = [l, t, l + length, t + 20, i];
    break;
  }
  title.hidden = !choice;
  if (!choice) return;
  placed.push(choice);
  const i = choice[4];
  if (title.dataset.position === String(i)) return;
  title.dataset.position = String(i);
  title.style.left = i === 0 ? "calc(100% + 6px)" : "";
  title.style.right = i === 1 ? "calc(100% + 6px)" : "";
  title.style.top = i === 2 ? "calc(100% + 4px)" : "auto";
  title.style.bottom = i === 3 ? "calc(100% + 4px)" : "auto";
}

export function Layer({
  scene,
  api,
  lit,
  changed,
}: {
  scene: Galaxy;
  api: API;
  lit: string | null;
  /** The memories whose dependency evolved since: only the dev hook reads it. */
  changed: ReadonlySet<string>;
}) {
  const entry = useRef(0);
  const orbiting =
    scene.system &&
    scene.nodes.length > 1 &&
    !api.still &&
    !api.paused &&
    !lit &&
    !api.inspection &&
    api.request.k === 1;
  const lastTick = useRef(0);
  const size = TIERS[useEffectiveTier()].textureSize;
  const maps = useMemo(() => surfaceMaps(size), [size]);
  const textures = useLoader(TextureLoader, maps);
  const materialApi = useMemo(() => ({ ...api, maps: textures }), [api, textures]);
  const refresh = useThree((state) => state.invalidate);
  const fiber = useThree((state) => state.get);
  // Very slow motion needs fewer frames than a drag. Do not feed the
  // deliberate delay into the continuous-frame quality meter.
  useEffect(() => {
    lastTick.current = 0;
    if (!orbiting) return;
    const timer = setInterval(() => {
      if (!document.hidden) refresh();
    }, 50);
    return () => clearInterval(timer);
  }, [orbiting, refresh]);
  // The scene the last frame advanced and placed (bodies, points and rings).
  const drawn = useRef<Galaxy | null>(null);

  const [detail, showDetail] = useState<Body[]>([]);
  const current = useRef<Body[]>([]);
  const v = useMemo(() => new Vector3(), []);
  const order = useMemo(
    () => [
      ...scene.roots,
      ...(scene.system ? scene.roots[0]!.planets : scene.nodes.filter((n) => n.type === "topic")),
      ...scene.nodes.filter((n) => n.type === "moon" || n.type === "asteroid"),
    ],
    [scene],
  );
  // The tour still addresses the personal centre and project anchors by
  // their original navigation IDs, in window coordinates.
  useLayoutEffect(() => {
    setPlanetIds(scene.roots.filter((n) => !n.core).map((n) => n.id));
  }, [scene]);
  useLayoutEffect(() => clearSpaceRects, []);
  useLayoutEffect(() => {
    refresh();
  });
  // The e2e tests and dev checks find bodies on the screen through window.__keplerSpace.
  useEffect(() => {
    const hook = devHook();
    // Nothing until this scene has had a frame: before it, its bodies and rings are not placed.
    const moons = () => (drawn.current === scene ? galaxyMoons(scene, changed) : []);
    const point = (x: number, z: number) => {
      const { camera, size } = fiber();
      return galaxyPoint(scene, camera, size, x, z);
    };
    hook.moons = moons;
    hook.point = point;
    return () => {
      if (hook.moons === moons) hook.moons = undefined;
      if (hook.point === point) hook.point = undefined;
    };
  }, [scene, changed, fiber]);
  useFrame(({ camera, invalidate, size: { width, height, left, top } }, dt) => {
    // A minimized window can still receive a pending frame. Materials
    // running later in the frame need a valid lens even then.
    const w = Math.max(1, width),
      h = Math.max(1, height);
    const { focus, inspection, request, time } = api;
    if (!scene.system && !api.still && !api.paused && dt < 0.5) time.current += dt * orbitalSpeed;
    if (scene.system && focus) {
      const now = performance.now();
      const elapsed = lastTick.current ? Math.min(0.12, (now - lastTick.current) / 1000) : 0;
      const moving =
        orbiting &&
        !document.hidden &&
        !api.drag.current &&
        entry.current === 1 &&
        !api.lens.current?.flight;
      lastTick.current = moving ? now : 0;
      const seconds = (api.systemTimes.current.get(focus) ?? 0) + (moving ? elapsed : 0);
      api.systemTimes.current.set(focus, seconds);
      advance(scene, seconds);
    } else advance(scene, time.current);
    const goal = cameraGoal(scene, request, w, h, focus, undefined, inspection, api.selected);
    // A short change of vantage reveals local depth as the galaxy drops away.
    if (scene.system && entry.current < 1) {
      entry.current =
        api.still || api.paused || api.drag.current || inspection || request.k !== 1
          ? 1
          : Math.min(1, entry.current + Math.min(dt, 0.06) / 0.62);
      const ease = (1 - entry.current) ** 3;
      goal.d *= 1 + 0.34 * ease;
      goal.yaw += 0.22 * ease;
    }
    api.goal.current = goal;
    const lens = approach(
      api.lens.current,
      goal,
      dt,
      api.still || (!!scene.system && api.paused),
      !!api.drag.current?.moved,
    );
    api.lens.current = lens;
    api.field.current?.toggleAttribute("data-travel", !!lens.flight);
    const a = lens.pitch * rad,
      b = lens.yaw,
      d = lens.d * Math.cos(a);
    camera.position.set(
      lens.x + Math.sin(b) * d,
      lens.y + Math.sin(a) * lens.d,
      lens.z + Math.cos(b) * d,
    );
    camera.lookAt(lens.x, lens.y, lens.z);
    camera.setViewOffset(w, h, lens.offset, 0, w, h);
    camera.updateMatrixWorld();
    const f = focal(h),
      room = w - lens.offset * 2;
    lens.scale = f / lens.d;
    const placed: Rect[] = [],
      visible: Body[] = [],
      bodies: Rect[] = [];
    for (const n of order) {
      const star = n.type === "star",
        planet = n.type === "topic",
        moon = n.type === "moon";
      v.set(n.x, n.y, n.z).applyMatrix4(camera.matrixWorldInverse);
      const depth = -v.z;
      n.depth = depth;
      v.applyMatrix4(camera.projectionMatrix);
      n.sx = (1 + v.x) * w * 0.5;
      n.sy = (1 - v.y) * h * 0.5;
      n.scale = f / Math.max(0.1, depth);
      const { sx: x, sy: y, scale } = n;
      // Keep the focus plane sharp. Soften contrast only behind it.
      n.haze = Math.min(1, scene.relief * smooth(depth / lens.d, 1, 1.48));
      const physical = n.r * scale;
      // At map scale small discs remain legible. The boost disappears as
      // soon as the moon family resolves. It never changes world positions.
      const boost = 1 - smooth(scale, 0.25, 2.4);
      let r =
        physical +
        (star
          ? Math.max(0.2, 6 - physical * 0.34)
          : planet
            ? 0.98 + (1.06 * n.r) / 5
            : moon
              ? 0.55
              : 0.81) *
          boost;
      const endpoint = Array.isArray(api.selected) && api.selected.includes(n.id);
      n.opacity = endpoint
        ? 1
        : moon
          ? smooth(n.parent!.scale, 0.88, 1.81)
          : star || planet
            ? 1
            : smooth(scale, 0.58, 1.22);
      if (!endpoint && moon && n.topic!.list.length > 8)
        n.opacity *= smooth(n.parent!.scale, 1.75, 5.25);
      if (scene.system) {
        n.opacity = 1;
        r = Math.max(physical, planet ? 6 : 3);
      }
      if (!scene.system && n.core) r = clamp(r * 1.45, 24, 42);
      n.px = r;
      n.culled =
        depth < Math.max(0.2, n.r * 1.1) ||
        depth > camera.far ||
        n.opacity < 0.01 ||
        x < -5 * r ||
        x > room + 5 * r ||
        y < -5 * r ||
        y > h + 5 * r;
      // A moon in conjunction can pass behind its parent, or a distant
      // planet. Hide ambiguous silhouettes until they resolve on screen.
      if (star) setBodyRect(n.core ? SUN : n.id, left + x, top + y, r);
      if (endpoint) {
        r = Math.max(3.2, r);
        n.px = r;
      }
      if (!scene.system && !endpoint && moon && !n.culled && n !== goal.subject)
        n.culled = !moonVisible(n);
      if (scene.system) {
        // A body hidden behind the photosphere cannot be a pointer target.
        if (
          !star &&
          !n.root.culled &&
          depth > n.root.depth &&
          Math.hypot(x - n.root.sx, y - n.root.sy) + r < n.root.px
        )
          n.culled = true;
        if (star && !n.culled) placed.push([x - r - 9, y - r - 9, x + r + 9, y + r + 9]);
        else if (!n.culled) bodies.push([x - r, y - r, x + r, y + r]);
      } else if (!n.culled && (star || planet)) {
        if (planet && !n.mesh && Math.hypot(n.root.sx - x, n.root.sy - y) < n.root.px + r * 0.5)
          n.culled = true;
        if (!n.culled) {
          if (star) placed.push([x - r, y - r, x + r, y + r]);
          else if (r > 3.5) bodies.push([x - r, y - r, x + r, y + r]);
        }
      }
    }
    for (const n of order) {
      if (n === order[scene.roots.length]) placed.push(...bodies);
      const { sx: x, sy: y, px: r } = n;
      const star = n.type === "star",
        planet = n.type === "topic";
      const el = api.buttons.current.get(n.id);
      if (
        (!n.core || scene.system) &&
        !n.culled &&
        (scene.system || star || r >= (n.mesh ? 4.1 : 4.65))
      )
        visible.push(n);
      if (!el) continue;
      const skip =
        n.culled ||
        x < -r ||
        y < -r ||
        x > room + r ||
        y > h + r ||
        n.opacity < 0.42 ||
        (!star && r < 1.38) ||
        (!star && !focus && scene.roots.length > 7 && r < 3.6);
      if (el.hidden !== skip) el.hidden = skip;
      const ring = api.rings.current.get(n.id);
      if (ring) placeRing(ring, skip, x, y, r);
      if (n.id === lit && api.tip.current && skip) api.tip.current.hidden = true;
      if (skip) continue;
      const endpoint = Array.isArray(api.selected) && api.selected.includes(n.id);
      const diameter = Math.max(
        scene.system ? 24 : 0,
        endpoint ? 18 : planet || star ? 15 : 9,
        r * 2 + 3,
      );
      el.style.transform =
        "translate3d(" + x.toFixed(2) + "px," + y.toFixed(2) + "px,0) translate(-50%,-50%)";
      const width = diameter.toFixed(2) + "px";
      if (el.style.width !== width) el.style.width = el.style.height = width;
      const title = el.firstElementChild;
      if (title instanceof HTMLElement) {
        const crowded = !focus && scene.roots.length > 12 && n.scale < 0.4;
        if (scene.system) {
          if (
            (n.quiet &&
              r < 32 &&
              !el.classList.contains("match") &&
              lit !== n.id &&
              inspection !== n.id) ||
            x < 0 ||
            x > room ||
            y < 0 ||
            y > h
          )
            title.hidden = true;
          else localLabel(title, n, room, h, diameter * 0.5, placed);
        } else if (endpoint)
          labelNode(n, title, room, h, x, y, diameter * 0.5, placed, true, n.scale);
        else if (
          (Array.isArray(api.selected) && !star) ||
          (crowded && n.id !== lit && n.star.i > 6 && n.star.i % 3 !== 0)
        )
          title.hidden = true;
        else
          labelNode(
            n,
            title,
            room,
            h,
            x,
            y,
            diameter * 0.5,
            placed,
            focus === n.star.id &&
              (!lens.flight || lens.flight.elapsed > lens.flight.duration * 0.48),
            n.scale,
          );
      }
      if (n.id === lit && api.tip.current) {
        const tip = api.tip.current;
        tip.style.transform =
          "translate3d(" +
          clamp(x + 14, 6, Math.max(6, room - 230)) +
          "px," +
          clamp(y - r - 82, 8, h - 104) +
          "px,0)";
        if (scene.system) {
          tip.hidden = false;
          const dx = x - r - 18 - tip.offsetWidth > 0 ? x - r - 18 - tip.offsetWidth : x + r + 18;
          tip.style.transform =
            "translate3d(" +
            clamp(dx, 8, room - tip.offsetWidth - 8) +
            "px," +
            clamp(y - tip.offsetHeight / 2, 55, h - tip.offsetHeight - 70) +
            "px,0)";
          continue;
        }
        tip.hidden = (r > 58 && (star || planet)) || n === goal.subject;
        tip.toggleAttribute("data-close", r > 58);
      }
    }
    if (
      current.current.length !== visible.length ||
      visible.some((n, i) => n !== current.current[i])
    ) {
      current.current = visible;
      showDetail(visible);
    }
    drawn.current = scene;
    notifyRects();
    frameChain.asked =
      !api.still && (lens.moving || (scene.system ? entry.current < 1 : !api.paused));
    if (frameChain.asked) invalidate();
  }, -2);
  return (
    <>
      {scene.system ? <Matter scene={scene} /> : <FieldLight scene={scene} api={api} lit={lit} />}
      {detail
        .filter((n) => scene.byId.get(n.id) === n)
        .map((n) => (
          <Globe local={!!scene.system} key={n.id} body={n} api={materialApi} />
        ))}
    </>
  );
}
