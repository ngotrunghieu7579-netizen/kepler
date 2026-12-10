// Live updates (blueprint §7): triggers write every change to change_log, from any process.
// The host polls the highest id. PRAGMA data_version alone would miss the host's own writes.
import type { Change } from "../host/protocol.js";
import type { Db } from "./connection.js";
import { type Store, writeTx } from "./open.js";

export function latestChangeId(db: Db): number {
  const row = db.prepare("select coalesce(max(id), 0) as id from change_log").get() as {
    id: number;
  };
  return row.id;
}

export function changesAfter(db: Db, afterId: number): { lastId: number; changes: Change[] } {
  const rows = db
    .prepare("select id, tbl, row_id, op from change_log where id > ? order by id")
    .all(afterId) as { id: number; tbl: string; row_id: string; op: Change["op"] }[];
  return {
    lastId: rows.at(-1)?.id ?? afterId,
    changes: rows.map((r) => ({ tbl: r.tbl, rowId: r.row_id, op: r.op })),
  };
}

/** Deletes change_log rows older than a day. Returns how many. */
export function pruneChangeLog(store: Store): number {
  if (store.readOnly) return 0;
  return writeTx(
    store,
    () =>
      store.db
        .prepare(
          "delete from change_log where at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')",
        )
        .run().changes,
  );
}
