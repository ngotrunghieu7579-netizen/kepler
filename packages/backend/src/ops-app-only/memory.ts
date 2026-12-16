// Operations only the app can do. The MCP server must never import this folder (a test
// enforces it): Claude archives, only the user deletes for good. The caller is always `user`.
import { z } from "zod";
import { getMemory } from "../db/memory-rows.js";
import { type Store, writeTx } from "../db/open.js";
import { KeplerError } from "../errors.js";
import { appendLog } from "../logs.js";
import { purge, retained } from "./handoff-storage.js";

export const deleteForeverInput = z.object({ id: z.string().trim().min(1) });
export type DeleteMemoryForeverInput = z.input<typeof deleteForeverInput>;

/**
 * Removes an archived memory for good: the row, every version, its links in both directions,
 * its search entry and its vector. A live memory is refused: archive it first.
 * The version rows go by `on delete cascade`, the search and vector rows by triggers.
 * Its own reference log goes too (other memories keep theirs, which then read "Now deleted"), as do
 * the conflict links' logs on either side, which hold the user's review reasons. Cited URLs, PRs,
 * commits and paths nothing else refers to are deleted with it. A cited stored file nothing else
 * refers to is purged at once when no backup cites it; otherwise it waits for backup rotation
 * (reclaim), as a deleted handoff's files do, so restoring a backup never meets missing bytes.
 */
export function deleteMemoryForever(store: Store, raw: DeleteMemoryForeverInput): { id: string } {
  const { id } = deleteForeverInput.parse(raw);
  const stored = writeTx(store, () => {
    const db = store.db;
    const memory = getMemory(db, id);
    if (!memory) throw new KeplerError("not_found", `No memory with id ${id}.`);
    if (!memory.archived)
      throw new KeplerError("not_archived", "Archive this memory before deleting it forever.");

    const files = db
      .prepare(
        `select distinct e.to_id as id, a.kind from link_event e join attachment a on a.id = e.to_id
          where e.from_id = ? and e.to_type = 'attachment'`,
      )
      .all(id) as { id: string; kind: string }[];
    // The backstop trigger logs each removal; this memory's own log then goes as a whole.
    db.prepare("delete from link where from_id = ? or to_id = ?").run(id, id);
    db.prepare("delete from link_event where from_id = ?").run(id);
    db.prepare("delete from link_event where to_id = ? and kind = 'conflicts_with'").run(id);
    // A session whose summary this was shows no summary. Its summarized_bytes stay, so nothing
    // summarizes it again by itself; Summarize now (retrySummary) does, when the user asks.
    db.prepare("update session set summary_memory_id = null where summary_memory_id = ?").run(id);
    db.prepare("delete from memory where id = ?").run(id);
    const unreferenced = files.filter((f) => !referenced(store, f.id));
    const drop = db.prepare("delete from attachment where id = ? and kind <> 'managed'");
    for (const f of unreferenced) if (f.kind !== "managed") drop.run(f.id);
    return unreferenced.filter((f) => f.kind === "managed").map((f) => f.id);
  });
  if (stored.length > 0) {
    const inBackups = new Map(retained(store).map((e) => [e.id, e.backups]));
    for (const file of stored) if ((inBackups.get(file) ?? 0) === 0) purgeNow(store, file);
  }
  return { id };
}

/** Whether a memory or a handoff still refers to this attachment, now or in its history. */
function referenced(store: Store, attachmentId: string): boolean {
  return !!store.db
    .prepare(
      `select 1 from link where to_type = 'attachment' and to_id = ?
       union all select 1 from link_event where to_type = 'attachment' and to_id = ?
       union all select 1 from handoff_attachment where attachment_id = ? limit 1`,
    )
    .get(attachmentId, attachmentId, attachmentId);
}

/** Purges a stored file no backup cites, then its row; a refusal is logged, never thrown. */
function purgeNow(store: Store, attachmentId: string): void {
  try {
    purge(store, attachmentId);
    writeTx(store, () => {
      if (!referenced(store, attachmentId))
        store.db
          .prepare("delete from attachment where id = ? and kind = 'managed'")
          .run(attachmentId);
    });
  } catch (error) {
    appendLog(
      store.dataDir,
      "attachments.log",
      `delete forever: could not purge ${attachmentId}: ${(error as Error).message}`,
    );
  }
}
