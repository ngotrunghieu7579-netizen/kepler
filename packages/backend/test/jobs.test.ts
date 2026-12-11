import { describe, expect, it, vi } from "vitest";
import { writeTx } from "../src/db/open.js";
import { acquireLease, releaseLease, renewLease } from "../src/jobs/lease.js";
import { enqueue, type JobKind } from "../src/jobs/queue.js";
import { markClaudeNotReady, writeSummariesPaused } from "../src/jobs/state.js";
import { drain, type JobHandler } from "../src/jobs/worker.js";
import { freshStore } from "./helpers.js";

vi.mock("../src/hook/session-end.js", () => ({ startDetachedWorker: vi.fn() }));

interface JobRow {
  status: string;
  attempts: number;
  run_after: string;
  last_error: string | null;
}

function jobs(store: ReturnType<typeof freshStore>): JobRow[] {
  return store.db
    .prepare("select status, attempts, run_after, last_error from job order by id")
    .all() as JobRow[];
}

function clearJobs(store: ReturnType<typeof freshStore>): void {
  writeTx(store, () => store.db.prepare("delete from job").run());
}

describe("lease", () => {
  it("is exclusive, renewable by its holder and releasable", () => {
    const store = freshStore();
    expect(acquireLease(store, "worker", "a", 60_000)).toBe(true);
    expect(acquireLease(store, "worker", "b", 60_000)).toBe(false);
    expect(acquireLease(store, "worker", "a", 60_000)).toBe(true);
    expect(renewLease(store, "worker", "a", 60_000)).toBe(true);
    expect(renewLease(store, "worker", "b", 60_000)).toBe(false);
    releaseLease(store, "worker", "b");
    expect(acquireLease(store, "worker", "b", 60_000)).toBe(false);
    releaseLease(store, "worker", "a");
    expect(acquireLease(store, "worker", "b", 60_000)).toBe(true);
    store.close();
  });
});

describe("drain", () => {
  it("a second drain while the lease is held claims nothing", async () => {
    const store = freshStore();
    clearJobs(store);
    enqueue(store.db, "embed_memory", { id: "m1" });
    acquireLease(store, "worker", "other", 60_000);
    const result = await drain({ store, handlers: { embed_memory: async () => "done" } });
    expect(result).toEqual({ claimed: 0, done: 0, failed: 0, waiting: 0 });
    expect(jobs(store)[0]?.status).toBe("queued");
    store.close();
  });

  it("an expired lease is taken over", async () => {
    const store = freshStore();
    clearJobs(store);
    enqueue(store.db, "embed_memory", { id: "m1" }, { runAfter: "2026-01-01T00:00:00.000Z" });
    acquireLease(store, "worker", "other", 60_000, new Date("2026-01-01T00:00:00Z"));
    const result = await drain({
      store,
      handlers: { embed_memory: async () => "done" },
      now: () => new Date("2026-01-01T00:02:00Z"),
    });
    expect(result.done).toBe(1);
    store.close();
  });

  it("releases the lease at the end", async () => {
    const store = freshStore();
    await drain({ store, handlers: {} });
    expect(acquireLease(store, "worker", "someone", 60_000)).toBe(true);
    store.close();
  });

  it("a throwing handler retries with growing gaps, then fails after 5", async () => {
    const store = freshStore();
    clearJobs(store);
    let t = new Date("2026-03-01T00:00:00Z");
    enqueue(store.db, "embed_memory", { id: "m1" }, { runAfter: t.toISOString() });
    const handler: JobHandler = async () => {
      throw new Error("boom");
    };
    const run = () => drain({ store, handlers: { embed_memory: handler }, now: () => t });
    const gaps = [60_000, 120_000, 240_000, 480_000];
    for (let i = 0; i < 4; i++) {
      const result = await run();
      expect(result).toEqual({ claimed: 1, done: 0, failed: 0, waiting: 0 });
      const row = jobs(store)[0] as JobRow;
      expect(row.status).toBe("queued");
      expect(row.attempts).toBe(i + 1);
      expect(row.last_error).toBe("boom");
      expect(row.run_after).toBe(new Date(t.getTime() + (gaps[i] as number)).toISOString());
      // Not yet due: nothing is claimed.
      expect((await run()).claimed).toBe(0);
      t = new Date(row.run_after);
    }
    const last = await run();
    expect(last).toEqual({ claimed: 1, done: 0, failed: 1, waiting: 0 });
    expect(jobs(store)[0]).toMatchObject({ status: "failed", attempts: 5, last_error: "boom" });
    store.close();
  });

  it("wait leaves the job queued and stops claiming that kind", async () => {
    const store = freshStore();
    clearJobs(store);
    enqueue(store.db, "embed_memory", { id: "m1" });
    enqueue(store.db, "embed_memory", { id: "m2" });
    enqueue(store.db, "embed_doc", { id: "d1" });
    const before = jobs(store);
    let calls = 0;
    const result = await drain({
      store,
      handlers: {
        embed_memory: async () => {
          calls++;
          return "wait";
        },
        embed_doc: async () => "done",
      },
    });
    expect(calls).toBe(1);
    expect(result).toEqual({ claimed: 2, done: 1, failed: 0, waiting: 1 });
    const after = jobs(store);
    expect(after.map((j) => j.status)).toEqual(["queued", "queued", "done"]);
    expect(after[0]).toEqual(before[0]);
    store.close();
  });

  it("jobs without a handler stay queued", async () => {
    const store = freshStore();
    clearJobs(store);
    enqueue(store.db, "embed_doc", { id: "d1" });
    const result = await drain({ store, handlers: {} });
    expect(result.claimed).toBe(0);
    expect(jobs(store)[0]?.status).toBe("queued");
    store.close();
  });

  it("recovers jobs a crashed worker left running", async () => {
    const store = freshStore();
    clearJobs(store);
    enqueue(store.db, "embed_memory", { id: "m1" });
    writeTx(store, () => store.db.prepare("update job set status = 'running'").run());
    const result = await drain({ store, handlers: { embed_memory: async () => "done" } });
    expect(result.done).toBe(1);
    expect(jobs(store)[0]?.status).toBe("done");
    store.close();
  });
});

describe("priority", () => {
  it("runs a capture queued after 50 embeds first, and a backlog summary last", async () => {
    const store = freshStore();
    clearJobs(store);
    enqueue(store.db, "summarize_session", { sessionId: "old" }, { priority: 5 });
    for (let i = 0; i < 50; i++) enqueue(store.db, "embed_memory", { memoryId: `m${i}` });
    enqueue(store.db, "summarize_session", { sessionId: "new" });
    enqueue(store.db, "capture_session", { sessionId: "s1" });
    const order: string[] = [];
    const handler =
      (kind: JobKind): JobHandler =>
      async (_s, payload) => {
        const p = payload as Record<string, string>;
        order.push(`${kind}:${p.sessionId ?? p.memoryId}`);
        return "done";
      };
    await drain({
      store,
      handlers: {
        capture_session: handler("capture_session"),
        summarize_session: handler("summarize_session"),
        embed_memory: handler("embed_memory"),
      },
    });
    expect(order).toHaveLength(53);
    expect(order[0]).toBe("capture_session:s1");
    expect(order[1]).toBe("summarize_session:new");
    expect(order[2]).toBe("embed_memory:m0");
    expect(order[51]).toBe("embed_memory:m49");
    expect(order[52]).toBe("summarize_session:old");
    store.close();
  });

  it("stores the default priority of each kind", () => {
    const store = freshStore();
    clearJobs(store);
    enqueue(store.db, "capture_session", { n: 1 });
    enqueue(store.db, "summarize_session", { n: 2 });
    enqueue(store.db, "embed_memory", { n: 3 });
    enqueue(store.db, "embed_doc", { n: 4 });
    enqueue(store.db, "summarize_session", { n: 5 }, { priority: 5 });
    expect(store.db.prepare("select priority from job order by id").all()).toEqual([
      { priority: 30 },
      { priority: 20 },
      { priority: 10 },
      { priority: 10 },
      { priority: 5 },
    ]);
    store.close();
  });
});

describe("waitUntil", () => {
  it("sets run_after, keeps attempts, and skips that kind for the rest of the drain", async () => {
    const store = freshStore();
    clearJobs(store);
    const t = new Date("2026-05-01T00:00:00Z");
    const until = new Date("2026-05-01T06:00:00Z");
    enqueue(store.db, "summarize_session", { n: 1 }, { runAfter: t.toISOString() });
    enqueue(store.db, "summarize_session", { n: 2 }, { runAfter: t.toISOString() });
    enqueue(store.db, "embed_memory", { n: 3 }, { runAfter: t.toISOString() });
    writeTx(store, () => store.db.prepare("update job set attempts = 2 where id = 1").run());
    let summaryCalls = 0;
    const result = await drain({
      store,
      now: () => t,
      handlers: {
        summarize_session: async () => {
          summaryCalls++;
          return { waitUntil: until };
        },
        embed_memory: async () => "done",
      },
    });
    expect(summaryCalls).toBe(1);
    expect(result).toEqual({ claimed: 2, done: 1, failed: 0, waiting: 1 });
    const rows = jobs(store);
    expect(rows[0]).toMatchObject({
      status: "queued",
      attempts: 2,
      run_after: until.toISOString(),
      last_error: null,
    });
    expect(rows[1]).toMatchObject({ status: "queued", attempts: 0 });
    expect(rows[2]?.status).toBe("done");
    store.close();
  });
});

describe("linger", () => {
  it("runs a job that comes due within lingerMs in the same drain, renewing the lease", async () => {
    const store = freshStore();
    clearJobs(store);
    let clock = new Date("2026-06-01T00:00:00Z");
    enqueue(
      store.db,
      "summarize_session",
      { n: 1 },
      { runAfter: new Date(clock.getTime() + 200).toISOString() },
    );
    const sleeps: number[] = [];
    let expiresAtRun = "";
    const result = await drain({
      store,
      now: () => clock,
      lingerMs: 1000,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock = new Date(clock.getTime() + ms);
      },
      handlers: {
        summarize_session: async () => {
          const row = store.db
            .prepare("select expires_at from lease where name = 'worker'")
            .get() as {
            expires_at: string;
          };
          expiresAtRun = row.expires_at;
          return "done";
        },
      },
    });
    expect(result.done).toBe(1);
    expect(sleeps).toEqual([200]);
    // Taken at T0 (expires T0+60 s); renewed after the sleep at T0+200 ms.
    expect(expiresAtRun).toBe("2026-06-01T00:01:00.200Z");
    store.close();
  });

  it("lingers for a job that asked to wait a short while (backlog pacing) and runs it again", async () => {
    const store = freshStore();
    clearJobs(store);
    let clock = new Date("2026-06-01T00:00:00Z");
    enqueue(store.db, "summarize_session", { n: 1 }, { runAfter: clock.toISOString() });
    const sleeps: number[] = [];
    let calls = 0;
    const result = await drain({
      store,
      now: () => clock,
      lingerMs: 10_000,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock = new Date(clock.getTime() + ms);
      },
      handlers: {
        summarize_session: async () => {
          calls++;
          return calls === 1 ? { waitUntil: new Date(clock.getTime() + 2000) } : "done";
        },
      },
    });
    expect(calls).toBe(2);
    expect(sleeps).toEqual([2000]);
    expect(result).toMatchObject({ claimed: 2, done: 1, waiting: 1 });
    store.close();
  });

  it("a live job queued during a short wait runs at once, not after the wait (backlog gap)", async () => {
    const store = freshStore();
    clearJobs(store);
    const t = new Date("2026-06-01T00:00:00Z");
    let clock = t;
    enqueue(
      store.db,
      "summarize_session",
      { n: "backlog" },
      { runAfter: t.toISOString(), priority: 5 },
    );
    const order: { n: string; at: number }[] = [];
    let backlogCalls = 0;
    let queuedLive = false;
    const result = await drain({
      store,
      now: () => clock,
      lingerMs: 600_000,
      heartbeatMs: 30_000,
      sleep: async (ms) => {
        clock = new Date(clock.getTime() + ms);
        if (!queuedLive) {
          queuedLive = true; // a session ends while the backlog job is waiting for its gap
          enqueue(store.db, "summarize_session", { n: "live" }, { runAfter: clock.toISOString() });
        }
      },
      handlers: {
        summarize_session: async (_s, payload) => {
          const n = (payload as { n: string }).n;
          order.push({ n, at: clock.getTime() - t.getTime() });
          if (n === "backlog" && ++backlogCalls === 1) {
            return { waitUntil: new Date(t.getTime() + 120_000) };
          }
          return "done";
        },
      },
    });
    expect(order).toEqual([
      { n: "backlog", at: 0 },
      { n: "live", at: 30_000 },
      { n: "backlog", at: 120_000 },
    ]);
    expect(result).toMatchObject({ done: 2, waiting: 1 });
    store.close();
  });

  it("a waitUntil that is not in the future counts as wait and does not spin", async () => {
    const store = freshStore();
    clearJobs(store);
    const t = new Date("2026-06-01T00:00:00Z");
    enqueue(store.db, "summarize_session", { n: 1 }, { runAfter: t.toISOString() });
    const sleep = vi.fn(async () => {});
    let calls = 0;
    const result = await drain({
      store,
      now: () => t,
      lingerMs: 10_000,
      sleep,
      handlers: {
        summarize_session: async () => {
          calls++;
          return { waitUntil: new Date(t.getTime() - 1000) };
        },
      },
    });
    expect(calls).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(result).toMatchObject({ claimed: 1, waiting: 1 });
    expect(jobs(store)[0]).toMatchObject({
      status: "queued",
      attempts: 0,
      run_after: t.toISOString(),
    });
    store.close();
  });

  it("does not linger for a job that returned wait, nor for a wait beyond lingerMs", async () => {
    const store = freshStore();
    clearJobs(store);
    const t = new Date("2026-06-01T00:00:00Z");
    enqueue(store.db, "embed_memory", { n: 1 }, { runAfter: t.toISOString() });
    enqueue(store.db, "summarize_session", { n: 2 }, { runAfter: t.toISOString() });
    const sleep = vi.fn(async () => {});
    const result = await drain({
      store,
      now: () => t,
      lingerMs: 10_000,
      sleep,
      handlers: {
        embed_memory: async () => "wait",
        summarize_session: async () => ({ waitUntil: new Date(t.getTime() + 6 * 3_600_000) }),
      },
    });
    expect(result.claimed).toBe(2);
    expect(sleep).not.toHaveBeenCalled();
    store.close();
  });

  it("does not linger for a job due beyond lingerMs, or for a kind without a handler", async () => {
    const store = freshStore();
    clearJobs(store);
    const t = new Date("2026-06-01T00:00:00Z");
    enqueue(
      store.db,
      "summarize_session",
      { n: 1 },
      { runAfter: new Date(t.getTime() + 5000).toISOString() },
    );
    enqueue(
      store.db,
      "embed_doc",
      { n: 2 },
      { runAfter: new Date(t.getTime() + 100).toISOString() },
    );
    const sleep = vi.fn(async () => {});
    const result = await drain({
      store,
      now: () => t,
      lingerMs: 1000,
      sleep,
      handlers: { summarize_session: async () => "done" },
    });
    expect(result.claimed).toBe(0);
    expect(sleep).not.toHaveBeenCalled();
    store.close();
  });

  it("does not linger by default", async () => {
    const store = freshStore();
    clearJobs(store);
    const t = new Date("2026-06-01T00:00:00Z");
    enqueue(
      store.db,
      "embed_memory",
      { n: 1 },
      { runAfter: new Date(t.getTime() + 100).toISOString() },
    );
    const sleep = vi.fn(async () => {});
    const result = await drain({
      store,
      now: () => t,
      sleep,
      handlers: { embed_memory: async () => "done" },
    });
    expect(result.claimed).toBe(0);
    expect(sleep).not.toHaveBeenCalled();
    store.close();
  });
});

describe("lease and kick follow-ups", () => {
  it("releases the lease when a handler throws", async () => {
    const store = freshStore();
    clearJobs(store);
    enqueue(store.db, "embed_memory", { id: "m1" });
    const result = await drain({
      store,
      holder: "a",
      handlers: {
        embed_memory: async () => {
          throw new Error("boom");
        },
      },
    });
    expect(result.claimed).toBe(1);
    expect(acquireLease(store, "worker", "b", 60_000)).toBe(true);
    store.close();
  });

  it("kickWorkerIfRunnable spawns only when something is due", async () => {
    const { startDetachedWorker } = await import("../src/hook/session-end.js");
    const { kickWorkerIfRunnable } = await import("../src/jobs/kick.js");
    const spawn = vi.mocked(startDetachedWorker);
    const store = freshStore();
    clearJobs(store);
    kickWorkerIfRunnable(store, "kepler.js", {});
    expect(spawn).not.toHaveBeenCalled();

    const later = new Date(Date.now() + 3_600_000).toISOString();
    enqueue(store.db, "capture_session", { sessionId: "s1" }, { runAfter: later });
    kickWorkerIfRunnable(store, "kepler.js", {});
    expect(spawn).not.toHaveBeenCalled();

    enqueue(store.db, "capture_session", { sessionId: "s2" });
    kickWorkerIfRunnable(store, "kepler.js", {});
    expect(spawn).toHaveBeenCalledTimes(1);
    store.close();
  });

  it("kickWorkerIfRunnable says whether it spawned, and stays out of the way of a running worker", async () => {
    const { startDetachedWorker } = await import("../src/hook/session-end.js");
    const { kickWorkerIfRunnable } = await import("../src/jobs/kick.js");
    const spawn = vi.mocked(startDetachedWorker);
    spawn.mockClear();
    const store = freshStore();
    clearJobs(store);
    expect(kickWorkerIfRunnable(store, "kepler.js", {})).toBe(false);
    enqueue(store.db, "capture_session", { sessionId: "s" });
    expect(acquireLease(store, "worker", "w", 60_000)).toBe(true);
    expect(kickWorkerIfRunnable(store, "kepler.js", {})).toBe(false); // a worker is running
    releaseLease(store, "worker", "w");
    expect(kickWorkerIfRunnable(store, "kepler.js", {})).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
    store.close();
  });

  it("kickWorkerIfRunnable does not count summaries while they are paused or Claude is not ready", async () => {
    const { startDetachedWorker } = await import("../src/hook/session-end.js");
    const { kickWorkerIfRunnable } = await import("../src/jobs/kick.js");
    const spawn = vi.mocked(startDetachedWorker);
    spawn.mockClear();
    const store = freshStore();
    clearJobs(store);
    enqueue(store.db, "summarize_session", { sessionId: "s" });

    writeTx(store, () => writeSummariesPaused(store.db, true));
    expect(kickWorkerIfRunnable(store, "kepler.js", {})).toBe(false);
    writeTx(store, () => writeSummariesPaused(store.db, false));
    writeTx(store, () => markClaudeNotReady(store.db, new Date(Date.now() + 3_600_000)));
    expect(kickWorkerIfRunnable(store, "kepler.js", {})).toBe(false);
    expect(spawn).not.toHaveBeenCalled();

    // A capture still counts, whatever the summaries are doing.
    enqueue(store.db, "capture_session", { sessionId: "s" });
    expect(kickWorkerIfRunnable(store, "kepler.js", {})).toBe(true);
    store.close();
  });
});

describe("a lease that ran out while its worker slept (G-19)", () => {
  /** A worker A that has claimed the one summary and is still running it when the PC sleeps. */
  async function sleepingWorker(
    store: ReturnType<typeof freshStore>,
    firstRun: () => Promise<void>,
  ) {
    let t = new Date("2026-03-01T00:00:00Z");
    enqueue(store.db, "summarize_session", { sessionId: "s" }, { runAfter: t.toISOString() });
    let calls = 0;
    const handler: JobHandler = async () => {
      calls++;
      if (calls === 1) await firstRun();
      return "done";
    };
    const holderA = `${process.pid}-a`; // a live process
    const a = drain({
      store,
      holder: holderA,
      handlers: { summarize_session: handler },
      now: () => t,
      heartbeatMs: 3_600_000, // the heartbeat doesn't beat during the sleep
    });
    while (calls === 0) await new Promise((r) => setImmediate(r));
    t = new Date(t.getTime() + 10 * 60_000); // ten minutes asleep: A's lease ran out
    return {
      a,
      holderA,
      handler,
      calls: () => calls,
      now: () => t,
    };
  }

  it("a second worker leaves a live worker's job alone when its heartbeat comes back", async () => {
    const store = freshStore();
    clearJobs(store);
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const w = await sleepingWorker(store, () => gate);
    // On wake the host starts worker B; A's heartbeat beats again while B looks.
    const b = await drain({
      store,
      holder: `${process.pid}-b`,
      handlers: { summarize_session: w.handler },
      now: w.now,
      sleep: async () => {
        renewLease(store, "worker", w.holderA, 60_000, w.now());
      },
    });
    expect(b.claimed).toBe(0);
    expect(w.calls()).toBe(1);
    expect(jobs(store)[0]?.status).toBe("running");
    release();
    expect((await w.a).done).toBe(1);
    expect(w.calls()).toBe(1);
    expect(jobs(store)[0]?.status).toBe("done");
    store.close();
  });

  it("a worker that never comes back is taken over, and its late outcome is dropped", async () => {
    const store = freshStore();
    clearJobs(store);
    let fail!: (e: Error) => void;
    const gate = new Promise<void>((_, reject) => {
      fail = reject;
    });
    const w = await sleepingWorker(store, () => gate);
    let waited = 0;
    const b = await drain({
      store,
      holder: `${process.pid}-b`,
      handlers: { summarize_session: w.handler },
      now: w.now,
      sleep: async (ms: number) => {
        waited += ms;
      },
    });
    expect(b.done).toBe(1);
    expect(w.calls()).toBe(2);
    // A finally ends, with an error: it no longer holds the lease, so it writes nothing.
    fail(new Error("late"));
    await w.a;
    expect(jobs(store)[0]).toMatchObject({ status: "done", attempts: 0, last_error: null });
    // B gave A longer than one heartbeat (20 s) to come back before taking over.
    expect(waited).toBeGreaterThan(20_000);
    store.close();
  });

  it("the lease of a worker whose process is gone is taken over at once", async () => {
    const { spawnSync } = await import("node:child_process");
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    const store = freshStore();
    clearJobs(store);
    const t = new Date("2026-03-01T00:10:00Z");
    enqueue(store.db, "embed_memory", { id: "m1" }, { runAfter: "2026-03-01T00:00:00.000Z" });
    acquireLease(store, "worker", `${gone}-dead`, 60_000, new Date("2026-03-01T00:00:00Z"));
    const sleep = vi.fn(async () => {});
    const result = await drain({
      store,
      handlers: { embed_memory: async () => "done" },
      now: () => t,
      sleep,
    });
    expect(result.done).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
    store.close();
  });
});

describe("kick while the store is read-only (G-40)", () => {
  it("starts no worker for data a newer Kepler made: it would only exit at once", async () => {
    const { startDetachedWorker } = await import("../src/hook/session-end.js");
    const { kickWorkerIfRunnable } = await import("../src/jobs/kick.js");
    const spawn = vi.mocked(startDetachedWorker);
    spawn.mockClear();
    const store = freshStore();
    clearJobs(store);
    enqueue(store.db, "capture_session", { sessionId: "s" });
    expect(kickWorkerIfRunnable({ ...store, readOnly: true }, "kepler.js", {})).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
    store.close();
  });
});

describe("a failed try's full error (G-17, review)", () => {
  it("goes to worker.log, since Settings shows only a plain sentence", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const store = freshStore();
    clearJobs(store);
    enqueue(store.db, "embed_memory", { id: "m1" });
    await drain({
      store,
      handlers: {
        embed_memory: async () => {
          throw new Error("claude exited with 1 and no JSON: boom");
        },
      },
    });
    expect(readFileSync(join(store.dataDir, "logs", "worker.log"), "utf8")).toMatch(
      /embed_memory job \d+ failed \(try 1 of 5\): claude exited with 1 and no JSON: boom/,
    );
    store.close();
  });
});
