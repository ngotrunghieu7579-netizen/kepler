import { join } from "node:path";
import { expect, it } from "vitest";
import { openConnection } from "../src/db/connection.js";
import { SCHEMA_VERSION } from "../src/db/migrate.js";
import m0001 from "../src/db/migrations/0001_init.sql";
import m0002 from "../src/db/migrations/0002_core.sql";
import m0003 from "../src/db/migrations/0003_vectors.sql";
import m0004 from "../src/db/migrations/0004_capture.sql";
import m0005 from "../src/db/migrations/0005_space.sql";
import m0006 from "../src/db/migrations/0006_layout.sql";
import m0007 from "../src/db/migrations/0007_planets.sql";
import m0008 from "../src/db/migrations/0008_skills.sql";
import m0009 from "../src/db/migrations/0009_topics.sql";
import m0010 from "../src/db/migrations/0010_topic_aliases.sql";
import m0011 from "../src/db/migrations/0011_conflict_reviews.sql";
import m0012 from "../src/db/migrations/0012_topic_refs.sql";
import m0013 from "../src/db/migrations/0013_handoffs.sql";
import { openStore } from "../src/db/open.js";
import { DB_FILE } from "../src/db/paths.js";
import { freshDataDir } from "./helpers.js";

/** A database exactly as version 13 left it. */
// biome-ignore lint/suspicious/noExportsInTest: later migration tests import this helper
export function databaseAt13(dir: string) {
  const raw = openConnection(join(dir, DB_FILE));
  for (const m of [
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
    m0011,
    m0012,
    m0013,
  ])
    raw.exec(m);
  raw.pragma("user_version = 13");
  return raw;
}

// biome-ignore lint/suspicious/noExportsInTest: later migration tests import this helper
export const t = "'2026-12-02T00:00:00.000Z'";

it("0014 tags old versions as revisions and gives version 1 a session only where the memory had one", () => {
  const dir = freshDataDir();
  const raw = databaseAt13(dir);
  raw.exec(`
    insert into session (id, client, title, started_at, created_at, updated_at)
      values ('s1', 'claude-code', 'S', ${t}, ${t}, ${t});
    insert into memory (id, title, body, kind, scope, source, session_id, created_at, updated_at) values
      ('a', 'A', 'B', 'note', 'general', 'summarizer', 's1', ${t}, ${t}),
      ('b', 'B', 'B', 'note', 'general', 'claude-code', null, ${t}, ${t});
    insert into memory_version (memory_id, version, title, body, kind, scope, project_id, pinned, archived, changed_by, reason, created_at) values
      ('a', 1, 'A', 'B', 'note', 'general', null, 0, 0, 'summarizer', null, ${t}),
      ('a', 2, 'A2', 'B', 'note', 'general', null, 0, 0, 'user', null, ${t}),
      ('b', 1, 'B', 'B', 'note', 'general', null, 0, 0, 'claude-code', null, ${t});`);
  raw.close();
  const store = openStore({ dataDir: dir });
  try {
    expect(store.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
    expect(
      store.db
        .prepare(
          "select memory_id, version, change, session_id, attribution from memory_version order by memory_id, version",
        )
        .all(),
    ).toEqual([
      {
        memory_id: "a",
        version: 1,
        change: "revision",
        session_id: "s1",
        attribution: "automatic",
      },
      { memory_id: "a", version: 2, change: "revision", session_id: null, attribution: null },
      { memory_id: "b", version: 1, change: "revision", session_id: null, attribution: null },
    ]);
  } finally {
    store.close();
  }
});

it("0014 adds a nullable tool_use_id that is null for existing rows, and the two partial indexes", () => {
  const dir = freshDataDir();
  const raw = databaseAt13(dir);
  raw.exec(`
    insert into memory (id, title, body, kind, scope, source, created_at, updated_at)
      values ('a', 'A', 'B', 'note', 'general', 'claude-code', ${t}, ${t});
    insert into memory_version (memory_id, version, title, body, kind, scope, project_id, pinned, archived, changed_by, reason, created_at)
      values ('a', 1, 'A', 'B', 'note', 'general', null, 0, 0, 'claude-code', null, ${t});`);
  raw.close();
  const store = openStore({ dataDir: dir });
  try {
    const columns = store.db.prepare("pragma table_info(memory_version)").all() as {
      name: string;
      notnull: number;
      type: string;
    }[];
    const toolUse = columns.find((c) => c.name === "tool_use_id");
    expect(toolUse).toMatchObject({ type: "TEXT", notnull: 0 });
    expect(columns.find((c) => c.name === "change")).toMatchObject({ type: "TEXT", notnull: 1 });
    expect(store.db.prepare("select tool_use_id from memory_version").all()).toEqual([
      { tool_use_id: null },
    ]);
    const indexes = store.db
      .prepare(
        "select name from sqlite_master where type = 'index' and tbl_name = 'memory_version'",
      )
      .all() as { name: string }[];
    expect(indexes.map((i) => i.name)).toEqual(
      expect.arrayContaining(["memory_version_session", "memory_version_evolution"]),
    );
  } finally {
    store.close();
  }
});

it("0015 gives each existing link one added event with no stamp", () => {
  const dir = freshDataDir();
  const raw = databaseAt13(dir);
  raw.exec(`
    insert into memory (id, title, body, kind, scope, source, created_at, updated_at) values
      ('a', 'A', 'B', 'note', 'general', 'user', ${t}, ${t}), ('b', 'B', 'B', 'note', 'general', 'user', ${t}, ${t});
    insert into memory_version (memory_id, version, title, body, kind, scope, project_id, pinned, archived, changed_by, reason, created_at) values
      ('a', 1, 'A', 'B', 'note', 'general', null, 0, 0, 'user', null, ${t});
    insert into link (from_id, to_id, to_type, kind, created_by, created_at) values ('a', 'b', 'memory', 'related', 'claude-code', ${t});`);
  raw.close();
  const store = openStore({ dataDir: dir });
  try {
    expect(
      store.db
        .prepare("select from_id, to_id, event, memory_version, actor, stamp from link_event")
        .all(),
    ).toEqual([
      {
        from_id: "a",
        to_id: "b",
        event: "added",
        memory_version: 1,
        actor: "claude-code",
        stamp: null,
      },
    ]);
  } finally {
    store.close();
  }
});
