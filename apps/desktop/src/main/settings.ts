// Non-secret settings live in <data folder>\config.json (blueprint §3). Each key has one owner:
// the app owns `graphicsQuality`, `firstRunDone`, `onboarding`, `usagePing` and `usagePingLastSent`
// (an old `appearance` key is ignored: appearance now lives in the local window profile); the back end owns `summarizer` and `backups`
// and writes them itself (packages/backend/src/config.ts). A write here keeps every other key.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The space's quality tier (space spec §11). Auto picks one from the measured frame time. */
export type GraphicsQuality = "auto" | "high" | "balanced" | "low";
const GRAPHICS_QUALITIES: readonly GraphicsQuality[] = ["auto", "high", "balanced", "low"];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** For reading a setting: anything missing or broken gives an empty object, so the default is used. */
function readConfig(dataDir: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * For changing a setting. A missing file is an empty object. A file that is there but is not a
 * JSON object is refused with a sentence the window shows: it may hold settings written by hand,
 * such as `summarizer.claudePath`, and replacing it would lose them.
 */
function readForWrite(file: string): Record<string, unknown> {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`Memento can't read ${file}, so it left it alone: ${(error as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  if (!isObject(parsed)) {
    throw new Error(
      `${file} isn't a valid settings file, so Memento left it alone. Fix it or delete it, then try again.`,
    );
  }
  return parsed;
}

/** Sets one key and keeps the rest. Written through a temporary file and a rename, like the back end's writes. */
function writeSetting(dataDir: string, key: string, value: unknown): void {
  const file = join(dataDir, "config.json");
  const config = { ...readForWrite(file), [key]: value };
  mkdirSync(dataDir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`);
    renameSync(tmp, file);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

export function readGraphicsQuality(dataDir: string): GraphicsQuality {
  const value = readConfig(dataDir).graphicsQuality;
  return isGraphicsQuality(value) ? value : "auto";
}

export function writeGraphicsQuality(dataDir: string, quality: GraphicsQuality): void {
  writeSetting(dataDir, "graphicsQuality", quality);
}

export function isGraphicsQuality(value: unknown): value is GraphicsQuality {
  return GRAPHICS_QUALITIES.includes(value as GraphicsQuality);
}

/** First-run setup has been finished or skipped. Only an explicit `true` counts. */
export function readFirstRunDone(dataDir: string): boolean {
  return readConfig(dataDir).firstRunDone === true;
}

/** Records that first-run setup is over, so it isn't shown again. Refuses a config.json that isn't an object. */
export function writeFirstRunDone(dataDir: string): void {
  writeSetting(dataDir, "firstRunDone", true);
}

/**
 * The anonymous daily usage count (main/usage-ping.ts): whether it is on, and the local day
 * (YYYY-MM-DD) it was last sent. Off unless an explicit `true` was saved: it is opt-in.
 */
export function readUsagePing(dataDir: string): { enabled: boolean; lastSent: string | null } {
  const config = readConfig(dataDir);
  const lastSent = config.usagePingLastSent;
  return {
    enabled: config.usagePing === true,
    lastSent:
      typeof lastSent === "string" && /^\d{4}-\d{2}-\d{2}$/.test(lastSent) ? lastSent : null,
  };
}

/** Turns the usage count on or off. Refuses a config.json that isn't an object. */
export function writeUsagePing(dataDir: string, enabled: boolean): void {
  writeSetting(dataDir, "usagePing", enabled);
}

/** Records the day the usage count was sent, so it goes at most once that day. */
export function writeUsagePingLastSent(dataDir: string, day: string): void {
  writeSetting(dataDir, "usagePingLastSent", day);
}

/**
 * What the onboarding remembers (the app owns the `onboarding` key): when first-run setup ended,
 * so the Get started card counts only what happens after it; whether the card was dismissed; and
 * the items it has ticked, so a tick stays once seen. Every field is optional: an old config.json
 * without the key reads as {}.
 */
export interface Onboarding {
  /** ISO time first-run setup ended (finished or skipped). */
  setupFinishedAt?: string;
  checklistDismissed?: boolean;
  checklistTicks?: string[];
}

const TICK = /^[a-z][a-z-]{0,31}$/;
const MAX_TICKS = 32;

const isTicks = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length <= MAX_TICKS &&
  value.every((v) => typeof v === "string" && TICK.test(v));

const isIsoTime = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 40 && !Number.isNaN(Date.parse(value));

/** The valid fields of a stored or sent object; anything else is dropped. */
function onboardingFields(value: unknown): Onboarding {
  if (!isObject(value)) return {};
  const out: Onboarding = {};
  if (isIsoTime(value.setupFinishedAt)) out.setupFinishedAt = value.setupFinishedAt;
  if (typeof value.checklistDismissed === "boolean")
    out.checklistDismissed = value.checklistDismissed;
  if (isTicks(value.checklistTicks)) out.checklistTicks = [...new Set(value.checklistTicks)];
  return out;
}

export function readOnboarding(dataDir: string): Onboarding {
  return onboardingFields(readConfig(dataDir).onboarding);
}

/**
 * A patch the window may send: an object whose every key is a known field of the right type.
 * Anything else is refused whole, as the graphics handler refuses an unknown tier.
 */
export function isOnboardingPatch(value: unknown): value is Onboarding {
  if (!isObject(value)) return false;
  const known = new Set(["setupFinishedAt", "checklistDismissed", "checklistTicks"]);
  if (!Object.keys(value).every((key) => known.has(key))) return false;
  return Object.keys(onboardingFields(value)).length === Object.keys(value).length;
}

/**
 * Merges `patch` into the stored object and keeps every other key of config.json. Ticks are a
 * union with the stored ones, so two ticks written close together never lose each other. Returns
 * what is stored now.
 */
export function writeOnboarding(dataDir: string, patch: Onboarding): Onboarding {
  const stored = readOnboarding(dataDir);
  const next: Onboarding = { ...stored, ...onboardingFields(patch) };
  if (patch.checklistTicks) {
    next.checklistTicks = [...new Set([...(stored.checklistTicks ?? []), ...patch.checklistTicks])];
  }
  writeSetting(dataDir, "onboarding", next);
  return next;
}
