import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { aiRunDir } from "../src/ai/claude-code.js";
import { captureHandler, captureSession } from "../src/capture/capture.js";
import { sweep } from "../src/capture/sweep.js";
import { getMeta, setMeta } from "../src/db/meta.js";
import { type Store, writeTx } from "../src/db/open.js";
import { recordParent } from "../src/db/session-parent.js";
import { recordSessionEnd, recordSessionStart } from "../src/db/session-writes.js";
import { enqueue } from "../src/jobs/queue.js";
import { drain } from "../src/jobs/worker.js";
import { saveSessionSummary } from "../src/ops/sessions.js";
import { summarizeAll, summaryCoverage } from "../src/summarize/coverage.js";
import { summarizeHandler } from "../src/summarize/handler.js";
import { fakeAsk, ok } from "./fake-ask.js";
import { freshDataDir } from "./helpers.js";
import { answer, entry, row, type Setup, seed, setup } from "./summary-helpers.js";

const HOUR = 3_600_000;
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
/** Long after the seeded sessions, which are from 2026-12-02. */
const NOW = new Date("2027-03-01T00:00:00.000Z");
const AT = "2026-12-02T10:00:00.000Z";

const scan = () => ({ now: NOW, projectsDir: freshDataDir() });
const coverage = (s: Setup) => summaryCoverage(s.store);
const jobs = (store: Store, kind = "summarize_session") =>
  store.db
    .prepare("select payload, priority, status from job where kind = ? order by id")
    .all(kind) as { payload: string; priority: number; status: string }[];
const drainCaptures = (s: Setup, projectsDir: string, now = NOW) =>
  drain({
    store: s.store,
    handlers: { capture_session: captureHandler({ projectsDir, now }) },
    now: () => now, // the same clock as the capture, or a later-job is due at once
  });

/** A session file where Claude Code would write it. */
function place(projectsDir: string, id: string, cwd: string): string {
  const folder = join(projectsDir, "slug");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${id}.jsonl`);
  writeFileSync(file, entry("user", "Hello there", AT, cwd));
  return file;
}

/** An open row, as the start hook leaves it. */
function started(s: Setup, id: string, source: string | null, client = "claude-code") {
  s.store.db
    .prepare(
      `insert into session (id, client, title, started_at, last_activity_at, source_path, archived,
         created_at, updated_at) values (?, ?, 't', ?, ?, ?, 0, ?, ?)`,
    )
    .run(id, client, AT, AT, source, AT, AT);
}

describe("summaryCoverage and summarizeAll", () => {
  it("queues every session that needs one, whatever its age, once (a)", async () => {
    const s = setup();
    writeTx(s.store, () => setMeta(s.store.db, "auto_summarize_since", NOW.toISOString()));
    seed(s, { id: "old" });
    seed(s, { id: "older" });
    seed(s, { id: "open", ended: false });
    s.store.db
      .prepare("update session set last_activity_at = ? where id = 'open'")
      .run(NOW.toISOString());
    seed(s, { id: "done" });
    saveSessionSummary(s.store, "claude-desktop", { title: "Chat", summary: "Talked." });
    s.store.db
      .prepare("update session set summarized_bytes = transcript_bytes where id='done'")
      .run();
    s.store.db
      .prepare(
        "update session set summary_memory_id = (select id from memory limit 1) where id='done'",
      )
      .run();
    seed(s, { id: "child" });
    recordParent(s.store.db, "child", "old");
    seed(s, { id: "delegated" });
    s.store.db
      .prepare("insert into session_model(id,model,delegated) values('delegated','m',1)")
      .run();
    seed(s, { id: "archived" });
    s.store.db.prepare("update session set archived = 1 where id = 'archived'").run();
    s.store.db.prepare("delete from job").run();

    expect(coverage(s)).toEqual({
      total: 4,
      summarized: 2,
      waiting: 0,
      failed: 0,
      missing: 2,
      empty: 0,
      subagents: 2,
    });
    expect(await summarizeAll(s.store, scan())).toBe(2);
    expect(jobs(s.store).map((j) => [JSON.parse(j.payload), j.priority])).toEqual([
      [{ sessionId: "old", backlog: true }, 5],
      [{ sessionId: "older", backlog: true }, 5],
    ]);
    expect(await summarizeAll(s.store, scan())).toBe(0);
    expect(jobs(s.store)).toHaveLength(2);
    expect(coverage(s)).toMatchObject({ total: 4, waiting: 2, missing: 0 });
    s.store.close();
  });

  it("counts as agreement, and captures a transcript not yet copied first", async () => {
    const s = setup();
    const projectsDir = freshDataDir();
    place(projectsDir, ID, "C:\\Work\\demo");
    expect(await summarizeAll(s.store, { now: NOW, projectsDir })).toBe(1);
    expect(getMeta(s.store.db, "auto_summarize_since")).toBe(NOW.toISOString());
    expect(row(s, ID).transcript_path).toBe(join("transcripts", `${ID}.jsonl`));
    s.store.close();
  });

  it("a failed summary counts as failed and is retried from the start (e)", async () => {
    const s = setup();
    seed(s);
    writeTx(s.store, () => enqueue(s.store.db, "summarize_session", { sessionId: "sess-1" }));
    s.store.db.prepare("update job set status = 'failed', attempts = 5").run();
    expect(coverage(s)).toMatchObject({ total: 1, failed: 1, missing: 0 });
    expect(await summarizeAll(s.store, scan())).toBe(1);
    expect(jobs(s.store).map((j) => j.status)).toEqual(["queued"]);
    expect(coverage(s)).toMatchObject({ waiting: 1, failed: 0 });
    s.store.close();
  });

  it("a session with no text becomes empty, and is not queued again", async () => {
    const s = setup();
    seed(s, { text: `${JSON.stringify({ type: "queue-operation" })}\n` });
    await summarizeAll(s.store, scan());
    await drain({
      store: s.store,
      handlers: { summarize_session: summarizeHandler({ ask: fakeAsk(ok(answer())).ask }) },
    });
    expect(coverage(s)).toMatchObject({ total: 0, empty: 1 });
    expect(await summarizeAll(s.store, scan())).toBe(0);
    s.store.close();
  });

  it("is quick on thousands of sessions", () => {
    const s = setup();
    const add = s.store.db.prepare(
      `insert into session (id, client, cwd, title, started_at, ended_at, transcript_path, transcript_bytes,
         archived, created_at, updated_at) values (?, 'claude-code', ?, 't', ?, ?, 'x', 10, 0, ?, ?)`,
    );
    writeTx(s.store, () => {
      for (let i = 0; i < 5000; i++) {
        add.run(`s${i}`, `C:\\Work\\p${i % 40}`, AT, AT, AT, AT);
        enqueue(s.store.db, "summarize_session", { sessionId: `s${i}` });
        if (i % 2)
          s.store.db.prepare("update job set status='done' where id=last_insert_rowid()").run();
      }
    });
    const before = performance.now();
    expect(coverage(s)).toMatchObject({ total: 5000, waiting: 2500, missing: 2500 });
    expect(performance.now() - before).toBeLessThan(2000);
    s.store.close();
  });
});

describe("a source file that is gone (b)", () => {
  for (const client of ["claude-code", "codex"]) {
    it(`${client}: the sweep closes the idle session from Memento's copy and queues its summary`, async () => {
      const s = setup();
      const projectsDir = freshDataDir();
      writeTx(s.store, () => setMeta(s.store.db, "auto_summarize_since", "2026-12-01T00:00:00Z"));
      seed(s, { id: ID, ended: false, text: entry("user", "Hi", "2026-12-02T09:30:00.000Z") });
      s.store.db
        .prepare("update session set client = ?, source_path = ? where id = ?")
        .run(client, join(projectsDir, "slug", `${ID}.jsonl`), ID);

      expect(sweep(s.store, { now: NOW, projectsDir })).toEqual({ queued: 1 });
      expect(await drainCaptures(s, projectsDir)).toMatchObject({ done: 1, failed: 0 });
      expect(row(s, ID).ended_at).toBe("2026-12-02T09:30:00.000Z");
      expect(jobs(s.store).map((j) => JSON.parse(j.payload))).toEqual([{ sessionId: ID }]);
      s.store.close();
    });
  }

  it("leaves a session that is not idle yet", () => {
    const s = setup();
    seed(s, { id: ID, ended: false });
    const now = new Date(Date.parse(AT) + HOUR);
    expect(sweep(s.store, { now, projectsDir: freshDataDir() })).toEqual({ queued: 0 });
    s.store.close();
  });
});

describe("Memento's own runs (c)", () => {
  it("are never captured or summarized; other work in the data folder is", async () => {
    const s = setup();
    const projectsDir = freshDataDir();
    const own = [
      join(s.dataDir, "summarizer"),
      join(s.dataDir, "skill-review"),
      aiRunDir(s.dataDir),
    ];
    for (const [i, cwd] of own.entries()) place(projectsDir, `own-${i}`, cwd);
    expect(sweep(s.store, { now: NOW, projectsDir })).toEqual({ queued: 0 });
    // Asked for by name (a hook or an old job): still nothing.
    captureSession(s.store, { sessionId: "own-2" }, { projectsDir, now: NOW });
    expect(s.store.db.prepare("select count(*) as n from session").get()).toEqual({ n: 0 });

    // A row already there for a run of its own: neither the sweep nor a capture touches it.
    seed(s, { id: "own-0", cwd: own[0], ended: false });
    const before = row(s, "own-0");
    expect(sweep(s.store, { now: NOW, projectsDir })).toEqual({ queued: 0 });
    captureSession(s.store, { sessionId: "own-0" }, { projectsDir, now: NOW });
    expect(row(s, "own-0")).toEqual(before);
    s.store.db.prepare("delete from session where id = 'own-0'").run();

    // A row an older version recorded is not counted, queued or sent.
    seed(s, { id: "own-row", cwd: aiRunDir(s.dataDir) });
    expect(coverage(s).total).toBe(0);
    const fake = fakeAsk(ok(answer()));
    await summarizeHandler({ ask: fake.ask })(s.store, { sessionId: "own-row" });
    expect(fake.calls).toEqual([]);

    place(projectsDir, ID, join(s.dataDir, "my-notes"));
    expect(await summarizeAll(s.store, { now: NOW, projectsDir })).toBe(1);
    s.store.close();
  });
});

describe("opened and closed without a message (d)", () => {
  const end = (s: Setup, source: string, at: Date) => {
    recordSessionStart(s.store, {
      id: ID,
      cwd: null,
      sourcePath: source,
      projectId: null,
      now: at,
    });
    writeTx(s.store, () =>
      recordSessionEnd(s.store, { id: ID, cwd: null, sourcePath: null, now: at }),
    );
  };

  it("a caller's frozen clock looks twice and stops", async () => {
    const s = setup();
    const projectsDir = freshDataDir();
    const at = new Date(Date.now() - 6 * 60_000);
    end(s, join(projectsDir, "slug", `${ID}.jsonl`), at);
    writeTx(s.store, () => enqueue(s.store.db, "capture_session", { sessionId: ID }));
    // The capture's clock stands before the second look; the queue's runs on.
    const ran = await drain({
      store: s.store,
      handlers: { capture_session: captureHandler({ projectsDir, now: at }) },
    });
    expect(ran).toMatchObject({ done: 2, failed: 0 });
    s.store.close();
  }, 5000);

  it("just ended: looks again later, with no error and no try used", async () => {
    const s = setup();
    const projectsDir = freshDataDir();
    const at = new Date(Date.now() - 60_000);
    end(s, join(projectsDir, "slug", `${ID}.jsonl`), at);
    writeTx(s.store, () => enqueue(s.store.db, "capture_session", { sessionId: ID }));
    expect(await drainCaptures(s, projectsDir, new Date())).toMatchObject({ done: 1, failed: 0 });
    const later = s.store.db
      .prepare("select status, attempts, last_error, run_after from job where status = 'queued'")
      .get();
    expect(later).toEqual({
      status: "queued",
      attempts: 0,
      last_error: null,
      run_after: new Date(at.getTime() + 5 * 60_000).toISOString(),
    });
    expect(coverage(s)).toMatchObject({ total: 0, empty: 1 });
    s.store.close();
  });

  it("never ended: no error, then closed as empty, and an old failure is taken back", async () => {
    const s = setup();
    const projectsDir = freshDataDir();
    started(s, ID, join(projectsDir, "slug", `${ID}.jsonl`));
    captureSession(s.store, { sessionId: ID }, { projectsDir, now: new Date(AT) });
    writeTx(s.store, () => enqueue(s.store.db, "capture_session", { sessionId: ID }));
    s.store.db
      .prepare("update job set status='failed', attempts=5, last_error=?")
      .run(`Transcript not found for session ${ID}.`);

    expect(sweep(s.store, { now: NOW, projectsDir })).toEqual({ queued: 0 });
    expect(row(s, ID).ended_at).toBe(AT);
    expect(jobs(s.store, "capture_session").map((j) => j.status)).toEqual(["done"]);
    expect(coverage(s)).toMatchObject({ total: 0, empty: 1 });
    expect(await summarizeAll(s.store, { now: NOW, projectsDir })).toBe(0);
    s.store.close();
  });
});
