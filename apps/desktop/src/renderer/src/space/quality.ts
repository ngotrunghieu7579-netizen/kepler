// The space's quality tiers (space spec §11). What each tier draws, how Auto picks one from the
// frames the space draws anyway, and which tier is in effect. Pure: the store that shares the
// choice with Settings is quality-store.ts.

export type Tier = "high" | "balanced" | "low";

/** What the setting can be: a tier, or Auto, which picks one. The same type the main process stores. */
export type QualitySetting = "auto" | Tier;

export interface TierSpec {
  /** Texture edge in pixels: the planets load their surfaces at this size. */
  textureSize: 2048 | 1024;
  /** What shadow-tiers.ts mounts: the sun's soft shadows, a contact shadow, or none. */
  shadows: "soft" | "contact" | "none";
  /** Ambient occlusion (High only, Builder): not drawn yet. */
  ao: boolean;
  /** The Canvas's pixel ratio range, clamped against the display's. Applied now. */
  dpr: [number, number];
}

export const TIERS: Record<Tier, TierSpec> = {
  high: { textureSize: 2048, shadows: "soft", ao: true, dpr: [1, 2] },
  // The ratio steps down with the tier: a scene is fill-rate bound long before it is vertex bound.
  balanced: { textureSize: 1024, shadows: "contact", ao: false, dpr: [1, 1.5] },
  low: { textureSize: 1024, shadows: "none", ao: false, dpr: [1, 1] },
};

/** From best to cheapest: Auto only ever moves to the right. */
const ORDER: readonly Tier[] = ["high", "balanced", "low"];

/** Frames judged together. */
export const WINDOW = 60;
/** Over this median frame time (ms) the window is too slow: a 50 Hz draw. */
export const SLOW_MEDIAN_MS = 20;
/**
 * A gap longer than this (ms) between two frames is the space sitting idle, not a slow frame:
 * on-demand frames stop when nothing moves, so the next one's delta holds the whole pause.
 */
export const IDLE_GAP_MS = 250;

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
};

/**
 * The tier Auto should use after these frame times (ms, newest last). It steps down one tier when
 * the median of the last 60 is over 20 ms, and never steps up within a session. Fewer than 60
 * frames are too few to judge.
 */
export function pickTier(frameMs: number[], current: Tier): Tier {
  if (frameMs.length < WINDOW) return current;
  if (median(frameMs.slice(-WINDOW)) <= SLOW_MEDIAN_MS) return current;
  return ORDER[Math.min(ORDER.indexOf(current) + 1, ORDER.length - 1)] as Tier;
}

/** The tier in effect: a manual setting is never overridden; Auto uses what it picked. */
export function effectiveTier(setting: QualitySetting, picked: Tier): Tier {
  return setting === "auto" ? picked : setting;
}

/**
 * Collects the frame times of frames that were drawn anyway (a glide, the opening, input) into
 * windows of 60. Each window is handed over whole and the next starts empty, so after a step
 * down Auto judges the new tier on fresh frames, not on the old tier's.
 */
export interface FrameMeter {
  /** One frame took `ms`. Returns the full window when this frame completes one, else null. */
  push(ms: number): number[] | null;
  /** Throws the partial window away (the setting changed, so those frames mean nothing). */
  reset(): void;
}

export function createFrameMeter(): FrameMeter {
  let frames: number[] = [];
  return {
    push(ms) {
      // An idle gap is not a frame; a non-positive time is a clock hiccup.
      if (!(ms > 0) || ms > IDLE_GAP_MS) return null;
      frames.push(ms);
      if (frames.length < WINDOW) return null;
      const full = frames;
      frames = [];
      return full;
    },
    reset() {
      frames = [];
    },
  };
}
