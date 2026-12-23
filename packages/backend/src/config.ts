import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_MODEL, PROVIDERS, type Provider } from "./ai/types.js";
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

export interface SkillsConfig {
  /** Uncertain skill categories are checked by a short headless Haiku run. Off: the local model's guess stays. */
  haikuReview: boolean;
  /** The most Haiku reviews in one day (UTC). */
  reviewsPerDay: number;
}

export interface TopicsConfig {
  /**
   * The user's permission for agents to create topics with topic_edit new. Off: only the user
   * creates topics, in the app. On or off, saving a memory never creates one (issue #28).
   */
  agentsMayCreate: boolean;
}

export interface AiConfig {
  /** Who does every AI job. One choice for all of them. */
  provider: Provider;
  /** The only model any AI job uses. `summarizer.model` is read once, as its starting value. */
  model: string;
  /** The company the user agreed to send saved memories to, for conflict checks and sorting. Null: off. */
  upkeep: Provider | null;
  autonomous?: boolean;
  sorting?: boolean;
  consentId?: string;
  /** Conflict, sorting and skill calls per local day; null: no limit. Summaries are not counted. */
  callsPerDay: number | null;
}

export const CALLS_PER_DAY = { default: 200, min: 1, max: 5_000 } as const;

export interface KeplerConfig {
  ai: AiConfig;
  summarizer: SummarizerConfig;
  backups: BackupConfig;
  skills: SkillsConfig;
  topics: TopicsConfig;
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

const DEFAULT_SKILLS: SkillsConfig = { haikuReview: true, reviewsPerDay: 30 };

const DEFAULT_TOPICS: TopicsConfig = { agentsMayCreate: false };

function positive(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isProvider = (value: unknown): value is Provider => PROVIDERS.includes(value as Provider);

/** Before anyone chose here, the model picked for summaries (haiku or sonnet) does every job. */
function readAi(raw: unknown, summaryModel: string): AiConfig {
  const a = isObject(raw) ? raw : {};
  const provider = isProvider(a.provider) ? a.provider : "claude-code";
  const fallback = provider === "claude-code" ? summaryModel : DEFAULT_MODEL[provider];
  const calls = a.callsPerDay;
  const inRange =
    Number.isInteger(calls) &&
    (calls as number) >= CALLS_PER_DAY.min &&
    (calls as number) <= CALLS_PER_DAY.max;
  return {
    provider,
    model: text(a.model) ?? fallback,
    // Agreement is per company: after a change of provider it no longer matches, so upkeep is off.
    upkeep: isProvider(a.upkeep) && a.upkeep === provider ? a.upkeep : null,
    autonomous: a.autonomous === true && a.upkeep === provider,
    // Only the absent field represents a legacy combined grant.
    sorting: (a.sorting === undefined || a.sorting === true) && a.upkeep === provider,
    consentId: text(a.consentId) ?? "",
    callsPerDay: calls === null ? null : inRange ? (calls as number) : CALLS_PER_DAY.default,
  };
}

/** What config.log already says in this process: readConfig runs often, a broken file is said once (G-30). */
const loggedConfigProblems = new Set<string>();

function logOnce(dataDir: string, line: string): void {
  const key = `${dataDir}\n${line}`;
  if (loggedConfigProblems.has(key)) return;
  loggedConfigProblems.add(key);
  appendLog(dataDir, "config.log", line);
}

/** Notepad writes a byte order mark, which JSON.parse refuses. */
const parseJson = (raw: string): unknown => JSON.parse(raw.replace(/^\uFEFF/, ""));

/**
 * Reads <dataDir>/config.json. A missing file, a broken one, or a wrong value gives the
 * default for it, and a broken file is logged. Hand-written, no zod: hooks load this.
 */
export function readConfig(dataDir: string): KeplerConfig {
  return load(dataDir).config;
}

/**
 * The AI choice, and whether the file really says it. `unreadable`: there is a file, but it can't
 * be read or parsed, or names no provider Memento knows. The defaults would then send text to a
 * company the user may not have chosen, so nothing is sent (ai/ask.ts).
 */
export function readAiChoice(dataDir: string): { ai: AiConfig; unreadable: boolean } {
  const { config, unreadable } = load(dataDir);
  return { ai: config.ai, unreadable };
}

function load(dataDir: string): { config: KeplerConfig; unreadable: boolean } {
  const defaults: KeplerConfig = {
    ai: {
      provider: "claude-code",
      model: DEFAULT_MODEL["claude-code"],
      upkeep: null,
      callsPerDay: CALLS_PER_DAY.default,
    },
    summarizer: { ...DEFAULT_SUMMARIZER },
    backups: { ...DEFAULT_BACKUPS },
    skills: { ...DEFAULT_SKILLS },
    topics: { ...DEFAULT_TOPICS },
  };
  const broken = { config: defaults, unreadable: true };
  let raw: string;
  try {
    raw = readFileSync(join(dataDir, CONFIG_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { config: defaults, unreadable: false };
    return broken;
  }
  let parsed: unknown;
  try {
    parsed = parseJson(raw);
  } catch (e) {
    logOnce(dataDir, `${CONFIG_FILE} is not valid JSON, using defaults: ${String(e)}`);
    return broken;
  }
  if (!isObject(parsed)) {
    logOnce(dataDir, `${CONFIG_FILE} is not a JSON object, using defaults`);
    return broken;
  }
  const ai = parsed.ai;
  const unknownAi =
    ai !== undefined && (!isObject(ai) || (ai.provider !== undefined && !isProvider(ai.provider)));
  const s = isObject(parsed.summarizer) ? parsed.summarizer : {};
  const claudePath = text(s.claudePath);
  const b = isObject(parsed.backups) ? parsed.backups : {};
  const k = isObject(parsed.skills) ? parsed.skills : {};
  const t = isObject(parsed.topics) ? parsed.topics : {};
  const summaryModel = text(s.model) ?? DEFAULT_SUMMARIZER.model;
  const config: KeplerConfig = {
    ai: readAi(parsed.ai, summaryModel),
    summarizer: {
      model: summaryModel,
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
    skills: {
      haikuReview: typeof k.haikuReview === "boolean" ? k.haikuReview : DEFAULT_SKILLS.haikuReview,
      // 0 is allowed: no reviews at all, the same as turning them off.
      reviewsPerDay:
        Number.isInteger(k.reviewsPerDay) && (k.reviewsPerDay as number) >= 0
          ? (k.reviewsPerDay as number)
          : DEFAULT_SKILLS.reviewsPerDay,
    },
    topics: {
      // Only a real true grants it: anything else keeps topic creation with the user.
      agentsMayCreate: t.agentsMayCreate === true,
    },
  };
  return { config, unreadable: unknownAi };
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
        ? "Windows won't let Memento read it"
        : plain.code === "in_use"
          ? "another program has it open"
          : "it can't be read";
    const failure = new KeplerError(
      plain.code,
      `Memento can't change its settings file, config.json, because ${reason}, so it left it alone. Try again; the details are in Memento's log.`,
    );
    failure.cause = error;
    throw failure;
  }
  let parsed: unknown;
  try {
    parsed = parseJson(raw);
  } catch {
    parsed = undefined;
  }
  if (!isObject(parsed)) {
    throw new KeplerError(
      "invalid",
      // The name only, never the full path under the person's user folder.
      `Memento's settings file, config.json, isn't valid, so Memento left it alone. Fix it or delete it, then try again.`,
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

/** Changes the AI settings in <dataDir>/config.json (see updateConfigFile). Never holds a key. */
export function writeAiConfig(dataDir: string, change: Partial<AiConfig>): AiConfig {
  const { ai: before, unreadable } = readAiChoice(dataDir);
  // Only choosing a provider may write over one Memento doesn't know: any other change would
  // quietly turn it into Claude Code.
  if (unreadable && !change.provider) {
    throw new KeplerError(
      "invalid",
      "Memento's settings file, config.json, isn't valid, so Memento left it alone. Choose the AI provider again, or fix or delete the file.",
    );
  }
  const next: AiConfig = { ...before, ...change };
  // Another company's model name means nothing to the new one, and the agreement was for the old one.
  if (change.upkeep && change.sorting === undefined && !before.upkeep) next.sorting = true;
  if (next.provider !== before.provider) {
    next.model = change.model ?? DEFAULT_MODEL[next.provider];
    next.upkeep = change.upkeep ?? null;
    next.autonomous = false;
    next.sorting = false;
  }
  updateConfigFile(dataDir, (existing) => ({ ...existing, ai: next }));
  return readConfig(dataDir).ai;
}

/** Changes the topic settings in <dataDir>/config.json (see updateConfigFile). */
export function writeTopicsConfig(dataDir: string, change: Partial<TopicsConfig>): TopicsConfig {
  const next: TopicsConfig = { ...readConfig(dataDir).topics, ...change };
  updateConfigFile(dataDir, (existing) => ({ ...existing, topics: next }));
  return next;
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
