// The one place that still knows this app was called Loom (renamed to Kepler, 2026-12-09).
//
// Before the rename the data lived in %USERPROFILE%\Loom with a database named loom.db. Kepler uses
// %USERPROFILE%\Kepler and kepler.db. Two cases, both decided by which files exist, never by guessing:
//
//  - "copy":   the default folder. %USERPROFILE%\Loom\loom.db exists and %USERPROFILE%\Kepler\kepler.db
//              does not. Kepler copies the folder into a temporary sibling, checks the copy, and renames
//              it into place. The Loom folder is never changed, so it stays as the way back.
//  - "rename": any other data folder (a development .dev-data, a folder given with --data-dir) that
//              holds loom.db and no kepler.db. The database files are renamed where they are.
//
// Nothing else may create an empty kepler.db while one of these is pending: `openStore` refuses (see
// `assertNoPendingLegacy`), so a process that gets there first can't hide the old data behind an empty store.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DB_FILE } from "./paths.js";

const LEGACY_DIR_NAME = "Loom";
const LEGACY_DB_FILE = "loom.db";
/** Folders that are rebuilt by Connect, so they are not carried over. */
const NOT_COPIED = new Set(["app", "claude-plugin"]);
const PARTIAL_PREFIX = "Kepler.migrating-";
const STALE_PARTIAL_MS = 60 * 60 * 1000;
/** Written into the new folder so it is clear where its data came from. */
export const MIGRATION_MARKER = ".migrated-from-loom.json";

/**
 * What Kepler itself may have put in %USERPROFILE%\Kepler before its data is copied there (logs from a
 * hook, a model download, a dev run's Electron profile): only a folder holding nothing else is moved
 * aside. Windows ignores case, so %USERPROFILE%\Kepler is also a project folder called "kepler": on
 * 2026-12-10 the app moved a git checkout aside that way. Such a folder is never touched.
 */
const KEPLER_ENTRIES = new Set([
  "app",
  "backups",
  "claude-plugin",
  "config.json",
  "dev-checks-no-claude",
  "electron",
  "logs",
  "models",
  "projects",
  "summarizer",
  "transcripts",
  MIGRATION_MARKER,
]);

/** The data folder is in use by something that isn't Kepler: the migration stops, and says so as it is. */
export class NotKeplersFolderError extends Error {}

/** The names in `dir` that Kepler would never have written there (case-insensitive, as Windows is). */
export function foreignEntries(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => {
      const key = name.toLowerCase();
      return !KEPLER_ENTRIES.has(key) && !key.startsWith(DB_FILE);
    })
    .sort();
}

/** Throws NotKeplersFolderError, before anything is copied or moved, when `dir` holds anything not Kepler's. */
function assertOnlyKeplers(dir: string): void {
  const foreign = foreignEntries(dir);
  if (foreign.length === 0) return;
  const shown = foreign.slice(0, 3).join(", ") + (foreign.length > 3 ? ", …" : "");
  throw new NotKeplersFolderError(
    `Memento keeps its data in ${dir}, but that folder already holds files that aren't Memento's (${shown}). ` +
      "Memento won't move or change them. Move or rename that folder (a project folder called kepler, for example), " +
      "then start Memento again. Your Loom data is untouched.",
  );
}

export type LegacyPending =
  | { kind: "rename"; dir: string }
  | { kind: "copy"; from: string; to: string };

export interface LegacyOptions {
  dataDir: string;
  /** The user's home. Default: the real one. Tests pass a temporary folder. */
  home?: string;
}

function samePath(a: string, b: string): boolean {
  const key = (p: string) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
  return key(a) === key(b);
}

/** What has to happen to `dataDir` before Kepler can use it, or null when nothing does. Reads file names only. */
export function legacyPending({ dataDir, home = homedir() }: LegacyOptions): LegacyPending | null {
  if (existsSync(join(dataDir, DB_FILE))) return null;
  const legacy = join(home, LEGACY_DIR_NAME);
  // The real Loom folder is only ever copied from, never renamed inside, even if something points at it.
  if (existsSync(join(dataDir, LEGACY_DB_FILE)) && !samePath(dataDir, legacy)) {
    return { kind: "rename", dir: dataDir };
  }
  if (samePath(dataDir, join(home, "Kepler")) && existsSync(join(legacy, LEGACY_DB_FILE))) {
    return { kind: "copy", from: legacy, to: dataDir };
  }
  return null;
}

/** Throws, instead of letting a new empty database appear, when `dataDir` still has data to migrate. */
export function assertNoPendingLegacy(options: LegacyOptions): void {
  const pending = legacyPending(options);
  if (!pending) return;
  const where = pending.kind === "copy" ? pending.from : pending.dir;
  throw new Error(
    `Memento has not moved your data yet: it is still in ${where} (loom.db). ` +
      "Start the Memento app once, or run `kepler migrate-data`. Nothing was changed.",
  );
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A rename that Windows sometimes refuses for a moment (antivirus, the indexer). */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 10 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw error;
      await sleep(200);
    }
  }
}

/** The app lists backups by their name, so the old ones get the new prefix. Never overwrites. */
function renameBackups(dir: string): void {
  const backups = join(dir, "backups");
  if (!existsSync(backups)) return;
  for (const name of readdirSync(backups)) {
    const m = /^loom-(\d{8}-\d{6}-\d{3}(?:-\d+)?\.db)$/.exec(name);
    if (m && !existsSync(join(backups, `kepler-${m[1]}`))) {
      renameSync(join(backups, name), join(backups, `kepler-${m[1]}`));
    }
  }
}

/**
 * The copied settings must not say first run is done: first run is where Connect is offered, and
 * until Claude and Codex are connected to Kepler they keep saving into the old folder.
 */
function reopenFirstRun(dir: string): void {
  const file = join(dir, "config.json");
  try {
    const config = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    if (!("firstRunDone" in config)) return;
    delete config.firstRunDone;
    writeFileSync(
      file,
      `${JSON.stringify(config, null, 2)}
`,
    );
  } catch {
    // No settings file, or one the app can't read anyway.
  }
}

const stamp = (d: Date) => d.toISOString().replace(/\D/g, "").slice(0, 14);

async function renameInPlace(dir: string): Promise<void> {
  const { openConnection } = await import("./connection.js");
  try {
    // Fold the write-ahead log into the file first, so the three files never have to travel together.
    const db = openConnection(join(dir, LEGACY_DB_FILE));
    try {
      db.pragma("wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }
  } catch {
    // Another process holds it. The rename below then moves the log along, in an order a retry can finish.
  }
  for (const suffix of ["-wal", "-shm", ""]) {
    const from = join(dir, `${LEGACY_DB_FILE}${suffix}`);
    if (existsSync(from)) await renameWithRetry(from, join(dir, `${DB_FILE}${suffix}`));
  }
  renameBackups(dir);
}

function memoryCountOf(db: { prepare: (sql: string) => { get: () => unknown } }): number {
  return (db.prepare("select count(*) as n from memory").get() as { n: number }).n;
}

async function copyFolder(from: string, to: string, now: Date): Promise<number> {
  const home = dirname(to);
  for (const name of readdirSync(home)) {
    if (!name.startsWith(PARTIAL_PREFIX)) continue;
    const path = join(home, name);
    if (now.getTime() - statSync(path).mtimeMs > STALE_PARTIAL_MS) {
      rmSync(path, { recursive: true, force: true });
    }
  }
  const partial = join(home, `${PARTIAL_PREFIX}${process.pid}-${now.getTime()}`);
  mkdirSync(partial);
  try {
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const name = entry.name;
      if (NOT_COPIED.has(name) || name.startsWith(LEGACY_DB_FILE)) continue;
      cpSync(join(from, name), join(partial, name), { recursive: true });
    }
    renameBackups(partial);
    reopenFirstRun(partial);

    // The database is copied with SQLite's backup API (page by page, safe while another process
    // has it open), never by copying the file: a live database also lives in its -wal file.
    const { openConnection } = await import("./connection.js");
    const source = openConnection(join(from, LEGACY_DB_FILE), { readonly: true });
    let expected: number;
    try {
      expected = memoryCountOf(source);
      await source.backup(join(partial, DB_FILE));
    } finally {
      source.close();
    }
    const copy = openConnection(join(partial, DB_FILE), { readonly: true });
    try {
      const check = copy.pragma("quick_check", { simple: true });
      if (check !== "ok") throw new Error(`the copy is damaged (${String(check)})`);
      const got = memoryCountOf(copy);
      if (got !== expected) throw new Error(`the copy has ${got} memories, expected ${expected}`);
    } finally {
      copy.close();
    }

    writeFileSync(
      join(partial, MIGRATION_MARKER),
      `${JSON.stringify({ from, copiedAt: now.toISOString(), memories: expected }, null, 2)}\n`,
    );
    // Another process may have finished first: its folder is the real one, so ours is dropped.
    if (existsSync(join(to, DB_FILE))) {
      rmSync(partial, { recursive: true, force: true });
      return expected;
    }
    // Kepler may have created the folder meanwhile (logs). It is kept aside, never deleted; a folder
    // that holds anything else is not Kepler's to move (checked before the copy too, and again here).
    if (existsSync(to)) {
      assertOnlyKeplers(to);
      await renameWithRetry(to, `${to}.pre-migration-${stamp(now)}`);
    }
    await renameWithRetry(partial, to);
    return expected;
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }
}

export interface LegacyResult {
  kind: "none" | "copy" | "rename";
  from?: string;
  memories?: number;
}

/**
 * Brings `dataDir` over from the Loom layout when it needs it. Safe to call every time (it does
 * nothing when there is nothing to do) and from several processes at once: the first rename wins and
 * the others find kepler.db in place. A failure throws and leaves the Loom data exactly as it was.
 */
export async function migrateLegacyDataDir(
  options: LegacyOptions & { now?: Date },
): Promise<LegacyResult> {
  const pending = legacyPending(options);
  if (!pending) return { kind: "none" };
  const now = options.now ?? new Date();
  try {
    if (pending.kind === "rename") {
      await renameInPlace(pending.dir);
      return { kind: "rename", from: pending.dir };
    }
    assertOnlyKeplers(pending.to);
    const memories = await copyFolder(pending.from, pending.to, now);
    return { kind: "copy", from: pending.from, memories };
  } catch (error) {
    if (error instanceof NotKeplersFolderError) throw error;
    // Another process may have finished first.
    if (!legacyPending(options)) return { kind: "none" };
    const reason = (error as Error).message;
    const from = pending.kind === "copy" ? pending.from : pending.dir;
    throw new Error(
      `Memento could not move its data from ${from}: ${reason}. ` +
        "Your original data is untouched. Close Claude Desktop, Claude Code and Codex, then start Memento again.",
    );
  }
}
