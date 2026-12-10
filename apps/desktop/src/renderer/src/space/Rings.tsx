// One faint ring per orbit, on the plane (space spec §3, §4): a project's planet sits on its own,
// the oldest closest to the sun, so the system grows by a ring with each project. Never labelled.
// Hairlines, one pixel wide at any distance, in --ring; the orbit of the planet under the pointer
// or in focus brightens to --ring-on (the prototype's, Agreed 2026-12-07).
import { useEffect, useMemo } from "react";
import { BufferGeometry, Vector3 } from "three";
import { type SceneColor, sceneColor } from "./scene-theme";

const SEGMENTS = 256;
const NONE: ReadonlySet<number> = new Set();

function circle(radius: number): BufferGeometry {
  const points = Array.from({ length: SEGMENTS }, (_, i) => {
    const a = (i / SEGMENTS) * Math.PI * 2;
    return new Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius);
  });
  return new BufferGeometry().setFromPoints(points);
}

/** `radii`: each planet's orbit (ScenePlanet.orbitRadius), inner first. `on`: the orbits drawn brighter. */
export function Rings({
  color,
  onColor,
  radii,
  on = NONE,
}: {
  color: SceneColor;
  onColor: SceneColor;
  radii: readonly number[];
  on?: ReadonlySet<number>;
}) {
  // Made again only when an orbit is added, removed or moved, not when the array is new.
  const key = radii.join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is `radii` by value
  const geometries = useMemo(() => radii.map(circle), [key]);
  useEffect(
    () => () => {
      for (const geometry of geometries) geometry.dispose();
    },
    [geometries],
  );
  const tint = useMemo(() => sceneColor(color), [color]);
  const onTint = useMemo(() => sceneColor(onColor), [onColor]);

  return (
    <group>
      {geometries.map((geometry, i) => {
        const lit = on.has(radii[i] as number);
        return (
          <lineLoop key={radii[i]} geometry={geometry}>
            {/* The token's alpha is the opacity (about 7%, or 20% when lit). */}
            <lineBasicMaterial
              color={lit ? onTint : tint}
              opacity={lit ? onColor.alpha : color.alpha}
              transparent
              depthWrite={false}
            />
          </lineLoop>
        );
      })}
    </group>
  );
}
