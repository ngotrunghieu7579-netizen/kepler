// Operations only the app can do. The MCP server must never import this folder (a test
// enforces it): Claude archives, only the user deletes for good. The caller is always `user`.
import { z } from "zod";
import { getMemory } from "../db/memory-rows.js";
import { type Store, writeTx } from "../db/open.js";
import { KeplerError } from "../errors.js";
import { appendLog } from "../logs.js";
import { purge } from "./handoff-storage.js";

export const deleteForeverInput = z.object({ id: z.string().trim().min(1) });
export type DeleteMemoryForeverInput = z.input<typeof deleteForeverInput>;

/**
 * Removes an archived memory for good: the row, every version, its links in both directions,
 * its search entry and its vector. A live memory is refused: archive it first.
 * The version rows go by `on delete cascade`, the search and vector rows by triggers.
 * Its own reference log goes too (other memories keep theirs, which then read "Now deleted"), and
 * every stored file it cited that nothing else refers to any more is purged afterwards.
 */
export function deleteMemoryForever(store: Store, raw: DeleteMemoryForeverInput): { id: string } {
  const { id } = deleteForeverInput.parse(raw);
  const cited = writeTx(store, () => {
    const db = store.db;
    const memory = getMemory(db, id);
    if (!memory) throw new KeplerError("not_found", `No memory with id ${id}.`);
    if (!memory.archived)
      throw new KeplerError("not_archived", "Archive this memory before deleting it forever.");

    const files = db
      .prepare("select distinct to_id from link_event where from_id = ? and to_type = 'attachment'")
      .pluck()
      .all(id) as string[];
    // The backstop trigger logs each removal; this memory's own log then goes as a whole.
    db.prepare("delete from link where from_id = ? or to_id = ?").run(id, id);
    db.prepare("delete from link_event where from_id = ?").run(id);
    // A session whose summary this was shows no summary. Its summarized_bytes stay, so nothing
    // summarizes it again by itself; Summarize now (retrySummary) does, when the user asks.
    db.prepare("update session set summary_memory_id = null where summary_memory_id = ?").run(id);
    db.prepare("delete from memory where id = ?").run(id);
    return files;
  });
  for (const file of cited) purgeIfUnreferenced(store, file);
  return { id };
}

/** Purges a stored file no memory or handoff refers to any more; a refusal is logged, never thrown. */
function purgeIfUnreferenced(store: Store, attachmentId: string): void {
  const db = store.db;
  const managed = db
    .prepare("select 1 from attachment where id = ? and kind = 'managed'")
    .get(attachmentId);
  const referenced = db
    .prepare(
      `select 1 from link where to_type = 'attachment' and to_id = ?
       union all select 1 from link_event where to_type = 'attachment' and to_id = ?
       union all select 1 from handoff_attachment where attachment_id = ? limit 1`,
    )
    .get(attachmentId, attachmentId, attachmentId);
  if (!managed || referenced) return;
  try {
    purge(store, attachmentId);
  } catch (error) {
    appendLog(
      store.dataDir,
      "attachments.log",
      `delete forever: could not purge ${attachmentId}: ${(error as Error).message}`,
    );
  }
}
