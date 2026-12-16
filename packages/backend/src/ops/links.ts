// Links between memories, and from memories to sessions and documents. The link table holds
// what is live now; link_event (db/link-events.ts) logs every link added or removed, stamped with
// the versions involved. Each path here logs its removal before it deletes, so the database's
// backstop trigger only speaks for deletes made elsewhere.
// `conflicts_with` is symmetric and joins two memories only: it is stored once, with the smaller
// id as `from_id`, so the primary key can't hold both A→B and B→A.

import { z } from "zod";
import type { Db } from "../db/connection.js";
import { recordLinkEvent, recordRemovals } from "../db/link-events.js";
import { getMemory } from "../db/memory-rows.js";
import { type Store, writeTx } from "../db/open.js";
import { protectDispute, selectedModel } from "../db/reviews.js";
import { carryTopics } from "../db/topics.js";
import { KeplerError } from "../errors.js";
import type { Caller, LinkKind, LinkView, Memory } from "../types.js";
import { applyMemoryUpdate } from "./memory.js";

type LinkTarget = LinkView["type"];

/** Finds what an id is: a memory, then a session, then a document. */
function targetOf(db: Db, id: string): { type: LinkTarget; title: string } | undefined {
  const m = db.prepare("select title from memory where id = ?").get(id) as
    | { title: string }
    | undefined;
  if (m) return { type: "memory", title: m.title };
  const s = db.prepare("select title from session where id = ?").get(id) as
    | { title: string }
    | undefined;
  if (s) return { type: "session", title: s.title };
  const d = db.prepare("select title, path from document where id = ?").get(id) as
    | { title: string; path: string }
    | undefined;
  if (d) return { type: "document", title: d.title || d.path };
  return undefined;
}

/**
 * Adds a link. Runs inside the caller's transaction. `from` must be a memory (archived or not);
 * `to` may be a memory, session or document. A repeated link changes nothing, except that with
 * `opts.restamp` it logs a fresh `added` event stamped with the target's current version.
 */
export function insertLink(
  db: Db,
  caller: Caller,
  from: string,
  to: string,
  kind: LinkKind,
  reviewed = false,
  opts: { reason?: string | null; restamp?: boolean } = {},
): void {
  if (from === to) throw new KeplerError("invalid", "A memory cannot link to itself.");
  if (!getMemory(db, from)) throw new KeplerError("invalid", `No memory with id ${from}.`);
  if (!reviewed && kind === "supersedes") {
    protectDispute(db, to);
    if (caller === "summarizer" && selectedModel(db) !== "off")
      throw new KeplerError(
        "invalid",
        "The background summarizer cannot replace a claim. Preserve both memories without a supersedes link.",
      );
  }
  const target = targetOf(db, to);
  if (!target) throw new KeplerError("invalid", `Nothing to link to with id ${to}.`);
  if (kind === "conflicts_with") {
    if (target.type !== "memory") {
      throw new KeplerError(
        "invalid",
        "conflicts_with joins two memories, not a session or document.",
      );
    }
    if (from > to) [from, to] = [to, from];
    if (
      !reviewed &&
      db
        .prepare("select 1 from conflict_review where a=? and b=? and state='possible'")
        .get(from, to)
    )
      throw new KeplerError(
        "invalid",
        "This pair is already under review. Use memory_review to confirm it after the user decides.",
      );
  }
  const inserted = db
    .prepare(
      `insert or ignore into link (from_id, to_id, to_type, kind, created_by, created_at)
       values (?, ?, ?, ?, ?, ?)`,
    )
    .run(from, to, target.type, kind, caller, new Date().toISOString()).changes;
  if (inserted > 0 || opts.restamp)
    recordLinkEvent(db, {
      from,
      to,
      toType: target.type,
      kind,
      event: "added",
      actor: caller,
      reason: opts.reason ?? null,
    });
}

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
      title: targetOf(db, r.to_id)?.title ?? "",
    });
  }
  for (const r of incoming) {
    views.push({
      // A conflict has no direction: it reads as outgoing from both ends.
      direction: r.kind === "conflicts_with" ? "out" : "in",
      kind: r.kind,
      id: r.from_id,
      type: "memory",
      title: targetOf(db, r.from_id)?.title ?? "",
    });
  }
  return views;
}

const linkKindSchema = z
  .enum(["related", "supersedes", "derived_from", "conflicts_with"])
  .describe(
    "related, supersedes (from replaces to), derived_from (from was made from to) or conflicts_with (two memories that disagree; the order does not matter)",
  );
const id = z.string().trim().min(1);

export const linkInput = z.object({
  from: id.describe("The id of the memory the link starts from"),
  to: id.describe("The id of the memory, session or document it points to"),
  kind: linkKindSchema,
});
export type LinkMemoriesInput = z.input<typeof linkInput>;

export function linkMemories(store: Store, caller: Caller, raw: LinkMemoriesInput): LinkView {
  const { from, to, kind } = linkInput.parse(raw);
  return writeTx(store, () => {
    // Linking again re-stamps: it records the target's version as of now.
    insertLink(store.db, caller, from, to, kind, false, { restamp: true });
    const target = targetOf(store.db, to) as { type: LinkTarget; title: string };
    return { direction: "out", kind, id: to, type: target.type, title: target.title };
  });
}

export const unlinkInput = z.object({
  from: id.describe("The id of the memory the link starts from"),
  to: id.describe("The id it points to"),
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
 * The move is logged as an `added` event by the merging caller.
 */
function repointLink(
  db: Db,
  caller: Caller,
  from: string,
  to: string,
  original: LinkOrigin,
  reason: string,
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
  if (inserted > 0)
    recordLinkEvent(db, {
      from,
      to,
      toType: target.type,
      kind: original.kind,
      event: "added",
      actor: caller,
      reason,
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

    if (body !== undefined) {
      applyMemoryUpdate(db, caller, keep, { body }, reason ?? `merged ${other}`, reviewed);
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
      if (l.to_id !== keep) repointLink(db, caller, keep, l.to_id, l, moved);
    }
    for (const l of incoming) {
      if (l.from_id !== keep) repointLink(db, caller, l.from_id, keep, l, moved);
    }
    insertLink(db, caller, keep, other, "supersedes", reviewed);
    // Secondary topics (issue #29): the kept memory stays reachable from the other's topics.
    if (keepMemory.projectId === otherMemory.projectId) carryTopics(db, keep, other, caller);

    applyMemoryUpdate(db, caller, other, { archived: true }, `merged into ${keep}`, reviewed);
    return getMemory(db, keep) as Memory;
  });
}
