// The host's recovery mode (G-1, G-9, G-10): what a database that can't be opened becomes, and
// restoring a backup over it without the normal host.
import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import { openConnection } from "../src/db/connection.js";
import { SCHEMA_VERSION } from "../src/db/migrate.js";
import { openStore, StrandedDataError } from "../src/db/open.js";
import { KeplerError } from "../src/errors.js";
import { classifyOpenError, hostProblem, recoveryHandler } from "../src/host/recovery.js";
import { saveMemory } from "../src/ops/memory.js";
import {
  backupNow,
  listBackups,
  restoreBackup,
  restoreUnreadable,
} from "../src/ops-app-only/backup.js";
import { freshDataDir, freshStore } from "./helpers.js";

const GARBAGE = "this is not a database, it is a text file that is long enough to be read\n".repeat(
  200,
);

/** A data folder with one backup holding one memory, whose kepler.db is then overwritten with garbage. */
async function brokenWithBackup(): Promise<{ dataDir: string; backup: string }> {
  const dataDir = freshDataDir();
  const store = openStore({ dataDir });
  await saveMemory(store, "user", { title: "Kept", body: "from the backup" });
  const { path } = await backupNow(store);
  store.close();
  for (const s of ["-wal", "-shm"])
    if (existsSync(join(dataDir, `kepler.db${s}`)))
      writeFileSync(join(dataDir, `kepler.db${s}`), "");
  writeFileSync(join(dataDir, "kepler.db"), GARBAGE);
  return { dataDir, backup: path };
}

function openError(dataDir: string): unknown {
  try {
    openStore({ dataDir }).close();
  } catch (error) {
    return error;
  }
  throw new Error("expected openStore to fail");
}

describe("a database that can't be opened is let go at once (fix round 3)", () => {
  // The host's failed open kept kepler.db open until garbage collection, so the recovery screen's
  // Restore could not move it aside ("in use by another program") on Windows.
  it("openConnection closes the file when the open fails", () => {
    const dataDir = freshDataDir();
    const file = join(dataDir, "kepler.db");
    writeFileSync(file, GARBAGE);
    expect(() => openConnection(file)).toThrow(/not a database/);
    expect(() => renameSync(file, `${file}.aside`)).not.toThrow();
  });

  it("openStore closes the file when the open fails", () => {
    const dataDir = freshDataDir();
    const file = join(dataDir, "kepler.db");
    writeFileSync(file, GARBAGE);
    expect(() => openStore({ dataDir })).toThrow(/not a database/);
    expect(() => renameSync(file, `${file}.aside`)).not.toThrow();
  });

  it("the recovery screen's Restore works right after the host's failed open", async () => {
    const { dataDir, backup } = await brokenWithBackup();
    expect(() => openStore({ dataDir })).toThrow();
    const answer = recoveryHandler(dataDir, hostProblem("unreadable", join(dataDir, "kepler.db")));
    expect(
      await answer({ id: 1, method: "restoreBackup", params: { path: backup } }),
    ).toMatchObject({ ok: true });
  });
});

describe("classifyOpenError", () => {
  it("calls a garbage kepler.db unreadable, with Restore offered", async () => {
    const { dataDir } = await brokenWithBackup();
    const problem = classifyOpenError(openError(dataDir), dataDir);
    expect(problem.kind).toBe("unreadable");
    expect(problem.canRestore).toBe(true);
    expect(problem.path).toBe(join(dataDir, "kepler.db"));
    expect(problem.message).toBe("Kepler can't open its data file. It may be damaged.");
  });

  it("sorts disk full and locked apart", () => {
    expect(
      classifyOpenError(Object.assign(new Error("x"), { code: "SQLITE_FULL" }), "D").kind,
    ).toBe("disk_full");
    expect(classifyOpenError(Object.assign(new Error("x"), { code: "ENOSPC" }), "D").kind).toBe(
      "disk_full",
    );
    expect(
      classifyOpenError(Object.assign(new Error("x"), { code: "SQLITE_BUSY" }), "D").kind,
    ).toBe("locked");
  });

  it("never offers Restore for a newer schema", () => {
    const problem = hostProblem("newer", "D");
    expect(problem.canRestore).toBe(false);
    expect(problem.message).toMatch(/newer version of Kepler/);
  });
});

describe("recoveryHandler", () => {
  it("lists the backups, newest first, and refuses every other call with the problem's sentence", async () => {
    const { dataDir, backup } = await brokenWithBackup();
    const answer = recoveryHandler(dataDir, hostProblem("unreadable", join(dataDir, "kepler.db")));
    const listed = await answer({ id: 1, method: "listBackups", params: {} });
    expect(listed).toMatchObject({ id: 1, ok: true });
    expect((listed as { result: { path: string }[] }).result.map((b) => b.path)).toEqual([backup]);
    const other = await answer({ id: 2, method: "countAll", params: {} });
    expect(other).toEqual({
      id: 2,
      ok: false,
      error: "Kepler can't open its data file. It may be damaged.",
      code: "unavailable",
    });
  });

  it("restores a backup over a garbage kepler.db and keeps the garbage file aside", async () => {
    const { dataDir, backup } = await brokenWithBackup();
    const answer = recoveryHandler(dataDir, hostProblem("unreadable", join(dataDir, "kepler.db")));
    const restored = await answer({ id: 1, method: "restoreBackup", params: { path: backup } });
    expect(restored).toMatchObject({ ok: true });
    const keptAs = (restored as { result: { keptAs: string } }).result.keptAs;
    expect(readFileSync(keptAs, "utf8")).toBe(GARBAGE);

    const store = openStore({ dataDir });
    expect(store.readOnly).toBe(false);
    expect(store.db.prepare("select title from memory").all()).toEqual([{ title: "Kept" }]);
    store.close();
    // Nothing deleted: the backup is still there.
    expect(listBackups(dataDir).map((b) => b.path)).toEqual([backup]);
  });

  it("migrates a backup from an older schema when restoring it", async () => {
    const { dataDir, backup } = await brokenWithBackup();
    const db = openConnection(backup);
    // Rewind to schema 13 so the real 0014 migration runs again.
    db.exec(
      "drop index memory_version_session; drop index memory_version_evolution; alter table memory_version drop column change; alter table memory_version drop column session_id; alter table memory_version drop column attribution; alter table memory_version drop column tool_use_id;",
    );
    db.pragma(`user_version = ${SCHEMA_VERSION - 1}`);
    db.close();
    const answer = recoveryHandler(dataDir, hostProblem("unreadable", join(dataDir, "kepler.db")));
    expect(
      await answer({ id: 1, method: "restoreBackup", params: { path: backup } }),
    ).toMatchObject({
      ok: true,
    });
    const store = openStore({ dataDir });
    expect(store.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
    store.close();
  });

  it("refuses a backup from a newer Kepler, and changes nothing", async () => {
    const { dataDir, backup } = await brokenWithBackup();
    const db = openConnection(backup);
    db.pragma(`user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    const answer = recoveryHandler(dataDir, hostProblem("unreadable", join(dataDir, "kepler.db")));
    const refused = await answer({ id: 1, method: "restoreBackup", params: { path: backup } });
    expect(refused).toMatchObject({ ok: false, code: "invalid" });
    expect((refused as { error: string }).error).toMatch(/newer Kepler/);
    expect(readFileSync(join(dataDir, "kepler.db"), "utf8")).toBe(GARBAGE);
  });

  it("never restores over data a newer Kepler made", async () => {
    const { dataDir, backup } = await brokenWithBackup();
    const problem = hostProblem("newer", join(dataDir, "kepler.db"));
    const answer = recoveryHandler(dataDir, problem);
    const refused = await answer({ id: 1, method: "restoreBackup", params: { path: backup } });
    expect(refused).toMatchObject({ ok: false, error: problem.message });
    expect(readdirSync(dataDir).filter((n) => n.startsWith("kepler-unreadable"))).toEqual([]);
  });
});

describe("restoreBackup with Claude writing meanwhile (G-10)", () => {
  it("migrates an older-schema backup even when Claude saves a memory between the copy and the check", async () => {
    const store = freshStore();
    await saveMemory(store, "user", { title: "One", body: "first" });
    const { path } = await backupNow(store);
    const db = openConnection(path);
    // Rewind to schema 13 so the real 0014 migration runs again.
    db.exec(
      "drop index memory_version_session; drop index memory_version_evolution; alter table memory_version drop column change; alter table memory_version drop column session_id; alter table memory_version drop column attribution; alter table memory_version drop column tool_use_id;",
    );
    db.pragma(`user_version = ${SCHEMA_VERSION - 1}`);
    db.close();
    await saveMemory(store, "user", { title: "Two", body: "second" });

    // Right after the backup lands in the live file, another connection (Claude's MCP server)
    // adds a memory, before the restore has checked the count or migrated.
    const live = store.db.name;
    const original = Database.prototype.backup;
    const spy = vi.spyOn(Database.prototype, "backup").mockImplementation(async function (
      this: Database.Database,
      ...args
    ) {
      const result = await original.apply(this, args);
      if (args[0] === live) {
        const other = openConnection(live);
        const cols = (other.prepare("pragma table_info(memory)").all() as { name: string }[])
          .map((c) => c.name)
          .filter((c) => c !== "rowid");
        other
          .prepare(
            `insert into memory (${cols.join(", ")})
               select ${cols.map((c) => (c === "id" ? "'from-claude'" : c)).join(", ")} from memory limit 1`,
          )
          .run();
        other.close();
      }
      return result;
    });
    try {
      await restoreBackup(store, { path });
    } finally {
      spy.mockRestore();
    }
    expect(store.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
    expect(
      (store.db.prepare("select id from memory where id = 'from-claude'").all() as unknown[])
        .length,
    ).toBe(1);
    // A write right after the restore works: the schema is current.
    await expect(
      saveMemory(store, "user", { title: "Three", body: "third" }),
    ).resolves.toMatchObject({
      status: "saved",
    });
  });
});

describe("a failed restore over an unreadable kepler.db puts everything back (A-I2)", () => {
  const nodeError = (code: string) =>
    Object.assign(new Error(`${code}: raw text, open 'C:\\Users\\someone\\Kepler\\kepler.db'`), {
      code,
    });
  /** The data folder's files, apart from the backups. */
  const files = (dataDir: string) => readdirSync(dataDir).filter((n) => n !== "backups");

  it("a copy that fails leaves kepler.db where it was, with a plain sentence", async () => {
    const { dataDir, backup } = await brokenWithBackup();
    const before = files(dataDir);
    for (const code of ["EBUSY", "ENOSPC", "EIO"]) {
      let thrown: unknown;
      try {
        restoreUnreadable(dataDir, { path: backup }, new Date(), {
          copyFile: () => {
            throw nodeError(code);
          },
        });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(KeplerError);
      expect((thrown as Error).message).not.toMatch(/raw text|C:\\Users/);
      expect((thrown as Error).message).toMatch(/Nothing was changed/);
      expect(readFileSync(join(dataDir, "kepler.db"), "utf8")).toBe(GARBAGE);
      expect(files(dataDir)).toEqual(before);
    }
  });

  it("a restored copy that can't be opened is taken out and the old file put back", async () => {
    const { dataDir, backup } = await brokenWithBackup();
    const before = files(dataDir);
    let thrown: unknown;
    try {
      // The copy "works" but lands as something SQLite can't open (a partial write).
      restoreUnreadable(dataDir, { path: backup }, new Date(), {
        copyFile: (_from, to) => writeFileSync(to, GARBAGE.slice(0, 500)),
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(KeplerError);
    expect(readFileSync(join(dataDir, "kepler.db"), "utf8")).toBe(GARBAGE);
    expect(files(dataDir)).toEqual(before);
    // Try again then finds the same problem, never an empty store.
    expect(classifyOpenError(openError(dataDir), dataDir).kind).toBe("unreadable");
  });

  it("the copy goes in under a temporary name, so kepler.db is never a partial file", async () => {
    const { dataDir, backup } = await brokenWithBackup();
    const targets: string[] = [];
    restoreUnreadable(dataDir, { path: backup }, new Date(), {
      copyFile: (from, to) => {
        targets.push(String(to));
        copyFileSync(from, to);
      },
    });
    expect(targets).toEqual([join(dataDir, "kepler.db.restoring")]);
    expect(existsSync(join(dataDir, "kepler.db.restoring"))).toBe(false);
    const store = openStore({ dataDir });
    expect(store.db.prepare("select title from memory").all()).toEqual([{ title: "Kept" }]);
    store.close();
  });
});

describe("a put-back that fails never loses or hides the original (N-1)", () => {
  const ORIG_WAL = "the original's write-ahead log";
  const ORIG_SHM = "the original's shared memory";
  const COPY_WAL = "the restored copy's write-ahead log";
  const busy = () =>
    Object.assign(new Error("EBUSY: raw text, rename 'C:\\Users\\x'"), { code: "EBUSY" });

  /** A broken kepler.db with its own -wal and -shm, and a restore whose open fails after placing. */
  async function setup() {
    const { dataDir, backup } = await brokenWithBackup();
    const live = join(dataDir, "kepler.db");
    writeFileSync(`${live}-wal`, ORIG_WAL);
    writeFileSync(`${live}-shm`, ORIG_SHM);
    return { dataDir, backup, live };
  }
  const keptName = (dataDir: string) =>
    readdirSync(dataDir).find((n) => /^kepler-unreadable-.*\.db$/.test(n)) as string;
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);

  /**
   * Runs a restore whose copy lands partial (so opening it fails, after it was placed, with a
   * -wal of its own), with `failRename(from, to)` choosing which renames throw.
   */
  function restore(
    dataDir: string,
    backup: string,
    failRename: (from: string, to: string) => boolean,
    failRemove: (path: string) => boolean = () => false,
  ): Error {
    const live = join(dataDir, "kepler.db");
    try {
      restoreUnreadable(dataDir, { path: backup }, new Date(), {
        copyFile: (_from, to) => writeFileSync(to, GARBAGE.slice(0, 500)),
        rename: (from, to) => {
          if (failRename(from, to)) throw busy();
          renameSync(from, to);
          // Opening the copy would make its own -wal: there is one beside it from here on.
          if (from.endsWith(".restoring")) writeFileSync(`${live}-wal`, COPY_WAL);
        },
        remove: (path) => {
          if (failRemove(path)) throw busy();
          rmSync(path, { force: true });
        },
      });
    } catch (error) {
      return error as Error;
    }
    throw new Error("the restore was expected to fail");
  }

  it("a clean rollback puts the original back with its own -wal and -shm, and says nothing changed", async () => {
    const { dataDir, backup, live } = await setup();
    const error = restore(dataDir, backup, () => false);
    expect(error.message).toMatch(/Nothing was changed/);
    expect(read(live)).toBe(GARBAGE);
    expect(read(`${live}-wal`)).toBe(ORIG_WAL);
    expect(read(`${live}-shm`)).toBe(ORIG_SHM);
    expect(keptName(dataDir)).toBeUndefined();
  });

  it("the main file can't go back over the copy: the original stays whole and named", async () => {
    const { dataDir, backup, live } = await setup();
    const error = restore(
      dataDir,
      backup,
      (from, to) => to === live && from.includes("unreadable"),
    );
    const kept = keptName(dataDir);
    expect(kept).toBeDefined();
    expect(read(join(dataDir, kept))).toBe(GARBAGE);
    expect(read(join(dataDir, `${kept}-wal`))).toBe(ORIG_WAL);
    // The original's -wal never sits beside another main file.
    expect(read(`${live}-wal`)).not.toBe(ORIG_WAL);
    expect(error).toBeInstanceOf(KeplerError);
    expect(error.message).not.toMatch(/Nothing was changed|raw text|C:\\Users/);
    expect(error.message).toContain(kept);
    // A kepler.db-wal left there would be replayed into the original once it is renamed back.
    expect(error.message).toMatch(/delete kepler\.db-wal/);
  });

  it("the copy was never placed and the main file can't go back: kepler.db is missing, and the sentence names where the data is", async () => {
    const { dataDir, backup, live } = await setup();
    const error = restore(
      dataDir,
      backup,
      (from, to) => from.endsWith(".restoring") || (to === live && from.includes("unreadable")),
    );
    const kept = keptName(dataDir);
    expect(read(join(dataDir, kept))).toBe(GARBAGE);
    expect(read(join(dataDir, `${kept}-wal`))).toBe(ORIG_WAL);
    expect(existsSync(`${live}-wal`)).toBe(false);
    expect(error.message).not.toMatch(/Nothing was changed/);
    expect(error.message).toContain(kept);
  });

  it("the copy's -wal can't be removed: the original is not put back beside it", async () => {
    const { dataDir, backup, live } = await setup();
    const error = restore(
      dataDir,
      backup,
      () => false,
      (path) => path === `${live}-wal`,
    );
    const kept = keptName(dataDir);
    expect(read(join(dataDir, kept))).toBe(GARBAGE);
    expect(read(join(dataDir, `${kept}-wal`))).toBe(ORIG_WAL);
    // The copy's log never meets the original main file.
    expect(read(live)).not.toBe(GARBAGE);
    expect(error.message).not.toMatch(/Nothing was changed/);
    expect(error.message).toContain(kept);
  });

  it("the main file goes back but its -wal can't: the sentence names the -wal", async () => {
    const { dataDir, backup, live } = await setup();
    const error = restore(
      dataDir,
      backup,
      (from, to) => to === `${live}-wal` && from.includes("unreadable"),
    );
    expect(read(live)).toBe(GARBAGE);
    // Never the copy's log beside the original.
    expect(read(`${live}-wal`)).toBeNull();
    const keptWal = readdirSync(dataDir).find((n) =>
      /^kepler-unreadable-.*\.db-wal$/.test(n),
    ) as string;
    expect(read(join(dataDir, keptWal))).toBe(ORIG_WAL);
    expect(error.message).not.toMatch(/Nothing was changed/);
    expect(error.message).toContain(keptWal);
  });
});

describe("only real damage is called damaged (A-I2)", () => {
  const err = (code: string) => Object.assign(new Error("x"), { code });

  it("corruption codes offer Restore", () => {
    for (const code of ["SQLITE_CORRUPT", "SQLITE_CORRUPT_INDEX", "SQLITE_NOTADB"]) {
      const problem = classifyOpenError(err(code), "D");
      expect(problem.kind).toBe("unreadable");
      expect(problem.canRestore).toBe(true);
    }
  });

  it("permission, busy and locked errors say so, with Try again and no Restore", () => {
    for (const code of ["EACCES", "EPERM", "SQLITE_CANTOPEN", "SQLITE_READONLY", "SQLITE_PERM"]) {
      const problem = classifyOpenError(err(code), "D");
      expect(problem.kind).toBe("denied");
      expect(problem.canRestore).toBe(false);
      expect(problem.message).not.toMatch(/damaged/);
    }
    for (const code of ["EBUSY", "SQLITE_BUSY", "SQLITE_BUSY_SNAPSHOT", "SQLITE_LOCKED"]) {
      const problem = classifyOpenError(err(code), "D");
      expect(problem.kind).toBe("locked");
      expect(problem.canRestore).toBe(false);
    }
  });

  it("an error with no known code isn't called damaged", () => {
    const problem = classifyOpenError(new Error("something else"), "D");
    expect(problem.message).not.toMatch(/damaged/);
  });
});

describe("a missing kepler.db beside a kept original is never replaced by an empty store", () => {
  it("opening refuses, and the problem names the kept files, newest first, with how to put one back", () => {
    const dataDir = freshDataDir();
    writeFileSync(join(dataDir, "kepler-unreadable-20261201-090000-000.db"), GARBAGE);
    writeFileSync(join(dataDir, "kepler-unreadable-20261208-090000-000.db"), GARBAGE);
    writeFileSync(join(dataDir, "kepler-unreadable-20261208-090000-000.db-wal"), "wal");
    let thrown: unknown;
    try {
      openStore({ dataDir });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(StrandedDataError);
    // Nothing was created.
    expect(existsSync(join(dataDir, "kepler.db"))).toBe(false);
    const problem = classifyOpenError(thrown, dataDir);
    expect(problem.kind).toBe("failed");
    // Restore would put a backup in place of the original: only the rename by hand, then Try again.
    expect(problem.canRestore).toBe(false);
    expect(problem.message).toContain("kepler-unreadable-20261208-090000-000.db");
    expect(problem.message).toContain("kepler-unreadable-20261201-090000-000.db");
    expect(problem.message.indexOf("20261208")).toBeLessThan(problem.message.indexOf("20261201"));
    expect(problem.message).toMatch(
      /Quit Kepler, then rename kepler-unreadable-20261208-090000-000\.db to kepler\.db/,
    );
    expect(problem.message).not.toContain(dataDir);
  });

  it("a brand-new data folder still gets a new store", () => {
    const dataDir = freshDataDir();
    const store = openStore({ dataDir });
    store.close();
    expect(existsSync(join(dataDir, "kepler.db"))).toBe(true);
  });

  it("a kept original beside a kepler.db that is there changes nothing", async () => {
    const dataDir = freshDataDir();
    openStore({ dataDir }).close();
    writeFileSync(join(dataDir, "kepler-unreadable-20261208-090000-000.db"), GARBAGE);
    const store = openStore({ dataDir });
    expect(store.readOnly).toBe(false);
    store.close();
  });
});
