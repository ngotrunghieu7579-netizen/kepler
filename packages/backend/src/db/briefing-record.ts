// session_briefing rows: the exact briefing a session was given and the memory versions in it.
// The session-start hook calls this: no zod, no ops, no SDK.
import type { Db } from "./connection.js";
import type { Store } from "./open.js";

export interface BriefedMemory {
  id: string;
  version: number;
}

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;

/** Every memory named (by id) in a briefing's text, with its current version, in text order. */
export function memoriesIn(db: Db, text: string): BriefedMemory[] {
  const ids = [...new Set(text.match(UUID) ?? [])];
  if (ids.length === 0) return [];
  const rows = db
    .prepare(
      `select v.memory_id as id, max(v.version) as version from memory_version v
        where v.memory_id in (select value from json_each(?)) group by v.memory_id`,
    )
    .all(JSON.stringify(ids)) as BriefedMemory[];
  const versions = new Map(rows.map((r) => [r.id, r.version]));
  return ids
    .filter((id) => versions.has(id))
    .map((id) => ({ id, version: versions.get(id) as number }));
}

export function recordBriefing(
  store: Store,
  r: {
    sessionId: string;
    source: "hook" | "memory_briefing";
    text: string;
    memories: BriefedMemory[];
    at: Date;
  },
): void {
  store.db
    .prepare(
      "insert into session_briefing (session_id, at, source, text, memories) values (?, ?, ?, ?, ?)",
    )
    .run(r.sessionId, r.at.toISOString(), r.source, r.text, JSON.stringify(r.memories));
}

export interface RecordedBriefing {
  at: string;
  source: "hook" | "memory_briefing";
  text: string;
  memories: BriefedMemory[];
}

function memoriesOf(json: string): BriefedMemory[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as BriefedMemory[]) : [];
  } catch {
    return [];
  }
}

/** A session's recorded briefings, oldest first. */
export function briefingsOf(db: Db, sessionId: string): RecordedBriefing[] {
  const rows = db
    .prepare(
      "select at, source, text, memories from session_briefing where session_id = ? order by id",
    )
    .all(sessionId) as {
    at: string;
    source: RecordedBriefing["source"];
    text: string;
    memories: string;
  }[];
  return rows.map((row) => ({ ...row, memories: memoriesOf(row.memories) }));
}

/** A session's recorded briefings without their text (memory_trace needs only the versions). */
export function briefedVersionsOf(db: Db, sessionId: string): Omit<RecordedBriefing, "text">[] {
  const rows = db
    .prepare("select at, source, memories from session_briefing where session_id = ? order by id")
    .all(sessionId) as { at: string; source: RecordedBriefing["source"]; memories: string }[];
  return rows.map((row) => ({ ...row, memories: memoriesOf(row.memories) }));
}
