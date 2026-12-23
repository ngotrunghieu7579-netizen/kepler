// Links between memories, and from memories to sessions and documents. The link table holds
// what is live now; link_event (db/link-events.ts) logs every link added or removed, stamped with
// the versions involved. Each path here logs its removal before it deletes, so the database's
// backstop trigger only speaks for deletes made elsewhere.
// `conflicts_with` is symmetric and joins two memories only: it is stored once, with the smaller
// id as `from_id`, so the primary key can't hold both A→B and B→A.

import { z } from "zod";
import type { Db } from "../db/connection.js";
import { failedMark } from "../db/failures.js";
import { lastAddition, recordLinkEvent, recordRemovals } from "../db/link-events.js";
import { carryFiles, forgetFile } from "../db/memory-files.js";
import { getMemory } from "../db/memory-rows.js";
import { type Store, writeTx } from "../db/open.js";
import { protectDispute } from "../db/reviews.js";
import { hasLiveReplacer } from "../db/supersedes.js";
import { carryTopics } from "../db/topics.js";
import { KeplerError } from "../errors.js";
import { linkKindSchema } from "../references/link-kinds.js";
import { insertLink } from "../references/link-write.js";
import { goneTitle, targetOf } from "../references/targets.js";
import type { Caller, LinkKind, LinkView, Memory } from "../types.js";
import { applyMemoryUpdate } from "./memory.js";

type LinkTarget = LinkView["type"];

export { insertLink };

interface LinkRow {
  from_id: string;
  to_id: string;
  to_type: LinkTarget;
  kind: LinkKind;
}

/** All links of a memory, outgoing first, each with the other end's title. */
export function listLinks(db: Db, memoryId: string): LinkView[] {
  const out = db
    .prepare("select from_id, to_id, to_type, kind from link where from_id = ? order by rowid")
    .all(memoryId) as unknown as LinkRow[];
  const incoming = db
    .prepare("select from_id, to_id, to_type, kind from link where to_id = ? order by rowid")
    .all(memoryId) as unknown as LinkRow[];
  const views: LinkView[] = [];
  for (const r of out) {
    views.push({
      direction: "out",
      kind: r.kind,
      id: r.to_id,
      type: r.to_type,
      title: targetOf(db, r.to_id)?.title ?? goneTitle(r.to_type),
      ...failedMark(db, r.to_id),
    });
  }
  for (const r of incoming) {
    views.push({
      // A conflict has no direction: it reads as outgoing from both ends.
      direction: r.kind === "conflicts_with" ? "out" : "in",
      kind: r.kind,
      id: r.from_id,
      type: "memory",
      title: targetOf(db, r.from_id)?.title ?? goneTitle("memory"),
      ...failedMark(db, r.from_id),
    });
  }
  return views;
}

const id = z.string().trim().min(1);

export const linkInput = z.object({
  from: id.describe("The id of the memory the link starts from"),
  to: id.describe(
    "The id of the memory, session, document, handoff, skill or attachment it points to",
  ),
  kind: linkKindSchema,
  expected: z
    .object({ projectId: id.nullable(), from: z.int().positive(), to: z.int().positive() })
    .optional()
    .describe(
      "For a suggested link, verify both current memory versions and project before confirming.",
    ),
});
export type LinkMemoriesInput = z.input<typeof linkInput>;

export function linkMemories(store: Store, caller: Caller, raw: LinkMemoriesInput): LinkView {
  const { from, to, kind, expected } = linkInput.parse(raw);
  return writeTx(store, () => {
    if (expected) {
      const db = store.db;
      const version = db
        .prepare(`select max(v.version) from memory m join memory_version v on m.id=v.memory_id
        left join project p on p.id=m.project_id where m.id=? and m.project_id is ? and m.archived=0
        and coalesce(p.archived,0)=0 and m.kind!='session_summary' and not ${hasLiveReplacer("m")}`)
        .pluck();
      if (
        !["related", "depends_on", "supports"].includes(kind) ||
        version.get(from, expected.projectId) !== expected.from ||
        version.get(to, expected.projectId) !== expected.to ||
        db
          .prepare("select 1 from link where (from_id=? and to_id=?) or (from_id=? and to_id=?)")
          .get(from, to, to, from)
      )
        throw new KeplerError(
          "changed_elsewhere",
          "These memories or their links changed. Review the current sources first.",
        );
      protectDispute(db, from);
      protectDispute(db, to);
    }
    // Linking again re-stamps: it records the target's version as of now.
    insertLink(store.db, caller, from, to, kind, false, { restamp: true });
    const target = targetOf(store.db, to) as { type: LinkTarget; title: string };
    return { direction: "out", kind, id: to, type: target.type, title: target.title };
  });
}

export const unlinkInput = z.object({
  from: id.describe("The id of the memory the link starts from"),
  to: id.describe("The id it points to, or the path of a file it depends on"),
  kind: linkKindSchema
    .optional()
    .describe(
      "Remove only the link of this kind; leave out to remove every link from one to the other",
    ),
});
export type UnlinkMemoriesInput = z.input<typeof unlinkInput>;

/** Removes the link of `kind` from `from` to `to`, or every kind of link between them (B-26). */
export function unlinkMemories(
  store: Store,
  caller: Caller,
  raw: UnlinkMemoriesInput,
): { removed: number } {
  const { from, to, kind } = unlinkInput.parse(raw);
  return writeTx(store, () => {
    // A conflict is stored once, in id order: remove it whichever end the caller names first.
    const [lo, hi] = from < to ? [from, to] : [to, from];
    if (
      (!kind || kind === "conflicts_with") &&
      store.db
        .prepare("select 1 from conflict_review where a=? and b=? and state='confirmed'")
        .get(lo, hi)
    )
      throw new KeplerError(
        "invalid",
        "Use memory_review to record why this confirmed conflict should be closed.",
      );
    // Each delete logs the rows it is about to remove, with the caller as the actor.
    const remove = (where: string, ...args: string[]) => {
      const rows = store.db
        .prepare(`select from_id, to_id, to_type, kind from link where ${where}`)
        .all(...args) as unknown as LinkRow[];
      recordRemovals(store.db, rows, caller);
      return Number(store.db.prepare(`delete from link where ${where}`).run(...args).changes);
    };
    const conflict = () => remove("kind = 'conflicts_with' and from_id = ? and to_id = ?", lo, hi);
    let removed = 0;
    if (kind === "conflicts_with") {
      removed = conflict();
    } else if (kind) {
      removed = remove("from_id = ? and to_id = ? and kind = ?", from, to, kind);
    } else {
      removed = remove("from_id = ? and to_id = ?", from, to);
      // The one-argument form also removes a conflict stored the other way round.
      removed += conflict();
    }
    // A file this memory relies on is named by its path.
    if (!kind || kind === "depends_on") removed += forgetFile(store.db, from, to);
    if (removed === 0) {
      throw new KeplerError(
        "not_found",
        kind ? `No ${kind} link from ${from} to ${to}.` : `No link from ${from} to ${to}.`,
      );
    }
    return { removed };
  });
}

interface LinkOrigin {
  kind: LinkKind;
  created_by: Caller;
  created_at: string;
}

/**
 * Re-creates a link between new ends, keeping who made it and when. A link whose other end no
 * longer exists (a session or document deleted since) is dropped instead of failing the merge.
 * The move is logged as an `added` event by the merging caller. A link that keeps its target
 * (`replaces`: the ends of the merged memory's link it stands for) keeps the stamp it was recorded
 * with, so a pending "dependency changed" is not quietly cleared by the merge.
 */
function repointLink(
  db: Db,
  caller: Caller,
  from: string,
  to: string,
  original: LinkOrigin,
  reason: string,
  replaces?: { from: string; to: string },
): void {
  if (original.kind === "supersedes") protectDispute(db, to);
  const target = targetOf(db, to);
  if (!target || !getMemory(db, from)) return;
  // A conflict keeps its id order, or a repeat of the same pair would be stored a second time.
  if (original.kind === "conflicts_with" && from > to) [from, to] = [to, from];
  const inserted = db
    .prepare(
      `insert or ignore into link (from_id, to_id, to_type, kind, created_by, created_at)
       values (?, ?, ?, ?, ?, ?)`,
    )
    .run(from, to, target.type, original.kind, original.created_by, original.created_at).changes;
  if (inserted === 0) return;
  // The same target as before the move: its recorded stamp still describes it.
  const carried =
    replaces && to === replaces.to
      ? lastAddition(db, replaces.from, replaces.to, original.kind)
      : undefined;
  recordLinkEvent(db, {
    from,
    to,
    toType: target.type,
    kind: original.kind,
    event: "added",
    actor: caller,
    reason,
    ...(carried ? { carriedStamp: carried.stamp } : {}),
  });
}

export const mergeInput = z.object({
  keep: id.describe("The id of the memory to keep"),
  other: id.describe("The id of the memory merged into it, which is then archived"),
  body: z
    .string()
    .trim()
    .min(1)
    .max(20_000)
    .optional()
    .describe("A rewritten body for the kept memory; leave out to keep its own"),
  reason: z
    .string()
    .trim()
    .max(500)
    .optional()
    .describe("Why they are merged, kept in the history"),
});
export type MergeMemoriesInput = z.input<typeof mergeInput>;

/**
 * Folds `other` into `keep`: optionally rewrites keep's body, moves other's links onto keep,
 * records keep —supersedes→ other, and archives other. Both histories stay.
 */
export function mergeMemories(
  store: Store,
  caller: Caller,
  raw: MergeMemoriesInput,
  reviewed = false,
): Memory {
  const { keep, other, body, reason } = mergeInput.parse(raw);
  if (keep === other) throw new KeplerError("invalid", "Cannot merge a memory into itself.");
  return writeTx(store, () => {
    const db = store.db;
    if (!reviewed) {
      protectDispute(db, keep);
      protectDispute(db, other);
    }
    const keepMemory = getMemory(db, keep);
    if (!keepMemory) throw new KeplerError("not_found", `No memory with id ${keep}.`);
    const otherMemory = getMemory(db, other);
    if (!otherMemory) throw new KeplerError("not_found", `No memory with id ${other}.`);
    for (const m of [keepMemory, otherMemory]) {
      if (m.kind === "session_summary") {
        throw new KeplerError(
          "invalid",
          `${m.id} is a session summary, so it can't be merged. Correct it with session_update on its session, or archive the session with session_archive.`,
        );
      }
    }
    if (keepMemory.archived)
      throw new KeplerError("invalid", "Cannot merge into an archived memory.");

    // A live failed approach stays marked through the merge; an archived one no longer applies.
    // A reviewed merge joins opposing claims, and a decision is what was chosen instead, so neither
    // takes the other's marker.
    const failedWhy =
      reviewed || keepMemory.kind === "decision" || keepMemory.failedWhy || otherMemory.archived
        ? undefined
        : otherMemory.failedWhy;
    if (body !== undefined || failedWhy) {
      const changes = { body, failedWhy };
      applyMemoryUpdate(db, caller, keep, changes, reason ?? `merged ${other}`, reviewed);
    }

    // Do not transfer a confirmed dispute to a different claim during a reviewed merge.
    if (reviewed) {
      const confirmed = `kind='conflicts_with' and (from_id=? or to_id=?)
      and exists(select 1 from conflict_review r where r.a=from_id and r.b=to_id and r.state='confirmed')`;
      recordRemovals(
        db,
        db
          .prepare(`select from_id, to_id, to_type, kind from link where ${confirmed}`)
          .all(other, other) as unknown as LinkRow[],
        caller,
        `merged into ${keep}`,
      );
      db.prepare(`delete from link where ${confirmed}`).run(other, other);
    }
    const outgoing = db
      .prepare("select to_id, kind, created_by, created_at from link where from_id = ?")
      .all(other) as unknown as (LinkOrigin & { to_id: string })[];
    const incoming = db
      .prepare("select from_id, kind, created_by, created_at from link where to_id = ?")
      .all(other) as unknown as (LinkOrigin & { from_id: string })[];
    recordRemovals(
      db,
      db
        .prepare("select from_id, to_id, to_type, kind from link where from_id = ? or to_id = ?")
        .all(other, other) as unknown as LinkRow[],
      caller,
      `merged into ${keep}`,
    );
    db.prepare("delete from link where from_id = ? or to_id = ?").run(other, other);
    const moved = `merged ${other}`;
    for (const l of outgoing) {
      if (l.to_id !== keep)
        repointLink(db, caller, keep, l.to_id, l, moved, { from: other, to: l.to_id });
    }
    for (const l of incoming) {
      if (l.from_id !== keep) repointLink(db, caller, l.from_id, keep, l, moved);
    }
    insertLink(db, caller, keep, other, "supersedes", reviewed);
    carryFiles(db, keep, other);
    // Secondary topics (issue #29): the kept memory stays reachable from the other's topics.
    if (keepMemory.projectId === otherMemory.projectId) carryTopics(db, keep, other, caller);

    applyMemoryUpdate(db, caller, other, { archived: true }, `merged into ${keep}`, reviewed);
    return getMemory(db, keep) as Memory;
  });
}
