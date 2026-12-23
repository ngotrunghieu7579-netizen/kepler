import type { Db } from "./connection.js";
import { eligible, revision } from "./reviews.js";

// The same two records can later be linked in the opposite direction. Bind the
// decision to the exact link event and the post-operation revisions (also for merges).
export const replacementEvidence = `select json_array(l.from_id,l.to_id,${revision("winner")},${revision("prior")},
 (select max(e.id) from link_event e where e.from_id=l.from_id and e.to_id=l.to_id and e.kind=l.kind))
 from link l join memory winner on winner.id=l.from_id join memory prior on prior.id=l.to_id
 where l.kind='supersedes' and prior.pinned=0 and ${eligible("winner")}
 and ((l.from_id=i.a and l.to_id=i.b) or (l.from_id=i.b and l.to_id=i.a))`;

export function recordOutcome(db: Db, id: string, outcome: string, at: string) {
  db.prepare(`update maintenance_item as i set outcome=@outcome,resolved=@at,
 evidence=case when @outcome in ('replaced','merged') then (${replacementEvidence}) end
 where review=@id`).run({ id, outcome, at });
}
