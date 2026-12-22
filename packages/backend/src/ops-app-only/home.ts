// What the desktop's Home screen reads and decides. App-only: agents keep memory_review, which never
// archives and never sees an AI suggestion.
import { z } from "zod";
import type { Db } from "../db/connection.js";
import { snippetOf } from "../db/fold.js";
import { recordRemovals } from "../db/link-events.js";
import { getMemory } from "../db/memory-rows.js";
import { type Store, writeTx } from "../db/open.js";
import { eligible, openReviews, revision } from "../db/reviews.js";
import { KeplerError } from "../errors.js";
import { applyMemoryUpdate, type MemoryListRow } from "../ops/memory.js";
import { reviewConflict, reviewPage } from "../ops/reviews.js";
import { insertLink } from "../references/link-write.js";

/** The most rows Home is sent with their text. The day counts are never cut. */
export const HOME_ROWS = 200;

const homeInput = z.object({
  /** The start of the chart's first day, in the user's own time zone. */
  since: z.iso.datetime(),
});
export type HomeFeedInput = z.input<typeof homeInput>;

export interface HomeFeed {
  /** The newest notes, by when they were saved. */
  recent: Omit<MemoryListRow, "topic">[];
  /** Every note saved since `since`, to count per day and project. */
  saved: { projectId: string | null; createdAt: string }[];
}

/**
 * Notes only: no session summaries, nothing archived, replaced or in an archived project, so the
 * chart, the day counts and the list always agree.
 */
export function homeFeed({ db }: Store, raw: HomeFeedInput): HomeFeed {
  const { since } = homeInput.parse(raw);
  const recent = db
    .prepare(
      `select m.id, m.title, substr(m.body, 1, 400) as head, m.kind, m.project_id as projectId, m.source,
              m.session_id as sessionId, m.pinned, m.created_at as createdAt, m.updated_at as updatedAt
       from memory m where ${eligible("m")} order by m.created_at desc, m.rowid desc limit ?`,
    )
    .all(HOME_ROWS) as (Omit<MemoryListRow, "snippet" | "pinned" | "archived"> & {
    head: string;
    pinned: 0 | 1;
  })[];
  const saved = db
    .prepare(
      `select m.project_id as projectId, m.created_at as createdAt from memory m
       where ${eligible("m")} and m.created_at >= ?`,
    )
    .all(new Date(since).toISOString()) as HomeFeed["saved"];
  return {
    recent: recent.map(({ head, pinned, ...row }) => ({
      ...row,
      snippet: snippetOf(head),
      pinned: pinned === 1,
      archived: false,
    })),
    saved,
  };
}

const questionInput = z.object({
  /** Questions the user put off. */
  skip: z.array(z.string().min(1)).max(500).default([]),
});
export type HomeQuestionInput = z.input<typeof questionInput>;

/**
 * One real disagreement to ask about, or null. Notes the AI only calls duplicates or out of date are
 * not questions: they stay in the review window. The project worked in last comes first.
 */
export function homeQuestion(store: Store, raw: HomeQuestionInput) {
  const { skip } = questionInput.parse(raw);
  const id = store.db
    .prepare(
      `select r.id ${openReviews}
         and (r.state='confirmed' or r.model!='ai' or r.verdict='conflict')
         and r.id not in (select value from json_each(?))
       order by (r.state='confirmed') desc,
         coalesce((select max(s.started_at) from session s where s.project_id=x.project_id),'') desc,
         r.strong desc, r.created desc, r.id limit 1`,
    )
    .pluck()
    .get(JSON.stringify(skip)) as string | undefined;
  return id ? reviewPage(store, { offset: 0, id }) : null;
}

const state = z.enum(["possible", "confirmed"]);
const answerInput = z.object({
  id: z.string().min(1),
  /** The state the user saw. */
  expected: state,
  /** The note that is right, or null when both are. */
  keep: z.string().min(1).nullable(),
});
export type AnswerQuestionInput = z.input<typeof answerInput>;

const undoInput = z.object({
  id: z.string().min(1),
  archived: z.string().min(1).nullable(),
  reviews: z.array(z.object({ id: z.string().min(1), state })).max(1000),
});
/** What undoAnswer needs to put an answer back. */
export type AnswerUndo = z.output<typeof undoInput>;

/**
 * Settles a question. The note that is not kept is replaced and archived: left active, it would only
 * confuse (the user's decision, 2026-12-22). `Both are true` keeps the two as they are.
 */
export function answerQuestion(store: Store, raw: AnswerQuestionInput): AnswerUndo {
  const { id, expected, keep } = answerInput.parse(raw);
  return writeTx(store, () => {
    const { db } = store;
    const pair = db.prepare("select a,b from conflict_review where id=?").get(id) as
      | { a: string; b: string }
      | undefined;
    const other = keep && pair ? (keep === pair.a ? pair.b : pair.a) : null;
    // Archiving closes every other question about that note too, so Undo has to bring them back.
    const others = other
      ? (db
          .prepare(
            "select id,state from conflict_review where id!=? and state in ('possible','confirmed') and (a=? or b=?)",
          )
          .all(id, other, other) as AnswerUndo["reviews"])
      : [];
    const { reason } = reviewConflict(
      store,
      "user",
      keep ? { id, expected, action: "replace", keep } : { id, expected, action: "context" },
    );
    if (other) applyMemoryUpdate(db, "user", other, { archived: true }, reason, true);
    return { id, archived: other, reviews: [{ id, state: expected }, ...others] };
  });
}

/** Puts an answer back: the note, its links and every question the answer closed. */
export function undoAnswer(store: Store, raw: AnswerUndo): { id: string } {
  const { id, archived, reviews } = undoInput.parse(raw);
  return writeTx(store, () => {
    const { db } = store;
    const row = db.prepare("select a,b,state from conflict_review where id=?").get(id) as
      | { a: string; b: string; state: string }
      | undefined;
    const note = archived ? getMemory(db, archived) : null;
    if (
      !row ||
      row.state !== (archived ? "replaced" : "context") ||
      (archived && archived !== row.a && archived !== row.b) ||
      (archived && !note?.archived)
    )
      throw new KeplerError("changed_elsewhere", "It was changed again since.");
    if (archived) {
      const keep = archived === row.a ? row.b : row.a;
      removeLink(db, keep, archived, "supersedes");
      // First the note: a change to it closes its open questions (0011's review_version).
      applyMemoryUpdate(db, "user", archived, { archived: false }, "undo", true);
    }
    for (const review of reviews) reopen(db, review, review.id === id ? row.state : "stale");
    db.prepare(
      "insert into conflict_action(review,action,caller,reason,at) values(?,'undo','user','undo',?)",
    ).run(id, new Date().toISOString());
    db.prepare(
      "insert into change_log(tbl,row_id,op) values ('memory',?,'update'),('memory',?,'update')",
    ).run(row.a, row.b);
    return { id };
  });
}

/** Opens a closed question at the notes' present revisions, so the pair is not compared again. */
function reopen(db: Db, review: AnswerUndo["reviews"][number], from: string): void {
  const now = db
    .prepare(
      `select r.a, r.b, ${revision("x")} as av, ${revision("y")} as bv
       from conflict_review r join memory x on x.id=r.a join memory y on y.id=r.b
       where r.id=? and r.state=?`,
    )
    .get(review.id, from) as { a: string; b: string; av: number; bv: number } | undefined;
  if (!now) return;
  // One open question per pair and revision (0011's pending_pair): a newer one already asks it.
  const taken = db
    .prepare(
      `select 1 from conflict_review where id!=? and a=? and b=? and av=? and bv=?
         and state in ('possible','confirmed','context','dismissed')`,
    )
    .get(review.id, now.a, now.b, now.av, now.bv);
  if (taken) return;
  db.prepare("update conflict_review set state=?, av=?, bv=? where id=?").run(
    review.state,
    now.av,
    now.bv,
    review.id,
  );
  if (review.state === "confirmed") insertLink(db, "user", now.a, now.b, "conflicts_with", true);
}

function removeLink(db: Db, from: string, to: string, kind: string): void {
  const where = "from_id=? and to_id=? and kind=?";
  const rows = db
    .prepare(`select from_id, to_id, to_type, kind from link where ${where}`)
    .all(from, to, kind) as { from_id: string; to_id: string; to_type: string; kind: string }[];
  recordRemovals(db, rows, "user", "undo");
  db.prepare(`delete from link where ${where}`).run(from, to, kind);
}
