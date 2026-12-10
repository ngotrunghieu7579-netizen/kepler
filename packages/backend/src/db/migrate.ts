import type { Db } from "./connection.js";
import m0001 from "./migrations/0001_init.sql";
import m0002 from "./migrations/0002_core.sql";
import m0003 from "./migrations/0003_vectors.sql";
import m0004 from "./migrations/0004_capture.sql";
import m0005 from "./migrations/0005_space.sql";
import m0006 from "./migrations/0006_layout.sql";
import m0007 from "./migrations/0007_planets.sql";

/** Numbered migrations, in order. Index + 1 is the schema version it brings the database to. */
const MIGRATIONS: readonly string[] = [m0001, m0002, m0003, m0004, m0005, m0006, m0007];

/** The schema version this code was written for. */
export const SCHEMA_VERSION = MIGRATIONS.length;

export function schemaVersion(db: Db): number {
  return db.pragma("user_version", { simple: true }) as number;
}

/**
 * Brings an older database up to SCHEMA_VERSION inside one exclusive transaction,
 * so two processes opening it at once can't both migrate. Re-reads the version
 * after taking the lock: the other process may have migrated already.
 * Returns the version found; callers treat one above SCHEMA_VERSION as "newer than me".
 */
export function migrate(db: Db): number {
  if (schemaVersion(db) >= SCHEMA_VERSION) return schemaVersion(db);

  let found = 0;
  db.transaction(() => {
    found = schemaVersion(db);
    for (let v = found; v < SCHEMA_VERSION; v++) {
      db.exec(MIGRATIONS[v] as string);
    }
    if (found < SCHEMA_VERSION) db.pragma(`user_version = ${SCHEMA_VERSION}`);
  }).exclusive();
  return found;
}
