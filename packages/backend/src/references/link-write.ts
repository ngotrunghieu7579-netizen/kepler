// Adding a link, with its link_event (kept outside src/ops/ so the references a save brings can use
// it without an import cycle through ops/memory). ops/links.ts re-exports it.
import type { Db } from "../db/connection.js";
import { lastAddition, recordLinkEvent } from "../db/link-events.js";
import { getMemory } from "../db/memory-rows.js";
import { protectDispute } from "../db/reviews.js";
import { KeplerError } from "../errors.js";
import type { Caller, LinkKind } from "../types.js";
import { targetOf } from "./targets.js";

/**
 * Adds a link. Runs inside the caller's transaction. `from` must be a memory (archived or not);
 * `to` may be a memory, session or document. A repeated link changes nothing, except that with
 * `opts.restamp` it logs a fresh `added` event stamped with the target's current version.
 * With `opts.restore` (the app's undo of a removal) a re-inserted link keeps the stamp and the
 * version of its last logged addition, so it reads as it did before it was removed.
 */
export function insertLink(
  db: Db,
  caller: Caller | "system",
  from: string,
  to: string,
  kind: LinkKind,
  reviewed = false,
  opts: { reason?: string | null; restamp?: boolean; restore?: boolean } = {},
): void {
  if (from === to) throw new KeplerError("invalid", "A memory cannot link to itself.");
  if (!getMemory(db, from)) throw new KeplerError("invalid", `No memory with id ${from}.`);
  if (!reviewed && kind === "supersedes") {
    protectDispute(db, to);
    if (caller === "summarizer")
      throw new KeplerError(
        "invalid",
        "The background summarizer cannot replace a claim. Preserve both memories without a supersedes link.",
      );
  }
  const target = targetOf(db, to);
  if (!target) throw new KeplerError("invalid", `Nothing to link to with id ${to}.`);
  if ((kind === "conflicts_with" || kind === "depends_on") && target.type !== "memory")
    throw new KeplerError(
      "invalid",
      `${kind} joins two memories, not a session, document, handoff, skill or attachment.`,
    );
  if (
    (kind === "supersedes" || kind === "derived_from") &&
    (target.type === "handoff" || target.type === "skill" || target.type === "attachment")
  )
    throw new KeplerError(
      "invalid",
      "Use supports or related to point at a handoff, skill or attachment.",
    );
  if (kind === "conflicts_with") {
    if (from > to) [from, to] = [to, from];
    if (
      !reviewed &&
      db
        // An AI suggestion is never shown to agents, so it cannot stand in their way.
        .prepare(
          "select 1 from conflict_review where a=? and b=? and state='possible' and model!='ai'",
        )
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
  // Re-stamping changes the trace and dependency flags without firing the link insert trigger.
  if (!inserted && opts.restamp)
    db.prepare("insert into change_log (tbl, row_id, op) values ('link', ?, 'update')").run(from);
  const restores = opts.restore && inserted > 0 ? lastAddition(db, from, to, kind) : undefined;
  if (inserted > 0 || opts.restamp)
    recordLinkEvent(db, {
      ...(restores ? { restores } : {}),
      from,
      to,
      toType: target.type,
      kind,
      event: "added",
      actor: caller,
      reason: opts.reason ?? null,
    });
}
