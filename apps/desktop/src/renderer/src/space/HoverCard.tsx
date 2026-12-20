// The hover card (space spec §7.3): a small box above what the pointer is on. A memory's moon shows
// its title, kind and date; a planet its name, description, counts and when it was last active;
// the sun the same for About me. It replaces floating titles: nothing in the scene is labelled by
// zooming. The projector (LabelDriver.tsx) moves it with the camera; React renders it only when
// what is hovered changes.
import type { SpaceScene } from "@kepler/backend/protocol";
import { useLayoutEffect, useMemo } from "react";
import { PinIcon } from "../components/icons";
import { formatDay, KIND } from "../panel/labels";
import { memoriesNoun, sessionsNoun, sinceLabel } from "../sheets/projects-model";
import styles from "./HoverCard.module.css";
import { useHoveredBody, useHoveredMoon } from "./hover-store";
import { moonLabelId, planetLabelId, sunLabelId } from "./label-layout";
import type { LabelRegistry } from "./label-registry";

export function HoverCard({
  scene,
  registry,
  hidden,
}: {
  scene: SpaceScene;
  registry: LabelRegistry;
  /** A sheet or dialog is over the space: no card. */
  hidden: boolean;
}) {
  const moonId = useHoveredMoon();
  const body = useHoveredBody();
  const moons = useMemo(() => new Map(scene.moons.map((m) => [m.id, m])), [scene.moons]);

  // A moon wins over the body behind it.
  const moon = moonId === null ? undefined : moons.get(moonId);
  const planet =
    !moon && body?.kind === "planet"
      ? scene.planets.find((p) => p.projectId === body.projectId)
      : undefined;
  const sun = !moon && !planet && body?.kind === "sun";
  const anchor = hidden
    ? null
    : moon
      ? moonLabelId(moon.id)
      : planet
        ? planetLabelId(planet.projectId)
        : sun
          ? sunLabelId
          : null;

  const register = (el: HTMLElement | null) => {
    registry.card.node = el;
  };
  // Placed before it is painted, and placed again with every drawn frame after.
  useLayoutEffect(() => {
    registry.card.anchor = anchor;
    registry.refresh?.();
  }, [registry, anchor]);

  if (anchor === null) return null;
  return (
    <div ref={register} className={styles.card} role="tooltip">
      {moon && (
        <>
          <p className={styles.title}>{moon.title}</p>
          <p className={styles.line}>
            {moon.pinned && (
              <span className={styles.pin} role="img" aria-label="Pinned">
                <PinIcon />
              </span>
            )}
            <span>{KIND[moon.kind]}</span>
            <span className={styles.number}>{formatDay(moon.createdAt)}</span>
          </p>
        </>
      )}
      {planet && (
        <Body
          name={planet.name}
          description={planet.description}
          memories={planet.memoryCount}
          sessions={planet.sessionCount}
          lastActive={planet.lastActiveAt}
        />
      )}
      {sun && (
        <Body
          name="About me"
          description="What Memento knows about you, beyond any one project."
          memories={scene.sun.memoryCount}
          sessions={scene.sun.sessionCount}
          lastActive={scene.sun.lastActiveAt}
        />
      )}
    </div>
  );
}

function Body({
  name,
  description,
  memories,
  sessions,
  lastActive,
}: {
  name: string;
  description: string;
  memories: number;
  sessions: number;
  lastActive: string | null;
}) {
  return (
    <>
      <p className={styles.title}>{name}</p>
      {description.trim() !== "" && <p className={styles.description}>{description}</p>}
      <dl className={styles.facts}>
        <div>
          <dt>{capitalize(memoriesNoun(memories))}</dt>
          <dd className={styles.number}>{memories.toLocaleString()}</dd>
        </div>
        <div>
          <dt>{capitalize(sessionsNoun(sessions))}</dt>
          <dd className={styles.number}>{sessions.toLocaleString()}</dd>
        </div>
        {lastActive && (
          <div>
            <dt>Last active</dt>
            <dd>{capitalize(sinceLabel(lastActive))}</dd>
          </div>
        )}
      </dl>
    </>
  );
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
