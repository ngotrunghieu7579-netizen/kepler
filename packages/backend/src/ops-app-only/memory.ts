// Operations only the app can do. The MCP server must never import this folder (a test
// enforces it): Claude archives, only the user deletes for good. The caller is always `user`.
import { z } from "zod";
import { getMemory } from "../db/memory-rows.js";
import { type Store, writeTx } from "../db/open.js";
import { KeplerError } from "../errors.js";

export const deleteForeverInput = z.object({ id: z.string().trim().min(1) });
export type DeleteMemoryForeverInput = z.input<typeof deleteForeverInput>;

/**
 * Removes an archived memory for good: the row, every version, its links in both directions,
 * its search entry and its vector. A live memory is refused: archive it first.
 * The version rows go by `on delete cascade`, the search and vector rows by triggers.
 */
export function deleteMemoryForever(store: Store, raw: DeleteMemoryForeverInput): { id: string } {
  const { id } = deleteForeverInput.parse(raw);
  return writeTx(store, () => {
    const db = store.db;
    const memory = getMemory(db, id);
    if (!memory) throw new KeplerError("not_found", `No memory with id ${id}.`);
    if (!memory.archived)
      throw new KeplerError("not_archived", "Archive this memory before deleting it forever.");

    db.prepare("delete from link where from_id = ? or to_id = ?").run(id, id);
    // A session whose summary this was shows no summary. Its summarized_bytes stay, so nothing
    // summarizes it again by itself; Summarize now (retrySummary) does, when the user asks.
    db.prepare("update session set summary_memory_id = null where summary_memory_id = ?").run(id);
    db.prepare("delete from memory where id = ?").run(id);
    return { id };
  });
}
