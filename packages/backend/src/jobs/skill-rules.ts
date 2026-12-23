// When the skill jobs may run. The kick, the worker's drain and the review handler all ask here, so
// a skill job that can't run never starts a worker (the host kicks every 2 s) and is never claimed
// just to find that out.
import { overDailyLimit } from "../ai/limits.js";
import { readConfig } from "../config.js";
import type { Db } from "../db/connection.js";
import { getMeta, setMeta } from "../db/meta.js";
import type { Store } from "../db/open.js";
import { embedderAvailable } from "../embed/model.js";
import type { JobKind } from "./queue.js";
import { claudeNotReadyUntil, summariesPaused } from "./state.js";

/** `<UTC day> <count>`: how many skill reviews ran that day. */
const REVIEWS_KEY = "skill_reviews_day";

const utcDay = (now: Date): string => now.toISOString().slice(0, 10);

/** How many skill reviews ran today (UTC). */
export function reviewsToday(db: Db, now: Date = new Date()): number {
  const raw = getMeta(db, REVIEWS_KEY) ?? "";
  const [day, count] = raw.split(" ");
  const n = Number(count);
  return day === utcDay(now) && Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/** Counts one review run against today's cap. Call inside the caller's writeTx. */
export function countReview(db: Db, now: Date = new Date()): void {
  setMeta(db, REVIEWS_KEY, `${utcDay(now)} ${reviewsToday(db, now) + 1}`);
}

export type ReviewBlock = "off" | "paused" | "not_ready" | "cap" | "daily_limit";

/**
 * Why a skill review can't run now, or null when it can: turned off in config.json, summaries
 * paused (the same switch stops every AI call the user didn't start), the AI not ready, the reviews'
 * own cap reached, or the limit on all maintenance calls.
 */
export function reviewBlocked(store: Store, now: Date = new Date()): ReviewBlock | null {
  const config = readConfig(store.dataDir).skills;
  if (!config.haikuReview) return "off";
  if (summariesPaused(store.db)) return "paused";
  if (claudeNotReadyUntil(store.db, now)) return "not_ready";
  if (reviewsToday(store.db, now) >= config.reviewsPerDay) return "cap";
  if (overDailyLimit(store, now)) return "daily_limit";
  return null;
}

/** The skill job kinds that can't run now: embed_skill without the model, review_skill when blocked. */
export function blockedSkillKinds(store: Store, now: Date = new Date()): JobKind[] {
  const out: JobKind[] = [];
  if (!embedderAvailable(store.dataDir)) out.push("embed_skill");
  if (reviewBlocked(store, now) !== null) out.push("review_skill");
  return out;
}
