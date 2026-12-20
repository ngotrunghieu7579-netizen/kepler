import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { type Db, openConnection } from "./connection.js";
import { migrate, SCHEMA_VERSION, schemaVersion } from "./migrate.js";
import { DB_FILE, resolveDataDir } from "./paths.js";
import { assertNoPendingLegacy } from "./previous-name.js";

/**
 * Raised instead of writing when the database's schema is not this code's: newer (Kepler was
 * updated and this process is an old one), or older (a restore or an update is migrating it).
 */
export class NewerSchemaError extends Error {
  /** True: this process is older than the data; false: the data is being migrated. */
  readonly newer: boolean;
  constructor(found: number, newer = found > SCHEMA_VERSION) {
    super(
      newer
        ? "Memento was updated since this was started: restart Claude Desktop or Claude Code so it uses the new version."
        : "Memento's data is being updated or restored: try again in a moment.",
    );
    this.name = "NewerSchemaError";
    this.newer = newer;
  }
}

/**
 * kepler.db is missing while the data folder keeps an original aside as kepler-unreadable-<stamp>.db
 * (a restore that couldn't put it back). Opening would make a new, empty store there, and the
 * memories Claude then saved would be lost when the original is renamed back: refused instead.
 */
export class StrandedDataError extends Error {
  /** The kept files' names, newest first. */
  readonly kept: string[];
  constructor(kept: string[]) {
    super(`kepler.db is missing; the original data is kept as ${kept.join(", ")}`);
    this.name = "StrandedDataError";
    this.kept = kept;
  }
}

/** The originals kept aside, newest first, when kepler.db itself is missing; else none. */
export function strandedOriginals(dataDir: string): string[] {
  if (existsSync(join(dataDir, DB_FILE))) return [];
  let names: string[];
  try {
    names = readdirSync(dataDir);
  } catch {
    return [];
  }
  return names
    .filter((n) => /^kepler-unreadable-.+\.db$/.test(n))
    .sort()
    .reverse();
}

export interface Store {
  readonly db: Db;
  readonly dataDir: string;
  /** True when the database is newer than this code: reads work, writes are refused. */
  readonly readOnly: boolean;
  close(): void;
}

export interface OpenStoreOptions {
  dataDir?: string;
  /** See ConnectionOptions.busyTimeoutMs. */
  busyTimeoutMs?: number;
}

/** Opens the data folder's database, migrating it if it is older than this code. */
export function openStore(options: OpenStoreOptions = {}): Store {
  const dataDir = options.dataDir ?? resolveDataDir();
  // Never start an empty store beside data that has not been moved over yet (see previous-name.ts).
  assertNoPendingLegacy({ dataDir });
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, DB_FILE);
  const kept = strandedOriginals(dataDir);
  if (kept.length > 0) throw new StrandedDataError(kept);

  const { busyTimeoutMs } = options;
  let db = openConnection(file, { busyTimeoutMs });
  let readOnly = false;
  let newer: boolean;
  try {
    newer = migrate(db) > SCHEMA_VERSION || schemaVersion(db) > SCHEMA_VERSION;
  } catch (error) {
    db.close(); // let the file go at once: see openConnection
    throw error;
  }
  if (newer) {
    // An old process (Claude Desktop often keeps one alive) must never write with an old schema.
    db.close();
    db = openConnection(file, { readonly: true, busyTimeoutMs });
    readOnly = true;
  }

  return { db, dataDir, readOnly, close: () => db.close() };
}

/** Throws NewerSchemaError when writes are refused. Call before any file system change. */
export function assertWritable(store: Store): void {
  if (store.readOnly) throw new NewerSchemaError(schemaVersion(store.db), true);
  const found = schemaVersion(store.db);
  if (found !== SCHEMA_VERSION) throw new NewerSchemaError(found);
}

/**
 * Runs fn in a write transaction. Re-checks the schema version first on every write
 * (a cheap pragma), because the schema may have moved after this process opened the store.
 */
export function writeTx<T>(store: Store, fn: () => T): T {
  if (store.readOnly) throw new NewerSchemaError(schemaVersion(store.db), true);
  return store.db
    .transaction(() => {
      const found = schemaVersion(store.db);
      if (found !== SCHEMA_VERSION) throw new NewerSchemaError(found);
      const result = fn();
      if (typeof (result as { then?: unknown } | null)?.then === "function") {
        // An await inside would let the transaction commit before the work finishes.
        throw new Error("writeTx callback must be synchronous: it returned a promise.");
      }
      return result;
    })
    .immediate();
}
