import { checkCheckoutClaims } from "./checkout-reviews.js";
import type { Db } from "./connection.js";
import m0001 from "./migrations/0001_init.sql";
import m0002 from "./migrations/0002_core.sql";
import m0003 from "./migrations/0003_vectors.sql";
import m0004 from "./migrations/0004_capture.sql";
import m0005 from "./migrations/0005_space.sql";
import m0006 from "./migrations/0006_layout.sql";
import m0007 from "./migrations/0007_planets.sql";
import m0008 from "./migrations/0008_skills.sql";
import m0009 from "./migrations/0009_topics.sql";
import m0010 from "./migrations/0010_topic_aliases.sql";
import m0011 from "./migrations/0011_conflict_reviews.sql";
import m0012 from "./migrations/0012_topic_refs.sql";
import m0013 from "./migrations/0013_handoffs.sql";
import m0014 from "./migrations/0014_version_provenance.sql";
import m0015 from "./migrations/0015_link_events.sql";
import m0016 from "./migrations/0016_attachment_recorded.sql";
import m0017 from "./migrations/0017_session_skills.sql";
import m0018 from "./migrations/0018_session_commits.sql";
import m0019 from "./migrations/0019_session_briefings.sql";
import m0020 from "./migrations/0020_codex_commits.sql";
import m0021 from "./migrations/0021_session_parent.sql";
import m0022 from "./migrations/0022_session_model.sql";
import m0023 from "./migrations/0023_topic_hierarchy.sql";
import m0024 from "./migrations/0024_checkout_reviews.sql";
import m0025 from "./migrations/0025_impact_dismissals.sql";
import m0026 from "./migrations/0026_ai_maintenance.sql";
import m0027 from "./migrations/0027_reasonless_same.sql";
import m0028 from "./migrations/0028_library_maintenance.sql";
import m0029 from "./migrations/0029_memory_passages.sql";
import m0030 from "./migrations/0030_failed_approaches.sql";
import m0031 from "./migrations/0031_memory_files.sql";
import m0032 from "./migrations/0032_session_titles.sql";

/** A step is SQL, or code for a step that must look at the schema first. */
type Migration = string | ((db: Db) => void);

const PARENT_COLUMN = /^\s*alter table topic add column parent_id[^;]*;/im;
/**
 * 0023 adds topic.parent_id. A restored file or an earlier preview may have the column already, and
 * alter table add column is not re-runnable, so it is skipped then; the rest of 0023 is idempotent.
 */
function topicHierarchy(db: Db) {
  const columns = db.prepare("select name from pragma_table_info('topic')").pluck().all();
  db.exec(columns.includes("parent_id") ? m0023.replace(PARENT_COLUMN, "") : m0023);
}

/** 0026 adds columns to conflict_review: each is skipped when a restored file already has it. */
function aiMaintenance(db: Db) {
  const have = new Set(
    db.prepare("select name from pragma_table_info('conflict_review')").pluck().all(),
  );
  db.exec(
    m0026.replace(/^alter table conflict_review add column (\w+)[^;]*;/gim, (sql, column) =>
      have.has(column) ? "" : sql,
    ),
  );
}

/** 0030 adds failed_why to two tables. As in topicHierarchy, a column that is there is skipped. */
function failedApproaches(db: Db) {
  let sql = m0030;
  for (const table of ["memory", "memory_version"]) {
    const columns = db.prepare("select name from pragma_table_info(?)").pluck().all(table);
    if (columns.includes("failed_why"))
      sql = sql.replace(`alter table ${table} add column failed_why text;`, "");
  }
  db.exec(sql);
}

/** Numbered migrations, in order. Index + 1 is the schema version it brings the database to. */
const MIGRATIONS: readonly Migration[] = [
  m0001,
  m0002,
  m0003,
  m0004,
  m0005,
  m0006,
  m0007,
  m0008,
  m0009,
  m0010,
  // Earlier #28 checkouts may only have created the alias table. Both steps are idempotent.
  `${m0010}\n${m0011}`,
  m0012,
  // Earlier Handoffs previews used version 12. Both migrations are idempotent.
  `${m0012}\n${m0013}`,
  // Not re-runnable (alter table add column): never combine with an older entry.
  m0014,
  m0015,
  m0016,
  m0017,
  m0018,
  m0019,
  m0020,
  m0021,
  m0022,
  topicHierarchy,
  m0024,
  m0025,
  aiMaintenance,
  m0027,
  (db) => {
    const hasDuration = db
      .prepare("select 1 from pragma_table_info('ai_run') where name='duration_ms'")
      .get();
    db.exec(
      hasDuration ? m0028.replace("alter table ai_run add column duration_ms integer;", "") : m0028,
    );
  },
  m0029,
  failedApproaches,
  m0031,
  (db) => {
    if (!db.prepare("select 1 from pragma_table_info('session') where name='title_origin'").get())
      db.exec(m0032);
  },
];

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
    // A restore copies an older file under a live connection, whose cached schema is then stale.
    // Reading the catalogue inside the lock makes SQLite reload it, so a migration that is not
    // re-runnable (alter table add column) sees the real columns.
    db.prepare("select count(*) from sqlite_master").pluck().get();
    found = schemaVersion(db);
    for (let v = found; v < SCHEMA_VERSION; v++) {
      const step = MIGRATIONS[v] as Migration;
      if (typeof step === "string") db.exec(step);
      else step(db);
    }
    if (found >= SCHEMA_VERSION) return;
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
    // Run application queries only after *all* numbered steps. The marker, reviews and
    // schema change commit together, so failed upgrades are safe to retry on open or restore.
    if (db.prepare("delete from meta where key='checkout_reviews_pending'").run().changes)
      checkCheckoutClaims(db);
  }).exclusive();
  return found;
}
