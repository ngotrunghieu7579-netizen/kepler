import { z } from "zod";
import { recordRemovals } from "../db/link-events.js";
import { getMemory } from "../db/memory-rows.js";
import { type Store, writeTx } from "../db/open.js";
import { type OpenReview, openReviews, selectedModel } from "../db/reviews.js";
import { KeplerError } from "../errors.js";
import type { Caller, Memory } from "../types.js";
import { insertLink, mergeMemories } from "./links.js";

export const reviewInput = z.object({
  id: z.string().min(1).describe("Review id returned with the two disputed claims"),
  expected: z.enum(["possible", "confirmed"]).describe("State when the user saw the claims"),
  action: z
    .enum(["confirm", "dismiss", "context", "replace", "merge"])
    .describe("The action the user chose after seeing both claims"),
  reason: z.string().trim().min(1).max(500).describe("The user's reason for this decision"),
  keep: z.string().min(1).optional().describe("Memory id to keep for replace or merge"),
  body: z
    .string()
    .trim()
    .min(1)
    .max(20000)
    .optional()
    .describe("User-approved combined text for merge"),
});
export type ReviewInput = z.input<typeof reviewInput>;

const notify = `(r.state='confirmed' or (r.strong=1 and
 (x.pinned=1 or y.pinned=1 or x.kind in ('decision','preference') or y.kind in ('decision','preference'))))`;
export function reviewCounts({ db }: Store) {
  const counts = db
    .prepare(`select count(*) as total, count(*) filter(where ${notify}) as alerts ${openReviews}`)
    .get() as { total: number; alerts: number };
  return { ...counts, enabled: selectedModel(db) !== "off" };
}
export function reviewPage({ db }: Store, raw: { offset: number; id?: string }) {
  const offset = z.number().int().nonnegative().parse(raw.offset);
  const id = z.string().min(1).optional().parse(raw.id) ?? null;
  const row = db
    .prepare(
      `select r.* ${openReviews} and (? is null or r.id=?) order by (${notify}) desc,r.created desc,r.id limit 1 offset ?`,
    )
    .get(id, id, offset) as OpenReview | undefined;
  if (!row) return null;
  function side(id: string) {
    const memory = getMemory(db, id) as Memory;
    const session = memory.sessionId
      ? (db
          .prepare(
            `select s.title,substr(m.body,1,1000) as summary from session s left join memory m on m.id=s.summary_memory_id and m.archived=0 where s.id=? and s.archived=0`,
          )
          .get(memory.sessionId) as { title: string; summary: string | null } | undefined)
      : undefined;
    return { memory, session };
  }
  const project = db
    .prepare("select p.name from memory m join project p on p.id=m.project_id where m.id=?")
    .pluck()
    .get(row.a) as string | undefined;
  return { row, project: project ?? "General memory", first: side(row.a), second: side(row.b) };
}

export function reviewConflict(store: Store, caller: Caller, raw: ReviewInput) {
  const input = reviewInput.parse(raw);
  if (caller === "summarizer")
    throw new KeplerError("invalid", "Only the user can decide a conflict.");
  return writeTx(store, () => {
    const db = store.db;
    const r = db.prepare(`select r.* ${openReviews} and r.id=?`).get(input.id) as
      | OpenReview
      | undefined;
    if (!r || r.state !== input.expected)
      throw new KeplerError(
        "changed_elsewhere",
        "This review changed. Read both memories again before deciding.",
      );
    const { action, reason, keep, body } = input;
    if (action === "confirm" && r.state === "confirmed")
      throw new KeplerError("invalid", "This conflict is already confirmed.");
    const chooses = action === "replace" || action === "merge";
    if (chooses ? keep !== r.a && keep !== r.b : keep !== undefined)
      throw new KeplerError(
        "invalid",
        "Choose one of these two memories only when replacing or merging.",
      );
    if (action === "merge" && !body)
      throw new KeplerError("invalid", "A merge requires the combined text approved by the user.");
    if (body !== undefined && action !== "merge")
      throw new KeplerError("invalid", "Combined text is only used for a merge.");
    const state = {
      confirm: "confirmed",
      dismiss: "dismissed",
      context: "context",
      replace: "replaced",
      merge: "merged",
    }[action];
    const at = new Date().toISOString();
    db.prepare("insert into conflict_action(review,action,caller,reason,at) values(?,?,?,?,?)").run(
      r.id,
      keep ? `${action} into ${keep}` : action,
      caller,
      reason,
      at,
    );
    if (action === "confirm") insertLink(db, caller, r.a, r.b, "conflicts_with", true);
    else if (r.state === "confirmed") {
      const where = "from_id=? and to_id=? and kind='conflicts_with'";
      recordRemovals(
        db,
        db
          .prepare(`select from_id, to_id, to_type, kind from link where ${where}`)
          .all(r.a, r.b) as unknown as {
          from_id: string;
          to_id: string;
          to_type: string;
          kind: string;
        }[],
        caller,
        reason,
      );
      db.prepare(`delete from link where ${where}`).run(r.a, r.b);
    }
    db.prepare("update conflict_review set state=? where id=?").run(state, r.id);
    if (keep) {
      const other = keep === r.a ? r.b : r.a;
      if (action === "merge") mergeMemories(store, caller, { keep, other, body, reason }, true);
      else insertLink(db, caller, keep, other, "supersedes", true);
    }
    // Other clients may have either history open even when no text or link changed.
    db.prepare(
      "insert into change_log(tbl,row_id,op) values ('memory',?,'update'),('memory',?,'update')",
    ).run(r.a, r.b);
    return { id: r.id, state, reason, caller, at };
  });
}
