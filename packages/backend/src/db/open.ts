import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Db, openConnection } from "./connection.js";
import { migrate, SCHEMA_VERSION, schemaVersion } from "./migrate.js";
import { DB_FILE, resolveDataDir } from "./paths.js";
import { assertNoPendingLegacy } from "./previous-name.js";

/** Raised instead of writing with an old schema. */
export class NewerSchemaError extends Error {
  constructor(found: number) {
    super(
      `Kepler was updated (database schema ${found}, this process knows ${SCHEMA_VERSION}). ` +
        "Restart Claude Desktop or Claude Code so it uses the new version.",
    );
    this.name = "NewerSchemaError";
  }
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

  const { busyTimeoutMs } = options;
  let db = openConnection(file, { busyTimeoutMs });
  let readOnly = false;
  if (migrate(db) > SCHEMA_VERSION || schemaVersion(db) > SCHEMA_VERSION) {
    // An old process (Claude Desktop often keeps one alive) must never write with an old schema.
    db.close();
    db = openConnection(file, { readonly: true, busyTimeoutMs });
    readOnly = true;
  }

  return { db, dataDir, readOnly, close: () => db.close() };
}

/** Throws NewerSchemaError when writes are refused. Call before any file system change. */
export function assertWritable(store: Store): void {
  if (store.readOnly) throw new NewerSchemaError(schemaVersion(store.db));
  const found = schemaVersion(store.db);
  if (found !== SCHEMA_VERSION) throw new NewerSchemaError(found);
}

/**
 * Runs fn in a write transaction. Re-checks the schema version first on every write
 * (a cheap pragma), because the schema may have moved after this process opened the store.
 */
export function writeTx<T>(store: Store, fn: () => T): T {
  if (store.readOnly) throw new NewerSchemaError(schemaVersion(store.db));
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
