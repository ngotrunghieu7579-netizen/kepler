import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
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
import { NewerSchemaError, openStore, writeTx } from "../src/db/open.js";
import { DB_FILE } from "../src/db/paths.js";
import { dropProvenance, freshDataDir } from "./helpers.js";

function tableNames(dataDir: string): string[] {
  const raw = new Database(join(dataDir, DB_FILE), { readonly: true });
  const rows = raw
    .prepare("select name from sqlite_master where type = 'table' order by name")
    .all() as { name: string }[];
  raw.close();
  return rows.map((r) => r.name);
}

function setUserVersion(dataDir: string, version: number): void {
  const raw = new Database(join(dataDir, DB_FILE));
  raw.pragma(`user_version = ${version}`);
  raw.close();
}

const insertMemory = `insert into memory (id, title, body, kind, scope, source, created_at, updated_at)
  values ('m1', 'T', 'B', 'note', 'general', 'user', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z')`;

describe("migrations", () => {
  it("creates the schema in an empty data folder", () => {
    const dir = freshDataDir();
    const store = openStore({ dataDir: dir });
    expect(store.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
    expect(store.db.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(store.readOnly).toBe(false);
    store.close();
    expect(tableNames(dir)).toEqual(
      expect.arrayContaining(["change_log", "memory", "memory_version"]),
    );
  });

  it.each(["11", "12 topics", "12 handoffs"])(
    "upgrades %s without rewriting memory or skill history",
    (version) => {
      const dataDir = freshDataDir();
      const db = openConnection(join(dataDir, DB_FILE));
      for (const migration of [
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
      ])
        db.exec(migration);
      if (version !== "11") db.exec(version === "12 topics" ? m0012 : m0013);
      db.pragma(version === "11" ? "user_version = 11" : "user_version = 12");
      db.exec(insertMemory);
      db.exec(`insert into memory_version(memory_id,version,title,body,kind,scope,pinned,archived,changed_by,created_at)
 values ('m1',1,'T','B','note','general',0,0,'user','2026-12-01');
 insert into skill(id,name,body,body_hash,content_hash,first_seen_at,updated_at)
 values ('s1','Writer','Write','hash','hash','2026-12-01','2026-12-01');
 insert into skill_version(skill_id,version,name,body,content_hash,seen_at)
 values ('s1',1,'Writer','Write','hash','2026-12-01');`);
      const snapshot = (conn: typeof db) =>
        ["memory", "memory_version", "skill", "skill_version"].map((table) =>
          conn
            .prepare(
              // 0014 and 0030 add columns to these two; compare only the columns that existed before.
              table === "memory"
                ? "select rowid,id,title,body,kind,scope,project_id,source,session_id,pinned,archived,created_at,updated_at from memory"
                : table === "memory_version"
                  ? "select rowid,memory_id,version,title,body,kind,scope,project_id,pinned,archived,changed_by,reason,created_at from memory_version"
                  : `select rowid,* from ${table}`,
            )
            .all(),
        );
      const before = snapshot(db);
      db.close();
      const store = openStore({ dataDir });
      try {
        expect(snapshot(store.db)).toEqual(before);
        expect(store.db.prepare("select count(*) from topic_ref").pluck().get()).toBe(0);
        expect(store.db.pragma("foreign_key_check")).toEqual([]);
        expect(store.db.prepare("select count(*) from handoff").pluck().get()).toBe(0);
      } finally {
        store.close();
      }
    },
  );
  it("reopens an existing database without losing data", () => {
    const dir = freshDataDir();
    const first = openStore({ dataDir: dir });
    first.db.exec(insertMemory);
    first.close();

    const second = openStore({ dataDir: dir });
    expect(second.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
    expect(second.db.prepare("select count(*) as n from memory").get()).toEqual({ n: 1 });
    second.close();
  });

  it.each([20, 21, 22])("opens a beta library at version %i and preserves data", (version) => {
    const dir = freshDataDir();
    const first = openStore({ dataDir: dir });
    first.db.exec(insertMemory);
    if (version < 22) first.db.exec("drop table session_model");
    if (version < 21) first.db.exec("drop table session_parent");
    first.close();
    setUserVersion(dir, version);

    const store = openStore({ dataDir: dir });
    expect(store.readOnly).toBe(false);
    expect(store.db.prepare("select count(*) as n from memory").get()).toEqual({ n: 1 });
    writeTx(store, () => store.db.exec("update memory set title = 'Updated'"));
    store.close();
    expect(tableNames(dir)).toEqual(expect.arrayContaining(["session_parent", "session_model"]));
  });

  it("moves a version 25 library to AI upkeep: local suggestions and queued checks go", () => {
    const dir = freshDataDir();
    const first = openStore({ dataDir: dir });
    // Back to the version 25 shape.
    first.db.exec(`
      drop trigger judged_unlink; drop trigger sort_section_added; drop trigger sort_section_changed;
      drop trigger sort_section_removed; drop trigger sort_memory_moved;
      drop table ai_run; drop table sort_attempt; drop table sort_hold; drop table sort_batch_item;
      drop table sort_batch; drop table conflict_judged;
      alter table conflict_review drop column verdict; alter table conflict_review drop column newer;
      alter table conflict_review drop column point;
    `);
    first.db.exec(insertMemory);
    first.db.exec(`
      insert into memory(id,title,body,kind,scope,source,created_at,updated_at)
        values('m2','Other','x','fact','general','user','2026-01-01','2026-01-01');
      insert or replace into meta(key,value) values('conflict_model','multi'),('conflict_error','1');
      insert into job(kind,payload,status,created_at,updated_at,run_after) values
        ('check_conflicts','{"memoryId":"m2"}','queued','2026-01-01','2026-01-01','2026-01-01'),
        ('check_conflicts','{"memoryId":"m2"}','done','2026-01-01','2026-01-01','2026-01-01'),
        ('embed_memory','{"memoryId":"m2"}','queued','2026-01-01','2026-01-01','2026-01-01');
    `);
    const [a, b] = first.db.prepare("select id from memory order by id").pluck().all() as string[];
    const review = first.db.prepare(
      "insert into conflict_review(id,a,b,av,bv,model,score,similarity,strong,state,created) values(?,?,?,?,1,?,0.9,0.9,1,?,'2026-01-01')",
    );
    review.run("guess", a, b, 1, "multi", "possible");
    review.run("decided", a, b, 2, "multi", "confirmed");
    review.run("rule", a, b, 3, "checkout", "possible");
    first.close();
    setUserVersion(dir, 25);

    const store = openStore({ dataDir: dir });
    expect(store.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
    expect(store.db.prepare("select id from conflict_review order by id").pluck().all()).toEqual([
      "decided",
      "rule",
    ]);
    expect(store.db.prepare("select kind,status from job order by kind").all()).toEqual([
      { kind: "check_conflicts", status: "done" },
      { kind: "embed_memory", status: "queued" },
    ]);
    const meta = store.db.prepare("select value from meta where key=?").pluck();
    expect(meta.get("conflict_model")).toBe("off");
    expect(meta.get("conflict_error")).toBeUndefined();
    store.close();
    expect(tableNames(dir)).toEqual(
      expect.arrayContaining(["ai_run", "conflict_judged", "sort_attempt", "sort_batch"]),
    );
  });

  it("opens a database newer than the code read-only and refuses writes", () => {
    const dir = freshDataDir();
    openStore({ dataDir: dir }).close();
    setUserVersion(dir, SCHEMA_VERSION + 1);

    const store = openStore({ dataDir: dir });
    expect(store.readOnly).toBe(true);
    expect(store.db.prepare("select count(*) as n from memory").get()).toEqual({ n: 0 });
    expect(() => writeTx(store, () => store.db.exec(insertMemory))).toThrow(NewerSchemaError);
    expect(() => writeTx(store, () => store.db.exec(insertMemory))).toThrow(/Memento was updated/);
    store.close();
  });

  it("refuses a write when the schema moved after the store was opened", () => {
    const dir = freshDataDir();
    const store = openStore({ dataDir: dir });
    setUserVersion(dir, SCHEMA_VERSION + 1);

    expect(() => writeTx(store, () => store.db.exec(insertMemory))).toThrow(NewerSchemaError);
    expect(store.db.prepare("select count(*) as n from memory").get()).toEqual({ n: 0 });
    store.close();
  });

  it("says the data is being updated, not that Kepler was updated, when the schema is older (G-9)", () => {
    const dir = freshDataDir();
    const store = openStore({ dataDir: dir });
    setUserVersion(dir, SCHEMA_VERSION - 1);

    expect(() => writeTx(store, () => store.db.exec(insertMemory))).toThrow(NewerSchemaError);
    expect(() => writeTx(store, () => store.db.exec(insertMemory))).toThrow(
      /being updated or restored/,
    );
    expect(() => writeTx(store, () => store.db.exec(insertMemory))).not.toThrow(
      /Memento was updated/,
    );
    store.close();
  });

  it("records every memory change in change_log", () => {
    const store = openStore({ dataDir: freshDataDir() });
    store.db.exec(insertMemory);
    store.db.exec("update memory set title = 'T2' where id = 'm1'");
    store.db.exec("delete from memory where id = 'm1'");
    const rows = store.db.prepare("select tbl, row_id, op from change_log order by id").all();
    expect(rows).toEqual([
      { tbl: "memory", row_id: "m1", op: "insert" },
      { tbl: "memory", row_id: "m1", op: "update" },
      { tbl: "memory", row_id: "m1", op: "delete" },
    ]);
    store.close();
  });
  it("creates every milestone-1 table", () => {
    const dir = freshDataDir();
    openStore({ dataDir: dir }).close();
    expect(tableNames(dir)).toEqual(
      expect.arrayContaining([
        "project",
        "project_path",
        "ignored_path",
        "session",
        "link",
        "document",
        "doc_version",
        "doc_chunk",
        "memory_fts",
        "doc_chunk_fts",
        "job",
        "lease",
        "meta",
        "skill",
        "skill_version",
        "skill_install",
        "skill_fts",
        "skill_vec",
        "topic",
        "topic_member",
        "topic_alias",
        "topic_ref",
      ]),
    );
    expect(SCHEMA_VERSION).toBe(32);
  });

  it("clears undecided AI suggestions that repeat without a reason (0027), and nothing else", () => {
    const dir = freshDataDir();
    const first = openStore({ dataDir: dir });
    first.db.exec(`
      insert into memory(id,title,body,kind,scope,source,created_at,updated_at) values
        ('m1','One','x','fact','general','user','2026-01-01','2026-01-01'),
        ('m2','Two','x','fact','general','user','2026-01-01','2026-01-01');
    `);
    const review = first.db.prepare(
      "insert into conflict_review(id,a,b,av,bv,model,score,similarity,strong,state,created,verdict,point) values(?,'m1','m2',?,1,'ai',1,0.5,1,?,'2026-01-01',?,?)",
    );
    const judged = first.db.prepare(
      "insert into conflict_judged(a,b,av,bv,verdict,at) values('m1','m2',?,1,?,'2026-01-01')",
    );
    for (const [i, [id, state, verdict, point]] of [
      ["empty", "possible", "same", null],
      ["reason", "possible", "same", "Both say it."],
      ["decided", "dismissed", "same", null],
      ["other", "possible", "conflict", null],
    ].entries()) {
      review.run(id, i + 1, state, verdict, point);
      judged.run(i + 1, verdict);
    }
    first.close();
    setUserVersion(dir, 26);

    const { db } = openStore({ dataDir: dir });
    expect(db.prepare("select id from conflict_review order by av").pluck().all()).toEqual([
      "reason",
      "decided",
      "other",
    ]);
    expect(db.prepare("select verdict from conflict_judged order by av").pluck().all()).toEqual([
      "fine",
      "same",
      "same",
      "conflict",
    ]);
    db.close();
  });

  it("migrates a scaffold (version 1) database and keeps its memories searchable", () => {
    const dir = freshDataDir();
    const raw = new Database(join(dir, DB_FILE));
    raw.exec(m0001);
    raw.pragma("user_version = 1");
    raw.exec(insertMemory);
    raw.close();

    const store = openStore({ dataDir: dir });
    expect(store.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
    expect(
      store.db.prepare("select rowid from memory_fts where memory_fts match 'T'").all(),
    ).toHaveLength(1);
    expect(store.db.prepare("select kind, payload from job").all()).toEqual([
      { kind: "embed_memory", payload: '{"memoryId":"m1"}' },
    ]);
    expect(store.db.prepare("select status, attempts from job").get()).toEqual({
      status: "queued",
      attempts: 0,
    });
    store.close();
  });

  it("migrates a version 3 database, keeping its jobs (at priority 10) and sessions", () => {
    const dir = freshDataDir();
    const raw = openConnection(join(dir, DB_FILE));
    raw.exec(m0001);
    raw.exec(m0002);
    raw.exec(m0003);
    raw.pragma("user_version = 3");
    const t = "'2026-12-02T00:00:00.000Z'";
    raw.exec(`
      insert into session (id, client, title, started_at, ended_at, transcript_path, created_at, updated_at)
        values ('s1', 'claude-code', 'Old session', ${t}, ${t}, 'transcripts/s1.jsonl', ${t}, ${t});
      insert into job (kind, payload, status, attempts, run_after, created_at, updated_at)
        values ('embed_memory', '{"memoryId":"m9"}', 'queued', 2, ${t}, ${t}, ${t});
    `);
    raw.close();

    const store = openStore({ dataDir: dir });
    expect(store.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
    expect(store.db.prepare("select kind, attempts, priority from job").all()).toEqual([
      { kind: "embed_memory", attempts: 2, priority: 10 },
      // 0017: the captured Claude Code session is queued once for its skills.
      { kind: "scan_session", attempts: 0, priority: 2 },
    ]);
    expect(
      store.db
        .prepare(
          `select id, title, transcript_path, source_path, transcript_bytes, summarized_bytes,
             last_activity_at from session`,
        )
        .all(),
    ).toEqual([
      {
        id: "s1",
        title: "Old session",
        transcript_path: "transcripts/s1.jsonl",
        source_path: null,
        transcript_bytes: 0,
        summarized_bytes: 0,
        last_activity_at: null,
      },
    ]);
    store.close();
  });

  it("0005 maps old colors to ramps", () => {
    const dir = freshDataDir();
    const raw = openConnection(join(dir, DB_FILE));
    for (const m of [m0001, m0002, m0003, m0004]) raw.exec(m);
    raw.pragma("user_version = 4");
    const t = "'2026-12-02T00:00:00.000Z'";
    const old = ["sky", "sage", "apricot", "iris", "rose"];
    for (const color of old) {
      raw.exec(`insert into project (id, slug, name, color, created_by, created_at, updated_at)
        values ('${color}', '${color}', '${color}', '${color}', 'user', ${t}, ${t})`);
    }
    raw.close();

    const store = openStore({ dataDir: dir });
    expect(store.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
    expect(
      store.db.prepare("select id, color, surface, brief_with from project order by rowid").all(),
    ).toEqual([
      { id: "sky", color: "slate-blue", surface: null, brief_with: "[]" },
      { id: "sage", color: "sage", surface: null, brief_with: "[]" },
      { id: "apricot", color: "dusty-rose", surface: null, brief_with: "[]" },
      { id: "iris", color: "iris", surface: null, brief_with: "[]" },
      { id: "rose", color: "mauve", surface: null, brief_with: "[]" },
    ]);
    store.close();
  });

  it("0007 retires the stored layouts of 0006, keeping everything else", () => {
    const dir = freshDataDir();
    const raw = openConnection(join(dir, DB_FILE));
    for (const m of [m0001, m0002, m0003, m0004, m0005, m0006]) raw.exec(m);
    raw.pragma("user_version = 6");
    raw.exec(insertMemory);
    raw.exec(`
      insert into layout_run (id, created_at, memory_count, by_meaning, sun_inner, sun_outer, extent)
        values (7, '2026-12-04T00:00:00.000Z', 1, 0, 1.5, 2.1, 9);
      insert into layout_moon (run_id, memory_id, project_id, x, z, ux, uy)
        values (7, 'm1', null, 1, 2, null, null);
      insert into meta (key, value) values ('layout_applied_run', '7');
      insert into meta (key, value) values ('layout_refresh_requested', '1');
      insert into meta (key, value) values ('something_else', 'x');
      insert into job (kind, payload, status, priority, attempts, run_after, created_at, updated_at)
        values ('layout', '{}', 'queued', 5, 0, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z');
      insert into job (kind, payload, status, priority, attempts, run_after, created_at, updated_at)
        values ('embed_memory', '{"id":"m1"}', 'queued', 10, 0, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z');
    `);
    raw.close();

    const store = openStore({ dataDir: dir });
    expect(store.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
    const tables = tableNames(dir);
    for (const gone of ["layout_run", "layout_planet", "layout_moon"]) {
      expect(tables).not.toContain(gone);
    }
    expect(
      store.db.prepare("select count(*) as n from sqlite_master where name like 'layout_%'").get(),
    ).toEqual({ n: 0 });
    expect(store.db.prepare("select key from meta where key like 'layout_%'").all()).toEqual([]);
    expect(store.db.prepare("select value from meta where key = 'something_else'").get()).toEqual({
      value: "x",
    });
    expect(store.db.prepare("select kind from job").all()).toEqual([{ kind: "embed_memory" }]);
    expect(store.db.prepare("select count(*) as n from memory").get()).toEqual({ n: 1 });
    // A meta write no longer logs a layout change (the rows already there came from 0006's triggers).
    const logged = () =>
      store.db.prepare("select count(*) as n from change_log where tbl = 'layout'").get();
    const before = logged();
    store.db.exec("update meta set value = 'y' where key = 'something_else'");
    store.db.exec("insert into meta (key, value) values ('layout_applied_run', '8')");
    expect(logged()).toEqual(before);
    store.close();
  });

  it("0007 moves Basalt and Lichen projects to the new ramps and leaves the others", () => {
    const dir = freshDataDir();
    const raw = openConnection(join(dir, DB_FILE));
    for (const m of [m0001, m0002, m0003, m0004, m0005, m0006]) raw.exec(m);
    raw.pragma("user_version = 6");
    const t = "'2026-12-02T00:00:00.000Z'";
    for (const color of ["basalt", "lichen", "iris"]) {
      raw.exec(`insert into project (id, slug, name, color, created_by, created_at, updated_at)
        values ('${color}', '${color}', '${color}', '${color}', 'user', ${t}, ${t})`);
    }
    raw.close();

    const store = openStore({ dataDir: dir });
    expect(store.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
    expect(store.db.prepare("select id, color from project order by rowid").all()).toEqual([
      { id: "basalt", color: "deep-ocean" },
      { id: "lichen", color: "moss" },
      { id: "iris", color: "iris" },
    ]);
    store.close();
  });

  it("keeps memory_fts in step with memory updates and deletes", () => {
    const store = openStore({ dataDir: freshDataDir() });
    const hits = (word: string) =>
      store.db.prepare("select rowid from memory_fts where memory_fts match ?").all(word).length;
    store.db.exec(insertMemory.replace("'T'", "'alpha'"));
    expect(hits("alpha")).toBe(1);
    store.db.exec("update memory set title = 'beta' where id = 'm1'");
    expect(hits("alpha")).toBe(0);
    expect(hits("beta")).toBe(1);
    store.db.exec("delete from memory where id = 'm1'");
    expect(hits("beta")).toBe(0);
    store.close();
  });

  it.each([false, true])(
    "0030 upgrades a version 29 library, keeps it searchable and may run again (rerun: %s)",
    (rerun) => {
      const dir = freshDataDir();
      const before = openStore({ dataDir: dir });
      before.db.exec(insertMemory.replace("'T', 'B'", "'Alpha', 'Bravo'"));
      before.db.exec(`insert into memory_version(memory_id,version,title,body,kind,scope,pinned,archived,changed_by,created_at)
        values ('m1',1,'Alpha','Bravo','note','general',0,0,'user','2026-12-01')`);
      if (rerun) before.db.exec("update memory set failed_why = 'Kept reason' where id = 'm1'");
      // As version 29 left it: no column, and an index over the title and body only.
      else
        before.db.exec(`
          drop trigger memory_fts_insert; drop trigger memory_fts_delete; drop trigger memory_fts_update;
          drop table memory_fts;
          alter table memory drop column failed_why;
          alter table memory_version drop column failed_why;
          create virtual table memory_fts using fts5 (title, body, content = 'memory',
            content_rowid = 'rowid', tokenize = 'unicode61 remove_diacritics 2');
          create trigger memory_fts_insert after insert on memory begin
            insert into memory_fts (rowid, title, body) values (new.rowid, new.title, new.body);
          end;
          create trigger memory_fts_delete after delete on memory begin
            insert into memory_fts (memory_fts, rowid, title, body) values ('delete', old.rowid, old.title, old.body);
          end;
          create trigger memory_fts_update after update on memory begin
            insert into memory_fts (memory_fts, rowid, title, body) values ('delete', old.rowid, old.title, old.body);
            insert into memory_fts (rowid, title, body) values (new.rowid, new.title, new.body);
          end;
          insert into memory_fts (memory_fts) values ('rebuild');`);
      before.close();
      setUserVersion(dir, 29);

      const store = openStore({ dataDir: dir });
      const hits = (word: string) =>
        store.db.prepare("select rowid from memory_fts where memory_fts match ?").all(word).length;
      expect(store.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
      expect(store.db.prepare("select title, body, failed_why from memory").all()).toEqual([
        { title: "Alpha", body: "Bravo", failed_why: rerun ? "Kept reason" : null },
      ]);
      expect(store.db.prepare("select title, failed_why from memory_version").all()).toEqual([
        { title: "Alpha", failed_why: null },
      ]);
      expect([hits("alpha"), hits("bravo"), hits("kept")]).toEqual([1, 1, rerun ? 1 : 0]);
      store.db.exec("update memory set failed_why = 'EBUSY' where id = 'm1'");
      expect([hits("ebusy"), hits("kept"), hits("alpha")]).toEqual([1, 0, 1]);
      store.db.exec("update memory set failed_why = null where id = 'm1'");
      expect(hits("ebusy")).toBe(0);
      // Compares the index with the memory table, column by column.
      store.db.exec("insert into memory_fts (memory_fts, rank) values ('integrity-check', 1)");
      store.db.exec("delete from memory where id = 'm1'");
      expect(hits("alpha")).toBe(0);
      store.close();
    },
  );

  it("logs project, session, document, project_path and link changes", () => {
    const store = openStore({ dataDir: freshDataDir() });
    const t = "'2026-12-02T00:00:00.000Z'";
    store.db.exec(`
      insert into project (id, slug, name, color, created_by, created_at, updated_at)
        values ('p1', 'p', 'P', 'slate-blue', 'user', ${t}, ${t});
      insert into project_path (key, path, project_id, created_at) values ('k', 'C:k', 'p1', ${t});
      insert into session (id, client, title, started_at, created_at, updated_at)
        values ('s1', 'claude-code', 'S', ${t}, ${t}, ${t});
      insert into document (id, project_id, path, title, hash, created_at, updated_at)
        values ('d1', 'p1', 'a.md', 'A', 'h', ${t}, ${t});
      insert into link (from_id, to_id, to_type, kind, created_by, created_at)
        values ('m1', 's1', 'session', 'relates', 'user', ${t});
    `);
    expect(store.db.prepare("select tbl, row_id, op from change_log order by id").all()).toEqual([
      { tbl: "project", row_id: "p1", op: "insert" },
      { tbl: "project_path", row_id: "p1", op: "insert" },
      { tbl: "session", row_id: "s1", op: "insert" },
      { tbl: "document", row_id: "d1", op: "insert" },
      { tbl: "link", row_id: "m1", op: "insert" },
    ]);
    store.close();
  });
});

describe("the schema messages say it plainly (review, fix round 1)", () => {
  it("names no schema numbers and no process", () => {
    for (const message of [
      new NewerSchemaError(SCHEMA_VERSION + 1).message,
      new NewerSchemaError(SCHEMA_VERSION - 1, false).message,
    ]) {
      expect(message).not.toMatch(/schema|process|\d/);
      expect(message).toMatch(/^[A-Z][^\n]*\.$/);
    }
  });
});

it.each([9, 10])(
  "upgrades topic governance schema %i with conflict history and preserves pending placement",
  (version) => {
    const dataDir = freshDataDir();
    const before = openStore({ dataDir });
    before.db.exec(insertMemory);
    before.db.exec(
      "drop trigger review_version; drop trigger review_unlink; drop trigger review_project; drop trigger review_replacer_archived; drop table conflict_action; drop table conflict_review;",
    );
    dropProvenance(before.db);
    if (version === 9)
      before.db.exec(
        "drop table topic_pending;drop table topic_alias;drop trigger topic_pending_moved;",
      );
    else
      before.db
        .prepare("insert into topic_pending(memory_id, actor) values (?,?)")
        .run("m1", "codex");
    before.db.pragma(`user_version=${version}`);
    before.close();
    const after = openStore({ dataDir });
    try {
      expect(after.db.prepare("select count(*) from conflict_review").pluck().get()).toBe(0);
      expect(after.db.prepare("select count(*) from topic_pending").pluck().get()).toBe(
        version === 9 ? 0 : 1,
      );
      expect(after.db.prepare("select title from memory where id='m1'").pluck().get()).toBe("T");
    } finally {
      after.close();
    }
  },
);

it("keeps single-topic data when upgrading to 0012", () => {
  const dataDir = freshDataDir();
  const before = openStore({ dataDir });
  before.db.exec(insertMemory);
  before.db.exec(
    "insert into memory (id, title, body, kind, scope, source, created_at, updated_at) values ('m2','U','B','note','general','user','2026-12-02T00:00:00.000Z','2026-12-02T00:00:00.000Z'),('m3','V','B','note','general','user','2026-12-02T00:00:00.000Z','2026-12-02T00:00:00.000Z')",
  );
  before.db.exec(
    "insert into topic(id,project_id,name,folded,slot,creator) values ('a',null,'Deploy','deploy',0,'user'),('b',null,'Database','database',1,'user')",
  );
  before.db.exec(
    "insert into topic_member(memory_id,topic_id,actor) values ('m1','a','user'),('m2','a','codex'),('m3','b','user')",
  );
  const members = () =>
    before.db.prepare("select memory_id,topic_id,actor from topic_member order by memory_id").all();
  const kept = members();
  before.db.exec(
    "drop trigger topic_ref_needs_home; drop trigger topic_ref_not_home; drop trigger topic_ref_same_scope; drop trigger topic_ref_home_moved; drop trigger topic_ref_home_dropped; drop trigger unref_moved_memory; drop trigger ref_added; drop trigger ref_changed; drop trigger ref_removed; drop table topic_ref;",
  );
  dropProvenance(before.db);
  before.db.pragma("user_version=11");
  before.close();
  for (let run = 0; run < 2; run++) {
    const after = openStore({ dataDir });
    try {
      expect(after.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
      expect(
        after.db
          .prepare("select memory_id,topic_id,actor from topic_member order by memory_id")
          .all(),
      ).toEqual(kept);
      expect(after.db.prepare("select count(*) from topic_ref").pluck().get()).toBe(0);
    } finally {
      after.close();
    }
  }
});
