// Non-secret settings live in <data folder>\config.json (blueprint §3). Each key has one owner:
// the app owns `graphicsQuality`, `firstRunDone`, `usagePing` and `usagePingLastSent` (an old
// `appearance` key is ignored: the app is dark only); the back end owns `summarizer` and `backups`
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
    throw new Error(`Kepler can't read ${file}, so it left it alone: ${(error as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  if (!isObject(parsed)) {
    throw new Error(
      `${file} isn't a valid settings file, so Kepler left it alone. Fix it or delete it, then try again.`,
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
