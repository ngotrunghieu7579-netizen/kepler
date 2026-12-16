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
  /**
   * For an addition that puts back a link removed by mistake (the app's undo): the stamp and the
   * from-memory's version of the addition it restores, instead of the target's state now.
   */
  restores?: { stamp: string | null; memoryVersion: number | null };
  /**
   * For an addition that moves a link to another from-memory with the same target (a merge): the
   * stamp it was recorded with, kept, while the event is logged against the new from-memory's
   * newest version.
   */
  carriedStamp?: string | null;
}

/**
 * Appends one event, against the from-memory's newest version; only an addition is stamped. An
 * addition that restores (`e.restores`) carries the restored addition's version and stamp.
 */
export function recordLinkEvent(db: Db, e: LinkEventInput): void {
  const v = e.restores
    ? { v: e.restores.memoryVersion }
    : (db.prepare("select max(version) as v from memory_version where memory_id = ?").get(e.from) as
        | { v: number | null }
        | undefined);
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
    e.event !== "added"
      ? null
      : e.restores
        ? e.restores.stamp
        : e.carriedStamp !== undefined
          ? e.carriedStamp
          : stampOf(db, e.toType, e.to),
    new Date().toISOString(),
  );
}

/** The newest addition logged for one link, or undefined when it was never logged as added. */
export function lastAddition(
  db: Db,
  from: string,
  to: string,
  kind: string,
): { stamp: string | null; memoryVersion: number | null } | undefined {
  const r = db
    .prepare(
      `select stamp, memory_version from link_event
        where from_id = ? and to_id = ? and kind = ? and event = 'added'
        order by id desc limit 1`,
    )
    .get(from, to, kind) as { stamp: string | null; memory_version: number | null } | undefined;
  return r ? { stamp: r.stamp, memoryVersion: r.memory_version } : undefined;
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

export interface LiveReference {
  to: string;
  toType: LinkTargetType;
  kind: string;
  stamp: string | null;
  memoryVersion: number | null;
  actor: string;
  at: string;
}

/**
 * The references a memory had at one of its versions (now, when left out): for each target and
 * kind, the newest event up to that version, kept when it is an addition. In the order they were
 * added.
 */
export function liveReferencesAt(db: Db, memoryId: string, atVersion?: number): LiveReference[] {
  const rows = db
    .prepare(
      `select e.id, e.to_id, e.to_type, e.kind, e.event, e.stamp, e.memory_version, e.actor, e.created_at
         from link_event e
        where e.from_id = ? and (? is null or coalesce(e.memory_version, 0) <= ?)
        order by e.id`,
    )
    .all(memoryId, atVersion ?? null, atVersion ?? null) as {
    id: number;
    to_id: string;
    to_type: LinkTargetType;
    kind: string;
    event: string;
    stamp: string | null;
    memory_version: number | null;
    actor: string;
    created_at: string;
  }[];
  const newest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const key = `${r.to_id}\u0000${r.kind}`;
    newest.delete(key); // re-inserted, so the map keeps the order of the latest event
    newest.set(key, r);
  }
  return [...newest.values()]
    .filter((r) => r.event === "added")
    .sort((a, b) => a.id - b.id)
    .map((r) => ({
      to: r.to_id,
      toType: r.to_type,
      kind: r.kind,
      stamp: r.stamp,
      memoryVersion: r.memory_version,
      actor: r.actor,
      at: r.created_at,
    }));
}
