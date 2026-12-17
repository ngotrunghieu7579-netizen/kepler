// The labels' projector (space spec §7.2, §12), inside the canvas. Each frame the canvas draws
// anyway (the orbits, a glide, a drag) it writes the transform of every label that is on screen,
// straight to the DOM node, so React is not involved while things move. It decides which labels
// get a place (label-layout.ts) and tells Labels.tsx when the scene or the window changes, a
// moment after the camera stops, and every so often while frames keep coming (the planets go
// round). It also places the hover card (HoverCard.tsx), and writes where the sun and each planet
// are drawn (screen-rects.ts) for the tour's spotlight. It never asks for a frame.
import type { SpaceScene } from "@kepler/backend/protocol";
import { useFrame, useThree } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { Vector3 } from "three";
import { bodyScale } from "./body-scale";
import { devHook } from "./dev-hook";
import {
  anchorBox,
  buildAnchors,
  cardBelow,
  cardPoint,
  clampCard,
  type LabelAnchor,
  type LabelObstacle,
  type LabelSide,
  labelPin,
  type Project,
  placeLabels,
  planCandidates,
  sunObstacle,
} from "./label-layout";
import { type LabelRegistry, shownLabels } from "./label-registry";
import { orbitClock } from "./orbit-motion";
import {
  clearSpaceRects,
  notify as notifyRects,
  SUN,
  setBodyRect,
  setPlanetIds,
} from "./screen-rects";

/** Names keep this far from a card laid over the space. */
const AVOID_GAP = 8;

const sameSides = (a: ReadonlyMap<string, LabelSide>, b: ReadonlyMap<string, LabelSide>) =>
  a.size === b.size && [...a].every(([id, side]) => b.get(id) === side);

/** The camera is still after this long without a frame (ms). */
const SETTLE_MS = 120;
/** While frames keep coming, the labels are decided again this often (ms). */
const REDECIDE_MS = 250;

/**
 * What the shown cards cover, in the canvas's pixels. A card that is hidden (the overlay faded
 * out for a focused body or a sheet) or not displayed (a narrow window) covers nothing.
 */
function coveredBoxes(nodes: ReadonlySet<HTMLElement>, left: number, top: number) {
  const boxes: LabelObstacle[] = [];
  for (const node of nodes) {
    if (!node.isConnected || node.closest("[data-hidden]")) continue;
    const r = node.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    boxes.push({
      x: r.left - left - AVOID_GAP,
      y: r.top - top - AVOID_GAP,
      width: r.width + 2 * AVOID_GAP,
      height: r.height + 2 * AVOID_GAP,
    });
  }
  return boxes;
}

export function LabelDriver({ scene, registry }: { scene: SpaceScene; registry: LabelRegistry }) {
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  const anchors = useMemo(() => buildAnchors(scene), [scene]);
  /** Each anchor's fixed place, from which the orbit carries it (the anchors hold where it is now). */
  const bases = useMemo(
    () => new Map([...anchors].map(([id, a]) => [id, { x: a.x, z: a.z }])),
    [anchors],
  );
  /** The planets' anchors: the only ones with a name on screen. */
  const planetIds = useMemo(
    () => [...anchors.values()].filter((a) => a.kind === "planet").map((a) => a.id),
    [anchors],
  );
  /**
   * Moves the anchors that are used to where their orbit has brought them: each planet's (its
   * name), and the hovered moon's (its card). Not all of thousands of moons each frame (SP-8).
   */
  const follow = useCallback(() => {
    const move = (id: string) => {
      const a = anchors.get(id);
      const base = bases.get(id);
      if (!a || !base || !a.orbit) return;
      orbitClock.into(a, a.orbit, base.x, base.z);
    };
    for (const id of planetIds) move(id);
    const card = registry.card.anchor;
    if (card?.startsWith("moon:")) move(card);
  }, [anchors, bases, planetIds, registry]);
  const point = useMemo(() => new Vector3(), []);
  /** The names placed away from their own spot on the last pass (off the sun's disc or another name). */
  const sides = useRef<ReadonlyMap<string, LabelSide>>(new Map());

  /** A world point on the screen, or null behind the camera. */
  const project = useCallback<Project>(
    (x, y, z) => {
      point.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
      const depth = -point.z;
      if (depth <= camera.near) return null;
      const m = camera.projectionMatrix.elements;
      // m[8] and m[9]: the view's sideways shift (setViewOffset), zero without one.
      const ndcX = ((m[0] as number) * point.x) / depth - (m[8] as number);
      const ndcY = ((m[5] as number) * point.y) / depth - (m[9] as number);
      return {
        x: (ndcX * 0.5 + 0.5) * size.width,
        y: (0.5 - ndcY * 0.5) * size.height,
        scale: ((m[5] as number) * size.height) / (2 * depth),
      };
    },
    [camera, size, point],
  );

  /** Where the window's canvas starts: the bodies' screen discs are in window pixels. */
  const top = size.top ?? 0;
  const left = size.left ?? 0;
  /** The planets' ids in scene order, for screen-rects. */
  const projectIds = useMemo(() => scene.planets.map((p) => p.projectId), [scene]);
  useEffect(() => setPlanetIds(projectIds), [projectIds]);
  useEffect(() => clearSpaceRects, []);

  /** Writes where the sun and each planet are drawn (the boost included). */
  const publishBodies = useCallback(() => {
    const boost = bodyScale.get();
    const sun = project(0, 0, 0);
    if (sun) setBodyRect(SUN, left + sun.x, top + sun.y, scene.sun.radius * boost * sun.scale);
    for (const id of planetIds) {
      const anchor = anchors.get(id);
      const p = anchor && project(anchor.x, 0, anchor.z);
      if (!anchor?.orbit || !p) continue;
      setBodyRect(anchor.orbit, left + p.x, top + p.y, anchor.radius * boost * p.scale);
    }
    notifyRects();
  }, [anchors, planetIds, project, scene, left, top]);

  /** Where the cards over the space end at the left, for the hover card (measured by `decide`). */
  const coveredLeft = useRef(0);

  /** Writes each rendered label's position. */
  const place = useCallback(() => {
    camera.updateMatrixWorld();
    follow();
    publishBodies();
    for (const [id, node] of registry.nodes) {
      const anchor: LabelAnchor | undefined = anchors.get(id);
      const p = anchor && project(anchor.x, 0, anchor.z);
      if (!anchor || !p) continue;
      const side = sides.current.get(id);
      const box = anchorBox(anchor, p, bodyScale.get(), side);
      const pin = labelPin(box, side ?? (anchor.kind === "moon" ? "above" : "below"));
      node.style.transform = `translate(${Math.round(pin.x)}px, ${Math.round(pin.y)}px)`;
      node.style.translate = pin.translate;
    }
    // The hover card sits above what it describes; its own translate lifts it by its height.
    const { node: card, anchor: cardAnchor } = registry.card;
    if (card && cardAnchor) {
      const anchor = anchors.get(cardAnchor);
      const p = anchor && project(anchor.x, 0, anchor.z);
      if (anchor && p) {
        const side = sides.current.get(cardAnchor);
        const boost = bodyScale.get();
        // Kept inside the free part of the window: below the body when there's no room above.
        const at = clampCard(
          cardPoint(anchor, p, boost, side),
          { width: card.offsetWidth, height: card.offsetHeight },
          size,
          coveredLeft.current > registry.cardInsets.left
            ? { ...registry.cardInsets, left: coveredLeft.current }
            : registry.cardInsets,
          cardBelow(anchor, p, boost, side),
        );
        card.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
      }
    }
  }, [camera, anchors, registry, project, follow, size, publishBodies]);

  useEffect(() => {
    registry.refresh = place;
    return () => {
      if (registry.refresh === place) registry.refresh = null;
    };
  }, [registry, place]);

  useEffect(() => {
    devHook().moons = () =>
      scene.moons.map(({ id, x, z, title, projectId, dependencyChanged }) => ({
        id,
        ...orbitClock.at(projectId, x, z),
        title,
        dependencyChanged: dependencyChanged === true,
      }));
    devHook().planets = () =>
      scene.planets.map(({ projectId, name, x, z, radius }) => ({
        id: projectId,
        name,
        ...orbitClock.at(projectId, x, z),
        radius,
      }));
    // In window pixels: the canvas sits beside the rail and under the title bar.
    devHook().point = (x, z) => {
      camera.updateMatrixWorld();
      const p = project(x, 0, z);
      return p ? { x: left + p.x, y: top + p.y } : null;
    };
  }, [camera, project, scene, left, top]);

  /** Decides which labels get a place. */
  const lastDecided = useRef(0);
  const decide = useCallback(() => {
    camera.updateMatrixWorld();
    follow();
    lastDecided.current = performance.now();
    const boost = bodyScale.get();
    const candidates = planCandidates({ scene, anchors, project, boost });
    const sun = sunObstacle({ scene, project, boost });
    // The cards laid over the space (the home legend) cover names too: none sits under one.
    const cards = coveredBoxes(registry.avoid, left, top);
    coveredLeft.current = cards.reduce((edge, b) => Math.max(edge, b.x + b.width), 0);
    const nextSides = new Map<string, LabelSide>();
    const placed = placeLabels(candidates, size, {
      obstacles: sun ? [sun, ...cards] : cards,
      sides: nextSides,
    });
    const moved = !sameSides(sides.current, nextSides);
    sides.current = nextSides;
    shownLabels.set(placed);
    // A name that changed sides moves now: no frame is drawn for it.
    if (moved) place();
  }, [camera, scene, anchors, project, size, place, follow, registry, left, top]);

  // The latest decide, for the timer below.
  const latest = useRef(decide);
  latest.current = decide;
  // One timer at a time: each frame only notes when it ran, and the timer waits on until the
  // frames have stopped for SETTLE_MS (not a new timer every frame, SP-8).
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastFrame = useRef(0);
  const schedule = useCallback(() => {
    lastFrame.current = performance.now();
    if (timer.current !== undefined) return;
    const wait = (ms: number) => {
      timer.current = setTimeout(() => {
        const quiet = performance.now() - lastFrame.current;
        if (quiet < SETTLE_MS) return wait(SETTLE_MS - quiet);
        timer.current = undefined;
        latest.current();
      }, ms);
    };
    wait(SETTLE_MS);
  }, []);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      timer.current = undefined;
    },
    [],
  );

  // The scene or the window size changed: decide now (the
  // camera's own place may not be known yet: the timer decides again once frames stop).
  useEffect(() => {
    decide();
    schedule();
  }, [decide, schedule]);

  // Priority 0: a positive one would switch fiber's own rendering off.
  useFrame(() => {
    place();
    if (performance.now() - lastDecided.current > REDECIDE_MS) latest.current();
    schedule();
  });
  return null;
}
