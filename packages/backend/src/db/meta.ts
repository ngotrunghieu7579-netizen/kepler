// The key/value `meta` table. Plain reads and writes: the hooks use these too.
import type { Db } from "./connection.js";

export function getMeta(db: Db, key: string): string | undefined {
  const row = db.prepare("select value from meta where key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value;
}

/** Sets `key` only when it has no value yet. True when this call set it. Call inside the caller's writeTx. */
export function setMetaIfMissing(db: Db, key: string, value: string): boolean {
  return (
    db
      .prepare("insert into meta (key, value) values (?, ?) on conflict(key) do nothing")
      .run(key, value).changes === 1
  );
}

/** Sets `key` to `value`, replacing any earlier value. Call inside the caller's writeTx when it goes with other writes. */
export function setMeta(db: Db, key: string, value: string): void {
  db.prepare(
    "insert into meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value",
  ).run(key, value);
}

/** Removes `key`. Call inside the caller's writeTx when it goes with other writes. */
export function clearMeta(db: Db, key: string): void {
  db.prepare("delete from meta where key = ?").run(key);
}
