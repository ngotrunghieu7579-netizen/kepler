import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { captureHandler } from "../src/capture/capture.js";
import { sweep } from "../src/capture/sweep.js";
import { getMeta, setMeta } from "../src/db/meta.js";
import { openStore, type Store, writeTx } from "../src/db/open.js";
import { sessionEnd } from "../src/hook/session-end.js";
import { backlogCandidates, queueBacklog } from "../src/import/backlog.js";
import { enqueue } from "../src/jobs/queue.js";
import { claudeNotReadyUntil } from "../src/jobs/state.js";
import { drain, type JobHandler } from "../src/jobs/worker.js";
import { forgetMemory, saveMemory } from "../src/ops/memory.js";
import { getSession } from "../src/ops/sessions.js";
import { retrySummary, summarizeAgain } from "../src/ops-app-only/jobs.js";
import { deleteMemoryForever } from "../src/ops-app-only/memory.js";
import { summarizeHandler } from "../src/summarize/handler.js";
import { KEPLER_JS, runKepler } from "./cli.js";
import { freshDataDir } from "./helpers.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const SHORT = join(import.meta.dirname, "fixtures", "transcripts", "short.jsonl");
const HOUR = 3_600_000;

const entry = (role: "user" | "assistant", text: string, at = "2026-12-02T10:00:00.000Z") =>
  `${JSON.stringify({
    type: role,
    message: { role, content: text },
    timestamp: at,
    cwd: "C:\\Work\\demo",
    sessionId: "x",
  })}\n`;

interface Setup {
  store: Store;
  dataDir: string;
  log: string;
  env: Record<string, string | undefined>;
}

function setup(mode: string, extra: Record<string, string> = {}): Setup {
  const dataDir = freshDataDir();
  const log = join(freshDataDir(), "fake.log");
  return {
    store: openStore({ dataDir }),
    dataDir,
    log,
    env: {
      ...process.env,
      KEPLER_CLAUDE_BIN: FAKE,
      KEPLER_CLAUDE_HOME: freshDataDir(),
      FAKE_CLAUDE_MODE: mode,
      FAKE_CLAUDE_LOG: log,
      ...extra,
    },
  };
}

interface SeedOptions {
  id?: string;
  text?: string;
  ended?: boolean;
  summarizedBytes?: number;
  withTranscript?: boolean;
}

/** A finished session with a transcript copy in the data folder, as capture leaves it. */
function seed(s: Setup, o: SeedOptions = {}): string {
  const id = o.id ?? "sess-1";
  const relative = join("transcripts", `${id}.jsonl`);
  let bytes = 0;
  if (o.withTranscript !== false) {
    mkdirSync(join(s.dataDir, "transcripts"), { recursive: true });
    const text =
      o.text ?? entry("user", "We plan the launch.") + entry("assistant", "Friday it is.");
    writeFileSync(join(s.dataDir, relative), text);
    bytes = Buffer.byteLength(text);
  }
  const t = "2026-12-02T10:00:00.000Z";
  s.store.db
    .prepare(
      `insert into session (id, client, title, started_at, ended_at, transcript_path, transcript_bytes,
         summarized_bytes, archived, created_at, updated_at)
       values (?, 'claude-code', 'Claude Code in demo', ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .run(
      id,
      t,
      o.ended === false ? null : t,
      o.withTranscript === false ? null : relative,
      bytes,
      o.summarizedBytes ?? 0,
      t,
      t,
    );
  return id;
}

/** Adds lines to a seeded transcript and updates the row, as a later capture would. */
function grow(s: Setup, id: string, text: string): void {
  const file = join(s.dataDir, "transcripts", `${id}.jsonl`);
  appendFileSync(file, text);
  s.store.db
    .prepare("update session set transcript_bytes = ? where id = ?")
    .run(statSync(file).size, id);
}

function handler(s: Setup, now?: () => Date): JobHandler {
  return summarizeHandler({ keplerScript: KEPLER_JS, env: s.env, ...(now ? { now } : {}) });
}

const row = (s: Setup, id = "sess-1") =>
  s.store.db.prepare("select * from session where id = ?").get(id) as Record<string, unknown>;

function fakeLog(s: Setup): Record<string, unknown>[] {
  if (!existsSync(s.log)) return [];
  return readFileSync(s.log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

const stdinsOf = (s: Setup): string[] =>
  fakeLog(s)
    .filter((l) => "argv" in l)
    .map((l) => l.stdin as string);

describe("summarize_session handler", () => {
  it("end to end: the summary and a memory exist, from the summarizer, linked to the session", async () => {
    const s = setup("save");
    const id = seed(s);
    const outcome = await handler(s)(s.store, { sessionId: id });
    expect(outcome).toBe("done");

    const session = row(s);
    expect(session.summary_memory_id).toBeTruthy();
    expect(session.summarized_bytes).toBe(session.transcript_bytes);
    const summary = s.store.db
      .prepare("select * from memory where id = ?")
      .get(session.summary_memory_id) as Record<string, unknown>;
    expect(summary).toMatchObject({
      title: "Fake summary",
      kind: "session_summary",
      source: "summarizer",
      session_id: id,
    });
    const fact = s.store.db
      .prepare("select * from memory where title = 'A fake fact'")
      .get() as Record<string, unknown>;
    expect(fact).toMatchObject({ source: "summarizer", session_id: id });
    const link = s.store.db
      .prepare("select * from link where from_id = ? and kind = 'derived_from'")
      .get(fact.id) as Record<string, unknown>;
    expect(link).toMatchObject({ to_id: id, to_type: "session" });

    // The prompt carried the transcript and the session id.
    const [stdin] = stdinsOf(s);
    expect(stdin).toContain(`Session id: ${id}`);
    expect(stdin).toContain("We plan the launch.");
    s.store.close();
  });

  it("a continued session sends only the new part and updates the summary, keeping history", async () => {
    const s = setup("save", { FAKE_CLAUDE_SUMMARY: "First version." });
    const id = seed(s, {
      text: entry("user", "OLD-PART planning") + entry("assistant", "OLD-PART ok"),
    });
    expect(await handler(s)(s.store, { sessionId: id })).toBe("done");
    const first = row(s);
    const firstBytes = first.summarized_bytes as number;
    expect(firstBytes).toBeGreaterThan(0);

    grow(s, id, entry("user", "NEW-PART we added tests") + entry("assistant", "NEW-PART done"));
    // The session is finished again (a continued session ends again).
    const again = summarizeHandler({
      keplerScript: KEPLER_JS,
      env: { ...s.env, FAKE_CLAUDE_SUMMARY: "Second version." },
    });
    expect(await again(s.store, { sessionId: id })).toBe("done");

    const stdins = stdinsOf(s);
    expect(stdins).toHaveLength(2);
    const second = stdins[1] as string;
    const newBlock = second.slice(second.indexOf("<new-transcript>"));
    expect(newBlock).toContain("NEW-PART we added tests");
    expect(newBlock).not.toContain("OLD-PART");
    expect(second).toContain("<existing-summary>");
    expect(second).toContain("First version.");
    expect(second.slice(0, second.indexOf("<new-transcript>"))).toContain("OLD-PART planning");

    const after = row(s);
    expect(after.summary_memory_id).toBe(first.summary_memory_id);
    expect(after.summarized_bytes).toBe(after.transcript_bytes);
    const versions = s.store.db
      .prepare("select version, body from memory_version where memory_id = ? order by version")
      .all(first.summary_memory_id) as { version: number; body: string }[];
    expect(versions.map((v) => v.body)).toEqual(["First version.", "Second version."]);
    s.store.close();
  });

  it("summarize again sends the whole transcript and saves the new summary as the next version", async () => {
    const s = setup("save", { FAKE_CLAUDE_SUMMARY: "First version." });
    const id = seed(s, { text: entry("user", "EARLY plan") + entry("assistant", "EARLY ok") });
    expect(await handler(s)(s.store, { sessionId: id })).toBe("done");
    const first = row(s);

    summarizeAgain(s.store, { session_id: id });
    const again = summarizeHandler({
      keplerScript: KEPLER_JS,
      env: { ...s.env, FAKE_CLAUDE_SUMMARY: "Second version." },
    });
    await drain({ store: s.store, handlers: { summarize_session: again } });

    const prompt = stdinsOf(s)[1] as string;
    expect(prompt).toContain("EARLY plan");
    expect(prompt).not.toContain("<existing-summary>");
    const after = row(s);
    expect(after.summary_memory_id).toBe(first.summary_memory_id);
    expect(after.summarized_bytes).toBe(after.transcript_bytes);
    const versions = s.store.db
      .prepare("select body from memory_version where memory_id = ? order by version")
      .all(first.summary_memory_id) as { body: string }[];
    expect(versions.map((v) => v.body)).toEqual(["First version.", "Second version."]);
    s.store.close();
  });

  it("summarize again that comes back with identical text still counts as written", async () => {
    const s = setup("save", { FAKE_CLAUDE_SUMMARY: "Same text." });
    const id = seed(s);
    expect(await handler(s)(s.store, { sessionId: id })).toBe("done");
    summarizeAgain(s.store, { session_id: id });
    const result = await drain({ store: s.store, handlers: { summarize_session: handler(s) } });
    expect(result).toMatchObject({ done: 1, failed: 0 });
    const job = s.store.db.prepare("select status, attempts from job order by id desc").get();
    expect(job).toEqual({ status: "done", attempts: 0 });
    const after = row(s);
    expect(after.summarized_bytes).toBe(after.transcript_bytes);
    s.store.close();
  });

  it("a retried job is not held back by the worker's memory that Claude was not ready", async () => {
    const s = setup("logged_out");
    const id = seed(s);
    writeTx(s.store, () => {
      s.store.db.prepare("delete from job").run();
      enqueue(s.store.db, "summarize_session", { sessionId: id });
    });
    const h = handler(s);
    await drain({ store: s.store, handlers: { summarize_session: h } });
    expect(claudeNotReadyUntil(s.store.db)).not.toBeNull();

    // The user fixes the sign-in and retries; the same handler instance (a worker that is still running) must try again.
    s.env.FAKE_CLAUDE_MODE = "save";
    retrySummary(s.store, { session_id: id });
    const result = await drain({ store: s.store, handlers: { summarize_session: h } });
    expect(result.done).toBe(1);
    expect(claudeNotReadyUntil(s.store.db)).toBeNull();
    s.store.close();
  });

  for (const mode of ["offline", "offline_stderr"]) {
    it(`${mode}: waits a few minutes without using an attempt, five times over (G-5)`, async () => {
      const s = setup(mode);
      const id = seed(s);
      writeTx(s.store, () => {
        s.store.db.prepare("delete from job").run();
        enqueue(s.store.db, "summarize_session", { sessionId: id });
      });
      for (let i = 0; i < 6; i++) {
        // A fresh worker each time, with the job made due again, as when the PC stays offline.
        writeTx(s.store, () => {
          s.store.db.prepare("update job set run_after = ?").run(new Date(0).toISOString());
          s.store.db.prepare("delete from meta where key = 'claude_not_ready_until'").run();
        });
        await drain({ store: s.store, handlers: { summarize_session: handler(s) } });
      }
      const job = s.store.db.prepare("select status, attempts, run_after from job").get() as {
        status: string;
        attempts: number;
        run_after: string;
      };
      expect(job).toMatchObject({ status: "queued", attempts: 0 });
      const wait = Date.parse(job.run_after) - Date.now();
      expect(wait).toBeGreaterThan(60_000);
      expect(wait).toBeLessThanOrEqual(5 * 60_000);
      s.store.close();
    });
  }

  it("limited: waits until the reset, keeps attempts at 0, and embed jobs still run in the same drain", async () => {
    const resetAt = Math.floor(Date.now() / 1000) + 3 * 3600;
    const s = setup("limited", { FAKE_CLAUDE_RESETS_AT: String(resetAt) });
    const id = seed(s);
    writeTx(s.store, () => {
      s.store.db.prepare("delete from job").run();
      enqueue(s.store.db, "summarize_session", { sessionId: id });
      enqueue(s.store.db, "embed_memory", { memoryId: "m1" });
    });
    const embed = vi.fn(async () => "done" as const);
    const result = await drain({
      store: s.store,
      handlers: { summarize_session: handler(s), embed_memory: embed },
    });
    expect(embed).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ claimed: 2, done: 1, waiting: 1 });
    const job = s.store.db
      .prepare("select * from job where kind = 'summarize_session'")
      .get() as Record<string, unknown>;
    expect(job).toMatchObject({ status: "queued", attempts: 0 });
    expect(job.run_after).toBe(new Date(resetAt * 1000).toISOString());
    expect(row(s).summarized_bytes).toBe(0);
    s.store.close();
  });

  it("not installed and not logged in wait 6 h without an attempt; a model error throws", async () => {
    const before = Date.now();
    const missing = setup("save", {
      KEPLER_CLAUDE_BIN: join(freshDataDir(), "no-such-claude.mjs"),
    });
    seed(missing);
    const a = (await handler(missing)(missing.store, { sessionId: "sess-1" })) as {
      waitUntil: Date;
    };
    expect(a.waitUntil.getTime()).toBeGreaterThanOrEqual(before + 6 * HOUR - 1000);
    missing.store.close();

    const out = setup("logged_out");
    seed(out);
    const b = (await handler(out)(out.store, { sessionId: "sess-1" })) as { waitUntil: Date };
    expect(b.waitUntil.getTime()).toBeGreaterThanOrEqual(before + 6 * HOUR - 1000);
    out.store.close();

    const bad = setup("error");
    seed(bad);
    await expect(handler(bad)(bad.store, { sessionId: "sess-1" })).rejects.toThrow(
      /issue with the selected model/,
    );
    bad.store.close();
  });

  it("remembers that Claude is not ready, and forgets it once a run gets past that", async () => {
    const out = setup("logged_out");
    seed(out);
    expect(claudeNotReadyUntil(out.store.db)).toBeNull();
    const waiting = (await handler(out)(out.store, { sessionId: "sess-1" })) as { waitUntil: Date };
    expect(claudeNotReadyUntil(out.store.db)?.getTime()).toBe(waiting.waitUntil.getTime());

    // Signed in again: the next run saves a summary and the mark is gone.
    const signedIn = summarizeHandler({
      keplerScript: KEPLER_JS,
      env: { ...out.env, FAKE_CLAUDE_MODE: "save" },
    });
    expect(await signedIn(out.store, { sessionId: "sess-1" })).toBe("done");
    expect(claudeNotReadyUntil(out.store.db)).toBeNull();
    out.store.close();
  });

  it("after a limit, other jobs of the same handler do not spawn claude until the retry time", async () => {
    const resetAt = Math.floor(Date.now() / 1000) + 300; // 5 min: inside the worker's linger window
    const s = setup("limited", { FAKE_CLAUDE_RESETS_AT: String(resetAt) });
    const a = seed(s, { id: "sess-a" });
    const b = seed(s, { id: "sess-b" });
    let clock = new Date();
    const h = handler(s, () => clock);
    const retry = { waitUntil: new Date(resetAt * 1000) };

    expect(await h(s.store, { sessionId: a })).toEqual(retry);
    expect(await h(s.store, { sessionId: b })).toEqual(retry);
    expect(stdinsOf(s)).toHaveLength(1); // the second job never spawned claude
    expect(readFileSync(join(s.dataDir, "logs", "summarizer.log"), "utf8")).toContain(
      "claude is not ready",
    );

    // Once the retry time has passed, claude is tried again.
    clock = new Date(resetAt * 1000 + 1000);
    await h(s.store, { sessionId: b });
    expect(stdinsOf(s)).toHaveLength(2);
    s.store.close();
  });

  it("noop (exit 0, nothing saved) counts as an attempt", async () => {
    const s = setup("noop");
    const id = seed(s);
    writeTx(s.store, () => {
      s.store.db.prepare("delete from job").run();
      enqueue(s.store.db, "summarize_session", { sessionId: id });
    });
    await drain({ store: s.store, handlers: { summarize_session: handler(s) } });
    const job = s.store.db.prepare("select * from job").get() as Record<string, unknown>;
    expect(job).toMatchObject({
      status: "queued",
      attempts: 1,
      last_error: "summarizer saved nothing",
    });
    expect(row(s).summarized_bytes).toBe(0);
    s.store.close();
  });

  it("a continued session whose summary comes back identical still counts as written", async () => {
    const s = setup("save", { FAKE_CLAUDE_SUMMARY: "Same text." });
    const id = seed(s);
    await handler(s)(s.store, { sessionId: id });
    const before = row(s).summarized_bytes as number;
    grow(s, id, entry("user", "more words"));
    // Same title and text again: the memory gets no new version, but the run did write it.
    expect(await handler(s)(s.store, { sessionId: id })).toBe("done");
    expect(row(s).summarized_bytes).toBeGreaterThan(before);
    const versions = s.store.db
      .prepare("select count(*) as n from memory_version where memory_id = ?")
      .get(row(s).summary_memory_id) as { n: number };
    expect(versions.n).toBe(1);
    s.store.close();
  });

  it("backlog jobs run at least backlogGapSeconds apart (injected clock); others are not paced", async () => {
    const s = setup("save");
    const a = seed(s, { id: "sess-a" });
    const b = seed(s, { id: "sess-b" });
    const c = seed(s, { id: "sess-c" });
    let clock = new Date();
    const h = handler(s, () => clock);

    expect(await h(s.store, { sessionId: a, backlog: true })).toBe("done");
    expect(getMeta(s.store.db, "last_backlog_summary_at")).toBe(clock.toISOString());

    // A normal job is not held back by the gap.
    expect(await h(s.store, { sessionId: c })).toBe("done");

    const early = await h(s.store, { sessionId: b, backlog: true });
    expect(early).toEqual({ waitUntil: new Date(clock.getTime() + 120_000) });
    expect(stdinsOf(s)).toHaveLength(2); // sess-b did not run
    expect(row(s, b).summary_memory_id).toBeNull();

    clock = new Date(clock.getTime() + 119_000);
    expect(await h(s.store, { sessionId: b, backlog: true })).toEqual({
      waitUntil: new Date(clock.getTime() + 1000),
    });
    clock = new Date(clock.getTime() + 1000);
    expect(await h(s.store, { sessionId: b, backlog: true })).toBe("done");
    expect(row(s, b).summary_memory_id).toBeTruthy();
    s.store.close();
  });

  it("skips cleanly, without running claude, when there is nothing to do", async () => {
    const s = setup("save");
    seed(s, { id: "no-transcript", withTranscript: false });
    seed(s, { id: "still-open", ended: false });
    const done = seed(s, { id: "up-to-date" });
    s.store.db
      .prepare("update session set summarized_bytes = transcript_bytes where id = ?")
      .run(done);
    seed(s, { id: "empty-text", text: `${JSON.stringify({ type: "queue-operation" })}\n` });
    const h = handler(s);
    for (const id of ["gone", "no-transcript", "still-open", "up-to-date", "empty-text"]) {
      expect(await h(s.store, { sessionId: id })).toBe("done");
    }
    expect(fakeLog(s)).toEqual([]);
    // An empty condensed transcript counts as summarized, so capture does not queue it again.
    expect(row(s, "empty-text").summarized_bytes).toBe(row(s, "empty-text").transcript_bytes);
    expect(readFileSync(join(s.dataDir, "logs", "summarizer.log"), "utf8")).toContain("skipped");
    await expect(h(s.store, {})).rejects.toThrow(/sessionId/);
    s.store.close();
  });
});

describe("summarizer mode hints", () => {
  it("a duplicate memory_save in summarizer mode does not point at memory_update or force", async () => {
    const s = setup("noop");
    const id = seed(s);
    const input = { title: "Prefers pnpm", body: "Uses pnpm.", kind: "preference" as const };
    const first = await saveMemory(s.store, "summarizer", input, { boundSessionId: id });
    expect(first.status).toBe("saved");
    const again = await saveMemory(s.store, "summarizer", input, { boundSessionId: id });
    expect(again.status).toBe("duplicate");
    if (again.status !== "duplicate") return;
    expect(again.hint).not.toMatch(/memory_update|force/);
    expect(again.hint).toContain("memory_link");

    // Everyone else keeps the old advice.
    const plain = await saveMemory(s.store, "claude-code", input);
    expect(plain.status === "duplicate" && plain.hint).toMatch(/memory_update/);
    s.store.close();
  });
});

describe("from hook to briefing", () => {
  it("a session end, a worker drain, then a new session start lists the summary", async () => {
    const dataDir = freshDataDir();
    const claudeHome = freshDataDir();
    const log = join(freshDataDir(), "fake.log");
    const env = {
      ...process.env,
      KEPLER_DATA_DIR: dataDir,
      KEPLER_CLAUDE_BIN: FAKE,
      KEPLER_CLAUDE_HOME: claudeHome,
      FAKE_CLAUDE_MODE: "save",
      FAKE_CLAUDE_LOG: log,
    };
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const transcript = join(claudeHome, "projects", "C--Work-demo-project", `${sessionId}.jsonl`);
    mkdirSync(join(claudeHome, "projects", "C--Work-demo-project"), { recursive: true });
    writeFileSync(transcript, readFileSync(SHORT));

    // As after `kepler connect`: summaries start from a date before this transcript.
    const store = openStore({ dataDir });
    writeTx(store, () => setMeta(store.db, "auto_summarize_since", "2026-12-01T00:00:00.000Z"));
    store.close();

    // The hook, in this process, so no detached worker races the explicit one below.
    const startWorker = vi.fn();
    const previous = process.env.KEPLER_DATA_DIR;
    process.env.KEPLER_DATA_DIR = dataDir;
    try {
      sessionEnd(
        { session_id: sessionId, cwd: "C:\\Work\\demo-project", transcript_path: transcript },
        KEPLER_JS,
        { env, startWorker },
      );
    } finally {
      if (previous === undefined) delete process.env.KEPLER_DATA_DIR;
      else process.env.KEPLER_DATA_DIR = previous;
    }
    expect(startWorker).toHaveBeenCalledTimes(1);

    // The real worker: capture, then summarize through the fake claude and the real MCP server.
    const exit = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(process.execPath, [KEPLER_JS, "worker", "--drain"], {
        env,
        stdio: "ignore",
      });
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("worker did not finish"));
      }, 60_000);
      child.on("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    expect(exit).toBe(0);

    const r = runKepler(["hook", "session-start"], {
      dataDir,
      env: { KEPLER_CLAUDE_BIN: FAKE, FAKE_CLAUDE_LOG: log },
      stdin: JSON.stringify({
        session_id: "another-session",
        cwd: dataDir,
        source: "startup",
        hook_event_name: "SessionStart",
      }),
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Recent sessions");
    expect(r.stdout).toContain("Fake summary");
    expect(r.stdout).toContain(sessionId);
    expect(r.stdout).toContain("Did a thing.");
  }, 90_000);
});

describe("after Delete forever on a session's summary (R31)", () => {
  const ID = "22222222-2222-4222-8222-222222222222";
  const NOW = new Date("2026-12-04T12:00:00.000Z");

  /** A summarized session whose summary the user then archives and deletes forever. */
  async function summarizedThenDeleted(): Promise<{ s: Setup; oldSummary: string }> {
    const s = setup("save");
    seed(s, { id: ID });
    expect(await handler(s)(s.store, { sessionId: ID })).toBe("done");
    const oldSummary = row(s, ID).summary_memory_id as string;
    expect(oldSummary).toBeTruthy();
    forgetMemory(s.store, "user", { id: oldSummary });
    deleteMemoryForever(s.store, { id: oldSummary });
    s.store.db.prepare("delete from job").run();
    return { s, oldSummary };
  }

  const summaryJobs = (s: Setup) =>
    (
      s.store.db
        .prepare("select count(*) as n from job where kind = 'summarize_session'")
        .get() as { n: number }
    ).n;

  it("Summarize now writes a fresh summary instead of skipping it as nothing new", async () => {
    const { s, oldSummary } = await summarizedThenDeleted();
    retrySummary(s.store, { session_id: ID });
    const result = await drain({ store: s.store, handlers: { summarize_session: handler(s) } });
    expect(result).toMatchObject({ done: 1, failed: 0 });

    // Claude ran a second time, from the start of the transcript, and a new summary exists.
    const stdins = stdinsOf(s);
    expect(stdins).toHaveLength(2);
    expect(stdins[1]).toContain("We plan the launch.");
    expect(stdins[1]).not.toContain("<existing-summary>");
    const after = row(s, ID);
    expect(after.summary_memory_id).toBeTruthy();
    expect(after.summary_memory_id).not.toBe(oldSummary);
    expect(after.summarized_bytes).toBe(after.transcript_bytes);
    expect(readFileSync(join(s.dataDir, "logs", "summarizer.log"), "utf8")).not.toMatch(
      /nothing new/,
    );
    s.store.close();
  });

  it("without Summarize now, nothing summarizes it again: not the sweep, opening it, or older sessions", async () => {
    const { s } = await summarizedThenDeleted();
    // The source transcript in Claude's projects folder, newer than the row: the sweep captures it again.
    const projectsDir = join(freshDataDir(), "projects");
    mkdirSync(join(projectsDir, "C--Work-demo"), { recursive: true });
    writeFileSync(
      join(projectsDir, "C--Work-demo", `${ID}.jsonl`),
      readFileSync(join(s.dataDir, "transcripts", `${ID}.jsonl`)),
    );
    expect(sweep(s.store, { now: NOW, projectsDir })).toEqual({ queued: 1 });
    const swept = await drain({
      store: s.store,
      handlers: { capture_session: captureHandler({ projectsDir, now: NOW }) },
    });
    expect(swept).toMatchObject({ done: 1, failed: 0 });
    expect(row(s, ID).ended_at).not.toBeNull();

    // Opening the session, and "Summarize older sessions".
    getSession(s.store, "user", { id: ID });
    queueBacklog(s.store, backlogCandidates(s.store, NOW, NOW.toISOString()));

    expect(summaryJobs(s)).toBe(0);
    expect(row(s, ID).summary_memory_id).toBeNull();
    expect(stdinsOf(s)).toHaveLength(1);
    s.store.close();
  });

  it("Summarize now also resets a session whose summary job had failed", async () => {
    const { s } = await summarizedThenDeleted();
    writeTx(s.store, () => enqueue(s.store.db, "summarize_session", { sessionId: ID }));
    s.store.db.prepare("update job set status = 'failed', attempts = 5").run();
    retrySummary(s.store, { session_id: ID });
    expect(row(s, ID).summarized_bytes).toBe(0);
    expect(s.store.db.prepare("select status, attempts from job").all() as unknown[]).toEqual([
      { status: "queued", attempts: 0 },
    ]);
    s.store.close();
  });
});
