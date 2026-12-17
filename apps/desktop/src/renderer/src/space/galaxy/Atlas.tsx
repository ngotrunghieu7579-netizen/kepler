import { Canvas } from "@react-three/fiber";
import {
  type Dispatch,
  type PointerEvent as Pointer,
  type SetStateAction,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAppState } from "../../state/app-state";
import { readToken } from "../../theme/tokens";
import { DependencyRings, dependencyChangedIds } from "../DependencyRings";
import { TIERS } from "../quality";
import { useEffectiveTier } from "../quality-store";
import {
  type Aim,
  controls,
  fov,
  type Goal,
  type Hit,
  type Lens,
  type Motion,
  nearby,
  orbit,
  scrollFactor,
  takeControl,
  travel,
  type View,
  type XY,
  zoomPivot,
  zoomTarget,
} from "./camera";
import type { Body, Galaxy, Star } from "./dynamics";
import { palette } from "./Field";
import { Layer } from "./Layer";
import { ContextWatch, QualityMeter } from "./Runtime";
import { looseLimit, topicLimit } from "./system";
import { HoverTip } from "./Tip";

const systemVoid = readToken("system-void");
interface Drag {
  start: XY;
  down: XY;
  motion: Motion;
  pinch: number;
  moved?: boolean;
  view?: View;
  pivot?: Goal;
  aim?: Aim;
}

import type { Knowledge } from "../knowledge";

interface Props {
  index: Knowledge;
  inside: boolean;
  scene: Galaxy;
  stars: Star[];
  focus: string | null;
  viewStar: (star: Star | null | undefined, id?: string | null) => void;
  read: (id: string) => void;
  lit: string | null;
  highlight: (id: string | null) => void;
  still: boolean;
  covered: boolean;
  paused: boolean;
  setPaused: Dispatch<SetStateAction<boolean>>;
  reduced: boolean;
}
export function Atlas({
  index,
  inside,
  scene,
  stars,
  focus,
  viewStar,
  read,
  lit,
  highlight,
  still,
  covered,
  paused,
  setPaused,
  reduced,
}: Props) {
  const [app, dispatch] = useAppState();
  const tier = useEffectiveTier();
  const matches = useMemo(() => {
    const ids = new Set(app.searchLit);
    for (const id of app.searchLit) {
      const n = index.byId.get(id) ?? scene.byId.get(id);
      if (n) {
        ids.add(n.star.id);
        if (n.topic) ids.add(n.topic.id);
      }
    }
    return ids;
  }, [app.searchLit, scene, index]);
  const field = useRef<HTMLDivElement>(null),
    drag = useRef<Drag | null>(null),
    time = useRef(0),
    systemTimes = useRef(new Map<string, number>()),
    buttons = useRef(new Map<string, HTMLButtonElement>()),
    tip = useRef<HTMLDivElement>(null),
    rings = useRef(new Map<string, HTMLSpanElement>());
  const changed = useMemo(
    () => dependencyChangedIds(scene.roots.filter((n) => focus === n.id).map((n) => n.star)),
    [scene, focus],
  );
  const goal = useRef<Goal | null>(null),
    lens = useRef<Lens | null>(null),
    bookmarks = useRef(new Map<string, View>());
  const [request, update] = useState(() => readView(focus ?? "galaxy"));
  const [inspection, inspect] = useState<string | null>(null);

  const star = scene.byId.get(focus ?? "")?.star;
  const hover = scene.byId.get(lit ?? "");
  const selected = hover?.type === "asteroid" ? hover.id : null;
  const api = useMemo(
    () => ({
      lens,
      field,
      goal,
      time,
      systemTimes,
      still,
      buttons,
      drag,
      tip,
      focus,
      request,
      inspection,
      selected,
      paused,
      rings,
    }),
    [still, focus, request, inspection, selected, paused],
  );
  const level = inside ? "inside" : (focus ?? "galaxy");
  const prior = useRef(level);
  // Highlight a real arrival once. Switching projects, replacing a title or
  // coming back from the reader should never look like an incoming memory.
  const previous = useRef<Star | undefined>(undefined);
  useEffect(() => {
    const priorStar = previous.current;
    previous.current = star;
    if (!star || priorStar?.id !== star.id || star === priorStar || covered || still || paused)
      return;
    const known = new Set(priorStar.memories.map((m) => m.id));
    const arrived = star.memories.find((m) => !known.has(m.id));
    if (!arrived) return;
    const target = index.byId.get(arrived.id)?.topic?.id ?? arrived.id;
    const label = buttons.current.get(target)?.querySelector(".title");
    const animation = label?.animate?.([{ opacity: 0.32 }, { opacity: 1 }], {
      duration: 560,
      easing: "ease-out",
    });
    return () => animation?.cancel();
  }, [star, index, covered, still, paused]);
  const transition = useRef<Animation | undefined>(undefined);
  const homeSeq = app.nav.home ? app.nav.seq : null;
  useEffect(() => {
    if (homeSeq !== null) {
      bookmarks.current.clear();
      inspect(null);
      update(controls());
      try {
        localStorage.removeItem("kepler.view.v1.system");
      } catch {}
    }
  }, [homeSeq]);
  const beforeInspect = useRef<View | null>(null);
  useLayoutEffect(() => {
    // Keep an independent bookmark for the galaxy and for each project.
    // On the return trip, restore the user's framing at the current time.
    if (level === prior.current) return;
    for (const id of touches.current.keys()) {
      if (field.current?.hasPointerCapture(id)) field.current.releasePointerCapture(id);
    }
    touches.current.clear();
    field.current?.removeAttribute("data-gesture");
    wheelAim.current = null;
    highlight(null);
    lens.current = null;
    goal.current = null;
    drag.current = null;
    transition.current?.cancel();
    if (!inside && !reduced)
      transition.current = field.current?.animate?.([{ opacity: 0 }, { opacity: 1 }], {
        duration: 180,
        easing: "ease-out",
      });
    const saved = bookmarks.current;
    const normal = beforeInspect.current ?? request;
    saved.set(prior.current, normal);
    if (prior.current !== "inside") saveView(prior.current, normal);
    const returning = saved.get(level);
    if (saved.size > 10) saved.delete(saved.keys().next().value ?? "");
    prior.current = level;
    beforeInspect.current = null;
    inspect(null);
    update(returning ?? readView(level));
  }, [level, request, highlight, inside, reduced]);
  useLayoutEffect(() => {
    if (inspection && !scene.byId.has(inspection)) {
      beforeInspect.current = null;
      inspect(null);
      update(controls());
    }
  }, [scene, inspection]);
  useEffect(() => {
    if (inside || inspection || prior.current !== level) return;
    const save = () => saveView(level, request);
    const timer = setTimeout(save, 180);
    window.addEventListener("pagehide", save);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", save);
    };
  }, [request, level, inside, inspection]);
  const cancelClick = useRef(false);
  const touches = useRef(new Map<number, XY>());
  const setView = useRef(request);
  setView.current = request;
  const steer = (v: View) => {
    setView.current = v;
    update(v);
  };
  function manualStart() {
    const current = lens.current;
    if (!current?.flight || !goal.current) return setView.current;
    current.flight = null;
    return takeControl(setView.current, current, goal.current);
  }
  function cursor(e: { clientX: number; clientY: number }) {
    const box = field.current!.getBoundingClientRect();
    return {
      x: e.clientX - box.left - box.width / 2 + (lens.current?.offset ?? 0),
      y: e.clientY - box.top - box.height / 2,
    };
  }
  // A scroll keeps its target until the pointer moves, or a smaller
  // member of that same family becomes visible underneath it.
  const wheelAim = useRef<(XY & { level: string; aim: Aim; time?: number }) | null>(null);
  function findTarget(p: XY, id: string | null = null, parent: Body | null = null) {
    const lensNow = lens.current!;
    const width = field.current!.clientWidth - 2 * lensNow.offset;
    const height = field.current!.clientHeight;
    return nearby(
      scene.nodes,
      width / 2 + p.x,
      height / 2 + p.y,
      Math.min(width, height),
      id,
      parent,
    );
  }
  function aimAt(p: XY, hit: Hit | null) {
    const ground = zoomTarget(lens.current!, goal.current!, field.current!.clientHeight, p);
    return hit ? { ...ground, id: hit.node.id, amount: hit.amount } : ground;
  }
  function zoom(factor: number, p: XY = { x: 0, y: 0 }, event?: WheelEvent) {
    if (!lens.current || !goal.current) return;
    const v = manualStart();
    const previous = wheelAim.current;
    const id = (event?.target as HTMLElement | undefined)?.closest<HTMLElement>(".point")?.dataset
      .body;
    const fresh =
      !event ||
      !previous ||
      event.timeStamp - (previous.time ?? 0) > 330 ||
      previous.level !== level ||
      Math.hypot(previous.x - p.x, previous.y - p.y) > 11;
    const parent = scene.byId.get(previous?.aim.id ?? "");
    if (fresh) {
      const hit = findTarget(p, id);
      const aim = !event && v.lock && !hit ? { id: v.lock } : aimAt(p, hit);
      wheelAim.current = { ...p, level, aim };
    } else if (factor > 1 && parent && parent.id !== id) {
      const hit = findTarget(p, id, parent);
      if (hit && hit.amount > 0.32) previous.aim = aimAt(p, hit);
    }
    wheelAim.current!.time = event?.timeStamp ?? -Infinity;
    steer(zoomPivot(v, factor, goal.current, wheelAim.current!.aim));
  }
  const routeWheel = useRef<((e: WheelEvent) => void) | null>(null);
  routeWheel.current = (e) => {
    if (
      inside ||
      covered ||
      (e.target as Element).closest(".top") ||
      field.current!.closest("[inert]")
    )
      return;
    e.preventDefault();
    const delta =
      e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? field.current!.clientHeight : 1);
    const interval = e.timeStamp - (wheelAim.current?.time ?? -Infinity);
    zoom(scrollFactor(delta, interval, e.ctrlKey), cursor(e), e);
  };
  useEffect(() => {
    const el = field.current!;
    const wheel = (e: WheelEvent) => routeWheel.current?.(e);
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  function begin(e: Pointer<HTMLDivElement>) {
    if (inside || covered || !lens.current || (e.target as Element).closest(".top,input,select"))
      return;
    cancelClick.current = false;
    wheelAim.current = null;
    const p = cursor(e);
    touches.current.set(e.pointerId, p);
    if (touches.current.size > 2) return;
    const [a, b] = [...touches.current.values()];
    const start = b ? { x: (a!.x + b.x) / 2, y: (a!.y + b.y) / 2 } : p;
    drag.current = {
      start,
      down: p,
      motion: { position: p, last: p, at: e.timeStamp, speed: 0 },
      pinch: b ? Math.hypot(a!.x - b.x, a!.y - b.y) : 0,
    };
    if (!(e.target as Element).closest(".point") || b)
      e.currentTarget.setPointerCapture(e.pointerId);
    else (e.target as Element).closest(".point")!.setPointerCapture(e.pointerId);
  }
  function move(e: Pointer<HTMLDivElement>) {
    const d = drag.current;
    if (!d || !touches.current.has(e.pointerId)) return;
    const p = cursor(e);
    touches.current.set(e.pointerId, p);
    if (!d.moved) {
      if (!d.pinch && Math.hypot(p.x - d.down.x, p.y - d.down.y) < 4) return;
      d.moved = true;
      d.view = manualStart();
      d.pivot = goal.current!;
      d.aim = aimAt(d.start, findTarget(d.start));
      cancelClick.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      e.currentTarget.setAttribute("data-gesture", "");
      highlight(null);
    }
    const [a, b] = [...touches.current.values()];
    if (!d.view || !d.pivot || !d.aim) return;
    if (d.pinch && b && a) {
      const ratio = Math.hypot(a.x - b.x, a.y - b.y) / d.pinch;
      steer(zoomPivot(d.view, ratio, d.pivot, d.aim));
    } else {
      const current = travel(d.motion, p, e.timeStamp);
      steer(orbit(d.view, current.x - d.start.x, e.currentTarget.clientWidth - 2 * d.pivot.offset));
    }
  }
  function end(e: Pointer<HTMLDivElement>) {
    if (!touches.current.has(e.pointerId)) return;
    touches.current.clear();
    drag.current = null;
    field.current!.removeAttribute("data-gesture");
  }
  const back = useCallback(() => {
    if (inspection) {
      inspect(null);
      update(beforeInspect.current ?? controls());
      beforeInspect.current = null;
    } else viewStar(null);
  }, [inspection, viewStar]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.isComposing ||
        e.defaultPrevented ||
        app.activityOpen ||
        inside ||
        covered ||
        app.moonMenu ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        (e.target as Element).closest?.(
          "input:not([type=range]),textarea,select,[contenteditable=true]",
        )
      )
        return;
      if (e.key === "Escape" && inspection) {
        e.preventDefault();
        e.stopPropagation();
        back();
        return;
      }
      if (
        e.code === "Space" &&
        !reduced &&
        !(e.target as Element).closest?.("button,input,textarea,select")
      ) {
        e.preventDefault();
        if (!e.repeat) setPaused((value) => !value);
      }
      if (e.key.toLowerCase() === "f" && hover) {
        e.preventDefault();
        if (!inspection) beforeInspect.current = request;
        inspect(hover.id);
        update((v) => ({ ...controls(), yaw: v.yaw }));
      }
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [
    app.activityOpen,
    inside,
    hover,
    covered,
    reduced,
    inspection,
    request,
    back,
    app.moonMenu,
    setPaused,
  ]);
  // Keep the entire hit-target tree out of the wheel and drag update loop.
  const activate = useRef<(n: Body) => void>(() => {});
  activate.current = (n) => {
    if (n.type === "moon" || n.type === "asteroid") {
      read(n.id);
      return;
    }
    if (focus === n.id) {
      if (inspection === n.id) back();
      else {
        if (!inspection) beforeInspect.current = request;
        inspect(n.id);
        update({ ...controls(), yaw: request.yaw });
      }
    } else viewStar(n.star, n.topic?.id);
  };
  const points = useMemo(
    () =>
      scene.nodes
        .filter((n) => !scene.system || n.type !== "star")
        .map((n) => (
          <button
            type="button"
            key={n.id}
            aria-label={n.title}
            aria-description={
              n.topic && n.type === "topic"
                ? n.topic.list.length + (n.topic.list.length === 1 ? " memory" : " memories")
                : undefined
            }
            data-body={n.id}
            onContextMenu={(e) => {
              if (n.type === "moon" || n.type === "asteroid") {
                e.preventDefault();
                dispatch({ type: "openMoonMenu", id: n.id, x: e.clientX, y: e.clientY });
              }
            }}
            ref={(el) => {
              if (el) buttons.current.set(n.id, el);
              else buttons.current.delete(n.id);
            }}
            className={
              "point " +
              n.type +
              (matches.has(n.id) ? " match" : "") +
              (n.core ? " core" : "") +
              (lit === n.id ? " lit" : "")
            }
            onPointerEnter={() => highlight(n.id)}
            onPointerLeave={() => highlight(null)}
            onBlur={() => highlight(null)}
            onFocus={() => highlight(n.id)}
            onClick={() => activate.current(n)}
          >
            <span className="title">
              <span>{n.title}</span>
              {n.type === "topic" && n.topic && <small>{n.topic.list.length}</small>}
            </span>
          </button>
        )),
    [scene, lit, highlight, matches, dispatch],
  );
  const hoverLinks = hover ? (index.neighbors.get(hover.id)?.size ?? 0) : 0;
  return (
    <div
      inert={inside}
      hidden={inside}
      role="application"
      aria-label={star ? star.name + " system" : "Galaxy. Drag to rotate. Scroll or pinch to zoom."}
      ref={field}
      className="field"
      data-local={scene.system ? "" : undefined}
      data-inspecting={inspection ?? undefined}
      data-crowded={!focus && stars.length > 8 ? "" : undefined}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={begin}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onClickCapture={(e) => {
        if (e.detail && cancelClick.current && (e.target as Element).closest(".point")) {
          e.preventDefault();
          e.stopPropagation();
        }
        cancelClick.current = false;
      }}
    >
      <div className="art">
        <Canvas
          flat
          dpr={TIERS[tier].dpr}
          frameloop="demand"
          camera={{ near: 0.07, far: 95000, fov, position: [0, 1200, 1200] }}
          style={{ pointerEvents: "none" }}
        >
          <color attach="background" args={[scene.system ? systemVoid : palette.void]} />
          <Suspense fallback={null}>
            {!inside && (
              <Layer key={focus ?? "galaxy"} scene={scene} api={api} lit={lit} changed={changed} />
            )}
          </Suspense>
          <QualityMeter />
          <ContextWatch dispatch={dispatch} />
        </Canvas>
        <DependencyRings scene={scene} changed={changed} rings={rings} />
        <nav aria-label="Space">{points}</nav>
        {scene.system && !points.length && <div className="emptySystem">No memories yet</div>}
        {hover && (!scene.system || hover.id !== inspection) && (
          <HoverTip
            connections={
              scene.system
                ? scene.topics.filter((e) => e.from === hover || e.to === hover)
                : undefined
            }
            tip={tip}
            hover={hover}
            links={hoverLinks}
            changed={changed.has(hover.id)}
          />
        )}
      </div>
      <div className="top" data-overview={!focus ? "" : undefined}>
        <button
          type="button"
          className="back reset"
          onClick={() => {
            beforeInspect.current = null;
            inspect(null);
            update(controls());
          }}
        >
          Reset view
        </button>
        {inspection ? (
          <button type="button" className="back" onClick={back}>
            ← Back
          </button>
        ) : star ? (
          <>
            <div className="systemPath">
              <button type="button" className="back" onClick={back}>
                Galaxy
              </button>
              <span aria-hidden="true">/</span>
              <strong>{star.name}</strong>
            </div>
            <div className="systemSummary">
              <span>
                {star.topics.length > topicLimit ? topicLimit + " of " : ""}
                {star.topics.length} {star.topics.length === 1 ? "topic" : "topics"}
              </span>
              <span>
                {star.memories.length} {star.memories.length === 1 ? "memory" : "memories"}
              </span>
              {!!star.free.length && (
                <span>
                  {star.free.length > looseLimit(star.topics.length)
                    ? looseLimit(star.topics.length) + " of "
                    : ""}
                  {star.free.length} loose
                </span>
              )}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

function saveView(level: string, request: View) {
  try {
    localStorage.setItem(
      "kepler.view.v1." + (level === "galaxy" ? level : "system"),
      JSON.stringify({ level, k: request.k, yaw: request.yaw }),
    );
  } catch {}
}

function readView(level: string) {
  const v = controls();
  try {
    const saved = JSON.parse(
      localStorage.getItem("kepler.view.v1." + (level === "galaxy" ? level : "system")) ?? "null",
    );
    if (saved?.level === level && Number.isFinite(saved?.yaw) && Number.isFinite(saved?.k)) {
      v.yaw = saved.yaw % (Math.PI * 2);
      v.k = Math.max(1, Math.min(level === "galaxy" ? 2 : 3, saved.k));
    }
  } catch {}
  return v;
}
