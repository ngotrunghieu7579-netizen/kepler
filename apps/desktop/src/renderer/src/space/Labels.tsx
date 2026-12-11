// The space's labels (space spec §7.2): real DOM text over the canvas. A button for the sun and
// each planet, always there (one that lost its place to an overlapping label is only hidden, so a
// keyboard or screen reader still reaches every planet). Memory titles are never labels: they show
// in the hover card. Which labels are shown is the projector's call (LabelDriver.tsx); where each
// sits is its transform, written there too. Pointing at a name (or tabbing to it) shows its card.
import type { SpaceScene } from "@kepler/backend/protocol";
import { useLayoutEffect, useMemo } from "react";
import { bodyHoverStore, HOVER_SOURCE, type HoveredBody, hoverStore } from "./hover-store";
import styles from "./Labels.module.css";
import { planetLabelId, sunLabelId } from "./label-layout";
import type { LabelRegistry } from "./label-registry";
import { labelCounts } from "./label-text";

export function Labels({
  scene,
  visible,
  registry,
  inert,
  inView = null,
  tabbable = true,
  onFocusProject,
  onFocusSun,
}: {
  /**
   * Whether the names are in the Tab order. Not while the legend lists the same bodies: the
   * keyboard reaches each of them once, through the legend (SP-17).
   */
  tabbable?: boolean;
  /** The body in view ("sun" or a project id): the other names fade back. Null: the whole system. */
  inView?: string | null;
  scene: SpaceScene;
  /** The label ids the last placement pass kept. */
  visible: ReadonlySet<string>;
  registry: LabelRegistry;
  /** A sheet or dialog is over the space. */
  inert: boolean;
  onFocusProject(projectId: string): void;
  onFocusSun(): void;
}) {
  // Each body's count and what is new today, beside its name (the prototype's labels).
  const counts = useMemo(() => labelCounts(scene), [scene]);
  const tail = (id: string) => {
    const c = counts.get(id);
    if (!c) return null;
    return (
      <>
        <span className={styles.count}>{c.memories}</span>
        {c.fresh > 0 && <span className={styles.fresh}>+{c.fresh}</span>}
      </>
    );
  };
  const faded = (id: string) => (inView !== null && inView !== id ? "" : undefined);
  const tabIndex = tabbable ? undefined : -1;

  const register = (id: string) => (el: HTMLElement | null) => {
    if (el) registry.nodes.set(id, el);
    else registry.nodes.delete(id);
  };

  // New nodes get their place at once, not at the next frame (there may be none).
  useLayoutEffect(() => {
    registry.refresh?.();
  });

  const hover = (body: HoveredBody) => ({
    // A moon hovered on the way here would win over the body: the name's own card shows (SP-19).
    onPointerEnter: () => {
      hoverStore.set(null);
      bodyHoverStore.set(body);
    },
    onPointerLeave: () => bodyHoverStore.set(null),
    onFocus: () => {
      hoverStore.set(null);
      bodyHoverStore.set(body);
    },
    onBlur: () => bodyHoverStore.set(null),
  });

  return (
    <nav className={styles.labels} aria-label="Space" inert={inert} {...{ [HOVER_SOURCE]: "" }}>
      <button
        ref={register(sunLabelId)}
        type="button"
        className={`${styles.label} ${styles.planet} ${styles.sun}`}
        aria-label="About me"
        tabIndex={tabIndex}
        data-hidden={visible.has(sunLabelId) ? undefined : ""}
        data-faded={faded("sun")}
        onClick={() => {
          // The view it opens shows what the card did; the card would hang over it.
          bodyHoverStore.set(null);
          onFocusSun();
        }}
        {...hover({ kind: "sun" })}
      >
        About me
        {tail("sun")}
      </button>
      {scene.planets.map((p) => {
        const id = planetLabelId(p.projectId);
        return (
          <button
            key={id}
            ref={register(id)}
            type="button"
            className={`${styles.label} ${styles.planet}`}
            aria-label={p.name}
            title={p.name}
            tabIndex={tabIndex}
            data-hidden={visible.has(id) ? undefined : ""}
            data-faded={faded(p.projectId)}
            onClick={() => {
              bodyHoverStore.set(null);
              onFocusProject(p.projectId);
            }}
            {...hover({ kind: "planet", projectId: p.projectId })}
          >
            <span className={styles.name}>{p.name}</span>
            {tail(p.projectId)}
          </button>
        );
      })}
    </nav>
  );
}
