import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KeplerError } from "./errors.js";
import { appendLog } from "./logs.js";
import { plainError } from "./plain-errors.js";

export interface SummarizerConfig {
  /** The `--model` for headless `claude -p`. */
  model: string;
  /** A session is finished after this many hours with no transcript writes. */
  idleHours: number;
  /** The condensed transcript is cut to this many characters. */
  maxChars: number;
  /** The least time between two backlog summaries. */
  backlogGapSeconds: number;
  /** A run is stopped after this long. */
  timeoutMs: number;
  /** Full path to the `claude` program, when `where claude` doesn't find it. */
  claudePath?: string;
}

export interface BackupConfig {
  /** A copy of the database is made when the app starts and the newest is over 24 hours old. */
  daily: boolean;
  /** How many backups are kept. */
  keep: number;
}

export interface KeplerConfig {
  summarizer: SummarizerConfig;
  backups: BackupConfig;
}

export const CONFIG_FILE = "config.json";

const DEFAULT_SUMMARIZER = {
  model: "haiku",
  idleHours: 2,
  maxChars: 400_000,
  backlogGapSeconds: 120,
  timeoutMs: 600_000,
} as const;

const DEFAULT_BACKUPS: BackupConfig = { daily: true, keep: 7 };

function positive(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What config.log already says in this process: readConfig runs often, a broken file is said once (G-30). */
const loggedConfigProblems = new Set<string>();

function logOnce(dataDir: string, line: string): void {
  const key = `${dataDir}\n${line}`;
  if (loggedConfigProblems.has(key)) return;
  loggedConfigProblems.add(key);
  appendLog(dataDir, "config.log", line);
}

/**
 * Reads <dataDir>/config.json. A missing file, a broken one, or a wrong value gives the
 * default for it, and a broken file is logged. Hand-written, no zod: hooks load this.
 */
export function readConfig(dataDir: string): KeplerConfig {
  const defaults: KeplerConfig = {
    summarizer: { ...DEFAULT_SUMMARIZER },
    backups: { ...DEFAULT_BACKUPS },
  };
  let raw: string;
  try {
    raw = readFileSync(join(dataDir, CONFIG_FILE), "utf8");
  } catch {
    return defaults;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    logOnce(dataDir, `${CONFIG_FILE} is not valid JSON, using defaults: ${String(e)}`);
    return defaults;
  }
  if (!isObject(parsed)) {
    logOnce(dataDir, `${CONFIG_FILE} is not a JSON object, using defaults`);
    return defaults;
  }
  const s = isObject(parsed.summarizer) ? parsed.summarizer : {};
  const claudePath = text(s.claudePath);
  const b = isObject(parsed.backups) ? parsed.backups : {};
  return {
    summarizer: {
      model: text(s.model) ?? DEFAULT_SUMMARIZER.model,
      idleHours: positive(s.idleHours, DEFAULT_SUMMARIZER.idleHours),
      maxChars: positive(s.maxChars, DEFAULT_SUMMARIZER.maxChars),
      backlogGapSeconds: positive(s.backlogGapSeconds, DEFAULT_SUMMARIZER.backlogGapSeconds),
      timeoutMs: positive(s.timeoutMs, DEFAULT_SUMMARIZER.timeoutMs),
      ...(claudePath ? { claudePath } : {}),
    },
    backups: {
      daily: typeof b.daily === "boolean" ? b.daily : DEFAULT_BACKUPS.daily,
      keep:
        Number.isInteger(b.keep) && (b.keep as number) >= 1
          ? (b.keep as number)
          : DEFAULT_BACKUPS.keep,
    },
  };
}

/**
 * Reads config.json to change it. A missing file is an empty object. A file that is there but is
 * not a JSON object (broken, an array, unreadable) is refused: it may hold settings written by hand,
 * such as `summarizer.claudePath`, and replacing it would lose them.
 */
function readForWrite(file: string): Record<string, unknown> {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    // A code and a sentence, never the system's text or the full path (M-a); the raw error goes
    // to the log through the cause.
    const plain = plainError(error);
    const reason =
      plain.code === "denied"
        ? "Windows won't let Kepler read it"
        : plain.code === "in_use"
          ? "another program has it open"
          : "it can't be read";
    const failure = new KeplerError(
      plain.code,
      `Kepler can't change its settings file, config.json, because ${reason}, so it left it alone. Try again; the details are in Kepler's log.`,
    );
    failure.cause = error;
    throw failure;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  if (!isObject(parsed)) {
    throw new KeplerError(
      "invalid",
      // The name only, never the full path under the person's user folder.
      `Kepler's settings file, config.json, isn't valid, so Kepler left it alone. Fix it or delete it, then try again.`,
    );
  }
  return parsed;
}

/**
 * Changes <dataDir>/config.json: `change` gets the file as it is and returns it changed. Every
 * key it does not touch stays as it is (the app and the back end each own their own keys).
 * Written through a temporary file and a rename. Refuses a file that is not a JSON object.
 */
function updateConfigFile(
  dataDir: string,
  change: (existing: Record<string, unknown>) => Record<string, unknown>,
): void {
  const file = join(dataDir, CONFIG_FILE);
  const next = change(readForWrite(file));
  const tmp = `${file}.${process.pid}.tmp`;
  mkdirSync(dataDir, { recursive: true });
  try {
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(tmp, file);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

/** Changes the backup settings in <dataDir>/config.json (see updateConfigFile). */
export function writeBackupConfig(dataDir: string, change: Partial<BackupConfig>): BackupConfig {
  const next: BackupConfig = { ...readConfig(dataDir).backups, ...change };
  updateConfigFile(dataDir, (existing) => ({ ...existing, backups: next }));
  return next;
}

/** Sets `summarizer.model` in <dataDir>/config.json and keeps the summarizer's other keys (see updateConfigFile). */
export function writeSummarizerModel(dataDir: string, model: string): void {
  updateConfigFile(dataDir, (existing) => ({
    ...existing,
    summarizer: { ...(isObject(existing.summarizer) ? existing.summarizer : {}), model },
  }));
}

/** Sets `summarizer.claudePath` in <dataDir>/config.json, or removes it when `path` is null (see updateConfigFile). */
export function writeClaudePath(dataDir: string, path: string | null): void {
  updateConfigFile(dataDir, (existing) => {
    const summarizer = { ...(isObject(existing.summarizer) ? existing.summarizer : {}) };
    if (path === null) delete summarizer.claudePath;
    else summarizer.claudePath = path;
    return { ...existing, summarizer };
  });
}
