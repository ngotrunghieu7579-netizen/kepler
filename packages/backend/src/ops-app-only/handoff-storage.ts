import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";
import { type Store, writeTx } from "../db/open.js";
import { storage } from "../handoffs/attachments.js";
import { invalid, missing } from "../handoffs/core.js";
import { backupsDir, listBackups } from "./backup.js";

export type Retained = {
  id: string;
  filename: string;
  size: number;
  history: number;
  backups: number;
};
type Entry = Retained & { current: number };
const hasTable = (db: Database.Database, name: string) =>
  !!db.prepare("select 1 from sqlite_master where type='table' and name=?").get(name);
// Read the finished snapshots themselves as manifests. A damaged backup must never authorize cleanup.
// A memory's reference counts like a handoff's: its link_event rows are history, a live link is
// current. Older backups have no link_event (or no attachment links), so each count is optional.
function entries(db: Database.Database) {
  if (!hasTable(db, "attachment")) return [];
  const events = hasTable(db, "link_event")
    ? "+(select count(*) from link_event e where e.to_type='attachment' and e.to_id=a.id)"
    : "";
  const links = hasTable(db, "link")
    ? "+(select count(*) from link k where k.to_type='attachment' and k.to_id=a.id)"
    : "";
  return db
    .prepare(`select a.id,a.filename,a.size,
 (select count(*) from handoff_attachment l where l.attachment_id=a.id)${events} history,
 (select count(*) from handoff_attachment l where l.attachment_id=a.id and l.removed is null)${links} current
 from attachment a where a.kind='managed'`)
    .all() as Entry[];
}
/**
 * Whether a memory still links this attachment, or ever did (its history pins the bytes). reclaim's
 * candidates already exclude these; this re-checks inside the write, after candidates were listed.
 */
function memoryReferences(store: Store, id: string) {
  return !!store.db
    .prepare(`select 1 from link where to_type='attachment' and to_id=?
     union all select 1 from link_event where to_type='attachment' and to_id=? limit 1`)
    .get(id, id);
}
export function retained(store: Store): Retained[] {
  const root = storage(store.dataDir);
  const all = new Map(entries(store.db).map((e) => [e.id, { ...e, backups: 0 }]));
  for (const backup of listBackups(store.dataDir)) {
    const db = new Database(backup.path, { readonly: true, fileMustExist: true });
    try {
      for (const e of entries(db)) {
        if (!e.history) continue;
        const old = all.get(e.id) ?? { ...e, history: 0, current: 0, backups: 0 };
        old.backups++;
        all.set(e.id, old);
      }
    } finally {
      db.close();
    }
  }
  return [...all.values()].filter(
    (e) => !e.current && z.uuid().safeParse(e.id).success && existsSync(join(root, e.id)),
  );
}
export function purge(store: Store, id: string) {
  const key = z.uuid().parse(id);
  const root = storage(store.dataDir);
  return writeTx(store, () => {
    // Checked before the retained list, which leaves out anything still linked, so the message says why.
    if (store.db.prepare("select 1 from link where to_type='attachment' and to_id=?").get(key))
      invalid("Remove it from its memory first.");
    if (!retained(store).some((e) => e.id === key)) missing();
    if (
      store.db
        .prepare("select 1 from handoff_attachment where attachment_id=? and removed is null")
        .get(key)
    )
      invalid("Detach this file first.");
    const marker = join(root, `${key}.purged`);
    if (!existsSync(marker)) writeFileSync(marker, "purged", { flag: "wx", flush: true });
    rmSync(join(root, key), { force: true });
    return { id: key };
  });
}
// Run only following a successful backup and prune. A missing manifest or interrupted
// backup delays reclamation. Previously detached files stay pinned by revision links.
export function reclaim(store: Store) {
  const root = join(store.dataDir, "attachments");
  if (!existsSync(root)) return;
  const manifests = readdirSync(backupsDir(store.dataDir));
  if (
    manifests.some((f) => f.endsWith(".partial")) ||
    manifests.filter((f) => f.endsWith(".db")).length !== listBackups(store.dataDir).length
  )
    return;
  storage(store.dataDir);
  const candidates = retained(store).filter((e) => !e.history && !e.backups);
  writeTx(store, () => {
    for (const e of candidates) {
      if (store.db.prepare("select 1 from handoff_attachment where attachment_id=?").get(e.id))
        continue;
      if (memoryReferences(store, e.id)) continue;
      rmSync(join(root, e.id), { force: true });
      store.db.prepare("delete from attachment where id=?").run(e.id);
    }
  });
  for (const name of readdirSync(root)) {
    if (!/^[0-9a-f]{64}\.part$/.test(name)) continue;
    const path = join(root, name);
    if (!existsSync(`${path}.lock`) && Date.now() - statSync(path).mtimeMs > 86400000)
      rmSync(path, { force: true });
  }
}
