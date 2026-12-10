// The planets (space spec §6.1), as in the approved prototype (Agreed 2026-12-07): one per
// project, sized by its tier (the back end's radius) times the overview boost (body-scale.ts), its
// surface procedural (planet-material.ts) in the project's ramp, with a thin atmosphere. Each goes
// round the sun on its orbit and turns slowly on its tilted axis (orbit-motion.ts); every drawn
// frame reads where it is now.
import type { ProjectRamp, ScenePlanet } from "@kepler/backend/protocol";
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import { type Group, type Mesh, SphereGeometry } from "three";
import { bodyScale } from "./body-scale";
import { orbitClock, SPIN_RATE } from "./orbit-motion";
import {
  ATMOSPHERE_SCALE,
  applyPlanetLook,
  createPlanetMaterials,
  planetLook,
  planetSeed,
  type SurfaceKind,
  surfaceKind,
} from "./planet-material";
import { surfaceFor } from "./ramp";
import type { SceneTheme } from "./scene-theme";

/** The surface names a project may pick from (textures/manifest.json's surfaces). */
export const SURFACE_NAMES = [
  "banded-haze",
  "basalt-plains",
  "dust-basins",
  "fractured-crust",
  "frost-shale",
  "pitted-slate",
  "regolith-mare",
  "scoured-flats",
  "streaked-quartz",
  "veiled-cloud",
];

export interface PlanetPlacement {
  projectId: string;
  ramp: ProjectRamp;
  kind: SurfaceKind;
  seed: number;
  /** The axis' tilt, radians (the prototype's 0.25 steps). */
  tilt: number;
  radius: number;
  /** Where it starts on the plane (y is 0); it moves on from there. */
  position: [number, number, number];
}

/** Where each planet starts, how big it is and what its surface is: one per scene planet. */
export function planetPlacements(planets: readonly ScenePlanet[]): PlanetPlacement[] {
  return planets.map((p) => ({
    projectId: p.projectId,
    ramp: p.ramp,
    kind: surfaceKind(surfaceFor(p.projectId, p.surface, SURFACE_NAMES).name),
    seed: planetSeed(p.orbit),
    tilt: 0.25 * ((p.orbit % 3) - 1),
    radius: p.radius,
    position: [p.x, 0, p.z],
  }));
}

/** Segments of the shared spheres: smooth at the closest zoom, cheap for a dozen planets. */
const SEGMENTS: [number, number] = [64, 48];

export function Planets({
  planets,
  theme,
}: {
  planets: readonly ScenePlanet[];
  theme: SceneTheme;
}) {
  // One unit sphere for every planet, one for every atmosphere; each is scaled to its radius.
  const sphere = useMemo(() => new SphereGeometry(1, ...SEGMENTS), []);
  const shell = useMemo(() => new SphereGeometry(ATMOSPHERE_SCALE, 48, 32), []);
  useEffect(
    () => () => {
      sphere.dispose();
      shell.dispose();
    },
    [sphere, shell],
  );
  const placed = useMemo(() => planetPlacements(planets), [planets]);
  return (
    <group>
      {placed.map((p) => (
        <Planet key={p.projectId} placement={p} theme={theme} sphere={sphere} shell={shell} />
      ))}
    </group>
  );
}

function Planet({
  placement,
  theme,
  sphere,
  shell,
}: {
  placement: PlanetPlacement;
  theme: SceneTheme;
  sphere: SphereGeometry;
  shell: SphereGeometry;
}) {
  const invalidate = useThree((state) => state.invalidate);
  const { projectId, ramp, kind, seed, tilt, radius, position } = placement;

  // Made once per planet; everything that changes later is a uniform.
  const [materials] = useState(() => createPlanetMaterials(planetLook(ramp, theme), kind, seed));
  useEffect(
    () => () => {
      materials.surface.dispose();
      materials.atmosphere.dispose();
    },
    [materials],
  );
  useEffect(() => {
    applyPlanetLook(materials, planetLook(ramp, theme));
    materials.uniforms.kind.value = kind;
    materials.uniforms.seed.value = seed;
    invalidate();
  }, [materials, ramp, theme, kind, seed, invalidate]);

  // Each drawn frame: where the orbit has brought it, its turn, and the overview boost.
  const body = useRef<Group>(null);
  const globe = useRef<Mesh>(null);
  useFrame(() => {
    const g = body.current;
    if (!g) return;
    const at = orbitClock.at(projectId, position[0], position[2]);
    g.position.set(at.x, 0, at.z);
    g.scale.setScalar(radius * bodyScale.get());
    if (globe.current) globe.current.rotation.y = orbitClock.time() * SPIN_RATE;
  });

  return (
    <group ref={body} position={position} scale={radius * bodyScale.get()}>
      <mesh ref={globe} geometry={sphere} material={materials.surface} rotation={[0, 0, tilt]} />
      <mesh geometry={shell} material={materials.atmosphere} />
    </group>
  );
}
