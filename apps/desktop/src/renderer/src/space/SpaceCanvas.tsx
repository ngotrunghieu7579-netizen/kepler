// The space (space spec §3, §5, §9), as in the approved prototype (Agreed 2026-12-07): the void,
// the sun and its light, one ring per orbit, the planets going round it with their moons, the
// camera, and over the canvas the labels and the home screen's legend. While the whole scene can
// be seen and moves (the orbits, the sun's surface, the slow turn), a frame is drawn each display
// frame; under a sheet, or with reduced motion, it draws only when something changes.
// The quality tier sets the pixel ratio, and Auto steps it down from the frames that were drawn.
import type { SpaceScene } from "@kepler/backend/protocol";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { PerspectiveCamera } from "three";
import { useSpaceScene } from "../data/queries";
import { focusedProjectId, type Nav, type SpaceFocus, useAppState } from "../state/app-state";
import { bodyScale, boostCap, overviewBoost } from "./body-scale";
import { PANEL } from "./camera";
import { devHook } from "./dev-hook";
import { gestureActions } from "./gesture-actions";
import { HomeOverlay } from "./HomeOverlay";
import { HoverCard } from "./HoverCard";
import { clearHover, useHoveredBody } from "./hover-store";
import { LabelDriver } from "./LabelDriver";
import { Labels } from "./Labels";
import { createLabelRegistry, shownLabels, useShownLabels } from "./label-registry";
import { Moons } from "./Moons";
import { frameDelta, useReducedMotion } from "./motion";
import { planetsBySize, refocusFor } from "./nav-view";
import { orbitClock } from "./orbit-motion";
import { Planets } from "./Planets";
import type { MoonGesture } from "./picking";
import { createFrameMeter, pickTier, TIERS } from "./quality";
import { type QualityState, quality, useEffectiveTier } from "./quality-store";
import { Rings } from "./Rings";
import styles from "./SpaceCanvas.module.css";
import { Sun } from "./Sun";
import { sceneColor, useSceneTheme } from "./scene-theme";
import {
  type CameraFocus,
  type CameraState,
  cameraPosition,
  dragTurn,
  freshHands,
  goalFor,
  nearestTurn,
  stepCamera,
  VIEW,
  viewShift,
  wheelZoom,
  zeroVelocity,
} from "./spring-camera";

/**
 * `dimmed`: a sheet, the palette or a dialog is over the space. The space then takes no input
 * and the opening waits. The darkening itself is the overlay's: the sheet and dialog backdrops
 * paint --dim over this canvas, so it is painted once, the same with or without WebGL; the
 * palette leaves the space undimmed so its matches can light up in it.
 */
export function SpaceCanvas({ dimmed }: { dimmed: boolean }) {
  const [app, dispatch] = useAppState();
  const theme = useSceneTheme();
  const reducedMotion = useReducedMotion();
  const background = useMemo(() => sceneColor(theme.void), [theme.void]);
  const tier = useEffectiveTier();
  const scene = useSpaceScene();
  const planets = scene.data?.planets ?? NO_PLANETS;
  const moons = scene.data?.moons ?? NO_MOONS;
  const visibleLabels = useShownLabels();
  const registry = useMemo(createLabelRegistry, []);
  const lit = useMemo(() => new Set(app.searchLit), [app.searchLit]);
  const focusedProject = focusedProjectId(app);
  const highlights = useMemo(
    () => ({ selected: app.selectedMemoryId, lit, focusedProject }),
    [app.selectedMemoryId, lit, focusedProject],
  );
  // Left click on a moon selects it, on a planet or the sun focuses it, on empty space clears
  // the selection (a new memory being written is left alone). Right click on a moon opens its menu.
  const selectedMemoryId = app.selectedMemoryId;
  const onGesture = useCallback(
    (gesture: MoonGesture, at: { x: number; y: number }) => {
      for (const action of gestureActions(gesture, at, selectedMemoryId)) dispatch(action);
    },
    [dispatch, selectedMemoryId],
  );
  // `[` and `]` step through the planets by size: the scene is what knows the order.
  const sceneData = scene.data;
  // The view moved on without the pointer moving: no card may stay behind.
  const focusKey = app.focus.kind === "planet" ? `planet:${app.focus.projectId}` : app.focus.kind;
  useEffect(() => {
    void focusKey;
    void selectedMemoryId;
    clearHover();
  }, [focusKey, selectedMemoryId]);
  // A memory of another body opened in a planet view: that body's view, so Back goes to its list.
  const focus = app.focus;
  useEffect(() => {
    if (!selectedMemoryId || !sceneData) return;
    const next = refocusFor(
      focus,
      sceneData.moons.find((m) => m.id === selectedMemoryId),
    );
    if (next?.kind === "sun") dispatch({ type: "focusSun" });
    else if (next?.kind === "planet") dispatch({ type: "focusProject", id: next.projectId });
  }, [focus, selectedMemoryId, sceneData, dispatch]);
  useEffect(() => {
    if (sceneData) dispatch({ type: "setPlanetOrder", ids: planetsBySize(sceneData.planets) });
  }, [sceneData, dispatch]);
  const orbits = useMemo(() => planets.map((p) => p.orbitRadius), [planets]);
  // The orbits drawn brighter: the planet under the pointer and the one in view.
  const hoveredBody = useHoveredBody();
  const litOrbits = useMemo(() => {
    const ids = new Set<string>();
    if (hoveredBody?.kind === "planet") ids.add(hoveredBody.projectId);
    if (focusedProject) ids.add(focusedProject);
    return new Set(planets.filter((p) => ids.has(p.projectId)).map((p) => p.orbitRadius));
  }, [hoveredBody, focusedProject, planets]);
  // The orbit clock knows each planet's pace.
  useEffect(() => orbitClock.setPlanets(planets), [planets]);

  useEffect(() => {
    void quality.load();
  }, []);
  // The next canvas starts with no labels placed.
  useEffect(() => () => shownLabels.set(new Set()), []);

  return (
    <div className={styles.space} data-dimmed={dimmed ? "" : undefined}>
      {/* The picture is not for assistive technology; the labels over it are. */}
      <div className={styles.canvas} aria-hidden="true">
        <Canvas
          frameloop="demand"
          // No tone mapping: the scene shows the tokens' colors as they are.
          flat
          dpr={TIERS[tier].dpr}
          camera={{ fov: VIEW.fov, near: 0.04, far: 400 }}
          gl={{ antialias: true, powerPreference: "high-performance" }}
          // Under a sheet, the palette or a dialog the space takes no input. Fiber sets its own
          // inline pointer-events on this element, so the rule has to come through here.
          style={{ pointerEvents: dimmed ? "none" : "auto" }}
        >
          <color attach="background" args={[background]} />
          <Sun theme={theme} />
          <Rings color={theme.ring} onColor={theme.ringOn} radii={orbits} on={litOrbits} />
          <Planets planets={planets} theme={theme} />
          <Moons
            planets={planets}
            moons={moons}
            theme={theme}
            textureSize={TIERS[tier].textureSize}
            highlights={highlights}
            enabled={!dimmed}
            onGesture={onGesture}
          />
          <CameraRig
            dimmed={dimmed}
            reducedMotion={reducedMotion}
            scene={scene.data ?? null}
            nav={app.nav}
            focus={app.focus}
            selectedMemoryId={app.selectedMemoryId}
          />
          {scene.data && <LabelDriver scene={scene.data} registry={registry} />}
          <QualityMeter />
        </Canvas>
      </div>
      {scene.data && (
        <Labels
          scene={scene.data}
          visible={visibleLabels}
          registry={registry}
          inert={dimmed}
          inView={app.focus.kind === "system" ? null : (focusedProject ?? "sun")}
          onFocusProject={(id) => dispatch({ type: "focusProject", id })}
          onFocusSun={() => dispatch({ type: "focusSun" })}
        />
      )}
      {scene.data && (
        <HomeOverlay
          scene={scene.data}
          hidden={
            dimmed || cameraFocus(scene.data, app.focus, app.selectedMemoryId).key !== "system"
          }
        />
      )}
      {scene.data && <HoverCard scene={scene.data} registry={registry} hidden={dimmed} />}
    </div>
  );
}

const NO_PLANETS: [] = [];
const NO_MOONS: [] = [];

/**
 * Auto's eyes: times the frames the canvas draws anyway (the opening, a glide, input) and steps
 * the tier down when they run slow. It never asks for a frame, so an idle window still draws
 * nothing. Only while the setting is Auto and has been read; any change of setting starts the
 * count again.
 */
function QualityMeter() {
  const meter = useMemo(createFrameMeter, []);
  const counted = useRef<QualityState["setting"]>(null);

  // Priority 0: a positive one would switch fiber's own rendering off.
  useFrame((_state, delta) => {
    const { setting, picked } = quality.get();
    if (setting !== counted.current) {
      counted.current = setting;
      meter.reset();
    }
    if (setting !== "auto") return;
    const window = meter.push(delta * 1000);
    if (window) quality.setPicked(pickTier(window, picked));
  });
  return null;
}

/** What the camera shows: the focused body, else the body of the memory open in the panel, else the system. */
function cameraFocus(
  scene: SpaceScene | null,
  focus: SpaceFocus,
  selectedMemoryId: string | null,
): { key: string; at: () => CameraFocus } {
  const system = {
    key: "system",
    at: (): CameraFocus => ({ kind: "system", extent: scene?.extent ?? 0 }),
  };
  if (!scene) return system;
  let body: SpaceFocus = focus;
  if (body.kind === "system" && selectedMemoryId) {
    const moon = scene.moons.find((m) => m.id === selectedMemoryId);
    if (moon)
      body =
        moon.projectId === null ? { kind: "sun" } : { kind: "planet", projectId: moon.projectId };
  }
  if (body.kind === "sun") {
    const bandOuter = scene.sun.band.outer;
    return { key: "sun", at: () => ({ kind: "sun", bandOuter }) };
  }
  if (body.kind === "planet") {
    const p = scene.planets.find((planet) => planet.projectId === body.projectId);
    if (!p) return system;
    return {
      key: `planet:${p.projectId}`,
      at: () => ({
        kind: "planet",
        ...orbitClock.at(p.projectId, p.x, p.z),
        radius: p.radius,
        bandOuter: p.band.outer,
      }),
    };
  }
  return system;
}

/**
 * The camera, the clock and the hands on them, as in the prototype. Each drawn frame: the orbits
 * move on, the system turns a little while it is all in view and nobody drags, and the camera's
 * springs follow their goal (a planet in view is followed as it goes round). A drag turns the view
 * sideways only; the wheel zooms. A new body in view, or any errand of the app's (Home, a click on
 * a body, a memory), starts its view afresh: the zoom back to 1, a planet seen from its lit side.
 * Frames are asked for while anything moves; under a sheet or with reduced motion only on change.
 */
function CameraRig({
  dimmed,
  reducedMotion,
  scene,
  nav,
  focus,
  selectedMemoryId,
}: {
  dimmed: boolean;
  reducedMotion: boolean;
  scene: SpaceScene | null;
  nav: Nav;
  focus: SpaceFocus;
  selectedMemoryId: string | null;
}) {
  const invalidate = useThree((state) => state.invalidate);
  const size = useThree((state) => state.size);
  const camera = useThree((state) => state.camera) as PerspectiveCamera;
  const gl = useThree((state) => state.gl);

  const target = useMemo(
    () => cameraFocus(scene, focus, selectedMemoryId),
    [scene, focus, selectedMemoryId],
  );
  const hands = useRef(freshHands());
  const cur = useRef<CameraState | null>(null);
  const vel = useRef(zeroVelocity());
  const dragging = useRef(false);
  /** The dev checks' fixed distance, until the next input or errand. */
  const placed = useRef<number | null>(null);

  // A new body in view, or an errand: its view starts afresh.
  const lastKey = useRef(target.key);
  const lastSeq = useRef(nav.seq);
  useEffect(() => {
    if (target.key === lastKey.current && nav.seq === lastSeq.current) return;
    lastKey.current = target.key;
    lastSeq.current = nav.seq;
    hands.current.zoom = 1;
    hands.current.focusTurn = VIEW.focusTurn;
    placed.current = null;
    invalidate();
  }, [target.key, nav.seq, invalidate]);

  const animating = !dimmed && !reducedMotion;
  const live = useRef({ animating, reducedMotion, target, size, turning: false });
  live.current = {
    animating,
    reducedMotion,
    target,
    size,
    turning: animating && target.key === "system",
  };
  // A change of what moves or what is in view: the next frame starts the springs (or the orbits).
  // biome-ignore lint/correctness/useExhaustiveDependencies: each is a reason to draw, not an input
  useEffect(() => {
    invalidate();
  }, [animating, target, size.width, size.height, invalidate]);

  // The hands: a drag turns the view, the wheel zooms. Not under a sheet.
  useEffect(() => {
    if (dimmed) return;
    const el = gl.domElement;
    let down: { x: number; moved: boolean } | null = null;
    const onDown = (event: PointerEvent) => {
      down = { x: event.clientX, moved: false };
    };
    const onMove = (event: PointerEvent) => {
      if (!down) return;
      const dx = event.clientX - down.x;
      if (!down.moved && Math.abs(dx) > 4) {
        down.moved = true;
        dragging.current = true;
        placed.current = null;
      }
      if (!down.moved) return;
      const turn = dragTurn(event.movementX);
      if (live.current.target.key.startsWith("planet:")) hands.current.focusTurn += turn;
      else hands.current.homeAz += turn;
      el.style.cursor = "grabbing";
      invalidate();
    };
    const onUp = () => {
      down = null;
      dragging.current = false;
      el.style.cursor = "";
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      placed.current = null;
      hands.current.zoom = wheelZoom(hands.current.zoom, event.deltaY);
      invalidate();
    };
    el.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      el.removeEventListener("wheel", onWheel);
      dragging.current = false;
    };
  }, [dimmed, gl, invalidate]);

  useEffect(() => {
    devHook().place = (distance) => {
      placed.current = distance;
      invalidate();
    };
    devHook().diagnose = () => ({
      camera: cur.current,
      velocity: vel.current,
      hands: hands.current,
      orbitTime: orbitClock.time(),
    });
  }, [invalidate]);

  // Before every body reads the clock or the camera (priority 0).
  const shift = useRef<number | null>(null);
  useFrame((_state, delta) => {
    const { animating: moving, reducedMotion: cut, target: t, size: s, turning } = live.current;
    const seconds = frameDelta(delta);
    if (moving) orbitClock.advance(Math.min(seconds, 0.05));
    if (turning && !dragging.current)
      hands.current.homeAz += VIEW.turnRate * Math.min(seconds, 0.05);

    const goal = goalFor(t.at(), hands.current, s.width, s.height);
    if (placed.current !== null) goal.d = placed.current;
    const c = cur.current ?? { ...goal };
    goal.az = nearestTurn(goal.az, c.az);
    let springing = false;
    if (cur.current === null || cut) {
      Object.assign(c, goal);
      vel.current = zeroVelocity();
    } else {
      springing = stepCamera(c, vel.current, goal, seconds);
    }
    cur.current = c;

    const [x, y, z] = cameraPosition(c);
    camera.position.set(x, y, z);
    camera.lookAt(c.tx, 0, c.tz);
    const off = viewShift(t.key !== "system", s.width, PANEL.width + PANEL.margin);
    if (
      shift.current !== off ||
      camera.view?.fullWidth !== s.width ||
      camera.view?.fullHeight !== s.height
    ) {
      shift.current = off;
      camera.setViewOffset(s.width, s.height, off, 0, s.width, s.height);
    }
    if (moving || springing) invalidate();
  }, -2);

  // The overview boost, from where the camera now is (before the bodies read it at 0).
  const boostInput = useMemo(() => {
    const planets = scene?.planets ?? [];
    return {
      cap: boostCap({ planets }),
      smallestRadius: planets.length > 0 ? Math.min(...planets.map((p) => p.radius)) : 0,
    };
  }, [scene]);
  useFrame(() => {
    const d = cur.current?.d;
    if (d === undefined) return;
    bodyScale.set(overviewBoost({ distance: d, viewportHeight: size.height, ...boostInput }));
  }, -0.5);

  return null;
}
