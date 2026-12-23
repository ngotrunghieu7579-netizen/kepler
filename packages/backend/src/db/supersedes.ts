// Superseded memories: plain reads shared by search and the briefing. No zod, no ops: the
// session-start hook uses these on its fast path.
//
// A memory is superseded while a live memory links to it with `supersedes` (from replaces to).
// Live means the replacing memory is not archived and neither is its project. Only direct links
// count: in a chain A ← B ← C, B is hidden by C and A by B. Archiving the replacer, archiving its
// project or removing the link brings the old memory back, because nothing is stored on it.
// A pinned memory is never hidden: the pin is the user's word, so it stays and says what replaced it.
import type { Db } from "./connection.js";
import { shownTitle } from "./failures.js";

/**
 * SQL that is true when the memory aliased `m` has a live replacer. Pair it with `not` to hide
 * superseded memories. Uses the `link_to` index.
 */
export const hasLiveReplacer = (m: string): string =>
  `exists (select 1 from link sl
           join memory sn on sn.id = sl.from_id
           left join project sp on sp.id = sn.project_id
           where sl.to_id = ${m}.id and sl.kind = 'supersedes'
             and sn.archived = 0 and coalesce(sp.archived, 0) = 0)`;

/** SQL that is true when the memory aliased `m` should be shown: pinned, or not superseded. */
export const notSuperseded = (m: string): string =>
  `(${m}.pinned = 1 or not ${hasLiveReplacer(m)})`;

export interface Replacer {
  id: string;
  title: string;
}

/**
 * For each of these memory ids that has live replacers, the newest one first. One query.
 * Ids without a live replacer are absent from the map.
 */
export function liveReplacers(db: Db, ids: readonly string[]): Map<string, Replacer[]> {
  const out = new Map<string, Replacer[]>();
  if (ids.length === 0) return out;
  const rows = db
    .prepare(
      `select l.to_id, n.id, ${shownTitle("n")} as title from link l
       join memory n on n.id = l.from_id
       left join project p on p.id = n.project_id
       where l.kind = 'supersedes' and n.archived = 0 and coalesce(p.archived, 0) = 0
         and l.to_id in (${ids.map(() => "?").join(", ")})
       order by n.created_at desc, n.rowid desc`,
    )
    .all(...ids) as { to_id: string; id: string; title: string }[];
  for (const r of rows) {
    const list = out.get(r.to_id) ?? [];
    list.push({ id: r.id, title: r.title });
    out.set(r.to_id, list);
  }
  return out;
}
