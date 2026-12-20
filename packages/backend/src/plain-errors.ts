// What the window gets for an error that isn't a KeplerError (A-I3): a code and one plain sentence,
// never Node's or SQLite's own text, which can name files under the person's user folder. The raw
// text goes to the log only. A sentence may name a folder the person chose (`place`).
import { KeplerError } from "./errors.js";

const DISK_FULL = ["ENOSPC", "SQLITE_FULL", "EDQUOT"];
const DENIED = [
  "EACCES",
  "EPERM",
  "EROFS",
  "SQLITE_READONLY",
  "SQLITE_PERM",
  "SQLITE_AUTH",
  "SQLITE_CANTOPEN",
];
const IN_USE = ["EBUSY", "ETXTBSY", "SQLITE_BUSY", "SQLITE_LOCKED"];
const MISSING = ["ENOENT", "ENOTDIR"];

export const GENERIC_ERROR = "Something went wrong. The details are in Memento's log.";

/** The error's code, matched with SQLite's extended codes (SQLITE_BUSY_SNAPSHOT is SQLITE_BUSY). */
function codeIn(error: unknown, codes: string[]): boolean {
  const code = String((error as { code?: unknown })?.code ?? "");
  return codes.some((c) => code === c || code.startsWith(`${c}_`));
}

/**
 * A KeplerError as is; anything else as a KeplerError with a code (`disk_full`, `denied`, `in_use`,
 * `conflict`, `failed`) and one sentence for a person.
 */
export function plainError(error: unknown, place?: string): KeplerError {
  if (error instanceof KeplerError) return error;
  // Its own sentence is already plain (N-2): data being migrated (try again in a moment), or this
  // process older than the data (restart the Claude app). Matched by name: db/open stays out of here.
  if (error instanceof Error && error.name === "NewerSchemaError")
    return new KeplerError(
      (error as { newer?: boolean }).newer ? "failed" : "in_use",
      error.message,
    );
  if (codeIn(error, DISK_FULL))
    return new KeplerError(
      "disk_full",
      place
        ? `The disk that holds ${place} is full. Free some space, then try again.`
        : "The disk is full. Free some space, then try again.",
    );
  if (codeIn(error, DENIED))
    return new KeplerError(
      "denied",
      place
        ? `Windows won't let Memento write to ${place}. Choose another folder, or check that this one isn't read-only.`
        : "Windows refused Memento access to a file it needed. Try again; the details are in Memento's log.",
    );
  if (codeIn(error, IN_USE))
    return new KeplerError(
      "in_use",
      place
        ? `A file in ${place} is in use by another program. Close it, then try again.`
        : "A file Memento needed is in use by another program. Try again in a moment.",
    );
  // Not `not_found`: the window reads that as "this record is gone" or "plan again".
  if (codeIn(error, MISSING))
    return new KeplerError(
      "failed",
      place
        ? `Memento can't find ${place}. Choose another folder.`
        : "A file Memento needed is missing. Try again; the details are in Memento's log.",
    );
  if (codeIn(error, ["EEXIST"]))
    return new KeplerError("conflict", "A file with that name is already there. Try again.");
  return new KeplerError("failed", GENERIC_ERROR);
}
