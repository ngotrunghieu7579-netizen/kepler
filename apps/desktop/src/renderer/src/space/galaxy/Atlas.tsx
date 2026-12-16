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
import { HoverTip } from "./Tip";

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
interface Props {
  panelWidth: number;
  scene: Galaxy;
  stars: Star[];
  focus: string | null;
  topic: string | null | undefined;
  viewStar: (star: Star | null | undefined, id?: string | null) => void;
  read: (id: string) => void;
  lit: string | null;
  highlight: (id: string | null) => void;
  still: boolean;
  covered: boolean;
  paused: boolean;
  setPaused: Dispatch<SetStateAction<boolean>>;
  reduced: boolean;
  memory: string | null;
  pair: [string, string] | null;
  compare: (pair: [string, string] | null) => void;
}
export function Atlas({
  panelWidth,
  scene,
  stars,
  focus,
  topic,
  viewStar,
  read,
  lit,
  highlight,
  still,
  covered,
  paused,
  setPaused,
  reduced,
  memory,
  pair,
  compare,
}: Props) {
  const [app, dispatch] = useAppState();
  const tier = useEffectiveTier();
  const matches = useMemo(() => {
    const ids = new Set(app.searchLit);
    for (const id of app.searchLit) {
      const n = scene.byId.get(id);
      if (n) {
        ids.add(n.star.id);
        if (n.topic) ids.add(n.topic.id);
      }
    }
    return ids;
  }, [app.searchLit, scene]);
  const field = useRef<HTMLDivElement>(null),
    drag = useRef<Drag | null>(null),
    time = useRef(0),
    buttons = useRef(new Map<string, HTMLButtonElement>()),
    tip = useRef<HTMLDivElement>(null),
    rings = useRef(new Map<string, HTMLSpanElement>());
  const changed = useMemo(() => dependencyChangedIds(stars), [stars]);
  const goal = useRef<Goal | null>(null),
    lens = useRef<Lens | null>(null),
    bookmarks = useRef(new Map<string, View>());
  const [request, update] = useState(() => controls());
  const [inspection, inspect] = useState<string | null>(null);

  const [readerWidth, measure] = useState(420);
  // The camera reserves the actual width of whichever right pane is visible.
  const reader = memory ? readerWidth : focus ? panelWidth : 0;
  useLayoutEffect(() => {
    if (!memory) return;
    const panel = document.querySelector<HTMLElement>("[data-reading-panel]");
    if (!panel) return;
    const watch = new ResizeObserver(() => measure(panel.offsetWidth));
    measure(panel.offsetWidth);
    watch.observe(panel);
    return () => watch.disconnect();
  }, [memory]);
  const star = scene.byId.get(focus ?? "")?.star;
  const hover = scene.byId.get(lit ?? "");
  const selected = memory
    ? null
    : (pair ?? (hover?.type === "moon" || hover?.type === "asteroid" ? hover.id : null));
  const api = useMemo(
    () => ({
      lens,
      field,
      goal,
      memory,
      reader,
      time,
      still,
      buttons,
      drag,
      tip,
      topic,
      focus,
      request,
      inspection,
      selected,
      paused,
      rings,
      changed,
    }),
    [still, topic, focus, request, inspection, selected, paused, memory, reader, changed],
  );
  const level = pair
    ? "link/" + pair.join("/")
    : (topic ?? (topic === null ? "belt/" + focus : (focus ?? "galaxy")));
  const prior = useRef(level);
  const homeSeq = app.nav.home ? app.nav.seq : null;
  useEffect(() => {
    if (homeSeq !== null) {
      bookmarks.current.clear();
      inspect(null);
      update(controls());
    }
  }, [homeSeq]);
  const beforeInspect = useRef<View | null>(null);
  useLayoutEffect(() => {
    // Keep an independent bookmark for the galaxy and for each project.
    // On the return trip, restore the user's framing at the current time.
    if (level === prior.current) return;
    const saved = bookmarks.current;
    const normal = beforeInspect.current ?? request;
    saved.set(prior.current, normal);
    const returning = saved.get(level);
    if (level === "galaxy") saved.clear();
    else if (level === focus)
      for (const key of saved.keys()) if (key !== "galaxy") saved.delete(key);
    prior.current = level;
    beforeInspect.current = null;
    inspect(null);
    update(returning ?? { ...controls(), yaw: normal.yaw });
  }, [level, focus, request]);
  useLayoutEffect(() => {
    if (inspection && !scene.byId.has(inspection)) {
      beforeInspect.current = null;
      inspect(null);
      update(controls());
    }
  }, [scene, inspection]);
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
    if (covered || (e.target as Element).closest(".top") || field.current!.closest("[inert]"))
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
    if (covered || !lens.current || (e.target as Element).closest(".top,input,select")) return;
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
    } else if (pair) compare(null);
    else if (topic !== undefined) viewStar(star);
    else viewStar(null);
  }, [inspection, pair, topic, star, viewStar, compare]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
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
      if (e.key === "Escape" && (inspection || focus || pair)) {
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
  }, [hover, covered, reduced, focus, inspection, pair, request, back, app.moonMenu, setPaused]);
  // Keep the entire hit-target tree out of the wheel and drag update loop.
  const activate = useRef<(n: Body) => void>(() => {});
  activate.current = (n) => {
    if (n.type === "moon" || n.type === "asteroid") {
      read(n.id);
      return;
    }
    if (!pair && focus === n.star.id && topic === n.topic?.id) {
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
      scene.nodes.map((n) => (
        <button
          type="button"
          key={n.id}
          aria-label={n.title}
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
            (lit === n.id ||
            pair?.includes(n.id) ||
            (focus && topic === null && n.type === "asteroid" && n.root.id === focus)
              ? " lit"
              : "")
          }
          onPointerEnter={() => highlight(n.id)}
          onPointerLeave={() => highlight(null)}
          onBlur={() => highlight(null)}
          onFocus={() => highlight(n.id)}
          onClick={() => activate.current(n)}
        >
          {((n.type !== "moon" && n.type !== "asteroid") || pair?.includes(n.id)) && (
            <span className="title">{n.title}</span>
          )}
        </button>
      )),
    [scene, lit, pair, focus, topic, highlight, matches, dispatch],
  );
  const hoverLinks = scene.pairs.filter((e) => e.from === hover || e.to === hover);
  return (
    <div
      role="application"
      aria-label="Galaxy. Drag to rotate. Scroll or pinch to zoom."
      ref={field}
      className="field"
      data-crowded={!focus && stars.length > 8 ? "" : undefined}
      data-reading={memory ? "" : undefined}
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
          <color attach="background" args={[palette.void]} />
          <Suspense fallback={null}>
            <Layer scene={scene} api={api} lit={lit} />
          </Suspense>
          <QualityMeter />
          <ContextWatch dispatch={dispatch} />
        </Canvas>
        <DependencyRings scene={scene} changed={changed} rings={rings} />
        <nav aria-label="Space">{points}</nav>
        {hover && (
          <HoverTip
            tip={tip}
            hover={hover}
            links={hoverLinks.length}
            changed={changed.has(hover.id)}
          />
        )}
      </div>
      <div className="top">
        {inspection || pair ? (
          <button type="button" className="back" onClick={back}>
            ← Back
          </button>
        ) : star ? (
          <>
            <button type="button" className="back" onClick={back}>
              ← {topic === undefined ? "Galaxy" : star.name}
            </button>
            {topic === undefined ? (
              <>
                <span className="stats">{star.topics.length} planets</span>
                <span className="stats">{star.free.length} loose memories</span>
              </>
            ) : (
              <strong>{scene.byId.get(topic ?? "")?.title ?? "Asteroid belt"}</strong>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
