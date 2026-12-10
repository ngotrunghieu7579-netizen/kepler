import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";

export type Db = Database.Database;

export interface ConnectionOptions {
  readonly?: boolean;
  /** How long to wait on a locked database. Default 5000. Hooks pass less: Claude Code kills them early. */
  busyTimeoutMs?: number;
}

/**
 * Opens a SQLite file (or ":memory:") with Kepler's pragmas and sqlite-vec loaded.
 * No migrations here: see db/open.ts.
 */
export function openConnection(file: string, options: ConnectionOptions = {}): Db {
  const db = new Database(file, { readonly: options.readonly ?? false });
  // Many readers, one writer at a time across processes; writes are short.
  db.pragma(`busy_timeout = ${Math.trunc(options.busyTimeoutMs ?? 5000)}`);
  if (!options.readonly) db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  sqliteVec.load(db);
  return db;
}
