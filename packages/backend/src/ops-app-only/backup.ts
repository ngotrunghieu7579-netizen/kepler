// Backups of the database, and restoring one. App-only (the MCP server never imports this
// folder): Claude does not restore the user's data.
//
// A backup is made with SQLite's backup API (better-sqlite3's `db.backup`), never VACUUM or
// VACUUM INTO: memory has a text primary key, so a VACUUM renumbers its rowids and orphans every
// vector in memory_vec, which is keyed by memory.rowid. The backup API copies pages, so the rowids
// and the vectors stay as they are.
//
// Restoring runs the same API the other way, into the live database file while this process (and
// the worker, and any MCP server) still has it open. SQLite takes the write lock for the copy,
// the other connections see the new file when it is done, and nobody has to close anything.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";
import { type BackupConfig, readConfig, writeBackupConfig } from "../config.js";
import { openConnection } from "../db/connection.js";
import { migrate, SCHEMA_VERSION, schemaVersion } from "../db/migrate.js";
import { assertWritable, openStore, type Store } from "../db/open.js";
import { DB_FILE } from "../db/paths.js";
import { KeplerError } from "../errors.js";
import { plainError } from "../plain-errors.js";
import { reclaim } from "./handoff-storage.js";

export interface BackupInfo {
  /** Absolute path of the backup file. */
  path: string;
  /** When it was made, ISO 8601. */
  time: string;
  size: number;
}

export const restoreBackupInput = z.object({ path: z.string().trim().min(1) });
export type RestoreBackupInput = z.input<typeof restoreBackupInput>;

export const backupSettingsInput = z.object({
  daily: z.boolean().optional(),
  keep: z.number().int().min(1).max(1000).optional(),
});
export type BackupSettingsInput = z.input<typeof backupSettingsInput>;

const DAY_MS = 86_400_000;
const NAME = /^kepler-\d{8}-\d{6}-\d{3}(-\d+)?\.db$/;

export function backupsDir(dataDir: string): string {
  return join(dataDir, "backups");
}

function stamp(at: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return (
    `${at.getUTCFullYear()}${p(at.getUTCMonth() + 1)}${p(at.getUTCDate())}-` +
    `${p(at.getUTCHours())}${p(at.getUTCMinutes())}${p(at.getUTCSeconds())}-${p(at.getUTCMilliseconds(), 3)}`
  );
}

/** A name nothing uses yet: backups made within the same millisecond get a counter. */
function freshPath(dir: string, at: Date): string {
  for (let n = 0; ; n++) {
    const path = join(dir, `kepler-${stamp(at)}${n === 0 ? "" : `-${n}`}.db`);
    if (!existsSync(path)) return path;
  }
}

function removeFile(path: string): void {
  for (const f of [path, `${path}-wal`, `${path}-shm`, `${path}-journal`]) {
    try {
      rmSync(f, { force: true });
    } catch {
      // Best effort: a locked file (EBUSY on Windows) is not worth failing for.
    }
  }
}

/** The backups in <dataDir>\backups, newest first. */
export function listBackups(dataDir: string): BackupInfo[] {
  const dir = backupsDir(dataDir);
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => NAME.test(n));
  } catch {
    return [];
  }
  return names
    .flatMap((name) => {
      try {
        const path = join(dir, name);
        const s = statSync(path);
        return s.isFile() ? [{ path, time: s.mtime.toISOString(), size: s.size, name }] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => (a.time === b.time ? (a.name < b.name ? 1 : -1) : a.time < b.time ? 1 : -1))
    .map(({ path, time, size }) => ({ path, time, size }));
}

/** Deletes all but the newest `keep` backups. */
function pruneBackups(dataDir: string, keep: number): void {
  for (const b of listBackups(dataDir).slice(Math.max(1, keep))) removeFile(b.path);
}

export interface BackupOptions {
  verify?: boolean;
  now?: Date;
  /** Delete the backups beyond `config.backups.keep`. Default true. */
  prune?: boolean;
}

/**
 * Copies the database into <dataDir>\backups\kepler-<stamp>.db with SQLite's backup API, then keeps
 * the newest `config.backups.keep` (default 7). The copy is one self-contained file (no -wal),
 * written under a temporary name first so a half-written file is never listed or restored.
 * The backup API copies between turns of the event loop, so this is async.
 */
export async function backupNow(
  store: Store,
  options: BackupOptions = {},
): Promise<{ path: string }> {
  const now = options.now ?? new Date();
  const dir = backupsDir(store.dataDir);
  mkdirSync(dir, { recursive: true });
  const path = freshPath(dir, now);
  const partial = `${path}.partial`;
  try {
    await store.db.backup(partial);
    // The copy keeps the source's WAL mode: make it one plain file that can be copied and opened read-only.
    const copy = new Database(partial);
    try {
      copy.pragma("journal_mode = delete");
      if (options.verify && copy.pragma("quick_check", { simple: true }) !== "ok")
        throw new KeplerError("invalid", "Backup verification failed. No cleanup was started.");
      // A restored snapshot must never revive possession of an old claim.
      if (copy.prepare("select 1 from sqlite_master where name='handoff'").get())
        copy.exec("update handoff set claim_digest=hex(randomblob(32)) where status='in_progress'");
    } finally {
      copy.close();
    }
    renameSync(partial, path);
    utimesSync(path, now, now);
  } catch (error) {
    removeFile(partial);
    throw error;
  }
  if (options.prune !== false) pruneBackups(store.dataDir, readConfig(store.dataDir).backups.keep);
  if (options.prune !== false)
    try {
      reclaim(store);
    } catch {
      /* Incomplete retention information. Retry on the next backup. */
    }
  return { path };
}

/**
 * The automatic backup: runs `backupNow` when daily backups are on and the newest backup is older
 * than 24 hours (or there is none). Returns the new backup's path, or null when it did nothing.
 */
export async function backupIfDue(
  store: Store,
  now: Date = new Date(),
): Promise<{ path: string } | null> {
  if (!readConfig(store.dataDir).backups.daily) return null;
  const newest = listBackups(store.dataDir)[0];
  if (newest && now.getTime() - Date.parse(newest.time) < DAY_MS) return null;
  return await backupNow(store, { now });
}

export function backupSettings(store: Pick<Store, "dataDir">): BackupConfig {
  return readConfig(store.dataDir).backups;
}

export function setBackupSettings(store: Store, raw: BackupSettingsInput): BackupConfig {
  const change = backupSettingsInput.parse(raw);
  return writeBackupConfig(store.dataDir, {
    ...(change.daily !== undefined ? { daily: change.daily } : {}),
    ...(change.keep !== undefined ? { keep: change.keep } : {}),
  });
}

const memoryCount = (db: Store["db"]): number =>
  (db.prepare("select count(*) as n from memory").get() as { n: number }).n;

/** A backup that can't be read: a plain sentence, with SQLite's own text kept as `cause` for the log (A-I3). */
function unreadableBackup(error: unknown): KeplerError {
  const damaged = /^SQLITE_(CORRUPT|NOTADB|FORMAT)/.test(
    String((error as { code?: unknown })?.code ?? ""),
  );
  const plain = damaged
    ? new KeplerError(
        "invalid",
        "This backup can't be read: it may be damaged. Choose another one.",
      )
    : plainError(error);
  if (plain.code === "failed")
    return Object.assign(
      new KeplerError("invalid", "This backup can't be read. Choose another one."),
      {
        cause: error,
      },
    );
  plain.cause = error;
  return plain;
}

/** Throws a KeplerError unless `file` is a healthy Kepler database this code can read. Returns its memory count. */
function checkBackupFile(file: string): number {
  let db: ReturnType<typeof openConnection>;
  try {
    db = openConnection(file, { readonly: true });
  } catch (error) {
    throw unreadableBackup(error);
  }
  try {
    const version = schemaVersion(db);
    if (version > SCHEMA_VERSION) {
      throw new KeplerError(
        "invalid",
        "This backup was made by a newer Memento: update Memento first, then restore it.",
      );
    }
    const hasMemory = db
      .prepare("select 1 from sqlite_master where type = 'table' and name = 'memory'")
      .get();
    if (version < 1 || !hasMemory) {
      throw new KeplerError("invalid", "This file is not a Memento backup.");
    }
    const check = db.pragma("quick_check", { simple: true });
    if (check !== "ok") {
      throw Object.assign(
        new KeplerError("invalid", "This backup is damaged. Choose another one."),
        {
          cause: new Error(`quick_check: ${String(check)}`),
        },
      );
    }
    return memoryCount(db);
  } catch (error) {
    if (error instanceof KeplerError) throw error;
    throw unreadableBackup(error);
  } finally {
    db.close();
  }
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const COPY_TRIES = 10;
const COPY_WAIT_MS = 200;

/**
 * Copies the backup file over the live database with the backup API, in one step after the lock
 * is taken. When another process holds the write lock, better-sqlite3 gives up without an error
 * and without copying anything (it reports zero pages), so that is checked: try again a few
 * times, then answer `conflict`.
 */
async function copyOver(file: string, live: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const source = new Database(file, { readonly: true, fileMustExist: true });
    try {
      const done = await source.backup(live, { progress: ({ totalPages }) => totalPages });
      if (done.totalPages > 0) return;
    } finally {
      source.close();
    }
    if (attempt >= COPY_TRIES) {
      throw new KeplerError(
        "conflict",
        "Memento's data is in use by another process. Close Claude Desktop and Claude Code sessions, then try again. Nothing was changed.",
      );
    }
    await sleep(COPY_WAIT_MS);
  }
}

const fold = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);

/**
 * Replaces the database with a backup from <dataDir>\backups. The current state is backed up first
 * (and nothing is pruned, so the backup being restored stays). The copy goes into the live file
 * through SQLite's backup API, in one step, so connections that are open keep working; a database
 * that another process is writing to at that moment answers `conflict` and nothing changes.
 * A backup from an older schema is migrated afterwards. Returns the backup of the state it replaced.
 */
export async function restoreBackup(
  store: Store,
  raw: RestoreBackupInput,
): Promise<{ safetyBackup: string }> {
  const { path } = restoreBackupInput.parse(raw);
  assertWritable(store);
  const file = backupInFolder(store.dataDir, path);
  const expected = checkBackupFile(file);

  const safety = await backupNow(store, { prune: false });
  await copyOver(file, store.db.name);
  // Migrate first: until then every other process's writes are refused. Claude may save a memory
  // between the copy and the count, so only fewer memories than the backup had means a short copy.
  migrate(store.db);
  const copied = memoryCount(store.db);
  if (copied < expected) {
    throw Object.assign(
      new KeplerError(
        "conflict",
        "The restore didn't finish. Try again; the backup made just before it is in the list.",
      ),
      { cause: new Error(`restore copied ${copied} memories, expected ${expected}`) },
    );
  }
  return { safetyBackup: safety.path };
}

/** A backup Kepler made, in <dataDir>\backups, or a KeplerError saying to choose one. */
function backupInFolder(dataDir: string, path: string): string {
  const file = isAbsolute(path) ? resolve(path) : null;
  if (
    !file ||
    !NAME.test(basename(file)) ||
    fold(dirname(file)) !== fold(resolve(backupsDir(dataDir)))
  ) {
    throw new KeplerError(
      "invalid",
      "Choose one of the backups Memento made, in its backups folder.",
    );
  }
  if (!existsSync(file)) throw new KeplerError("not_found", "That backup no longer exists.");
  return file;
}

const IN_USE =
  "Memento's data file is in use by another program. Close Claude Desktop and Claude Code, then try again. Nothing was changed.";

/** What a file-system error during a restore says to a person; the raw text is never shown. */
function restoreFailure(error: unknown): KeplerError {
  if (error instanceof KeplerError) return error;
  const code = String((error as { code?: unknown })?.code ?? "");
  if (code === "EBUSY" || code === "EPERM" || code === "EACCES") {
    return new KeplerError("conflict", IN_USE);
  }
  if (code === "ENOSPC" || code === "SQLITE_FULL") {
    return new KeplerError(
      "conflict",
      "The disk is full, so the backup couldn't be restored. Free some space, then try again. Nothing was changed.",
    );
  }
  return new KeplerError(
    "invalid",
    "The backup couldn't be restored. Nothing was changed; try another backup.",
  );
}

/** For tests: how the backup is copied in, and how files are renamed and removed. */
export interface RestoreIo {
  copyFile?: (from: string, to: string) => void;
  rename?: (from: string, to: string) => void;
  /** Removes one file; no error when it isn't there. */
  remove?: (path: string) => void;
}

/**
 * A rollback that couldn't finish (N-1): never "Nothing was changed". Names the kept file, which
 * holds the original data, and how to put it back by hand.
 */
function rollbackFailed(names: string[], mainBack: boolean): KeplerError {
  const [first = ""] = names;
  if (!mainBack) {
    return new KeplerError(
      "failed",
      `The backup couldn't be restored, and Memento couldn't put your data file back. Your memories are safe in Memento's data folder as ${first}${names.length > 1 ? " (with its -wal and -shm files)" : ""}. Quit Memento, delete kepler.db-wal and kepler.db-shm if they are there (they belong to the copy, and would be read into your data), then rename ${first} to kepler.db, replacing any kepler.db there, and its -wal and -shm files the same way.`,
    );
  }
  return new KeplerError(
    "failed",
    `The backup couldn't be restored. Your data file is back as kepler.db, but Memento couldn't put back ${names.join(" and ")} beside it, which holds its latest changes. Quit Memento, then rename ${names.map((n) => `${n} to kepler.db${n.slice(n.lastIndexOf("-"))}`).join(" and ")}.`,
  );
}

/**
 * Restores a backup when the database can't be opened at all (the recovery screen). Nothing is
 * deleted: the backup is first copied in beside it as kepler.db.restoring; then kepler.db and its
 * -wal and -shm are moved aside as kepler-unreadable-<stamp>.db (a stale WAL beside the restored
 * file would damage it), the copy is renamed into place, and opening it migrates a backup from an
 * older schema. If any step fails, the copy is taken out and the moved files are put back, so
 * kepler.db is never partly written (A-I2). If a put-back itself fails, the error names the kept
 * file that holds the original, and never says nothing changed (N-1). A backup from a newer Kepler
 * is refused.
 * Returns the file kept aside.
 */
export function restoreUnreadable(
  dataDir: string,
  raw: RestoreBackupInput,
  now: Date = new Date(),
  io: RestoreIo = {},
): { keptAs: string } {
  const { path } = restoreBackupInput.parse(raw);
  const file = backupInFolder(dataDir, path);
  checkBackupFile(file);
  const copyFile = io.copyFile ?? ((from: string, to: string) => copyFileSync(from, to));
  const rename = io.rename ?? ((from: string, to: string) => renameSync(from, to));
  const remove = io.remove ?? ((path: string) => rmSync(path, { force: true }));

  const live = join(dataDir, DB_FILE);
  const staging = `${live}.restoring`;
  const keptAs = join(dataDir, `kepler-unreadable-${stamp(now)}.db`);
  removeFile(staging);
  try {
    copyFile(file, staging);
  } catch (error) {
    removeFile(staging);
    throw restoreFailure(error);
  }
  const moved: [string, string][] = [];
  let placed = false;
  try {
    for (const suffix of ["", "-wal", "-shm"]) {
      if (!existsSync(live + suffix)) continue;
      rename(live + suffix, keptAs + suffix);
      moved.push([live + suffix, keptAs + suffix]);
    }
    rename(staging, live);
    placed = true;
    // Opening migrates an older backup.
    openStore({ dataDir }).close();
  } catch (error) {
    removeFile(staging);
    throw rollBack(error);
  }
  return { keptAs };

  /**
   * Puts the folder back as it was (N-1): the copy's -wal, -shm and -journal go first, so they
   * never meet the original; then the original main file goes back, replacing the copy (a rename
   * replaces on Windows); only then its -wal and -shm. A step that fails stops the ones that
   * depend on it, and the error names what is kept where, never "Nothing was changed".
   */
  function rollBack(error: unknown): KeplerError {
    const attempt = (step: () => void): boolean => {
      try {
        step();
        return true;
      } catch {
        return false;
      }
    };
    const main = moved.find(([from]) => from === live);
    const sides = moved.filter(([from]) => from !== live);
    // The copy's own files: with any of them left, the original can't safely go back beside them.
    let clear = true;
    if (placed) {
      for (const suffix of ["-wal", "-shm", "-journal"]) {
        if (!attempt(() => remove(live + suffix))) clear = false;
      }
    }
    if (!main) {
      // Nothing was moved aside as the main file: only take the copy out.
      if (placed) attempt(() => remove(live));
      return restoreFailure(error);
    }
    if (!clear || !attempt(() => rename(main[1], main[0]))) {
      return rollbackFailed(
        [main, ...sides].map(([, kept]) => basename(kept)),
        false,
      );
    }
    const stuck = sides.filter(([from, kept]) => !attempt(() => rename(kept, from)));
    if (stuck.length > 0) {
      return rollbackFailed(
        stuck.map(([, kept]) => basename(kept)),
        true,
      );
    }
    return restoreFailure(error);
  }
}
