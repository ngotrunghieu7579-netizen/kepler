// Whether anything still refers to an attachment row: a memory's link, a memory's reference log
// (its history), or a handoff. Every delete-forever path asks this before it drops a row, so a
// memory's evidence never goes with a handoff or another memory. A leaf: it imports only the Db type.
import type { Db } from "../db/connection.js";

export function attachmentReferenced(db: Db, attachmentId: string): boolean {
  return !!db
    .prepare(
      `select 1 from link where to_type = 'attachment' and to_id = ?
       union all select 1 from link_event where to_type = 'attachment' and to_id = ?
       union all select 1 from handoff_attachment where attachment_id = ? limit 1`,
    )
    .get(attachmentId, attachmentId, attachmentId);
}
