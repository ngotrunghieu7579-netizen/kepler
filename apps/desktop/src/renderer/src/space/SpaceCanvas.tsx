// The space (space spec §3, §5, §9), as in the approved prototype (Agreed 2026-12-07): the void,
// the sun and its light, one ring per orbit, the planets going round it with their moons, the
// camera, and over the canvas the labels and the home screen's legend. While the whole scene can
// be seen and moves (the orbits, the sun's surface, the slow turn), a frame is drawn each display
// frame; under a sheet, or with reduced motion, it draws only when something changes.
// The quality tier sets the pixel ratio, and Auto steps it down from the frames that were drawn.
import type { SpaceScene } from "@kepler/backend/protocol";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { type Dispatch, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PerspectiveCamera } from "three";
import { useConnect } from "../data/connect";
import { useSpaceScene } from "../data/queries";
import {
  type Action,
  focusedProjectId,
  type Nav,
  panelOpen,
  type SpaceFocus,
  useAppState,
} from "../state/app-state";
import { bodyScale, boostCap, overviewBoost } from "./body-scale";
import { PANEL } from "./camera";
import { devHook } from "./dev-hook";
import { gestureActions } from "./gesture-actions";
import { HomeOverlay, useLegendFits } from "./HomeOverlay";
import { HoverCard } from "./HoverCard";
import { clearHover, useHoveredBody } from "./hover-store";
import { LabelDriver } from "./LabelDriver";
import { Labels } from "./Labels";
import { createLabelRegistry, shownLabels, useShownLabels } from "./label-registry";
import { Moons } from "./Moons";
import { frameDelta, useReducedMotion } from "./motion";
import { planetsBySize } from "./nav-view";
import { orbitClock } from "./orbit-motion";
import { Planets } from "./Planets";
import { createDragTracker, type MoonGesture } from "./picking";
import { autoMeasures, createFrameMeter, isSoftwareRenderer, pickTier, TIERS } from "./quality";
import { type QualityState, quality, useEffectiveTier } from "./quality-store";
import { Rings } from "./Rings";
import { useRefocusOnOpen } from "./refocus";
import styles from "./SpaceCanvas.module.css";
import { SpaceStatus, spaceStatus } from "./SpaceStatus";
import { Sun } from "./Sun";
import { sceneColor, useSceneTheme } from "./scene-theme";
import {
  type CameraFocus,
  type CameraState,
  cameraPosition,
  cutsToGoal,
  dragTurn,
  farPlane,
  freshHands,
  goalFor,
  homeTurn,
  nearestTurn,
  stepCamera,
  VIEW,
  viewShift,
  wheelZoom,
  zeroVelocity,
} from "./spring-camera";
import { rendererName } from "./webgl";
import { wheelScrollsList } from "./wheel";

/**
 * `dimmed`: a sheet, the palette or a dialog is over the space. The space then takes no input
 * and the opening waits. The darkening itself is the overlay's: the sheet and dialog backdrops
 * paint --dim over this canvas, so it is painted once, the same with or without WebGL; the
 * palette leaves the space undimmed so its matches can light up in it.
 */
export function SpaceCanvas({
  dimmed,
  stopped = false,
}: {
  dimmed: boolean;
  /** The WebGL context was lost: the canvas stays, hidden, to hear it come back (SP-2). */
  stopped?: boolean;
}) {
  const [app, dispatch] = useAppState();
  const theme = useSceneTheme();
  const reducedMotion = useReducedMotion();
  const background = useMemo(() => sceneColor(theme.void), [theme.void]);
  const tier = useEffectiveTier();
  const scene = useSpaceScene();
  // The empty space asks to connect only while no client is (final wave 13).
  const connection = useConnect();
  const planets = scene.data?.planets ?? NO_PLANETS;
  const moons = scene.data?.moons ?? NO_MOONS;
  const visibleLabels = useShownLabels();
  const registry = useMemo(createLabelRegistry, []);
  // The hover card keeps clear of the top bar and of the list or panel on the right.
  const sidePanel = app.focus.kind !== "system" || panelOpen(app);
  registry.cardInsets = {
    top: TOP_BAR,
    right: sidePanel ? PANEL.width + PANEL.margin : 0,
    bottom: 0,
    left: 0,
  };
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
  // A memory of another body opened in a planet view: that body's view, once, so Back goes to its list.
  useRefocusOnOpen(app.nav, app.focus, sceneData?.moons, dispatch);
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
  // Each time the space comes back after a lost context it is built afresh: a new canvas, a new
  // context, every texture and buffer made again.
  const [generation, setGeneration] = useState(0);
  // The legend shows over the whole system when the window is wide enough; it then lists every
  // body, so the names over the scene leave the Tab order to it (SP-17).
  const legendFits = useLegendFits();
  const homeHidden =
    dimmed || cameraFocus(scene.data ?? null, app.focus, app.selectedMemoryId).key !== "system";
  const wasStopped = useRef(stopped);
  useEffect(() => {
    if (wasStopped.current && !stopped) setGeneration((g) => g + 1);
    if (stopped) clearHover();
    wasStopped.current = stopped;
  }, [stopped]);

  return (
    <>
      <div
        className={styles.space}
        data-space=""
        data-dimmed={dimmed ? "" : undefined}
        data-stopped={stopped ? "" : undefined}
        inert={stopped}
      >
        {/* The picture is not for assistive technology; the labels over it are. */}
        <div className={styles.canvas} aria-hidden="true">
          <Canvas
            key={generation}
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
            <ContextWatch dispatch={dispatch} />
          </Canvas>
        </div>
        {scene.data && (
          <Labels
            scene={scene.data}
            visible={visibleLabels}
            registry={registry}
            inert={dimmed}
            inView={app.focus.kind === "system" ? null : (focusedProject ?? "sun")}
            tabbable={!(legendFits && !homeHidden)}
            onFocusProject={(id) => dispatch({ type: "focusProject", id })}
            onFocusSun={() => dispatch({ type: "focusSun" })}
          />
        )}
        {scene.data && <HomeOverlay scene={scene.data} hidden={homeHidden} />}
        {scene.data && <HoverCard scene={scene.data} registry={registry} hidden={dimmed} />}
        <SpaceStatus
          kind={spaceStatus(scene, connection.status)}
          hidden={dimmed}
          retrying={scene.isFetching}
          onRetry={() => void scene.refetch()}
          onConnect={() => dispatch({ type: "openSheet", sheet: "settings", target: "claude" })}
        />
      </div>
      {stopped && (
        <div className={styles.stopped} role="status">
          <span>The 3D view stopped. Your memories are safe.</span>
          <button
            type="button"
            className={styles.again}
            onClick={() => dispatch({ type: "spaceRestored", show: true })}
          >
            Show the space again
          </button>
        </div>
      )}
    </>
  );
}

/**
 * Hears the canvas lose its WebGL context after a good start (sleep, a driver reset, a GPU
 * switch) and get it back. Preventing the loss's default is what lets the browser restore it.
 * The listeners go with the canvas, before fiber forces its own loss on unmount.
 */
function ContextWatch({ dispatch }: { dispatch: Dispatch<Action> }) {
  const gl = useThree((state) => state.gl);
  useEffect(() => {
    const el = gl.domElement;
    const lost = (event: Event) => {
      event.preventDefault();
      console.warn("[space] the WebGL context was lost; Kepler shows the List until it is back.");
      dispatch({ type: "spaceStopped" });
    };
    const restored = () => dispatch({ type: "spaceRestored", show: false });
    el.addEventListener("webglcontextlost", lost);
    el.addEventListener("webglcontextrestored", restored);
    return () => {
      el.removeEventListener("webglcontextlost", lost);
      el.removeEventListener("webglcontextrestored", restored);
    };
  }, [gl, dispatch]);
  return null;
}

const NO_PLANETS: [] = [];
/** The top bar's height (TopBar.module.css). */
const TOP_BAR = 64;
const NO_MOONS: [] = [];

/**
 * Whether the frame being drawn asked for the next one at once: CameraRig sets it at priority -2
 * while the space moves, and QualityMeter reads it later in the same frame (SP-14).
 */
const frameChain = { asked: false };

/**
 * Auto's eyes: times the frames the canvas draws anyway (the opening, a glide, input) and steps
 * the tier down when they run slow. It never asks for a frame, so an idle window still draws
 * nothing. Only while the setting is Auto, or could not be read; any change of setting starts
 * the count again. A software renderer starts Auto on Low.
 */
function QualityMeter() {
  const meter = useMemo(createFrameMeter, []);
  const counted = useRef<QualityState["setting"]>(null);
  const gl = useThree((state) => state.gl);
  useEffect(() => {
    const name = rendererName(gl.getContext());
    if (isSoftwareRenderer(name)) {
      console.warn(`[space] software WebGL (${name}): Auto starts on Low.`);
      quality.setPicked("low");
    }
  }, [gl]);

  // Priority 0: a positive one would switch fiber's own rendering off.
  useFrame((_state, delta) => {
    const { setting, picked } = quality.get();
    if (setting !== counted.current) {
      counted.current = setting;
      meter.reset();
    }
    if (!autoMeasures(setting)) return;
    const window = meter.push(delta * 1000, frameChain.asked);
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
    const errand = nav.seq !== lastSeq.current;
    lastKey.current = target.key;
    lastSeq.current = nav.seq;
    hands.current.zoom = 1;
    hands.current.focusTurn = VIEW.focusTurn;
    // Home also turns the system back to the home angle (SP-25).
    if (errand && nav.home) hands.current.homeAz = homeTurn(hands.current.homeAz);
    placed.current = null;
    invalidate();
  }, [target.key, nav.seq, nav.home, invalidate]);

  const animating = !dimmed && !reducedMotion;
  const live = useRef({ animating, reducedMotion, target, size, turning: false });
  live.current = {
    animating,
    // Under a sheet a glide doesn't go on: the camera cuts to where it was going (SP-28).
    reducedMotion: cutsToGoal(dimmed, reducedMotion),
    target,
    size,
    turning: animating && target.key === "system",
  };
  // A change of what moves or what is in view: the next frame starts the springs (or the orbits).
  // biome-ignore lint/correctness/useExhaustiveDependencies: each is a reason to draw, not an input
  useEffect(() => {
    invalidate();
  }, [animating, target, size.width, size.height, invalidate]);

  // The far plane reaches past the whole system from the farthest the camera can stand.
  const extent = scene?.extent ?? 0;
  useEffect(() => {
    camera.far = farPlane(extent, size.width, size.height);
    camera.updateProjectionMatrix();
    invalidate();
  }, [camera, extent, size.width, size.height, invalidate]);

  // The hands: a drag turns the view, the wheel zooms. Not under a sheet.
  useEffect(() => {
    if (dimmed) return;
    const el = gl.domElement;
    // A drag starts past the click threshold in any direction (SP-22) and ends on a release, a
    // cancelled pointer, the window losing focus, or a move with no button held (SP-21).
    const drag = createDragTracker();
    const onDown = (event: PointerEvent) => drag.down(event.clientX, event.clientY);
    const onUp = () => {
      drag.end();
      dragging.current = false;
      el.style.cursor = "";
    };
    const onMove = (event: PointerEvent) => {
      const step = drag.move(event.clientX, event.clientY, event.buttons);
      if (step === "none") {
        if (dragging.current) onUp();
        return;
      }
      if (step === "start") {
        dragging.current = true;
        placed.current = null;
      }
      const turn = dragTurn(event.movementX);
      if (live.current.target.key.startsWith("planet:")) hands.current.focusTurn += turn;
      else hands.current.homeAz += turn;
      el.style.cursor = "grabbing";
      invalidate();
    };
    const onWheel = (event: WheelEvent) => {
      if (wheelScrollsList(event.target)) return;
      event.preventDefault();
      placed.current = null;
      hands.current.zoom = wheelZoom(hands.current.zoom, event.deltaY);
      invalidate();
    };
    el.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("blur", onUp);
    // On the whole space, not the canvas only: the names and the legend over it zoom it too.
    const space = el.closest<HTMLElement>("[data-space]") ?? el;
    space.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("blur", onUp);
      space.removeEventListener("wheel", onWheel);
      dragging.current = false;
      el.style.cursor = "";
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
    frameChain.asked = moving || springing;
    if (frameChain.asked) invalidate();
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
