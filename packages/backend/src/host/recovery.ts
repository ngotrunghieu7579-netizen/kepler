// When the app's host can't open the database, it doesn't exit (main would restart it in a loop):
// it tells main what is wrong and stays up in recovery mode, answering only the calls the
// recovery screen makes. Main keeps the problem and shows it in the window.
import { join } from "node:path";
import { StrandedDataError } from "../db/open.js";
import { DB_FILE } from "../db/paths.js";
import { KeplerError } from "../errors.js";
import { listBackups, type RestoreBackupInput, restoreUnreadable } from "../ops-app-only/backup.js";
import { plainError } from "../plain-errors.js";
import type { HostRequest, HostResponse } from "./protocol.js";

export type HostProblemKind =
  | "unreadable"
  | "newer"
  | "disk_full"
  | "locked"
  | "denied"
  | "failed"
  | "crashed";

/** What the recovery screen shows. `message` is one sentence for a person. */
export interface HostProblem {
  kind: HostProblemKind;
  message: string;
  /** The database file (or the data folder). */
  path: string;
  /** The underlying error, for Copy diagnostics. */
  detail?: string;
  /** Whether Restore a backup applies. Never for a newer schema: its data is never replaced here. */
  canRestore: boolean;
}

const MESSAGES: Record<HostProblemKind, string> = {
  unreadable: "Memento can't open its data file. It may be damaged.",
  newer: "This data was made by a newer version of Memento. Install that version to open it.",
  disk_full: "The disk is full, so Memento can't open its data. Free some space, then try again.",
  locked:
    "Another program is holding Memento's data file. Close Claude Desktop and Claude Code, then try again.",
  denied:
    "Windows won't let Memento open its data file. Check that the data folder isn't read-only, then try again.",
  failed:
    "Memento couldn't open its data file. Try again; if it keeps happening, restore a backup.",
  crashed: "Memento's back end stopped while starting, three times in a row.",
};

export function hostProblem(kind: HostProblemKind, path: string, detail?: string): HostProblem {
  return {
    kind,
    message: MESSAGES[kind],
    path,
    ...(detail ? { detail } : {}),
    // Locked, refused or full: nothing is wrong with the file, so only Try again (A-I2).
    canRestore: kind === "unreadable" || kind === "failed" || kind === "crashed",
  };
}

/**
 * kepler.db is missing and the original is kept aside (StrandedDataError): no store was opened or
 * made. Only the rename by hand puts it back; Restore would put a backup in its place, so it is
 * not offered. Names the files only, never the full path.
 */
function strandedProblem(kept: string[], dataDir: string): HostProblem {
  const [newest = ""] = kept;
  const also =
    kept.length > 1 ? ` Older copies kept the same way: ${kept.slice(1).join(", ")}.` : "";
  return {
    kind: "failed",
    message: `Memento's data file, kepler.db, is missing, and your memories are kept in Memento's data folder as ${newest}.${also} Quit Memento, then rename ${newest} to kepler.db, and its -wal and -shm files, if any, the same way (to kepler.db-wal and kepler.db-shm). Then start Memento again.`,
    path: join(dataDir, newest),
    canRestore: false,
  };
}

/** SQLite's codes for a file that is damaged or isn't a database (extended codes start the same). */
const DAMAGED = ["SQLITE_CORRUPT", "SQLITE_NOTADB", "SQLITE_FORMAT"];
/** Codes for a file that Windows or SQLite won't let Kepler open or write. */
const DENIED = [
  "EACCES",
  "EPERM",
  "SQLITE_CANTOPEN",
  "SQLITE_READONLY",
  "SQLITE_PERM",
  "SQLITE_AUTH",
];

/**
 * Sorts an error from opening the database into what the person can do about it. Only real
 * damage is called damaged (A-I2); an error with no code Kepler knows gets a neutral sentence.
 */
export function classifyOpenError(error: unknown, dataDir: string): HostProblem {
  if (error instanceof StrandedDataError) return strandedProblem(error.kept, dataDir);
  const code = String((error as { code?: unknown })?.code ?? "");
  const detail = error instanceof Error ? error.message : String(error);
  const path = join(dataDir, DB_FILE);
  const is = (codes: string[]) => codes.some((c) => code === c || code.startsWith(`${c}_`));
  if (code === "SQLITE_FULL" || code === "ENOSPC") return hostProblem("disk_full", path, detail);
  if (is(["SQLITE_BUSY", "SQLITE_LOCKED", "EBUSY"])) return hostProblem("locked", path, detail);
  if (is(DENIED)) return hostProblem("denied", path, detail);
  if (is(DAMAGED)) return hostProblem("unreadable", path, detail);
  return hostProblem("failed", path, detail);
}

/**
 * Answers the recovery screen's calls: the backups there are, and restoring one over the file
 * that can't be opened. Everything else answers `unavailable` with the problem's sentence.
 */
export function recoveryHandler(
  dataDir: string,
  problem: HostProblem,
  log?: (error: Error) => void,
): (request: HostRequest) => Promise<HostResponse> {
  return async (request) => {
    const id = typeof request?.id === "number" ? request.id : -1;
    try {
      if (request.method === "listBackups") {
        return { id, ok: true, result: listBackups(dataDir) };
      }
      if (request.method === "restoreBackup") {
        if (!problem.canRestore) throw new KeplerError("invalid", problem.message);
        return {
          id,
          ok: true,
          result: restoreUnreadable(dataDir, request.params as RestoreBackupInput),
        };
      }
      return { id, ok: false, error: problem.message, code: "unavailable" };
    } catch (error) {
      // Never Node's or SQLite's own text: a code and one sentence (A-I3). The raw text goes to
      // main's log through `log`.
      const raw = error instanceof KeplerError ? error.cause : error;
      if (raw !== undefined && !(raw instanceof KeplerError))
        log?.(raw instanceof Error ? raw : new Error(String(raw)));
      const plain = plainError(error);
      return { id, ok: false, error: plain.message, code: plain.code };
    }
  };
}
