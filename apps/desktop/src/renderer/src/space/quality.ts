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
 * on-demand frames stop when nothing moves, so the next one's delta holds the whole pause. A frame
 * the one before it asked for (the space was moving) is never idle, however long (SP-14).
 */
export const IDLE_GAP_MS = 250;

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
};

/** The slowest display Auto expects, Hz: a window of slower frames is the machine, not the display. */
export const SLOWEST_DISPLAY_HZ = 48;
/** A window is slow when its median is this much over the display's own frame interval. */
export const SLOW_FACTOR = 1.15;

/**
 * The display's frame interval (ms) as these frames show it: their fastest tenth, as frames are
 * drawn on the display's beat or a whole number of beats late. Never slower than a 48 Hz display.
 */
export function refreshInterval(frameMs: number[]): number {
  const sorted = [...frameMs].sort((a, b) => a - b);
  const fast = sorted[Math.floor(sorted.length / 10)] ?? 1000 / 60;
  return Math.min(Math.max(fast, 1000 / 240), 1000 / SLOWEST_DISPLAY_HZ);
}

/**
 * The tier Auto should use after these frame times (ms, newest last). It steps down one tier when
 * the median of the last 60 is over 20 ms and over the display's own interval by more than its
 * jitter, so a 48 or 50 Hz display drawing on every beat is never judged slow (SP-14). It never
 * steps up within a session. Fewer than 60 frames are too few to judge.
 */
export function pickTier(frameMs: number[], current: Tier): Tier {
  if (frameMs.length < WINDOW) return current;
  const window = frameMs.slice(-WINDOW);
  const limit = Math.max(SLOW_MEDIAN_MS, refreshInterval(window) * SLOW_FACTOR);
  if (median(window) <= limit) return current;
  return ORDER[Math.min(ORDER.indexOf(current) + 1, ORDER.length - 1)] as Tier;
}

/** The tier in effect: a manual setting is never overridden; Auto uses what it picked. */
export function effectiveTier(setting: QualitySetting, picked: Tier): Tier {
  return setting === "auto" ? picked : setting;
}

/**
 * Whether Auto measures under this stored setting. A setting not read (yet, or ever: the read
 * failed) is drawn as Auto, so Auto measures then too (SP-15).
 */
export const autoMeasures = (setting: QualitySetting | null): boolean =>
  setting === null || setting === "auto";

/**
 * Whether the WebGL renderer's name is a software one (SwiftShader, Microsoft Basic Render,
 * llvmpipe and the like): the space then starts on Low under Auto (SP-16).
 */
export function isSoftwareRenderer(name: string): boolean {
  return /swiftshader|basic render|llvmpipe|softpipe|software/i.test(name);
}

/**
 * Collects the frame times of frames that were drawn anyway (a glide, the opening, input) into
 * windows of 60. Each window is handed over whole and the next starts empty, so after a step
 * down Auto judges the new tier on fresh frames, not on the old tier's.
 */
export interface FrameMeter {
  /**
   * One frame took `ms`; `asksForNext`: this frame asked for the next one at once (the space is
   * moving), so the next frame's time is drawing time, not a pause. Returns the full window when
   * this frame completes one, else null.
   */
  push(ms: number, asksForNext?: boolean): number[] | null;
  /** Throws the partial window away (the setting changed, so those frames mean nothing). */
  reset(): void;
}

export function createFrameMeter(): FrameMeter {
  let frames: number[] = [];
  let asked = false;
  return {
    push(ms, asksForNext = false) {
      const chained = asked;
      asked = asksForNext;
      // An idle gap is not a frame; a non-positive time is a clock hiccup.
      if (!(ms > 0) || (!chained && ms > IDLE_GAP_MS)) return null;
      frames.push(ms);
      if (frames.length < WINDOW) return null;
      const full = frames;
      frames = [];
      return full;
    },
    reset() {
      frames = [];
      asked = false;
    },
  };
}
