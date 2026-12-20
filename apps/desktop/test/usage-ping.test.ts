// The anonymous daily usage count (main/usage-ping.ts), with fetch replaced: nothing here reaches
// the website.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readUsagePing, writeUsagePing } from "../src/main/settings";
import {
  createUsagePing,
  localDay,
  PING_URL,
  pingOs,
  startUsagePing,
} from "../src/main/usage-ping";

const fresh = () => mkdtempSync(join(tmpdir(), "kepler-ping-"));
const config = (dir: string) => JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));

function setup({
  enabled = true,
  platform = "win32",
  answer = async () => new Response(null, { status: 204 }),
}: {
  enabled?: boolean;
  platform?: string;
  answer?: () => Promise<Response>;
} = {}) {
  const dir = fresh();
  if (enabled) writeUsagePing(dir, true);
  let clock = new Date(2026, 11, 12, 9, 0);
  const fetch = vi.fn(answer);
  const ping = createUsagePing({
    dataDir: dir,
    version: "0.1.0-beta.3",
    platform,
    fetch: fetch as unknown as typeof globalThis.fetch,
    now: () => clock,
  });
  return {
    dir,
    fetch,
    ping,
    setTime: (d: Date) => {
      clock = d;
    },
  };
}

describe("the usage count setting", () => {
  it("is off by default, and a broken value counts as off", () => {
    const dir = fresh();
    expect(readUsagePing(dir)).toEqual({ enabled: false, lastSent: null });
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({ usagePing: "yes", usagePingLastSent: 7 }),
    );
    expect(readUsagePing(dir)).toEqual({ enabled: false, lastSent: null });
  });

  it("is saved in config.json and keeps the other keys", () => {
    const dir = fresh();
    writeFileSync(join(dir, "config.json"), JSON.stringify({ graphicsQuality: "low" }));
    writeUsagePing(dir, true);
    expect(readUsagePing(dir).enabled).toBe(true);
    expect(config(dir)).toEqual({ graphicsQuality: "low", usagePing: true });
  });
});

describe("the usage count", () => {
  it("sends nothing while the setting is off (the default)", async () => {
    const { fetch, ping } = setup({ enabled: false });
    expect(await ping.tick()).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends only the version and the OS, as JSON, with a short timeout", async () => {
    const { fetch, ping } = setup();
    expect(await ping.tick()).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://kepler-website.vercel.app/api/ping");
    expect(url).toBe(PING_URL);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual({ version: "0.1.0-beta.3", os: "windows" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("says mac on a Mac, and sends nothing on another OS", async () => {
    const mac = setup({ platform: "darwin" });
    await mac.ping.tick();
    const [, init] = mac.fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ version: "0.1.0-beta.3", os: "mac" });

    const linux = setup({ platform: "linux" });
    expect(await linux.ping.tick()).toBe(false);
    expect(linux.fetch).not.toHaveBeenCalled();
    expect(pingOs("win32")).toBe("windows");
  });

  it("goes at most once a calendar day, and again when the day changes", async () => {
    const { dir, fetch, ping, setTime } = setup();
    expect(await ping.tick()).toBe(true);
    expect(readUsagePing(dir).lastSent).toBe("2026-12-12");
    setTime(new Date(2026, 11, 12, 23, 59));
    expect(await ping.tick()).toBe(false);
    expect(fetch).toHaveBeenCalledOnce();
    setTime(new Date(2026, 11, 13, 0, 30));
    expect(await ping.tick()).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(readUsagePing(dir).lastSent).toBe("2026-12-13");
  });

  it("remembers the day across restarts, through config.json", async () => {
    const first = setup();
    await first.ping.tick();
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    const again = createUsagePing({
      dataDir: first.dir,
      version: "0.1.0-beta.3",
      platform: "win32",
      fetch: fetch as unknown as typeof globalThis.fetch,
      now: () => new Date(2026, 11, 12, 18, 0),
    });
    expect(await again.tick()).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends once even when two looks overlap", async () => {
    const { fetch, ping } = setup();
    const both = await Promise.all([ping.tick(), ping.tick()]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("ignores a failure, and tries again on the next look", async () => {
    let fail = true;
    const { fetch, ping } = setup({
      answer: async () => {
        if (fail) throw new TypeError("fetch failed");
        return new Response(null, { status: 204 });
      },
    });
    expect(await ping.tick()).toBe(false);
    fail = false;
    expect(await ping.tick()).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("after a timeout, doesn't send again that day (it may have been counted)", async () => {
    const { fetch, ping } = setup({
      answer: async () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      },
    });
    expect(await ping.tick()).toBe(false);
    expect(await ping.tick()).toBe(false);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("still goes only once a day when config.json can't be written", async () => {
    const { dir, fetch, ping } = setup();
    // While the request is out, config.json turns into something Kepler refuses to overwrite.
    fetch.mockImplementationOnce(async () => {
      writeFileSync(join(dir, "config.json"), "[1]");
      return new Response(null, { status: 204 });
    });
    expect(await ping.tick()).toBe(true);
    writeFileSync(join(dir, "config.json"), JSON.stringify({ usagePing: true }));
    expect(await ping.tick()).toBe(false);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("is logged under What leaves this PC", async () => {
    const { dir, ping } = setup();
    await ping.tick();
    const log = readFileSync(join(dir, "logs", "network.log"), "utf8");
    expect(log).toContain(`usage count: ${PING_URL} (Memento 0.1.0-beta.3, windows)`);
  });

  it("names the local day as YYYY-MM-DD", () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  });
});

describe("starting the usage count", () => {
  it("never sends from a development build", async () => {
    vi.useFakeTimers();
    try {
      const dir = fresh();
      writeUsagePing(dir, true);
      const fetch = vi.fn(async () => new Response(null, { status: 204 }));
      const { nudge } = startUsagePing({
        dataDir: dir,
        version: "0.1.0",
        platform: "win32",
        packaged: false,
        fetch: fetch as unknown as typeof globalThis.fetch,
      });
      nudge();
      await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("in the installed app: a little after start, then when the day changes", async () => {
    vi.useFakeTimers({
      now: new Date(2026, 11, 12, 23, 0),
      toFake: ["setTimeout", "setInterval", "Date"],
    });
    try {
      const dir = fresh();
      writeUsagePing(dir, true);
      const fetch = vi.fn(async () => new Response(null, { status: 204 }));
      startUsagePing({
        dataDir: dir,
        version: "0.1.0",
        platform: "win32",
        packaged: true,
        fetch: fetch as unknown as typeof globalThis.fetch,
      });
      expect(fetch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(fetch).toHaveBeenCalledOnce();
      // 23:00 → 23:30: same day, nothing more.
      await vi.advanceTimersByTimeAsync(29 * 60 * 1000);
      expect(fetch).toHaveBeenCalledOnce();
      // The hourly look after midnight sends the new day's count.
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
