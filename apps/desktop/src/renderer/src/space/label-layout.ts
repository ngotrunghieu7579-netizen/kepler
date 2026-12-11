// Which labels the space shows and where (space spec §7.2): the pure part. A label is real DOM
// text pinned to a body: the sun's and each planet's name. A pass places them and drops any that
// would overlap one already placed or leave the window. Memory titles are never labels: they show
// only in the hover card (HoverCard.tsx), which is anchored here too. Everything here is plain
// numbers, so it is tested without a canvas; Labels.tsx draws and LabelDriver.tsx feeds it the
// camera.
import type { SpaceScene } from "@kepler/backend/protocol";
import { labelCounts, labelText } from "./label-text";
import { MOON_RADIUS, PINNED_SCALE } from "./moon-data";

export type LabelKind = "sun" | "planet" | "moon";

export interface LabelCandidate {
  id: string;
  kind: LabelKind;
  priority: 0 | 1 | 2 | 3 | 4;
  /** The box's top-left corner in window pixels, and its size. */
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * Where the box goes instead, in order, when its own place is taken: a planet's name above its
   * body, then beside it.
   */
  alternates?: { x: number; y: number; side: LabelSide }[];
}

/** Where a name sits around its body. Below is a planet's and the sun's own place, above a moon's. */
export type LabelSide = "below" | "above" | "right" | "left";

/** A box that no label may cover and that is never shown itself: the sun's bright disc. */
export interface LabelObstacle {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const sunLabelId = "sun";
export const planetLabelId = (projectId: string) => `planet:${projectId}`;
export const moonLabelId = (memoryId: string) => `moon:${memoryId}`;

// ---- Placing ----

/** The grid's cell: about a label's height, so a box touches only a few cells. */
const CELL = 96;

const overlaps = (a: LabelObstacle, b: LabelObstacle) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * The ids that get a label. Greedy: by priority, then by id; a label is dropped when its box
 * overlaps an obstacle or one already placed (boxes that only touch are fine) or isn't wholly
 * inside the window. A label with `alternates` tries those places in turn before it is dropped,
 * and the side it took goes into `sides`. Placed boxes sit in a grid, so each label meets only its neighbours: 5,000
 * take a few ms.
 */
export function placeLabels(
  candidates: readonly LabelCandidate[],
  viewport: { width: number; height: number },
  options: { obstacles?: readonly LabelObstacle[]; sides?: Map<string, LabelSide> } = {},
): Set<string> {
  const inside = (b: LabelObstacle) =>
    b.x >= 0 && b.y >= 0 && b.x + b.width <= viewport.width && b.y + b.height <= viewport.height;
  const order = [...candidates].sort(
    (a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const grid = new Map<number, LabelObstacle[]>();
  const columns = Math.ceil(viewport.width / CELL) + 1;
  // Obstacles may reach past the window: only the cells inside it matter.
  const cells = (b: LabelObstacle) => ({
    x0: Math.max(0, Math.floor(b.x / CELL)),
    x1: Math.min(columns - 1, Math.floor((b.x + b.width) / CELL)),
    y0: Math.max(0, Math.floor(b.y / CELL)),
    y1: Math.floor(Math.min(b.y + b.height, viewport.height) / CELL),
  });
  const isClear = (b: LabelObstacle) => {
    const { x0, x1, y0, y1 } = cells(b);
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) {
        if (grid.get(gy * columns + gx)?.some((other) => overlaps(b, other))) return false;
      }
    }
    return true;
  };
  const claim = (b: LabelObstacle) => {
    const { x0, x1, y0, y1 } = cells(b);
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) {
        const key = gy * columns + gx;
        const cell = grid.get(key);
        if (cell) cell.push(b);
        else grid.set(key, [b]);
      }
    }
  };
  for (const o of options.obstacles ?? []) claim(o);

  const placed = new Set<string>();
  for (const c of order) {
    if (inside(c) && isClear(c)) {
      placed.add(c.id);
      claim(c);
      continue;
    }
    for (const alt of c.alternates ?? []) {
      const other = { x: alt.x, y: alt.y, width: c.width, height: c.height };
      if (inside(other) && isClear(other)) {
        placed.add(c.id);
        options.sides?.set(c.id, alt.side);
        claim(other);
        break;
      }
    }
  }
  return placed;
}

// ---- Sizes ----
// The real text is measured by nobody: a label's box is estimated from its length, which the
// collision pass needs before the label is even in the page (and jsdom measures nothing).

const FONT_PX = { planet: 13, sun: 13, moon: 14 } as const;
/** Average advance of the interface font, as a share of its size. */
const AVERAGE_ADVANCE = 0.56;
const PADDING_X = 8;
const HEIGHT = { planet: 20, sun: 20, moon: 24 } as const;
/** A moon title is cut here with an ellipsis (Labels.module.css has the same number). */
export const MOON_TITLE_MAX = 220;

/** A planet's name is cut here with an ellipsis (Labels.module.css `.name` has the same number). */
export const NAME_MAX = 180;

/** Wide scripts (CJK, Hangul, kana, full-width forms) take about a whole em per character. */
const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u;
/** Emoji and other pictographs: a little more than an em. */
const PICTO = /\p{Extended_Pictographic}/u;

/**
 * The estimated width of `text` at `px`, by code point: an emoji or a CJK character is one
 * character, not two, and is wider than a Latin letter (SP-11).
 */
export function textWidth(text: string, px: number): number {
  let ems = 0;
  for (const ch of text) {
    if (ch === "‍" || (ch >= "︀" && ch <= "️")) continue; // joiners and variants
    ems += PICTO.test(ch) ? 1.2 : WIDE.test(ch) ? 1 : AVERAGE_ADVANCE;
  }
  return ems * px;
}

export function labelSize(kind: LabelKind, text: string): { width: number; height: number } {
  const width = textWidth(text, FONT_PX[kind]) + PADDING_X * 2;
  return {
    width: Math.ceil(kind === "moon" ? Math.min(width, MOON_TITLE_MAX) : width),
    height: HEIGHT[kind],
  };
}

/** A planet's or the sun's label: its name (cut at NAME_MAX) and the count beside it. */
export function bodyLabelSize(
  kind: "planet" | "sun",
  name: string,
  tail: string,
): { width: number; height: number } {
  const px = FONT_PX[kind];
  const width = Math.min(textWidth(name, px), NAME_MAX) + textWidth(tail, px) + PADDING_X * 2;
  return { width: Math.ceil(width), height: HEIGHT[kind] };
}

// ---- Anchors ----

/** A body a label is pinned to. */
export interface LabelAnchor {
  id: string;
  kind: LabelKind;
  /** The body's centre (world), its radius, and the label's text size. */
  x: number;
  z: number;
  radius: number;
  width: number;
  height: number;
  /** The project whose orbit carries this body round the sun (orbit-motion.ts); null: it stays. */
  orbit?: string | null;
}

/** Where a world point lands on the screen: pixels, and pixels per world unit at that depth. */
export interface Projected {
  x: number;
  y: number;
  scale: number;
}
export type Project = (x: number, y: number, z: number) => Projected | null;

/** The gap between a body's edge and its label, in pixels. */
const GAP = { planet: 6, sun: 6, moon: 4 } as const;

/**
 * The label's box for a body at `p`: planets and the sun below, moons above, centred. A planet's
 * name takes another `side` when placeLabels moved it off the sun's disc or another name: above,
 * or beside the body, centred on its height. `width` and `height` are the label's own.
 */
export function anchorBox(
  anchor: Pick<LabelAnchor, "kind" | "radius" | "width" | "height">,
  p: Projected,
  /** The overview boost (body-scale.ts): the sun and planets are drawn this much larger. */
  boost = 1,
  side: LabelSide = anchor.kind === "moon" ? "above" : "below",
): { x: number; y: number; width: number; height: number } {
  const edge = anchor.radius * (anchor.kind === "moon" ? 1 : boost) * p.scale;
  const gap = GAP[anchor.kind];
  const { width, height } = anchor;
  switch (side) {
    case "above":
      return { x: p.x - width / 2, y: p.y - edge - gap - height, width, height };
    case "right":
      return { x: p.x + edge + gap, y: p.y - height / 2, width, height };
    case "left":
      return { x: p.x - edge - gap - width, y: p.y - height / 2, width, height };
    default:
      return { x: p.x - width / 2, y: p.y + edge + gap, width, height };
  }
}

/**
 * Where a label's node is pinned, and the node's own CSS translate: centred above or below its
 * body, but pinned by its near edge beside it, so the real text width (the box's is an estimate)
 * never pushes a name onto its body.
 */
export function labelPin(
  box: { x: number; y: number; width: number },
  side: LabelSide,
): { x: number; y: number; translate: string } {
  if (side === "right") return { x: box.x, y: box.y, translate: "0 0" };
  if (side === "left") return { x: box.x + box.width, y: box.y, translate: "-100% 0" };
  return { x: box.x + box.width / 2, y: box.y, translate: "-50% 0" };
}

/** Every body's anchor: the sun, each planet, each moon. Built when the scene changes. */
export function buildAnchors(scene: SpaceScene): Map<string, LabelAnchor> {
  const anchors = new Map<string, LabelAnchor>();
  const counts = labelCounts(scene);
  const sun = bodyLabelSize("sun", "About me", labelText("", counts.get("sun")));
  anchors.set(sunLabelId, {
    id: sunLabelId,
    kind: "sun",
    x: 0,
    z: 0,
    radius: scene.sun.radius,
    ...sun,
  });
  for (const p of scene.planets) {
    const id = planetLabelId(p.projectId);
    anchors.set(id, {
      id,
      kind: "planet",
      x: p.x,
      z: p.z,
      orbit: p.projectId,
      radius: p.radius,
      ...bodyLabelSize("planet", p.name, labelText("", counts.get(p.projectId))),
    });
  }
  for (const m of scene.moons) {
    const id = moonLabelId(m.id);
    anchors.set(id, {
      id,
      kind: "moon",
      x: m.x,
      z: m.z,
      orbit: m.projectId,
      radius: m.pinned ? MOON_RADIUS * PINNED_SCALE : MOON_RADIUS,
      ...labelSize("moon", m.title),
    });
  }
  return anchors;
}

// ---- Candidates ----

export interface PlanInput {
  scene: SpaceScene;
  anchors?: Map<string, LabelAnchor>;
  project: Project;
  /** The overview boost (body-scale.ts). */
  boost?: number;
}

/** The labels that may be shown now: the sun and every planet. Bodies behind the camera have none. */
export function planCandidates(input: PlanInput): LabelCandidate[] {
  const { scene, project } = input;
  const anchors = input.anchors ?? buildAnchors(scene);
  const out: LabelCandidate[] = [];

  // About me's name ranks first: ties break by id, where "planet:…" would always beat "sun".
  const add = (anchor: LabelAnchor | undefined) => {
    if (!anchor) return;
    const p = project(anchor.x, 0, anchor.z);
    if (!p) return;
    const box = anchorBox(anchor, p, input.boost);
    const candidate: LabelCandidate = {
      id: anchor.id,
      kind: anchor.kind,
      priority: anchor.kind === "sun" ? 1 : 2,
      ...box,
    };
    if (anchor.kind === "planet") {
      candidate.alternates = (["above", "right", "left"] as const).map((side) => {
        const { x, y } = anchorBox(anchor, p, input.boost, side);
        return { x, y, side };
      });
    }
    out.push(candidate);
  };

  add(anchors.get(sunLabelId));
  for (const planet of scene.planets) add(anchors.get(planetLabelId(planet.projectId)));
  return out;
}

/** Pixels past the sun's drawn edge that a planet's name keeps clear of (less than GAP.sun, so
 * About me's own name, just under the disc, is never blocked). */
const SUN_CLEAR_PX = 4;

/**
 * The sun's drawn disc, as a box no planet's name may cover: a name on the bright disc can't be
 * read (space spec §7.2). Null when the sun is behind the camera.
 */
export function sunObstacle(input: Omit<PlanInput, "anchors">): LabelObstacle | null {
  const p = input.project(0, 0, 0);
  if (!p) return null;
  const r = input.scene.sun.radius * (input.boost ?? 1) * p.scale + SUN_CLEAR_PX;
  return { x: p.x - r, y: p.y - r, width: 2 * r, height: 2 * r };
}

/** The gap between a body's top edge and the hover card above it, in pixels. */
const CARD_GAP = 8;

/**
 * Where the hover card's bottom centre goes for a body at `p`: just above the body's drawn top
 * edge (the sun and planets are drawn `boost` times larger; moons never are).
 */
export function cardPoint(
  anchor: Pick<LabelAnchor, "kind" | "radius"> & { height?: number },
  p: Projected,
  boost = 1,
  /** Where the body's name sits (anchorBox): above it, the card goes above the name. */
  nameSide: LabelSide = "below",
): { x: number; y: number } {
  const edge = anchor.radius * (anchor.kind === "moon" ? 1 : boost) * p.scale;
  const lift =
    nameSide === "above" && anchor.kind !== "moon" ? GAP[anchor.kind] + (anchor.height ?? 0) : 0;
  return { x: p.x, y: p.y - edge - lift - CARD_GAP };
}

/** Just under a body: under its drawn bottom edge, and under its name when the name sits below. */
export function cardBelow(
  anchor: Pick<LabelAnchor, "kind" | "radius"> & { height?: number },
  p: Projected,
  boost = 1,
  nameSide: LabelSide = "below",
): number {
  const edge = anchor.radius * (anchor.kind === "moon" ? 1 : boost) * p.scale;
  const name =
    anchor.kind !== "moon" && nameSide === "below" ? GAP[anchor.kind] + (anchor.height ?? 0) : 0;
  return p.y + edge + name;
}

/** The hover card keeps this far from the window's edges and the chrome. */
const CARD_EDGE = 8;

/**
 * The hover card's bottom centre, kept inside the free part of the window (SP-6): `at` is where it
 * wants to sit (cardPoint), `size` the card's own size, `insets` what the chrome covers at each
 * edge. A card that would leave the top goes below its body instead (`below`: the y just under
 * the body's drawn bottom edge); sideways it slides in. The card is drawn with its bottom centre
 * on the returned point.
 */
export function clampCard(
  at: { x: number; y: number },
  size: { width: number; height: number },
  view: { width: number; height: number },
  insets: { top: number; right: number; bottom: number; left: number },
  below: number,
): { x: number; y: number } {
  const top0 = insets.top + CARD_EDGE;
  const bottom0 = view.height - insets.bottom - CARD_EDGE;
  const left0 = insets.left + CARD_EDGE;
  const right0 = view.width - insets.right - CARD_EDGE;
  let top = at.y - size.height;
  if (top < top0) top = Math.max(top0, below + CARD_GAP);
  top = Math.min(top, bottom0 - size.height);
  top = Math.max(top, top0);
  let left = at.x - size.width / 2;
  left = Math.min(left, right0 - size.width);
  left = Math.max(left, left0);
  return { x: left + size.width / 2, y: top + size.height };
}
