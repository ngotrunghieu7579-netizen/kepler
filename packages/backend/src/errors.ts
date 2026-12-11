/** An error Claude or the user can act on. The code says what kind. */
export class KeplerError extends Error {
  readonly code:
    | "not_found"
    | "invalid"
    | "conflict"
    | "not_archived"
    | "changed_elsewhere"
    | "config_changed"
    // What a file-system or SQLite error becomes for a person (plain-errors.ts).
    | "disk_full"
    | "denied"
    | "in_use"
    | "failed";
  /** Data the caller can act on, such as the current memory after a stale edit. */
  readonly details?: unknown;

  constructor(code: KeplerError["code"], message: string, details?: unknown) {
    super(message);
    this.name = "KeplerError";
    this.code = code;
    this.details = details;
  }
}
