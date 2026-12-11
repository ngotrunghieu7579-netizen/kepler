import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { runImportCommand } from "../src/cli/import.js";
import { getMeta } from "../src/db/meta.js";
import { openStore, type Store } from "../src/db/open.js";
import { createHost } from "../src/host/host.js";
import type { HostApi, HostMethod, HostResponse } from "../src/host/protocol.js";
import { importBacklog, importStatus, outboundLog, scanNow } from "../src/ops-app-only/import.js";
import { runClaude } from "../src/summarize/run-claude.js";
import { readTranscriptMeta } from "../src/transcripts/read.js";
import { KEPLER_JS } from "./cli.js";
import { freshDataDir } from "./helpers.js";

const SHORT = join(import.meta.dirname, "fixtures", "transcripts", "short.jsonl");
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const DAY = 86_400_000;
const RECENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OLD_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** Writes the short fixture as <projects>/<slug>/<id>.jsonl with its last timestamp `daysAgo` before now. */
function place(projectsDir: string, id: string, daysAgo: number): void {
  const last = Date.parse(readTranscriptMeta(SHORT).lastAt as string);
  const delta = Date.now() - daysAgo * DAY - last;
  const text = readFileSync(SHORT, "utf8").replace(
    /"timestamp":"([^"]+)"/g,
    (_m, ts: string) => `"timestamp":"${new Date(Date.parse(ts) + delta).toISOString()}"`,
  );
  const folder = join(projectsDir, "C--Work-demo-project");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${id}.jsonl`), text);
}

/** A data folder, and a Claude projects folder with one session from 5 days ago and one from 60. */
function setup() {
  const dataDir = freshDataDir();
  const projectsDir = join(freshDataDir(), "projects");
  mkdirSync(projectsDir, { recursive: true });
  place(projectsDir, RECENT_ID, 5);
  place(projectsDir, OLD_ID, 60);
  return { dataDir, projectsDir, store: openStore({ dataDir }) };
}

const summaryJobs = (store: Store) =>
  store.db
    .prepare(
      "select payload, priority, status from job where kind = 'summarize_session' order by id",
    )
    .all() as { payload: string; priority: number; status: string }[];

describe("importStatus and scanNow", () => {
  it("starts empty, then counts what a scan copied, with the same backlog `kepler import` offers", async () => {
    const s = setup();
    expect(importStatus(s.store)).toEqual({
      lastSweepAt: null,
      sessionsImported: 0,
      sessionsSummarized: 0,
      backlog: 0,
      autoSummarizeSince: null,
    });

    expect(await scanNow(s.store, { projectsDir: s.projectsDir })).toEqual({
      copied: 2,
      waiting: 0,
    });

    const status = importStatus(s.store);
    expect(status.lastSweepAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(status.sessionsImported).toBe(2);
    expect(status.sessionsSummarized).toBe(0);
    expect(status.backlog).toBe(1); // only the 5-day-old session is within 30 days
    expect(status.autoSummarizeSince).toBeNull(); // a status check records nothing
    expect(getMeta(s.store.db, "auto_summarize_since")).toBeUndefined();

    // The CLI, on a copy of the same situation, offers the same one session.
    const cli = setup();
    const text: string[] = [];
    await runImportCommand(["--yes"], {
      dataDir: cli.dataDir,
      projectsDir: cli.projectsDir,
      out: (t) => text.push(t),
      startWorker: () => {},
    });
    expect(text.join("")).toContain("Queued 1 summary");
  });

  it("counts a summarized session", async () => {
    const s = setup();
    await scanNow(s.store, { projectsDir: s.projectsDir });
    s.store.db
      .prepare(
        "insert into memory (id, title, body, kind, scope, source, created_at, updated_at) values ('m1','t','b','session_summary','general','summarizer','2026-01-01','2026-01-01')",
      )
      .run();
    s.store.db.prepare("update session set summary_memory_id = 'm1' where id = ?").run(RECENT_ID);
    expect(importStatus(s.store)).toMatchObject({
      sessionsImported: 2,
      sessionsSummarized: 1,
      backlog: 0,
    });
  });
});

describe("importBacklog", () => {
  it("queues exactly what `kepler import` queues, and records when automatic summaries began", async () => {
    const app = setup();
    const queued = await importBacklog(app.store, { projectsDir: app.projectsDir });
    expect(queued).toBe(1);
    expect(getMeta(app.store.db, "auto_summarize_since")).toMatch(/^\d{4}-/);
    expect(importStatus(app.store).autoSummarizeSince).not.toBeNull();

    const cli = setup();
    await runImportCommand(["--yes"], {
      dataDir: cli.dataDir,
      projectsDir: cli.projectsDir,
      out: () => {},
      startWorker: () => {},
    });
    const cliStore = openStore({ dataDir: cli.dataDir });
    expect(summaryJobs(app.store)).toEqual(summaryJobs(cliStore));
    expect(summaryJobs(app.store)).toEqual([
      {
        payload: JSON.stringify({ sessionId: RECENT_ID, backlog: true }),
        priority: 5,
        status: "queued",
      },
    ]);
    cliStore.close();

    // The queued session no longer counts as waiting, and a second run queues nothing twice.
    expect(importStatus(app.store).backlog).toBe(0);
    expect(await importBacklog(app.store, { projectsDir: app.projectsDir })).toBe(0);
    expect(summaryJobs(app.store)).toHaveLength(1);
  });
});

describe("importBacklog twice (final fix wave, item 10)", () => {
  // First run's Back then Next while Summarize is still going, or Summarize tapped twice: two
  // calls overlap. Each picks the sessions with no summary job queued or running, and queues them
  // in the same turn, so the second finds them queued and adds nothing.
  it("two overlapping calls queue each session once", async () => {
    const app = setup();
    const [a, b] = await Promise.all([
      importBacklog(app.store, { projectsDir: app.projectsDir }),
      importBacklog(app.store, { projectsDir: app.projectsDir }),
    ]);
    expect(a + b).toBe(1);
    expect(summaryJobs(app.store)).toHaveLength(1);
  });

  it("a session whose summary is running is not queued again", async () => {
    const app = setup();
    await importBacklog(app.store, { projectsDir: app.projectsDir });
    app.store.db
      .prepare("update job set status = 'running' where kind = 'summarize_session'")
      .run();
    expect(await importBacklog(app.store, { projectsDir: app.projectsDir })).toBe(0);
    expect(summaryJobs(app.store)).toHaveLength(1);
  });
});

describe("import calls through the host", () => {
  async function call<M extends HostMethod>(
    host: ReturnType<typeof createHost>,
    method: M,
    params: Parameters<HostApi[M]>[0],
  ) {
    return (await host.handle({ id: 1, method, params })) as HostResponse & {
      result?: Awaited<ReturnType<HostApi[M]>>;
    };
  }

  it("scanNow, importStatus and importBacklog answer, and the backlog starts the worker", async () => {
    const s = setup();
    const kickWorker = vi.fn();
    const host = createHost(s.store, { projectsDir: s.projectsDir, kickWorker });
    expect(await call(host, "scanNow", {})).toMatchObject({ ok: true, result: { copied: 2 } });
    expect(await call(host, "importStatus", {})).toMatchObject({
      ok: true,
      result: { sessionsImported: 2, backlog: 1 },
    });
    expect(await call(host, "importBacklog", {})).toMatchObject({ ok: true, result: 1 });
    expect(kickWorker).toHaveBeenCalled();
    expect(await call(host, "importStatus", {})).toMatchObject({ result: { backlog: 0 } });
  });
});

describe("outboundLog", () => {
  const write = (dataDir: string, text: string) => {
    mkdirSync(join(dataDir, "logs"), { recursive: true });
    writeFileSync(join(dataDir, "logs", "network.log"), text);
  };

  it("is empty without a log", () => {
    expect(outboundLog({ dataDir: freshDataDir() })).toEqual([]);
  });

  it("gives the last lines, newest first, and skips lines it cannot read", () => {
    const dataDir = freshDataDir();
    write(
      dataDir,
      [
        "2026-12-01T10:00:00.000Z model download start: https://huggingface.co/x (dtype q8)",
        "garbage without a time",
        "2026-12-01T10:05:00.000Z model download done: https://huggingface.co/x 118.2 MB",
        "2026-12-02T09:00:00.000Z summary of session abc via claude -p",
        "",
      ].join("\n"),
    );
    expect(outboundLog({ dataDir })).toEqual([
      { time: "2026-12-02T09:00:00.000Z", text: "summary of session abc via claude -p" },
      {
        time: "2026-12-01T10:05:00.000Z",
        text: "model download done: https://huggingface.co/x 118.2 MB",
      },
      {
        time: "2026-12-01T10:00:00.000Z",
        text: "model download start: https://huggingface.co/x (dtype q8)",
      },
    ]);
    expect(outboundLog({ dataDir }, { limit: 1 })).toHaveLength(1);
    expect(() => outboundLog({ dataDir }, { limit: 0 })).toThrow();
  });

  it("lists each summarizer run: a claude -p run writes one line", async () => {
    const dataDir = freshDataDir();
    const store = openStore({ dataDir });
    await runClaude({
      store,
      sessionId: "sess-77",
      stdin: "the prompt",
      config: {
        model: "haiku",
        idleHours: 2,
        maxChars: 1000,
        backlogGapSeconds: 120,
        timeoutMs: 20_000,
      },
      env: { ...process.env, KEPLER_CLAUDE_BIN: FAKE, FAKE_CLAUDE_MODE: "noop" },
      keplerScript: KEPLER_JS,
    });
    store.close();
    expect(outboundLog({ dataDir })).toEqual([
      { time: expect.any(String), text: "summary of session sess-77 via claude -p" },
    ]);
  });

  it("a run that never starts claude (not installed) logs nothing", async () => {
    const dataDir = freshDataDir();
    const store = openStore({ dataDir });
    await runClaude({
      store,
      sessionId: "sess-78",
      stdin: "x",
      config: {
        model: "haiku",
        idleHours: 2,
        maxChars: 1000,
        backlogGapSeconds: 120,
        timeoutMs: 20_000,
      },
      env: { ...process.env, KEPLER_CLAUDE_BIN: join(dataDir, "none.exe") },
      keplerScript: KEPLER_JS,
    });
    store.close();
    expect(outboundLog({ dataDir })).toEqual([]);
  });
});
