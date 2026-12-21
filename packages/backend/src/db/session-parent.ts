import type { Db } from "./connection.js";

/** Called in the same transaction as the child insert. Codex parents can arrive later. */
export function recordParent(db: Db, id: string, parent: string) {
  db.prepare(
    "insert into session_parent(id,parent_session_id) values (?,?) on conflict(id) do update set parent_session_id=excluded.parent_session_id",
  ).run(id, parent);
}

export function isSubsession(db: Db, id: string): boolean {
  return !!db.prepare("select 1 from session_parent where id = ?").get(id);
}
