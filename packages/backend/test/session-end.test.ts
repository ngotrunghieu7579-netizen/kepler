import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openStore, writeTx } from "../src/db/open.js";
import { recordSessionEnd, recordSessionStart } from "../src/db/session-writes.js";
import { parseSessionEndInput, sessionEnd } from "../src/hook/session-end.js";
import { KEPLER_JS, runKepler } from "./cli.js";
import { fastestOf, freshDataDir } from "./helpers.js";

const markerFile = (dir: string) => join(dir, "logs", "worker-spike.log");

async function waitFor(check: () => boolean, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return check();
}

describe("kepler hook session-end", () => {
  it("returns at once and leaves a detached worker running after it exits", async () => {
    const { dir, ...r } = await fastestOf(() => {
      const dir = freshDataDir();
      process.env.KEPLER_SPIKE_WORKER_SLEEP_MS = "1500";
      try {
        const r = runKepler(["hook", "session-end"], {
          dataDir: dir,
          stdin: JSON.stringify({
            session_id: "abc",
            hook_event_name: "SessionEnd",
            reason: "exit",
          }),
        });
        return { ...r, dir };
      } finally {
        delete process.env.KEPLER_SPIKE_WORKER_SLEEP_MS;
      }
    });

    expect(r.code).toBe(0);
    expect(r.ms).toBeLessThan(1500); // Claude Code's limit for SessionEnd hooks

    expect(await waitFor(() => existsSync(markerFile(dir)), 10_000)).toBe(true);
    expect(readFileSync(markerFile(dir), "utf8")).toMatch(/worker survived; slept 1500 ms/);
  });
});

interface SessionRow {
  client: string;
  title: string;
  cwd: string | null;
  source_path: string | null;
  started_at: string;
  ended_at: string | null;
  last_activity_at: string | null;
}

const sessionRow = (dir: string, id: string) => {
  const store = openStore({ dataDir: dir });
  try {
    return store.db.prepare("select * from session where id = ?").get(id) as SessionRow | undefined;
  } finally {
    store.close();
  }
};

const jobs = (dir: string) => {
  const store = openStore({ dataDir: dir });
  try {
    return store.db.prepare("select kind, payload, status, priority from job").all() as {
      kind: string;
      payload: string;
      status: string;
      priority: number;
    }[];
  } finally {
    store.close();
  }
};

describe("recordSessionEnd", () => {
  it("creates the row when the start hook never ran, then marks it ended", () => {
    const store = openStore({ dataDir: freshDataDir() });
    const now = new Date("2026-12-03T10:00:00.000Z");
    writeTx(store, () =>
      recordSessionEnd(store, {
        id: "s1",
        cwd: "C:\\work\\widgets",
        sourcePath: "C:\\t\\s1.jsonl",
        now,
      }),
    );
    const row = store.db.prepare("select * from session where id = 's1'").get() as SessionRow;
    store.close();
    expect(row).toMatchObject({
      client: "claude-code",
      title: "Claude Code in widgets",
      cwd: "C:\\work\\widgets",
      source_path: "C:\\t\\s1.jsonl",
      ended_at: now.toISOString(),
      last_activity_at: now.toISOString(),
    });
  });

  it("keeps an existing row's title and source path, and sets ended_at", () => {
    const store = openStore({ dataDir: freshDataDir() });
    const t0 = new Date("2026-12-03T09:00:00.000Z");
    const t1 = new Date("2026-12-03T10:00:00.000Z");
    recordSessionStart(store, {
      id: "s2",
      cwd: "C:\\a",
      sourcePath: "C:\\t\\s2.jsonl",
      projectId: null,
      now: t0,
    });
    store.db.prepare("update session set title = 'Renamed' where id = 's2'").run();
    writeTx(store, () =>
      recordSessionEnd(store, { id: "s2", cwd: null, sourcePath: null, now: t1 }),
    );
    const row = store.db.prepare("select * from session where id = 's2'").get() as SessionRow;
    store.close();
    expect(row).toMatchObject({
      title: "Renamed",
      source_path: "C:\\t\\s2.jsonl",
      cwd: "C:\\a",
      started_at: t0.toISOString(),
      ended_at: t1.toISOString(),
      last_activity_at: t1.toISOString(),
    });
  });
});

describe("parseSessionEndInput", () => {
  it("reads the fields leniently", () => {
    expect(parseSessionEndInput('{"session_id":"x","reason":"exit"}')).toMatchObject({
      session_id: "x",
    });
    expect(parseSessionEndInput("not json")).toEqual({});
    expect(parseSessionEndInput("[1,2]")).toEqual({});
    expect(parseSessionEndInput("null")).toEqual({});
    expect(parseSessionEndInput("")).toEqual({});
  });
});

describe("sessionEnd", () => {
  const original = process.env.KEPLER_DATA_DIR;
  afterEach(() => {
    if (original === undefined) delete process.env.KEPLER_DATA_DIR;
    else process.env.KEPLER_DATA_DIR = original;
  });

  const run = (
    dir: string,
    input: Parameters<typeof sessionEnd>[0],
    env: NodeJS.ProcessEnv = {},
  ) => {
    const startWorker = vi.fn();
    const fullEnv = { ...process.env, KEPLER_DATA_DIR: dir, ...env };
    process.env.KEPLER_DATA_DIR = dir;
    sessionEnd(input, "kepler.js", { env: fullEnv, startWorker });
    return startWorker;
  };

  it("queues one capture job, once even if the hook fires twice, then starts the worker", () => {
    const dir = freshDataDir();
    const input = { session_id: "s3", cwd: "C:\\proj", transcript_path: "C:\\t\\s3.jsonl" };
    const first = run(dir, input);
    const second = run(dir, input);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    const queued = jobs(dir);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ kind: "capture_session", status: "queued", priority: 30 });
    expect(JSON.parse((queued[0] as { payload: string }).payload)).toEqual({ sessionId: "s3" });
    expect(sessionRow(dir, "s3")?.ended_at).not.toBeNull();
  });

  it("without a session id writes nothing but still starts the worker", () => {
    const dir = freshDataDir();
    const start = run(dir, {});
    expect(start).toHaveBeenCalledTimes(1);
    expect(jobs(dir)).toEqual([]);
  });

  it("starts the worker even when the database can't be written", () => {
    const dir = freshDataDir();
    const store = openStore({ dataDir: dir });
    store.db.exec("drop table job"); // makes the enqueue fail inside the transaction
    store.close();
    const start = run(dir, { session_id: "s4" });
    expect(start).toHaveBeenCalledTimes(1);
    expect(sessionRow(dir, "s4")).toBeUndefined(); // the transaction rolled back as one
  });

  it("gives up on a locked database in time and still starts the worker", async () => {
    const r = await fastestOf(() => {
      const dir = freshDataDir();
      const holder = openStore({ dataDir: dir });
      holder.db.exec("begin immediate"); // another process holds the write lock
      try {
        const started = performance.now();
        const start = run(dir, { session_id: "locked" });
        return { dir, start, ms: performance.now() - started };
      } finally {
        holder.db.exec("rollback");
        holder.close();
      }
    });
    expect(r.start).toHaveBeenCalledTimes(1);
    expect(r.ms).toBeLessThan(1500); // Claude Code kills the hook there; the default wait is 5 s
    expect(sessionRow(r.dir, "locked")).toBeUndefined();
  });

  it("with KEPLER_SUMMARIZER=1 does nothing at all", () => {
    const dir = freshDataDir();
    const start = run(dir, { session_id: "s5" }, { KEPLER_SUMMARIZER: "1" });
    expect(start).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "kepler.db"))).toBe(false);
  });
});

describe("kepler hook session-end (CLI)", () => {
  it("records the session end and exits 0 within the time limit", async () => {
    const { dir, ...r } = await fastestOf(() => {
      const dir = freshDataDir();
      const r = runKepler(["hook", "session-end"], {
        dataDir: dir,
        stdin: JSON.stringify({
          session_id: "cli1",
          cwd: dir,
          transcript_path: "C:\\t\\cli1.jsonl",
          reason: "exit",
        }),
      });
      return { ...r, dir };
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
    expect(r.ms).toBeLessThan(1500);
    const row = sessionRow(dir, "cli1");
    expect(row?.ended_at).not.toBeNull();
    expect(row?.source_path).toBe("C:\\t\\cli1.jsonl");
  });

  it("with garbage on stdin still exits 0 and starts the worker", async () => {
    const dir = freshDataDir();
    process.env.KEPLER_SPIKE_WORKER_SLEEP_MS = "200";
    let r: ReturnType<typeof runKepler>;
    try {
      r = runKepler(["hook", "session-end"], { dataDir: dir, stdin: "}{ garbage" });
    } finally {
      delete process.env.KEPLER_SPIKE_WORKER_SLEEP_MS;
    }
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    expect(await waitFor(() => existsSync(markerFile(dir)), 10_000)).toBe(true);
  });

  it("exits within the limit even if Claude Code never closes stdin", async () => {
    const r = await fastestOf(async () => {
      const child = spawn(process.execPath, [KEPLER_JS, "hook", "session-end"], {
        env: { ...process.env, KEPLER_DATA_DIR: freshDataDir() },
        stdio: ["pipe", "ignore", "ignore"],
      });
      const started = performance.now();
      const code = await new Promise<number | null>((resolve) => {
        const kill = setTimeout(() => child.kill(), 5000);
        child.on("exit", (c) => {
          clearTimeout(kill);
          resolve(c);
        });
        child.stdin.write('{"session_id":"half'); // partial JSON, pipe left open
      });
      return { code, ms: performance.now() - started };
    });
    expect(r.code).toBe(0);
    expect(r.ms).toBeLessThan(1500);
  });

  it("with KEPLER_SUMMARIZER=1 creates no database", () => {
    const dir = freshDataDir();
    const r = runKepler(["hook", "session-end"], {
      dataDir: dir,
      env: { KEPLER_SUMMARIZER: "1" },
      stdin: JSON.stringify({ session_id: "cli2" }),
    });
    expect(r.code).toBe(0);
    expect(existsSync(join(dir, "kepler.db"))).toBe(false);
  });
});
