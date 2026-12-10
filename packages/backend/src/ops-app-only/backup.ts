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
import { assertWritable, type Store } from "../db/open.js";
import { KeplerError } from "../errors.js";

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

/** Throws a KeplerError unless `file` is a healthy Kepler database this code can read. Returns its memory count. */
function checkBackupFile(file: string): number {
  let db: ReturnType<typeof openConnection>;
  try {
    db = openConnection(file, { readonly: true });
  } catch (error) {
    throw new KeplerError("invalid", `This file is not a database: ${(error as Error).message}`);
  }
  try {
    const version = schemaVersion(db);
    if (version > SCHEMA_VERSION) {
      throw new KeplerError(
        "invalid",
        `This backup was made by a newer Kepler (database schema ${version}; this one knows ${SCHEMA_VERSION}). Update Kepler first.`,
      );
    }
    const hasMemory = db
      .prepare("select 1 from sqlite_master where type = 'table' and name = 'memory'")
      .get();
    if (version < 1 || !hasMemory) {
      throw new KeplerError("invalid", "This file is not a Kepler backup.");
    }
    const check = db.pragma("quick_check", { simple: true });
    if (check !== "ok") {
      throw new KeplerError("invalid", `This backup is damaged: ${String(check)}`);
    }
    return memoryCount(db);
  } catch (error) {
    if (error instanceof KeplerError) throw error;
    throw new KeplerError(
      "invalid",
      `This file could not be read as a backup: ${(error as Error).message}`,
    );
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
        "Kepler's data is in use by another process. Close Claude Desktop and Claude Code sessions, then try again. Nothing was changed.",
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
  const file = isAbsolute(path) ? resolve(path) : null;
  if (
    !file ||
    !NAME.test(basename(file)) ||
    fold(dirname(file)) !== fold(resolve(backupsDir(store.dataDir)))
  ) {
    throw new KeplerError(
      "invalid",
      "Choose one of the backups Kepler made, in its backups folder.",
    );
  }
  if (!existsSync(file)) throw new KeplerError("not_found", "That backup no longer exists.");
  const expected = checkBackupFile(file);

  const safety = await backupNow(store, { prune: false });
  await copyOver(file, store.db.name);
  const copied = memoryCount(store.db);
  if (copied !== expected) {
    throw new Error(`The restore did not finish (${copied} memories, expected ${expected}).`);
  }
  migrate(store.db);
  return { safetyBackup: safety.path };
}
