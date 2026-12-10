// Plain reads and writes of the document tables. No zod, no ops.
import { randomUUID } from "node:crypto";
import type { DocAuthor, DocEntry } from "../types.js";
import type { Db } from "./connection.js";
import { foldName } from "./fold.js";

export interface DocRow {
  id: string;
  project_id: string;
  path: string;
  title: string;
  hash: string;
  recycled: 0 | 1;
  recycled_path: string | null;
}

export interface DocVersionRow {
  doc_id: string;
  version: number;
  content: string;
  hash: string;
  changed_by: DocAuthor;
  reason: string | null;
  created_at: string;
}

/** The live document at this path, ignoring case (Unicode too) and NFC/NFD form. */
export function getLiveDoc(db: Db, projectId: string, path: string): DocRow | undefined {
  const wanted = foldName(path);
  const rows = db
    .prepare("select * from document where project_id = ? and recycled = 0 order by rowid")
    .all(projectId) as DocRow[];
  return rows.find((r) => foldName(r.path) === wanted);
}

/** Live documents whose path starts with `prefix` (which ends in "/"), ignoring case. */
export function liveDocsUnder(db: Db, projectId: string, prefix: string): DocRow[] {
  const p = foldName(prefix);
  const rows = db
    .prepare("select * from document where project_id = ? and recycled = 0 order by path")
    .all(projectId) as DocRow[];
  return rows.filter((r) => foldName(r.path).startsWith(p));
}

export function setDocPath(db: Db, id: string, path: string, now: string): void {
  db.prepare("update document set path = ?, updated_at = ? where id = ?").run(path, now, id);
}

export function setDocRecycled(db: Db, id: string, recycledPath: string | null, now: string): void {
  db.prepare(
    "update document set recycled = ?, recycled_path = ?, updated_at = ? where id = ?",
  ).run(recycledPath === null ? 0 : 1, recycledPath, now, id);
}

/** The most recently recycled document that had this original path, ignoring case. */
export function latestRecycledDoc(db: Db, projectId: string, path: string): DocRow | undefined {
  const wanted = foldName(path);
  const rows = db
    .prepare(
      "select * from document where project_id = ? and recycled = 1 order by updated_at desc, rowid desc",
    )
    .all(projectId) as DocRow[];
  return rows.find((r) => foldName(r.path) === wanted);
}

export function recycledPathTaken(db: Db, projectId: string, recycledPath: string): boolean {
  const wanted = foldName(recycledPath);
  const rows = db
    .prepare(
      "select recycled_path from document where project_id = ? and recycled = 1 and recycled_path is not null",
    )
    .all(projectId) as { recycled_path: string }[];
  return rows.some((r) => foldName(r.recycled_path) === wanted);
}

export function insertDoc(
  db: Db,
  doc: { projectId: string; path: string; title: string; hash: string },
  now: string,
): string {
  const id = randomUUID();
  db.prepare(
    `insert into document (id, project_id, path, title, hash, recycled, created_at, updated_at)
     values (?, ?, ?, ?, ?, 0, ?, ?)`,
  ).run(id, doc.projectId, doc.path, doc.title, doc.hash, now, now);
  return id;
}

export function updateDoc(
  db: Db,
  id: string,
  fields: { title: string; hash: string },
  now: string,
): void {
  db.prepare("update document set title = ?, hash = ?, updated_at = ? where id = ?").run(
    fields.title,
    fields.hash,
    now,
    id,
  );
}

export function lastVersion(db: Db, docId: string): DocVersionRow | undefined {
  return db
    .prepare("select * from doc_version where doc_id = ? order by version desc limit 1")
    .get(docId) as DocVersionRow | undefined;
}

export function getVersion(db: Db, docId: string, version: number): DocVersionRow | undefined {
  return db
    .prepare("select * from doc_version where doc_id = ? and version = ?")
    .get(docId, version) as DocVersionRow | undefined;
}

export function listVersions(db: Db, docId: string): DocVersionRow[] {
  return db
    .prepare("select * from doc_version where doc_id = ? order by version")
    .all(docId) as DocVersionRow[];
}

export function insertVersion(
  db: Db,
  v: {
    docId: string;
    version: number;
    content: string;
    hash: string;
    changedBy: DocAuthor;
    reason: string | null;
  },
  now: string,
): void {
  db.prepare(
    `insert into doc_version (doc_id, version, content, hash, changed_by, reason, created_at)
     values (?, ?, ?, ?, ?, ?, ?)`,
  ).run(v.docId, v.version, v.content, v.hash, v.changedBy, v.reason, now);
}

export function replaceChunks(
  db: Db,
  docId: string,
  chunks: { heading: string; text: string }[],
): void {
  db.prepare("delete from doc_chunk where doc_id = ?").run(docId);
  const insert = db.prepare(
    "insert into doc_chunk (doc_id, seq, heading, text) values (?, ?, ?, ?)",
  );
  chunks.forEach((c, seq) => {
    insert.run(docId, seq, c.heading, c.text);
  });
}

export function listDocRows(
  db: Db,
  projectId: string,
  options: { folder?: string; includeRecycled?: boolean } = {},
): DocEntry[] {
  const rows = db
    .prepare(
      `select path, title, updated_at, recycled from document
       where project_id = ? ${options.includeRecycled ? "" : "and recycled = 0"}
       order by path, recycled`,
    )
    .all(projectId) as { path: string; title: string; updated_at: string; recycled: 0 | 1 }[];
  const prefix = options.folder === undefined ? null : `${options.folder}/`.toLowerCase();
  return rows
    .filter((r) => prefix === null || r.path.toLowerCase().startsWith(prefix))
    .map((r) => ({
      path: r.path,
      title: r.title,
      updatedAt: r.updated_at,
      recycled: r.recycled === 1,
    }));
}
