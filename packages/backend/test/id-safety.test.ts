import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureHandler } from "../src/capture/capture.js";
import { sweep } from "../src/capture/sweep.js";
import { openStore } from "../src/db/open.js";
import { isValidSessionId, resolveInside, resolveInsideDataDir } from "../src/db/safe-ids.js";
import { sessionEnd } from "../src/hook/session-end.js";
import { sessionStart } from "../src/hook/session-start.js";
import { lingerMsFromEnv } from "../src/jobs/worker.js";
import { getSession } from "../src/ops/sessions.js";
import { summarizeHandler } from "../src/summarize/handler.js";
import { freshDataDir, freshStore } from "./helpers.js";

const SHORT = join(import.meta.dirname, "fixtures", "transcripts", "short.jsonl");
const BAD_IDS = ["../evil", "a/b", "a\\b", "a.b", "with space", "", "x".repeat(129), "a\u0000b"];

describe("isValidSessionId", () => {
  it("accepts UUIDs and plain tokens, nothing else", () => {
    for (const ok of ["11111111-1111-4111-8111-111111111111", "s3", "abc_123-X", "x".repeat(128)]) {
      expect(isValidSessionId(ok)).toBe(true);
    }
    for (const bad of BAD_IDS) expect(isValidSessionId(bad)).toBe(false);
    expect(isValidSessionId(undefined)).toBe(false);
    expect(isValidSessionId(42)).toBe(false);
  });
});

describe("resolveInsideDataDir", () => {
  const dir = freshDataDir();
  it("accepts paths inside the data folder", () => {
    expect(resolveInsideDataDir(dir, join("transcripts", "a.jsonl"))).toBe(
      resolve(dir, "transcripts", "a.jsonl"),
    );
  });
  it("rejects .., absolute paths elsewhere and a sibling with the same prefix", () => {
    expect(resolveInsideDataDir(dir, join("..", "outside.jsonl"))).toBeNull();
    expect(resolveInsideDataDir(dir, resolve(dir, "..", "outside.jsonl"))).toBeNull();
    expect(resolveInsideDataDir(dir, `..${"/"}${dir.split(/[\\/]/).pop()}-evil/x`)).toBeNull();
    expect(resolveInsideDataDir(dir, ".")).toBeNull();
  });
  it.runIf(process.platform === "win32")("ignores case on Windows", () => {
    expect(
      resolveInsideDataDir(dir, resolve(dir, "transcripts", "a.jsonl").toUpperCase()),
    ).not.toBeNull();
  });
});

describe("resolveInside", () => {
  it("takes an absolute target and requires it to be strictly inside the root", () => {
    const root = freshDataDir();
    const inside = resolve(root, "p", "s.jsonl");
    expect(resolveInside(root, inside)).toBe(inside);
    expect(resolveInside(root, resolve(root, "..", "s.jsonl"))).toBeNull();
    expect(resolveInside(root, root)).toBeNull();
  });
});

describe("hooks ignore a bad session id", () => {
  const original = process.env.KEPLER_DATA_DIR;
  afterEach(() => {
    if (original === undefined) delete process.env.KEPLER_DATA_DIR;
    else process.env.KEPLER_DATA_DIR = original;
  });
  const counts = (dir: string) => {
    const store = openStore({ dataDir: dir });
    try {
      return {
        sessions: (store.db.prepare("select count(*) as n from session").get() as { n: number }).n,
        jobs: (store.db.prepare("select count(*) as n from job").get() as { n: number }).n,
      };
    } finally {
      store.close();
    }
  };

  it("session-end: no row, no job, still starts the worker and does not throw", () => {
    const dir = freshDataDir();
    process.env.KEPLER_DATA_DIR = dir;
    for (const id of BAD_IDS.slice(0, 5)) {
      const startWorker = vi.fn();
      sessionEnd({ session_id: id, cwd: "C:\\proj" }, "kepler.js", {
        env: { ...process.env, KEPLER_DATA_DIR: dir },
        startWorker,
      });
      expect(startWorker).toHaveBeenCalledTimes(1);
    }
    expect(counts(dir)).toEqual({ sessions: 0, jobs: 0 });
  });

  it("session-start: no row, still a briefing", () => {
    const dir = freshDataDir();
    process.env.KEPLER_DATA_DIR = dir;
    const out = sessionStart(
      { session_id: "../evil", cwd: "C:\\proj", source: "startup" },
      { env: { ...process.env, KEPLER_DATA_DIR: dir } },
    );
    expect(out).toContain("Memento");
    expect(out).not.toContain("../evil");
    expect(counts(dir).sessions).toBe(0);
  });
});

describe("sweep and capture ignore a bad session id", () => {
  it("the sweep skips a transcript whose file name is not a session id", () => {
    const store = freshStore();
    const projects = join(freshDataDir(), "projects");
    const folder = join(projects, "C--Work-demo");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "a.b.jsonl"), readFileSync(SHORT));
    writeFileSync(join(folder, "with space.jsonl"), readFileSync(SHORT));
    writeFileSync(join(folder, "good-id.jsonl"), readFileSync(SHORT));
    expect(sweep(store, { projectsDir: projects }).queued).toBe(1);
    const queued = store.db.prepare("select payload from job").all() as { payload: string }[];
    expect(queued.map((j) => JSON.parse(j.payload))).toEqual([{ sessionId: "good-id" }]);
  });

  it("the capture job for a bad id is done and writes nothing", async () => {
    const store = freshStore();
    const projects = join(freshDataDir(), "projects");
    mkdirSync(join(projects, "p"), { recursive: true });
    writeFileSync(join(projects, "p", "evil.jsonl"), readFileSync(SHORT));
    const handler = captureHandler({ projectsDir: projects });
    for (const id of ["../evil", "a.b", "a/b"]) {
      expect(await handler(store, { sessionId: id })).toBe("done");
    }
    expect(existsSync(join(store.dataDir, "transcripts"))).toBe(false);
    expect((store.db.prepare("select count(*) as n from session").get() as { n: number }).n).toBe(
      0,
    );
  });
});

describe("a transcript_path outside the data folder counts as no transcript", () => {
  function sessionWithPath(store: ReturnType<typeof freshStore>, id: string, rel: string) {
    const outside = join(store.dataDir, "..", "outside.jsonl");
    writeFileSync(outside, readFileSync(SHORT));
    store.db
      .prepare(
        `insert into session (id, client, title, started_at, ended_at, last_activity_at, transcript_path,
                              transcript_bytes, created_at, updated_at)
         values (?, 'claude-code', 't', '2026-01-01T00:00:00.000Z', '2026-01-01T01:00:00.000Z',
                 '2026-01-01T01:00:00.000Z', ?, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run(id, rel, readFileSync(SHORT).length);
  }

  it("session_get does not read it", () => {
    const store = freshStore();
    sessionWithPath(store, "s1", join("..", "outside.jsonl"));
    const detail = getSession(store, "user", { id: "s1", include_transcript: true });
    expect(detail.transcript.available).toBe(false);
  });

  it("session_get still reads a path inside the data folder", () => {
    const store = freshStore();
    mkdirSync(join(store.dataDir, "transcripts"), { recursive: true });
    writeFileSync(join(store.dataDir, "transcripts", "s2.jsonl"), readFileSync(SHORT));
    sessionWithPath(store, "s2", join("transcripts", "s2.jsonl"));
    const detail = getSession(store, "user", { id: "s2", include_transcript: true });
    expect(detail.transcript.available).toBe(true);
  });

  it("the summarizer skips it without starting claude", async () => {
    const store = freshStore();
    sessionWithPath(store, "s3", join("..", "outside.jsonl"));
    const resolveBin = vi.fn(() => {
      throw new Error("claude must not start");
    });
    const handler = summarizeHandler({ keplerScript: "kepler.js", resolveBin });
    expect(await handler(store, { sessionId: "s3" })).toBe("done");
    expect(resolveBin).not.toHaveBeenCalled();
    const log = readFileSync(join(store.dataDir, "logs", "summarizer.log"), "utf8");
    expect(log).toContain("outside the data folder");
    expect(readdirSync(store.dataDir)).not.toContain("summarizer");
  });
});

describe("KEPLER_WORKER_LINGER_MS", () => {
  it("blank or whitespace counts as unset", () => {
    const unset = lingerMsFromEnv({});
    expect(unset).toBeGreaterThan(0);
    expect(lingerMsFromEnv({ KEPLER_WORKER_LINGER_MS: "" })).toBe(unset);
    expect(lingerMsFromEnv({ KEPLER_WORKER_LINGER_MS: "   " })).toBe(unset);
    expect(lingerMsFromEnv({ KEPLER_WORKER_LINGER_MS: "abc" })).toBe(unset);
    expect(lingerMsFromEnv({ KEPLER_WORKER_LINGER_MS: "0" })).toBe(0);
    expect(lingerMsFromEnv({ KEPLER_WORKER_LINGER_MS: "250" })).toBe(250);
  });
});
