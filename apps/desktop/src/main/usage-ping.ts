// The anonymous daily usage count (opt-in, Settings → Updates). Once a day, the installed app
// posts `{ version, os }` to the Kepler website, so the owner can count the installs in use. No ID,
// no machine details, nothing from the memory. Off unless the person turns it on. Every failure is
// ignored: it never slows or stops the app. No Electron here: main/index.ts passes in what it needs.
import { FIRST_CHECK_DELAY_MS } from "../shared/updates";
import { appendLog } from "./network-log";
import { readUsagePing, writeUsagePingLastSent } from "./settings";

export const PING_URL = "https://kepler-website.vercel.app/api/ping";
/** A slow or unreachable website is given up on after this long. */
export const PING_TIMEOUT_MS = 5_000;
/** How often a running app looks for a new day (it sends only once that day). */
export const PING_LOOK_EVERY_MS = 60 * 60 * 1000;

export type PingOs = "windows" | "mac";

/** The only two values the website takes. Any other OS sends nothing. */
export function pingOs(platform: string): PingOs | null {
  if (platform === "win32") return "windows";
  if (platform === "darwin") return "mac";
  return null;
}

/** The local calendar day, as YYYY-MM-DD. */
export function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The whole request body: the app version and the OS, nothing else. */
export function pingBody(version: string, os: PingOs): string {
  return JSON.stringify({ version, os });
}

export interface UsagePingOptions {
  dataDir: string;
  version: string;
  platform: string;
  fetch?: typeof fetch;
  now?: () => Date;
}

/**
 * One look: sends the count if it is on, the OS is one the website knows, and it hasn't gone
 * today. Resolves to whether it went; never rejects.
 */
export function createUsagePing(options: UsagePingOptions): { tick: () => Promise<boolean> } {
  const { dataDir, version, platform } = options;
  const post = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  // Also kept here: if config.json can't be written, the app still sends only once that day.
  let sentDay: string | null = null;
  let sending = false;

  async function tick(): Promise<boolean> {
    const os = pingOs(platform);
    if (sending || !os) return false;
    let setting: ReturnType<typeof readUsagePing>;
    try {
      setting = readUsagePing(dataDir);
    } catch {
      return false;
    }
    const today = localDay(now());
    if (!setting.enabled || setting.lastSent === today || sentDay === today) return false;

    sending = true;
    try {
      await post(PING_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: pingBody(version, os),
        signal: AbortSignal.timeout(PING_TIMEOUT_MS),
      });
      markSent(today, os);
      return true;
    } catch (error) {
      // Timed out: the website may have counted it, so don't send again today. Any other failure
      // (offline, no DNS) never reached it: the next look tries again.
      if ((error as Error)?.name === "TimeoutError") markSent(today, os);
      return false;
    } finally {
      sending = false;
    }
  }

  function markSent(day: string, os: PingOs): void {
    sentDay = day;
    try {
      writeUsagePingLastSent(dataDir, day);
    } catch {
      // A config.json that can't be written: sentDay still holds for this run.
    }
    appendLog(dataDir, "network.log", `usage count: ${PING_URL} (Memento ${version}, ${os})`);
  }

  return { tick };
}

/**
 * In the installed app: a first look a little after start (with the first update check), then one
 * every hour, which sends when the day has changed. A development build never sends. Returns
 * `nudge`, for when the setting is turned on.
 */
export function startUsagePing(options: UsagePingOptions & { packaged: boolean }): {
  nudge: () => void;
} {
  if (!options.packaged) return { nudge: () => {} };
  const ping = createUsagePing(options);
  const first = setTimeout(() => {
    void ping.tick();
    setInterval(() => void ping.tick(), PING_LOOK_EVERY_MS).unref();
  }, FIRST_CHECK_DELAY_MS);
  first.unref();
  return { nudge: () => void ping.tick() };
}
