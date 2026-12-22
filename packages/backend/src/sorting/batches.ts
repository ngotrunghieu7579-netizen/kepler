import { type Store, writeTx } from "../db/open.js";
import { contentHash } from "./handler.js";

/** One run of the AI filing loose memories, for "Undo". */
export interface SortBatch {
  id: string;
  at: string;
  /** Memories it filed that are still where it put them. */
  count: number;
}

/** A filing still stands while the memory is in that section and nobody has refiled it. */
const standing = `from sort_batch b join sort_batch_item i on i.batch_id=b.id
 join topic_member t on t.memory_id=i.memory_id and t.topic_id=i.topic_id and t.actor='ai'`;

export function lastSort({ db }: Store): SortBatch | null {
  const row = db
    .prepare(
      `select b.id,b.at,count(*) as count ${standing} group by b.id order by b.at desc,b.rowid desc limit 1`,
    )
    .get() as SortBatch | undefined;
  return row ?? null;
}

/** Makes the batch's memories loose again, and keeps the AI off each one until its text changes. */
export function undoSort(store: Store, raw: { id: string }): { undone: number } {
  return writeTx(store, () => {
    const { db } = store;
    const rows = db
      .prepare(
        `select m.id,m.title,m.body ${standing} join memory m on m.id=i.memory_id where b.id=?`,
      )
      .all(raw.id) as { id: string; title: string; body: string }[];
    const drop = db.prepare("delete from topic_member where memory_id=?");
    const hold = db.prepare("insert or replace into sort_hold(memory_id,hash,at) values(?,?,?)");
    const at = new Date().toISOString();
    for (const m of rows) {
      drop.run(m.id);
      hold.run(m.id, contentHash(m.title, m.body), at);
    }
    db.prepare("delete from sort_batch where id=?").run(raw.id);
    return { undone: rows.length };
  });
}
