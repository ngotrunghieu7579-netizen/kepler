// The moons (space spec §6.2): every memory is one instance of one InstancedMesh, so thousands cost
// a draw call. Each sits where the scene puts it (SceneMoon.x and z), carried round the sun with
// its planet (orbit-motion.ts). As in the prototype (Agreed 2026-12-07) a planet's moons are a
// quiet grey (About me's: --moon-about), and a memory saved in the last day is larger and bright;
// a moon also lights up when hovered, selected or found by a search. The fade by distance runs in
// the material's shader. Places are written again only in frames where the orbits moved; colours
// and the "always shown" flags when the scene, the theme or the highlights change.
import type { SceneMoon, ScenePlanet } from "@kepler/backend/protocol";
import { useFrame, useThree } from "@react-three/fiber";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  type Camera,
  type Color,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Raycaster,
  SphereGeometry,
  type Texture,
  Vector2,
} from "three";
import { bodyScale } from "./body-scale";
import {
  bodyHoverStore,
  clearsHoverOnLeave,
  hoverStore,
  useHoveredBody,
  useHoveredMoon,
} from "./hover-store";
import { moonOpacity } from "./lod";
import { type MoonInstances, moonInstances } from "./moon-data";
import { createMoonMaterial, setMoonDetail } from "./moon-material";
import { orbitClock } from "./orbit-motion";
import {
  type BodyHit,
  createClickTracker,
  createHoverWriter,
  type MoonGesture,
  moonGesture,
  type PickBody,
  pickBodyAt,
  pickMoon,
} from "./picking";
import { type SceneTheme, sceneColor } from "./scene-theme";
import { SurfaceCache } from "./textures";

/** The sun's radius, the unit of the scene. */
const SUN_RADIUS = 1;
/** A moon with less fade than this can't be picked: it is, to the eye, not there. */
const PICKABLE = 0.05;
/** A still pointer is picked again every this many drawn frames (SP-20): a tenth of a second or so. */
export const REPICK_FRAMES = 6;
/** The mesh's capacity grows in steps, so a memory arriving doesn't rebuild it every time. */
const MIN_CAPACITY = 64;

export const capacityFor = (count: number): number => {
  let capacity = MIN_CAPACITY;
  while (capacity < count) capacity *= 2;
  return capacity;
};

export interface MoonHighlights {
  selected: string | null;
  hovered: string | null;
  lit: ReadonlySet<string>;
  /** A focused planet's moons are always fully shown. */
  focusedProject: string | null;
}

export function Moons({
  planets,
  moons,
  theme,
  textureSize,
  highlights,
  enabled,
  onGesture,
}: {
  planets: readonly ScenePlanet[];
  moons: readonly SceneMoon[];
  theme: SceneTheme;
  textureSize: 2048 | 1024;
  highlights: Omit<MoonHighlights, "hovered">;
  /** False under a sheet, the palette or a dialog: no hover, no clicks. */
  enabled: boolean;
  onGesture(gesture: MoonGesture, at: { x: number; y: number }): void;
}) {
  const gl = useThree((state) => state.gl);
  const camera = useThree((state) => state.camera);
  const invalidate = useThree((state) => state.invalidate);
  const hovered = useHoveredMoon();

  const instances = useMemo(() => moonInstances(planets, moons), [planets, moons]);
  // The sun and the planets, where they are now, for a click that lands on one (it focuses it).
  const bodiesNow = useCallback(
    (): PickBody[] => [
      { hit: { kind: "sun" }, x: 0, z: 0, radius: SUN_RADIUS },
      ...planets.map((p) => ({
        hit: { kind: "planet", projectId: p.projectId } as const,
        ...orbitClock.at(p.projectId, p.x, p.z),
        radius: p.radius,
      })),
    ],
    [planets],
  );
  const capacity = capacityFor(instances.ids.length);

  const material = useMemo(() => createMoonMaterial(), []);
  useEffect(() => () => material.dispose(), [material]);

  // One geometry and mesh per capacity: the per-instance attributes are part of the geometry.
  const mesh = useMemo(() => {
    const geometry = new SphereGeometry(1, 16, 12);
    geometry.setAttribute(
      "aCentre",
      new InstancedBufferAttribute(new Float32Array(capacity * 3), 3),
    );
    geometry.setAttribute("aAlways", new InstancedBufferAttribute(new Float32Array(capacity), 1));
    const made = new InstancedMesh(geometry, material, capacity);
    // The mesh is drawn whole or not at all: its bounds are the whole system's.
    made.frustumCulled = false;
    // Picking is ours (picking.ts); the mesh's own raycast would test every triangle.
    made.raycast = () => {};
    return made;
  }, [capacity, material]);
  useEffect(
    () => () => {
      mesh.geometry.dispose();
      mesh.dispose();
    },
    [mesh],
  );

  // The detail map: one shared texture at the tier's size.
  const cache = useMemo(() => new SurfaceCache(gl), [gl]);
  useEffect(() => () => cache.dispose(), [cache]);
  const detail = useRef<Texture | null>(null);
  useEffect(() => {
    let live = true;
    cache.get("moon-detail", textureSize).then(
      (map) => {
        if (!live) return;
        setMoonDetail(material, map);
        cache.acquire(map);
        if (detail.current) cache.release(detail.current);
        detail.current = map;
        invalidate();
      },
      (error: unknown) => {
        // Moons stay plain colour without it.
        if (live) console.error("[space] the moon detail map didn't load:", error);
      },
    );
    return () => {
      live = false;
    };
  }, [cache, material, textureSize, invalidate]);
  useEffect(
    () => () => {
      if (detail.current) cache.release(detail.current);
      detail.current = null;
    },
    [cache],
  );

  // Places and planet centres: when the scene's moons change, and in each frame the orbits moved.
  const writtenAt = useRef(-1);
  useLayoutEffect(() => {
    writePlaces(mesh, instances);
    writtenAt.current = orbitClock.time();
    invalidate();
  }, [mesh, instances, invalidate]);
  // A pointer resting on the space: picked again every few drawn frames, after the places moved.
  const repick = useRef<(() => void) | null>(null);
  const frames = useRef(0);
  useFrame(() => {
    if (writtenAt.current !== orbitClock.time()) {
      writePlaces(mesh, instances);
      writtenAt.current = orbitClock.time();
    }
    if (++frames.current % REPICK_FRAMES === 0) repick.current?.();
  });

  // Colours and "always shown": when the scene, the theme or a highlight changes.
  const palette = useMemo(() => moonPalette(theme), [theme]);
  useEffect(() => {
    material.emissive.copy(sceneColor(theme.moonGlow));
    invalidate();
  }, [material, theme.moonGlow, invalidate]);
  const { selected, lit, focusedProject } = highlights;
  useLayoutEffect(() => {
    paint(mesh, instances, palette, { selected, hovered, lit, focusedProject });
    invalidate();
  }, [mesh, instances, palette, selected, hovered, lit, focusedProject, invalidate]);

  // The pointer, on the canvas element's events.
  const gesture = useRef(onGesture);
  gesture.current = onGesture;
  useEffect(() => {
    const el = gl.domElement;
    if (!enabled) {
      hoverStore.set(null);
      bodyHoverStore.set(null);
      return;
    }
    const raycaster = new Raycaster();
    const ndc = new Vector2();
    const tracker = createClickTracker();
    const centre = new Vector2();
    /** The ray under the pointer, or null before the canvas has a size. */
    const rayAt = (event: { clientX: number; clientY: number }): Raycaster | null => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return null;
      ndc.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      camera.updateMatrixWorld();
      raycaster.setFromCamera(ndc, camera);
      return raycaster;
    };
    /**
     * The moon or else the body under the ray. A moon in front of a body wins over it; a moon
     * behind the body's surface is hidden by it and is not picked (SP-10).
     */
    const pickAt = (ray: Raycaster | null): { moon: string | null; body: BodyHit | null } => {
      if (!ray) return { moon: null, body: null };
      const body = pickBodyAt(ray, bodiesNow(), bodyScale.get());
      const moon = pickMoon(ray, mesh, undefined, shown(mesh, camera), body?.distance);
      return { moon, body: moon === null ? (body?.hit ?? null) : null };
    };
    /** Where the pointer rests over the canvas, with no button held: picked again as things move. */
    let resting: { clientX: number; clientY: number } | null = null;
    const hover = createHoverWriter((moon, body) => {
      hoverStore.set(moon);
      bodyHoverStore.set(body);
    });
    const onMove = (event: PointerEvent) => {
      // A drag turns the camera: nothing is hovered under it.
      if (event.buttons !== 0) {
        resting = null;
        hover.forget();
        hoverStore.set(null);
        bodyHoverStore.set(null);
        return;
      }
      resting = { clientX: event.clientX, clientY: event.clientY };
      const { moon, body } = pickAt(rayAt(resting));
      hover.moved(moon, body);
    };
    // The bodies go round under a still pointer: what is under it is looked for again (SP-20),
    // and written only when it changed.
    repick.current = () => {
      if (!resting) return;
      const { moon, body } = pickAt(rayAt(resting));
      hover.repicked(moon, body);
    };
    const onDown = (event: PointerEvent) =>
      tracker.down(event.button, event.clientX, event.clientY, event.timeStamp);
    const onUp = (event: PointerEvent) => {
      if (!tracker.up(event.button, event.clientX, event.clientY, event.timeStamp)) return;
      centre.set(event.clientX, event.clientY);
      const { moon, body } = pickAt(rayAt(event));
      gesture.current(moonGesture(moon, event.button, event.button === 0 ? body : null), {
        x: centre.x,
        y: centre.y,
      });
    };
    const onLeave = (event: PointerEvent) => {
      resting = null;
      hover.forget();
      if (!clearsHoverOnLeave(event.relatedTarget)) return;
      hoverStore.set(null);
      bodyHoverStore.set(null);
    };
    // The space has no browser menu of its own: a right click is the moon menu's.
    const onContext = (event: Event) => event.preventDefault();
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointerleave", onLeave);
    el.addEventListener("contextmenu", onContext);
    return () => {
      repick.current = null;
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointerleave", onLeave);
      el.removeEventListener("contextmenu", onContext);
      hoverStore.set(null);
      bodyHoverStore.set(null);
      el.style.cursor = "";
    };
  }, [gl, camera, mesh, enabled, bodiesNow]);

  const hoveredBody = useHoveredBody();
  useEffect(() => {
    gl.domElement.style.cursor = hovered !== null || hoveredBody !== null ? "pointer" : "";
  }, [gl, hovered, hoveredBody]);

  return <primitive object={mesh} />;
}

const matrix = new Matrix4();
/** Reused for every moon in every frame (SP-8): the frame loop makes no garbage. */
const at = { x: 0, z: 0 };
const c = { x: 0, z: 0 };

/**
 * Matrices, planet centres and ids, where the orbits have carried them now. No bounding sphere:
 * the mesh is never culled and picks with its own code, so walking every instance for one was
 * wasted work in each frame (SP-8).
 */
function writePlaces(mesh: InstancedMesh, set: MoonInstances): void {
  const n = set.ids.length;
  const centres = mesh.geometry.getAttribute("aCentre") as InstancedBufferAttribute;
  const centreArray = centres.array as Float32Array;
  for (let i = 0; i < n; i++) {
    const r = set.radii[i] as number;
    const project = set.projects[i] ?? null;
    orbitClock.into(
      at,
      project,
      set.positions[i * 3] as number,
      set.positions[i * 3 + 2] as number,
    );
    matrix.makeScale(r, r, r).setPosition(at.x, set.positions[i * 3 + 1] as number, at.z);
    mesh.setMatrixAt(i, matrix);
    orbitClock.into(c, project, set.centres[i * 3] as number, set.centres[i * 3 + 2] as number);
    centreArray[i * 3] = c.x;
    centreArray[i * 3 + 1] = set.centres[i * 3 + 1] as number;
    centreArray[i * 3 + 2] = c.z;
  }
  centres.needsUpdate = true;
  mesh.userData.moonIds = set.ids;
  mesh.count = n;
  mesh.instanceMatrix.needsUpdate = true;
}

interface MoonPalette {
  about: Color;
  lit: Color;
  plain: Color;
}

/** The theme's moon colours as three.js colours, made once per theme. */
function moonPalette(theme: SceneTheme): MoonPalette {
  return {
    about: sceneColor(theme.moonAbout),
    lit: sceneColor(theme.moonLit),
    plain: sceneColor(theme.moonPlain),
  };
}

/** Colours and the "always shown" flags. New, lit, selected and hovered moons are Text. */
function paint(
  mesh: InstancedMesh,
  set: MoonInstances,
  palette: MoonPalette,
  { selected, hovered, lit, focusedProject }: MoonHighlights,
): void {
  const always = mesh.geometry.getAttribute("aAlways") as InstancedBufferAttribute;
  const flags = always.array as Float32Array;
  const n = set.ids.length;
  for (let i = 0; i < n; i++) {
    const id = set.ids[i] as string;
    const on = id === selected || id === hovered || lit.has(id);
    const bright = on || set.fresh[i] === true;
    mesh.setColorAt(i, bright ? palette.lit : set.projects[i] ? palette.plain : palette.about);
    flags[i] = on || (focusedProject !== null && set.projects[i] === focusedProject) ? 1 : 0;
  }
  always.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}

/** Whether instance `i` is drawn: fully shown by a flag, or near enough that it hasn't faded out. */
function shown(mesh: InstancedMesh, camera: Camera): (index: number) => boolean {
  const centres = (mesh.geometry.getAttribute("aCentre") as InstancedBufferAttribute)
    .array as Float32Array;
  const always = (mesh.geometry.getAttribute("aAlways") as InstancedBufferAttribute)
    .array as Float32Array;
  const { x, y, z } = camera.position;
  return (i) => {
    if (always[i] === 1) return true;
    const d = Math.hypot(
      x - (centres[i * 3] as number),
      y - (centres[i * 3 + 1] as number),
      z - (centres[i * 3 + 2] as number),
    );
    return moonOpacity(d) > PICKABLE;
  };
}
