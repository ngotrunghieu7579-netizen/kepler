// Conflicting memories: plain reads shared by search and the briefing. No zod, no ops: the
// session-start hook uses these on its fast path.
//
// A `conflicts_with` link joins two memories that disagree. It is stored once, the smaller id as
// `from_id` (see ops/links.ts), and read from both ends. A conflict is live while both memories
// and their projects are unarchived and neither has a live replacer: adding a `supersedes` link
// from the winner resolves it, and removing that link brings it back. Nothing is stored on the
// memories themselves, so archiving one, archiving its project or `memory_unlink` ends it too.
import type { Db } from "./connection.js";
import { shownBody, shownTitle } from "./failures.js";
import { hasLiveReplacer } from "./supersedes.js";

export interface ConflictSide {
  id: string;
  title: string;
  /** The first line of the body, cut short. */
  snippet: string;
}

const SNIPPET_MAX = 160;

function snippetOf(body: string): string {
  const line =
    body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l !== "") ?? "";
  return line.length > SNIPPET_MAX ? `${line.slice(0, SNIPPET_MAX - 1)}…` : line;
}

/** Joins the link `l` to its two memories `a` (from) and `b` (to), keeping only live conflicts. */
const LIVE_CONFLICTS = `
  from link l
  join memory a on a.id = l.from_id
  join memory b on b.id = l.to_id
  left join project pa on pa.id = a.project_id
  left join project pb on pb.id = b.project_id
  where l.kind = 'conflicts_with'
    and a.archived = 0 and b.archived = 0
    and coalesce(pa.archived, 0) = 0 and coalesce(pb.archived, 0) = 0
    and not ${hasLiveReplacer("a")} and not ${hasLiveReplacer("b")}`;

/**
 * For each of these memory ids that is in a live conflict, the memories it disagrees with, newest
 * first. One query. Ids with no live conflict are absent from the map.
 */
export function liveConflicts(db: Db, ids: readonly string[]): Map<string, ConflictSide[]> {
  const out = new Map<string, ConflictSide[]>();
  if (ids.length === 0) return out;
  const marks = ids.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `select a.id as a_id, ${shownTitle("a")} as a_title, ${shownBody("a")} as a_body,
              b.id as b_id, ${shownTitle("b")} as b_title, ${shownBody("b")} as b_body
       ${LIVE_CONFLICTS}
         and (a.id in (${marks}) or b.id in (${marks}))
       order by max(a.updated_at, b.updated_at) desc, l.rowid desc`,
    )
    .all(...ids, ...ids) as {
    a_id: string;
    a_title: string;
    a_body: string;
    b_id: string;
    b_title: string;
    b_body: string;
  }[];
  const wanted = new Set(ids);
  const add = (id: string, other: ConflictSide) => {
    if (!wanted.has(id)) return;
    const list = out.get(id) ?? [];
    list.push(other);
    out.set(id, list);
  };
  for (const r of rows) {
    add(r.a_id, { id: r.b_id, title: r.b_title, snippet: snippetOf(r.b_body) });
    add(r.b_id, { id: r.a_id, title: r.a_title, snippet: snippetOf(r.a_body) });
  }
  return out;
}

export interface ConflictPair {
  a: ConflictSide;
  b: ConflictSide;
}

/**
 * Live conflicts where at least one memory is in scope: a general memory, or one in that project. Most recently changed first, at most `limit`, plus whether more were left out.
 */
export function conflictPairs(
  db: Db,
  projectId: string | null,
  limit: number,
): { pairs: ConflictPair[]; more: boolean } {
  const rows = db
    .prepare(
      `select a.id as a_id, ${shownTitle("a")} as a_title, ${shownBody("a")} as a_body,
              b.id as b_id, ${shownTitle("b")} as b_title, ${shownBody("b")} as b_body
       ${LIVE_CONFLICTS}
         and (a.project_id is null or a.project_id is :projectId
              or b.project_id is null or b.project_id is :projectId)
       order by max(a.updated_at, b.updated_at) desc, l.rowid desc
       limit :limit`,
    )
    .all({ projectId, limit: limit + 1 }) as {
    a_id: string;
    a_title: string;
    a_body: string;
    b_id: string;
    b_title: string;
    b_body: string;
  }[];
  const pairs = rows.slice(0, limit).map((r) => ({
    a: { id: r.a_id, title: r.a_title, snippet: snippetOf(r.a_body) },
    b: { id: r.b_id, title: r.b_title, snippet: snippetOf(r.b_body) },
  }));
  return { pairs, more: rows.length > limit };
}
