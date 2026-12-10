// The planet system's geometry (space spec §4). Pure: no database. One orbit per project, the
// oldest closest to the sun; planet size in six tiers by memory count; moons in tidy rings by kind
// around their body. The sun's radius is 1, the unit of every distance here.
import type { MemoryKind } from "../types.js";
import { fnv1a32 } from "./hash.js";

export type Band = { inner: number; outer: number };

/** A planet moves up a tier at these memory counts (session summaries not counted). */
export const TIER_EDGES = [3, 10, 25, 60, 150] as const;
/**
 * Planet radius per tier. All well under the sun's 1: the sun is always the biggest body, by far.
 * The prototype's proportions (Agreed 2026-12-07): 0.18 + 0.026 × √(memories) at each tier's edge.
 */
export const TIER_RADII = [0.2, 0.23, 0.265, 0.31, 0.365, 0.45] as const;
export type Tier = 0 | 1 | 2 | 3 | 4 | 5;

/** The planet's tier, 0 to 5, from its memory count. */
export function tierOf(memoryCount: number): Tier {
  let tier = 0;
  for (const edge of TIER_EDGES) if (memoryCount >= edge) tier++;
  return tier as Tier;
}

export const planetRadius = (memoryCount: number): number => TIER_RADII[tierOf(memoryCount)];

/** Moon rings from the body outward, and the side list's sections top down: one order. */
export const RING_ORDER = ["pinned", "decision", "fact", "preference", "event", "note"] as const;
export type RingKind = (typeof RING_ORDER)[number];

/** The ring a memory sits in: Pinned if pinned, else its kind's. */
export const ringKindOf = (m: { kind: MemoryKind; pinned: boolean }): RingKind =>
  m.pinned ? "pinned" : (m.kind as Exclude<MemoryKind, "session_summary">);

// The rings are packed close round their body, so a planet with its moons reads as one small
// world and the orbits stay close to the sun, as in the prototype (Agreed 2026-12-07).

/** The first ring sits at this many times a planet's radius from its centre (the prototype's 1.9). */
const FIRST_ROW_SCALE = 1.9;
/** The sun's first ring: close in, as in the prototype (Agreed 2026-12-07). */
export const SUN_FIRST_ROW = 1.32;
/** Arc length per moon along a ring. */
const PITCH = 0.08;
/** Distance between two rows of one kind. */
export const ROW_STEP = 0.05;
/** Extra distance before the next kind's first row, so each kind reads as its own ring. */
export const KIND_GAP = 0.025;
/**
 * Each moon is nudged off its exact place, by a fixed amount from its id, so a ring reads as a
 * loose belt rather than a grid: up to this far in or out, and up to this share of its spacing
 * along the ring. Small enough that neighbours never touch and rows never merge.
 */
export const DRIFT_RADIAL = 0.005;
export const DRIFT_ALONG = 0.2;
/** A band reaches this far past its outermost ring: a pinned moon's half-width, a hair, and the drift. */
const BAND_CLEAR = 0.04 + DRIFT_RADIAL;

/** A fixed number in [-1, 1) from an id and a salt: the same every time. */
const wobble = (id: string, salt: string): number => fnv1a32(`${salt}:${id}`) / 2147483648 - 1;
/** Each kind's rows start this much further round than the kind inside, so kinds don't line up. */
const KIND_TWIST = 0.618;

export interface RingMoonInput {
  id: string;
  kind: MemoryKind;
  pinned: boolean;
  createdAt: string;
}

export interface RingPlace {
  id: string;
  /** 0 is the innermost ring of the body. */
  ring: number;
  ringKind: RingKind;
  /** Place along the ring, 0 to slots - 1, oldest first. */
  slot: number;
  slots: number;
  /** The row's distance from the body's centre. */
  distance: number;
  /** The slot's angle round the row. */
  angle: number;
  /** Where the moon actually sits: the row and slot, nudged by its drift. */
  at: { distance: number; angle: number };
}

/** How many moons fit in a ring at `distance`. */
export const ringCapacity = (distance: number): number =>
  Math.max(1, Math.floor((2 * Math.PI * distance) / PITCH));

/**
 * Lays a body's moons in rings by kind: Pinned innermost, then decisions, facts, preferences,
 * events and notes. A kind with no moons takes no ring; one with more than fit spills into further
 * rings of its own. Within a ring, oldest first, spread evenly. `firstRow` is the first ring's
 * distance from the centre; the band runs from just inside it to just past the last ring (a body
 * with no moons has the band `{radius, radius}`).
 */
export function kindRings(
  bodyRadius: number,
  moons: readonly RingMoonInput[],
  firstRow = bodyRadius * FIRST_ROW_SCALE,
): { places: RingPlace[]; band: Band } {
  const byKind = new Map<RingKind, RingMoonInput[]>();
  for (const m of moons) {
    if (m.kind === "session_summary") continue;
    const k = ringKindOf(m);
    let list = byKind.get(k);
    if (!list) {
      list = [];
      byKind.set(k, list);
    }
    list.push(m);
  }
  const places: RingPlace[] = [];
  let ring = 0;
  let distance = firstRow;
  let kinds = 0;
  for (const kind of RING_ORDER) {
    const list = byKind.get(kind);
    if (!list) continue;
    if (kinds > 0) distance += ROW_STEP + KIND_GAP;
    list.sort((a, b) =>
      a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1,
    );
    let start = 0;
    let row = 0;
    while (start < list.length) {
      if (row > 0) distance += ROW_STEP;
      const slots = Math.min(ringCapacity(distance), list.length - start);
      // Every other row of a kind sits half a place round: a tidy brick pattern, not a spiral.
      const twist = kinds * KIND_TWIST + ((row % 2) * Math.PI) / slots;
      for (let slot = 0; slot < slots; slot++) {
        const m = list[start + slot] as RingMoonInput;
        const angle = twist + (2 * Math.PI * slot) / slots;
        places.push({
          id: m.id,
          ring,
          ringKind: kind,
          slot,
          slots,
          distance,
          angle,
          at: {
            distance: distance + DRIFT_RADIAL * wobble(m.id, "r"),
            angle: angle + ((DRIFT_ALONG * 2 * Math.PI) / Math.max(slots, 1)) * wobble(m.id, "a"),
          },
        });
      }
      start += slots;
      ring++;
      row++;
    }
    kinds++;
  }
  if (ring === 0) return { places, band: { inner: bodyRadius, outer: bodyRadius } };
  return {
    places,
    band: { inner: firstRow - BAND_CLEAR, outer: distance + BAND_CLEAR },
  };
}

/** The first orbit is never closer than this. */
export const FIRST_ORBIT_MIN = 2.43;
/** Two orbits are never closer than this. */
export const ORBIT_STEP_MIN = 1.08;
/** Clear space kept between two neighbours' bands, and between the sun's band and the first. */
export const ORBIT_GAP = 0.05;

/**
 * Orbit radii for bodies in orbit order (oldest project first), each given by its band's outer
 * edge from its own centre. Neighbours are radially apart by both band edges plus a gap, so no two
 * bands touch at any angle. `extent` is the farthest band edge from the sun.
 */
export function orbitRadii(
  sunOuter: number,
  bands: readonly number[],
): { radii: number[]; extent: number } {
  const radii: number[] = [];
  let prev: { r: number; b: number } | undefined;
  for (const b of bands) {
    const r = prev
      ? Math.max(prev.r + ORBIT_STEP_MIN, prev.r + prev.b + b + ORBIT_GAP)
      : Math.max(FIRST_ORBIT_MIN, sunOuter + b + ORBIT_GAP);
    radii.push(r);
    prev = { r, b };
  }
  return { radii, extent: prev ? Math.max(sunOuter, prev.r + prev.b) : sunOuter };
}
