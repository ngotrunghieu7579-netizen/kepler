// The append-only reference log (migration 0015). TypeScript paths call recordLinkEvent before
// they insert or delete a link; the database's backstop trigger logs every other removal.
// No zod here: db/ helpers stay light.
import type { Caller, LinkTargetType } from "../types.js";
import type { Db } from "./connection.js";

export type { LinkTargetType };

/** The target's version when a reference is recorded, as JSON, or null when it has none. */
export function stampOf(db: Db, toType: LinkTargetType, id: string): string | null {
  const one = <T>(sql: string): T | undefined => db.prepare(sql).get(id) as T | undefined;
  switch (toType) {
    case "memory": {
      const r = one<{ v: number | null }>(
        "select max(version) as v from memory_version where memory_id = ?",
      );
      return r?.v != null ? JSON.stringify({ version: r.v }) : null;
    }
    case "document": {
      const r = one<{ v: number | null }>(
        "select max(version) as v from doc_version where doc_id = ?",
      );
      return r?.v != null ? JSON.stringify({ version: r.v }) : null;
    }
    case "skill": {
      const r = one<{ h: string }>("select content_hash as h from skill where id = ?");
      return r ? JSON.stringify({ contentHash: r.h }) : null;
    }
    case "handoff": {
      const r = one<{ r: number }>("select revision as r from handoff where id = ?");
      return r ? JSON.stringify({ revision: r.r }) : null;
    }
    default:
      return null; // a session has no versions; an attachment row is its own stamp
  }
}

export interface LinkEventInput {
  from: string;
  to: string;
  toType: LinkTargetType;
  kind: string;
  event: "added" | "removed";
  actor: Caller | "system";
  reason?: string | null;
}

/** Appends one event, against the from-memory's newest version; only an addition is stamped. */
export function recordLinkEvent(db: Db, e: LinkEventInput): void {
  const v = db
    .prepare("select max(version) as v from memory_version where memory_id = ?")
    .get(e.from) as { v: number | null } | undefined;
  db.prepare(
    `insert into link_event (from_id, to_id, to_type, kind, event, memory_version, actor, reason, stamp, created_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    e.from,
    e.to,
    e.toType,
    e.kind,
    e.event,
    v?.v ?? null,
    e.actor,
    e.reason ?? null,
    e.event === "added" ? stampOf(db, e.toType, e.to) : null,
    new Date().toISOString(),
  );
}

/** Logs a removal for every link row a delete is about to remove (call it before the delete). */
export function recordRemovals(
  db: Db,
  rows: { from_id: string; to_id: string; to_type: string; kind: string }[],
  actor: Caller | "system",
  reason: string | null = null,
): void {
  for (const r of rows)
    recordLinkEvent(db, {
      from: r.from_id,
      to: r.to_id,
      toType: r.to_type as LinkTargetType,
      kind: r.kind,
      event: "removed",
      actor,
      reason,
    });
}
