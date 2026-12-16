import type { RefObject } from "react";
import styles from "./DependencyRings.module.css";
import type { Galaxy, Star } from "./galaxy/dynamics";

/** The memories whose dependency evolved since they were written (`SceneMoon.dependencyChanged`). */
export function dependencyChangedIds(stars: readonly Star[]): Set<string> {
  const ids = new Set<string>();
  for (const star of stars)
    for (const memory of star.memories) if (memory.dependencyChanged === true) ids.add(memory.id);
  return ids;
}

/**
 * One hollow ring per flagged memory the scene draws (a moon or an asteroid). The rings hold no
 * position of their own: the galaxy's frame pass (`Layer`) places each with `placeRing`, in the
 * same loop that places the points, so a ring never lags its moon.
 */
export function DependencyRings({
  scene,
  changed,
  rings,
}: {
  scene: Galaxy;
  changed: ReadonlySet<string>;
  rings: RefObject<Map<string, HTMLSpanElement>>;
}) {
  const ids = [...changed].filter((id) => {
    const type = scene.byId.get(id)?.type;
    return type === "moon" || type === "asteroid";
  });
  if (!ids.length) return null;
  return (
    <div className={styles.rings} aria-hidden="true">
      {ids.map((id) => (
        <span
          key={id}
          className={styles.ring}
          data-dependency-ring={id}
          aria-hidden="true"
          ref={(el) => {
            if (el) rings.current.set(id, el);
            else rings.current.delete(id);
          }}
        />
      ))}
    </div>
  );
}

/**
 * Shows or hides a ring with its point (`skip` is the point's own rule) and centres it on the
 * body's projected centre (`x`, `y`, canvas pixels), 6 px wider than its projected disc (`r`, the
 * disc's radius in pixels).
 */
export function placeRing(el: HTMLElement, skip: boolean, x: number, y: number, r: number) {
  if (el.hidden !== skip) el.hidden = skip;
  if (skip) return;
  el.style.transform =
    "translate3d(" + x.toFixed(2) + "px," + y.toFixed(2) + "px,0) translate(-50%,-50%)";
  const size = (r * 2 + 6).toFixed(2) + "px";
  if (el.style.width !== size) el.style.width = el.style.height = size;
}

/** The ring's mark with words, for the hover card and the list rows. */
export function DependencyChanged({ id }: { id?: string }) {
  return (
    <span id={id} className={styles.changed}>
      Dependency changed
    </span>
  );
}
