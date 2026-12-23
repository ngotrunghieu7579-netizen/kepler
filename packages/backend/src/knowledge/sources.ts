import type { Db } from "../db/connection.js";
import { revision } from "../db/reviews.js";
import { hasLiveReplacer } from "../db/supersedes.js";
import type { Source } from "./synthesis.js";

/** Every memory of one scope, newest change first, before links and reviews adjust its status. */
export function loadSources(db: Db, scope: string | null): Source[] {
  const rows = db
    .prepare(`select m.id,m.title,m.kind,m.pinned,m.archived,m.updated_at updatedAt,t.topic_id home,
     case when m.archived=1 then '' else m.body end body,
     coalesce((select max(v.version) from memory_version v where v.memory_id=m.id),0) version,
     case when m.archived=1 then 'archived' when ${hasLiveReplacer("m")} then 'superseded' else 'current' end status,
     coalesce(r.version,0) revised,coalesce(r.created_at,m.updated_at) revisedAt,
     null reason,m.failed_why failedWhy from memory m left join topic_member t on t.memory_id=m.id
     left join memory_version r on r.memory_id=m.id and r.version=${revision("m")}
     where m.project_id is ? and m.kind!='session_summary' order by m.updated_at desc,m.id`)
    .all(scope) as Source[];
  for (const m of rows) m.also = [];
  return rows;
}
