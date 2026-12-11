import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

// Stand-in watchers: the test makes one fail, as Windows does when the folder goes away.
const fake = vi.hoisted(() => ({
  watchers: [] as (import("node:events").EventEmitter & {
    closed: boolean;
    close(): void;
    fire(name: string): void;
  })[],
}));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    mkdirSync: () => undefined,
    watch: (_root: string, _options: unknown, listener: (e: string, f: string | null) => void) => {
      const w = Object.assign(new EventEmitter(), {
        closed: false,
        close() {
          w.closed = true;
        },
        fire(name: string) {
          listener("change", name);
        },
      });
      fake.watchers.push(w);
      return w;
    },
  };
});

import { watchDocs } from "../src/docs/watch.js";

afterEach(() => {
  vi.useRealTimers();
  fake.watchers = [];
});

describe("the documents watcher", () => {
  it("starts again after an error and re-indexes everything it may have missed (G-22)", () => {
    vi.useFakeTimers();
    const changes: (string | null)[] = [];
    const errors: Error[] = [];
    const stop = watchDocs("C:/data", {
      onChange: (slug) => changes.push(slug),
      onError: (e) => errors.push(e),
      debounceMs: 10,
      restartMs: 100,
    });
    expect(fake.watchers).toHaveLength(1);
    fake.watchers[0]?.emit("error", new Error("EPERM: the folder went away"));
    expect(errors).toHaveLength(1);
    expect(fake.watchers[0]?.closed).toBe(true);

    vi.advanceTimersByTime(100);
    expect(fake.watchers).toHaveLength(2); // watching again
    vi.advanceTimersByTime(10);
    expect(changes).toEqual([null]); // and every project is looked at once

    fake.watchers[1]?.fire("plans\\v1.md");
    vi.advanceTimersByTime(10);
    expect(changes).toEqual([null, "plans"]);

    stop();
    expect(fake.watchers[1]?.closed).toBe(true);
  });

  it("waits longer after each failure, and not at all once stopped", () => {
    vi.useFakeTimers();
    const stop = watchDocs("C:/data", {
      onChange: () => {},
      onError: () => {},
      restartMs: 100,
    });
    fake.watchers[0]?.emit("error", new Error("one"));
    vi.advanceTimersByTime(100);
    expect(fake.watchers).toHaveLength(2);
    fake.watchers[1]?.emit("error", new Error("two"));
    vi.advanceTimersByTime(100);
    expect(fake.watchers).toHaveLength(2); // the pause doubled
    vi.advanceTimersByTime(100);
    expect(fake.watchers).toHaveLength(3);
    fake.watchers[2]?.emit("error", new Error("three"));
    stop();
    vi.advanceTimersByTime(10_000);
    expect(fake.watchers).toHaveLength(3);
  });
});
