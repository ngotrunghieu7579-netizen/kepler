// The skill jobs: `embed_skill` (local model: vector and category) and `review_skill` (the chosen
// AI model, for the uncertain few). Both re-check the skill before writing, so a stale job writes nothing.
import { ask as askAi } from "../ai/ask.js";
import { localDay } from "../ai/limits.js";
import { waitOrThrow } from "../ai/outcome.js";
import type { Ask } from "../ai/types.js";
import { type Store, writeTx } from "../db/open.js";
import { getSkill, type SkillRow } from "../db/skill-rows.js";
import { embed, embedderAvailable } from "../embed/model.js";
import { countReview, reviewBlocked } from "../jobs/skill-rules.js";
import { claudeNotReadyUntil } from "../jobs/state.js";
import type { JobHandler } from "../jobs/worker.js";
import { appendLog } from "../logs.js";
import {
  anchorVectors,
  applyModelCategory,
  applyReviewCategory,
  classifyVector,
  markReviewed,
  skillEmbedText,
  skillKeywordText,
} from "./classify.js";
import { parseReview, reviewInput } from "./review-claude.js";

const vec = (v: Float32Array): Buffer => Buffer.from(v.buffer, v.byteOffset, v.byteLength);

/** The text the job read is still the skill's text (name and description are embedded too). */
const sameText = (a: SkillRow, b: SkillRow): boolean =>
  a.content_hash === b.content_hash && a.name === b.name && a.description === b.description;

function skillIdOf(payload: unknown): string {
  const id = (payload as { skillId?: unknown } | null)?.skillId;
  if (typeof id !== "string" || id === "") throw new Error("skill job has no skillId.");
  return id;
}

export const embedSkill: JobHandler = async (store, payload) => {
  const skillId = skillIdOf(payload);
  const skill = getSkill(store.db, skillId);
  if (!skill) return "done"; // deleted: its vector went with it, by trigger
  if (!embedderAvailable(store.dataDir)) return "wait";
  const anchors = await anchorVectors(store);
  const [v] = await embed(store.dataDir, [skillEmbedText(skill)], "passage");
  const result = classifyVector(v as Float32Array, anchors, skillKeywordText(skill));
  const rowid = (
    store.db.prepare("select rowid from skill where id = ?").get(skillId) as
      | { rowid: number }
      | undefined
  )?.rowid;
  writeTx(store, () => {
    // The text may have changed while embedding: a newer job is queued then, so write nothing.
    const now = getSkill(store.db, skillId);
    if (!now || rowid === undefined || !sameText(now, skill)) return;
    // vec0 takes rowids as BigInt and has no reliable upsert: delete, then insert.
    store.db.prepare("delete from skill_vec where rowid = ?").run(BigInt(rowid));
    store.db
      .prepare("insert into skill_vec (rowid, embedding) values (?, ?)")
      .run(BigInt(rowid), vec(v as Float32Array));
    applyModelCategory(store.db, store.dataDir, now, result);
  });
  return "done";
};

export interface ReviewHandlerOptions {
  ask?: Ask;
  now?: () => Date;
}

const nextUtcDay = (now: Date): Date =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));

/**
 * The `review_skill` handler. "done" when reviewed, stale or not needed (a bad answer included:
 * the text is marked as read, so it is never sent again); a wait while the AI isn't ready or a
 * daily cap is reached; throws when the call itself failed (a counted attempt).
 */
export function reviewSkillHandler(options: ReviewHandlerOptions = {}): JobHandler {
  const clock = options.now ?? (() => new Date());
  const ask = options.ask ?? askAi;
  return async (store: Store, payload) => {
    const skillId = skillIdOf(payload);
    const contentHash = (payload as { contentHash?: unknown }).contentHash;
    const log = (line: string) =>
      appendLog(store.dataDir, "skills.log", `review skill=${skillId} ${line}`);
    const skill = getSkill(store.db, skillId);
    if (!skill || skill.content_hash !== contentHash) return "done"; // stale: a newer embed decides
    if (skill.category_source === "user" || skill.reviewed_hash === skill.content_hash)
      return "done";

    const now = clock();
    switch (reviewBlocked(store, now)) {
      case "off":
        return "done"; // turned off: the model's guess stays
      case "paused":
        return "wait";
      case "not_ready":
        return {
          waitUntil: claudeNotReadyUntil(store.db, now) ?? new Date(now.getTime() + 60_000),
        };
      case "cap":
        return { waitUntil: nextUtcDay(now) };
      case "daily_limit":
        return { waitUntil: localDay(now, 1) };
      default:
    }

    const result = await ask(store, reviewInput(skill));
    if (result.kind === "not_ready") return waitOrThrow(result);
    // A call was made: it counts against today's cap, whatever came back.
    writeTx(store, () => countReview(store.db, clock()));
    if (result.kind === "failed") return waitOrThrow(result);

    const review =
      result.kind === "ok" ? parseReview(result.reply) : { ok: false as const, why: result.kind };
    log(review.ok ? "reviewed" : `unusable answer: ${review.why}`);
    writeTx(store, () => {
      const current = getSkill(store.db, skillId);
      if (!current || current.content_hash !== skill.content_hash) return; // changed meanwhile
      if (review.ok) applyReviewCategory(store.db, current, review);
      else markReviewed(store.db, skillId, current.content_hash);
    });
    return "done";
  };
}

export const skillHandlers = {
  embed_skill: embedSkill,
  review_skill: reviewSkillHandler(),
};
