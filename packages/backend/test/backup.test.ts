import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openConnection } from "../src/db/connection.js";
import { openStore, type Store } from "../src/db/open.js";
import { embedHandlers } from "../src/embed/handlers.js";
import { setEmbedderForTests } from "../src/embed/model.js";
import { drain } from "../src/jobs/worker.js";
import { forgetMemory, saveMemory } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import {
  backupIfDue,
  backupNow,
  backupSettings,
  backupsDir,
  listBackups,
  restoreBackup,
  setBackupSettings,
} from "../src/ops-app-only/backup.js";
import { exportEverything, fileSlug } from "../src/ops-app-only/export.js";
import { deleteMemoryForever } from "../src/ops-app-only/memory.js";
import { conceptEmbedder, freshDataDir, freshStore, saved } from "./helpers.js";

afterEach(() => setEmbedderForTests(null));

async function mem(store: Store, title: string, body: string) {
  return saved(await saveMemory(store, "user", { title, body }));
}

const titles = (store: Store) =>
  (store.db.prepare("select title from memory order by title").all() as { title: string }[]).map(
    (r) => r.title,
  );

/** The id of the memory whose vector is nearest to "coffee", read straight from the vector table. */
async function nearestToCoffee(db: Store["db"]): Promise<string | undefined> {
  const [v] = await conceptEmbedder("", ["coffee"]);
  const row = db
    .prepare(
      `select m.id from (select rowid from memory_vec where embedding match ? and k = 1) v
       join memory m on m.rowid = v.rowid`,
    )
    .get(Buffer.from((v as Float32Array).buffer)) as { id: string } | undefined;
  return row?.id;
}

describe("backupNow", () => {
  it("keeps memory rowids and memory_vec intact", async () => {
    setEmbedderForTests(conceptEmbedder);
    const store = freshStore();
    await mem(store, "Tiger facts", "a feline");
    const dropped = await mem(store, "Dropped", "pnpm notes");
    const coffee = await mem(store, "Morning drink", "espresso every day");
    forgetMemory(store, "user", { id: dropped.id });
    deleteMemoryForever(store, { id: dropped.id }); // leaves a gap in the rowids
    await drain({ store, handlers: embedHandlers });
    const rowids = store.db.prepare("select rowid, id from memory order by rowid").all();
    expect(rowids).toHaveLength(2);

    const { path } = await backupNow(store);

    const copy = openConnection(path, { readonly: true });
    try {
      expect(copy.prepare("select rowid, id from memory order by rowid").all()).toEqual(rowids);
      expect(copy.prepare("select count(*) as n from memory_vec").get()).toEqual({ n: 2 });
      expect(await nearestToCoffee(copy)).toBe(coffee.id);
      expect(copy.pragma("integrity_check", { simple: true })).toBe("ok");
    } finally {
      copy.close();
    }
    // One plain file: nothing like -wal, -shm or .partial is left beside it.
    expect(readdirSync(backupsDir(store.dataDir))).toEqual([path.split(/[\\/]/).pop()]);
  });

  it("prunes to keep", async () => {
    const store = freshStore();
    writeFileSync(join(store.dataDir, "config.json"), JSON.stringify({ backups: { keep: 3 } }));
    const made: string[] = [];
    for (let i = 0; i < 5; i++) {
      made.push((await backupNow(store, { now: new Date(Date.UTC(2026, 11, 1 + i)) })).path);
    }
    expect(listBackups(store.dataDir).map((b) => b.path)).toEqual(made.slice(2).reverse());
  });

  it("keeps 7 by default, and two backups in the same millisecond do not clash", async () => {
    const store = freshStore();
    const now = new Date(Date.UTC(2026, 11, 1));
    const a = await backupNow(store, { now });
    const b = await backupNow(store, { now });
    expect(a.path).not.toBe(b.path);
    expect(listBackups(store.dataDir)).toHaveLength(2);
    for (let i = 0; i < 8; i++)
      await backupNow(store, { now: new Date(Date.UTC(2026, 11, 2 + i)) });
    expect(listBackups(store.dataDir)).toHaveLength(7);
  });

  it("lists newest first with a path, a time and a size", async () => {
    const store = freshStore();
    await backupNow(store, { now: new Date("2026-12-01T10:00:00.000Z") });
    await backupNow(store, { now: new Date("2026-12-02T10:00:00.000Z") });
    const list = listBackups(store.dataDir);
    expect(list.map((b) => b.time)).toEqual([
      "2026-12-02T10:00:00.000Z",
      "2026-12-01T10:00:00.000Z",
    ]);
    expect(list[0]?.size).toBeGreaterThan(0);
    expect(listBackups(freshDataDir())).toEqual([]);
  });
});

describe("backupIfDue", () => {
  const T = new Date("2026-12-04T12:00:00.000Z");
  it("backs up when there is none, skips when the newest is under a day old, backs up when older", async () => {
    const store = freshStore();
    expect(await backupIfDue(store, T)).not.toBeNull();
    expect(await backupIfDue(store, new Date(T.getTime() + 23 * 3_600_000))).toBeNull();
    expect(await backupIfDue(store, new Date(T.getTime() + 25 * 3_600_000))).not.toBeNull();
    expect(listBackups(store.dataDir)).toHaveLength(2);
  });

  it("does nothing when daily backups are off", async () => {
    const store = freshStore();
    setBackupSettings(store, { daily: false });
    expect(await backupIfDue(store, T)).toBeNull();
    expect(listBackups(store.dataDir)).toEqual([]);
  });
});

describe("backup settings", () => {
  it("defaults to daily on and 7, writes only the backups key and keeps the rest", () => {
    const store = freshStore();
    expect(backupSettings(store)).toEqual({ daily: true, keep: 7 });
    writeFileSync(
      join(store.dataDir, "config.json"),
      JSON.stringify({ appearance: "dark", summarizer: { model: "sonnet" } }),
    );
    expect(setBackupSettings(store, { keep: 3 })).toEqual({ daily: true, keep: 3 });
    expect(setBackupSettings(store, { daily: false })).toEqual({ daily: false, keep: 3 });
    expect(JSON.parse(readFileSync(join(store.dataDir, "config.json"), "utf8"))).toEqual({
      appearance: "dark",
      summarizer: { model: "sonnet" },
      backups: { daily: false, keep: 3 },
    });
    expect(() => setBackupSettings(store, { keep: 0 })).toThrow();
  });
});

describe("restoreBackup", () => {
  it("makes a backup of the current state first, then brings the old state back", async () => {
    setEmbedderForTests(conceptEmbedder);
    const store = freshStore();
    const coffee = await mem(store, "Morning drink", "espresso every day");
    await drain({ store, handlers: embedHandlers });
    const { path } = await backupNow(store, { now: new Date("2026-12-01T10:00:00.000Z") });
    await mem(store, "Added later", "pnpm notes");
    expect(titles(store)).toEqual(["Added later", "Morning drink"]);

    // A second connection stands for the worker or an MCP server that has the file open.
    const other = openStore({ dataDir: store.dataDir });
    const { safetyBackup } = await restoreBackup(store, { path });

    expect(titles(store)).toEqual(["Morning drink"]);
    expect(titles(other)).toEqual(["Morning drink"]);
    expect(await nearestToCoffee(store.db)).toBe(coffee.id);
    // The state that was replaced is in a new backup.
    expect(listBackups(store.dataDir).map((b) => b.path)).toContain(safetyBackup);
    expect(safetyBackup).not.toBe(path);
    const before = openConnection(safetyBackup, { readonly: true });
    try {
      expect(
        (
          before.prepare("select title from memory order by title").all() as { title: string }[]
        ).map((r) => r.title),
      ).toEqual(["Added later", "Morning drink"]);
    } finally {
      before.close();
    }
    // The store still writes, and the new row is visible to the other connection.
    await mem(store, "After restore", "tiger");
    expect(titles(other)).toEqual(["After restore", "Morning drink"]);
    other.close();
  });

  it("keeps the backup being restored even with keep = 1", async () => {
    const store = freshStore();
    setBackupSettings(store, { keep: 1 });
    const { path } = await backupNow(store, { now: new Date("2026-12-01T10:00:00.000Z") });
    await restoreBackup(store, { path });
    expect(listBackups(store.dataDir).map((b) => b.path)).toContain(path);
  });

  it("refuses a path outside the backups folder, a stranger file and a missing backup", async () => {
    const store = freshStore();
    const outside = join(freshDataDir(), "kepler-20260101-000000-000.db");
    writeFileSync(outside, "x");
    await expect(restoreBackup(store, { path: outside })).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(restoreBackup(store, { path: "kepler-x.db" })).rejects.toMatchObject({
      code: "invalid",
    });
    const dir = backupsDir(store.dataDir);
    mkdirSync(dir, { recursive: true });
    await expect(
      restoreBackup(store, { path: join(dir, "kepler-20260101-000000-000.db") }),
    ).rejects.toMatchObject({ code: "not_found" });
    writeFileSync(join(dir, "kepler-20260102-000000-000.db"), "this is not a database at all");
    await expect(
      restoreBackup(store, { path: join(dir, "kepler-20260102-000000-000.db") }),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(listBackups(store.dataDir)).toHaveLength(1); // no safety backup was made for a refused restore
  });

  it("refuses a backup from a newer schema and changes nothing", async () => {
    const store = freshStore();
    await mem(store, "Keep me", "x");
    const { path } = await backupNow(store);
    const raw = openConnection(path);
    raw.pragma("user_version = 99");
    raw.close();
    await expect(restoreBackup(store, { path })).rejects.toThrow(/newer Memento/);
    // Said plainly: no schema numbers (review, fix round 1).
    await expect(restoreBackup(store, { path })).rejects.toThrow(/^[^\d]*$/);
    expect(titles(store)).toEqual(["Keep me"]);
  });

  it("answers conflict, and changes nothing, while another process holds the write lock", async () => {
    const store = freshStore();
    await mem(store, "Keep me", "x");
    const { path } = await backupNow(store, { now: new Date("2026-12-01T10:00:00.000Z") });
    await mem(store, "Newer", "y");
    const other = openStore({ dataDir: store.dataDir });
    other.db.exec("begin immediate");
    try {
      await expect(restoreBackup(store, { path })).rejects.toMatchObject({ code: "conflict" });
    } finally {
      other.db.exec("rollback");
      other.close();
    }
    expect(titles(store)).toEqual(["Keep me", "Newer"]);
    await restoreBackup(store, { path });
    expect(titles(store)).toEqual(["Keep me"]);
  });
});

describe("exportEverything", () => {
  it("writes one .md per active memory with title, kind, project and body (Vietnamese slugs)", async () => {
    const store = freshStore();
    const project = createProject(store, "user", { name: "Đồ án Orbit" });
    const a = saved(
      await saveMemory(store, "user", {
        title: "Cà phê buổi sáng",
        body: "Tôi uống espresso.\n\nKhông đường.",
        kind: "preference",
        project: project.id,
      } as never),
    );
    const b = await mem(store, "Tiger facts", "one");
    const c = await mem(store, "Pnpm notes", "two");
    const gone = await mem(store, "Archived thing", "hidden");
    forgetMemory(store, "user", { id: gone.id });
    const dir = join(freshDataDir(), "out");

    const { files } = exportEverything(store, { dir });

    const names = readdirSync(dir).sort();
    expect(files).toBe(4); // three memories and kepler-export.json
    expect(names).toHaveLength(4);
    expect(names.every((n) => /^[a-z0-9.-]+$/.test(n))).toBe(true); // safe on Windows
    const coffee = names.find((n) => n.startsWith("ca-phe-buoi-sang-")) as string;
    const text = readFileSync(join(dir, coffee), "utf8");
    expect(text).toContain('title: "Cà phê buổi sáng"');
    expect(text).toContain("kind: preference");
    expect(text).toContain('project: "Đồ án Orbit"');
    expect(text).toContain("Tôi uống espresso.\n\nKhông đường.");
    expect(names.some((n) => n.startsWith("archived-thing"))).toBe(false);

    const json = JSON.parse(readFileSync(join(dir, "kepler-export.json"), "utf8"));
    expect(json.memories.map((m: { id: string }) => m.id).sort()).toEqual(
      [a.id, b.id, c.id, gone.id].sort(),
    );
    const archived = json.memories.find((m: { id: string }) => m.id === gone.id);
    expect(archived.archived).toBe(1); // everything is in the JSON, archived ones too
    expect(archived.versions.length).toBeGreaterThan(0);
    expect(json.projects).toHaveLength(1);
  });

  it("refuses a relative folder", () => {
    expect(() => exportEverything(freshStore(), { dir: "out" })).toThrow(/full folder path/);
  });

  it("refuses a network folder, as the picker does (G-27)", () => {
    const store = freshStore();
    for (const dir of [
      String.raw`\\server\share\kepler`,
      "//server/share/kepler",
      String.raw`\\?\C:\x`,
    ]) {
      expect(() => exportEverything(store, { dir })).toThrow(/not a network folder/);
    }
  });

  it("fileSlug is never empty and strips marks and đ", () => {
    expect(fileSlug("Đường đi")).toBe("duong-di");
    expect(fileSlug("???")).toBe("memory");
    expect(fileSlug("a".repeat(200))).toHaveLength(60);
  });
});
