import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ask as realAsk } from "../src/ai/ask.js";
import type { Ask, AskResult } from "../src/ai/types.js";
import { captureHandler } from "../src/capture/capture.js";
import { sweep } from "../src/capture/sweep.js";
import { getMeta, setMeta } from "../src/db/meta.js";
import { openStore, writeTx } from "../src/db/open.js";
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
import { fakeAsk, ok } from "./fake-ask.js";
import { freshDataDir } from "./helpers.js";
import { answer, entry, facts, grow, row, type Setup, seed, setup } from "./summary-helpers.js";

const SHORT = join(import.meta.dirname, "fixtures", "transcripts", "short.jsonl");
const HOUR = 3_600_000;

const handler = (ask: Ask, now?: () => Date): JobHandler =>
  summarizeHandler({ ask, ...(now ? { now } : {}) });

const notReady = (why: "limited" | "offline" | "signed_out", ms: number): AskResult => ({
  kind: "not_ready",
  why,
  retryAt: new Date(Date.now() + ms),
});

const queueOnly = (s: Setup, id: string) =>
  writeTx(s.store, () => {
    s.store.db.prepare("delete from job").run();
    enqueue(s.store.db, "summarize_session", { sessionId: id });
  });

const job = (s: Setup) =>
  s.store.db.prepare("select * from job where kind = 'summarize_session'").get() as Record<
    string,
    unknown
  >;

describe("summarize_session handler", () => {
  it("end to end: the summary and a memory exist, from the summarizer, linked to the session", async () => {
    const s = setup();
    const id = seed(s);
    const fake = fakeAsk(ok(answer()));
    expect(await handler(fake.ask)(s.store, { sessionId: id })).toBe("done");

    const session = row(s);
    expect(session.summarized_bytes).toBe(session.transcript_bytes);
    expect(session.title).toBe("Fake summary");
    const summary = s.store.db
      .prepare("select * from memory where id = ?")
      .get(session.summary_memory_id) as Record<string, unknown>;
    expect(summary).toMatchObject({
      title: "Fake summary",
      kind: "session_summary",
      source: "summarizer",
      session_id: id,
    });
    const [fact] = facts(s);
    expect(fact).toMatchObject({ source: "summarizer", session_id: id, pinned: 0 });
    const link = s.store.db
      .prepare("select * from link where from_id = ? and kind = 'derived_from'")
      .get(fact?.id) as Record<string, unknown>;
    expect(link).toMatchObject({ to_id: id, to_type: "session" });

    // One call, with the transcript and the session id.
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({ task: "summary", maxOutput: 16_000 });
    expect(fake.calls[0]?.timeoutMs).toBeGreaterThan(0);
    expect(fake.calls[0]?.prompt).toContain(`Session id: ${id}`);
    expect(fake.calls[0]?.prompt).toContain("We plan the launch.");
    s.store.close();
  });

  it("a continued session sends only the new part and updates the summary, keeping history", async () => {
    const s = setup();
    const id = seed(s, {
      text: entry("user", "OLD-PART planning") + entry("assistant", "OLD-PART ok"),
    });
    const fake = fakeAsk(ok(answer("First version.")), ok(answer("Second version.", [])));
    const h = handler(fake.ask);
    expect(await h(s.store, { sessionId: id })).toBe("done");
    const first = row(s);
    expect(first.summarized_bytes as number).toBeGreaterThan(0);

    grow(s, id, entry("user", "NEW-PART we added tests") + entry("assistant", "NEW-PART done"));
    expect(await h(s.store, { sessionId: id })).toBe("done");

    const second = fake.calls[1]?.prompt as string;
    const newBlock = second.slice(second.indexOf("<new-transcript>"));
    expect(newBlock).toContain("NEW-PART we added tests");
    expect(newBlock).not.toContain("OLD-PART");
    expect(second).toContain("<existing-summary>");
    expect(second).toContain("First version.");
    expect(second.slice(0, second.indexOf("<new-transcript>"))).toContain("OLD-PART planning");
    // What this session already saved is listed, so it is not returned again.
    expect(second).toContain("<saved-memories>\n- A fact\n</saved-memories>");

    const after = row(s);
    expect(after.summary_memory_id).toBe(first.summary_memory_id);
    expect(after.summarized_bytes).toBe(after.transcript_bytes);
    const versions = s.store.db
      .prepare("select body from memory_version where memory_id = ? order by version")
      .all(first.summary_memory_id) as { body: string }[];
    expect(versions.map((v) => v.body)).toEqual(["First version.", "Second version."]);
    s.store.close();
  });

  it("summarize again sends the whole transcript and saves the new summary as the next version", async () => {
    const s = setup();
    const id = seed(s, { text: entry("user", "EARLY plan") + entry("assistant", "EARLY ok") });
    const fake = fakeAsk(ok(answer("First version.")), ok(answer("Second version.")));
    const h = handler(fake.ask);
    expect(await h(s.store, { sessionId: id })).toBe("done");
    const first = row(s);

    summarizeAgain(s.store, { session_id: id });
    await drain({ store: s.store, handlers: { summarize_session: h } });

    const prompt = fake.calls[1]?.prompt as string;
    expect(prompt).toContain("EARLY plan");
    expect(prompt).not.toContain("<existing-summary>");
    const after = row(s);
    expect(after.summary_memory_id).toBe(first.summary_memory_id);
    expect(after.summarized_bytes).toBe(after.transcript_bytes);
    const versions = s.store.db
      .prepare("select body from memory_version where memory_id = ? order by version")
      .all(first.summary_memory_id) as { body: string }[];
    expect(versions.map((v) => v.body)).toEqual(["First version.", "Second version."]);
    expect(facts(s)).toHaveLength(1);
    s.store.close();
  });

  it("an identical summary still counts as written, without a new version", async () => {
    const s = setup();
    const id = seed(s);
    const h = handler(fakeAsk(ok(answer("Same text."))).ask);
    expect(await h(s.store, { sessionId: id })).toBe("done");
    summarizeAgain(s.store, { session_id: id });
    const result = await drain({ store: s.store, handlers: { summarize_session: h } });
    expect(result).toMatchObject({ done: 1, failed: 0 });
    expect(row(s).summarized_bytes).toBe(row(s).transcript_bytes);
    const versions = s.store.db
      .prepare("select count(*) as n from memory_version where memory_id = ?")
      .get(row(s).summary_memory_id);
    expect(versions).toEqual({ n: 1 });
    s.store.close();
  });

  it("a retried job is not held back by the worker's memory that the AI was not ready", async () => {
    const s = setup();
    const id = seed(s);
    queueOnly(s, id);
    let signedIn = false;
    // The real ask(), which keeps the mark, over a stand-in provider.
    const provider = async (): Promise<AskResult> =>
      signedIn ? ok(answer()) : notReady("signed_out", 6 * HOUR);
    const providers = {
      "claude-code": provider,
      anthropic: provider,
      openai: provider,
      google: provider,
    };
    const h = handler((store, input) => realAsk(store, input, providers));
    await drain({ store: s.store, handlers: { summarize_session: h } });
    expect(claudeNotReadyUntil(s.store.db)).not.toBeNull();

    signedIn = true;
    retrySummary(s.store, { session_id: id });
    const result = await drain({ store: s.store, handlers: { summarize_session: h } });
    expect(result.done).toBe(1);
    expect(claudeNotReadyUntil(s.store.db)).toBeNull();
    expect(readFileSync(join(s.dataDir, "logs", "network.log"), "utf8")).toContain(
      `summary of session ${id} via Claude Code (haiku)`,
    );
    s.store.close();
  });

  it("offline: waits without using an attempt, five times over (G-5)", async () => {
    const s = setup();
    queueOnly(s, seed(s));
    for (let i = 0; i < 6; i++) {
      writeTx(s.store, () => {
        s.store.db.prepare("update job set run_after = ?").run(new Date(0).toISOString());
      });
      const h = handler(fakeAsk(notReady("offline", 5 * 60_000)).ask);
      await drain({ store: s.store, handlers: { summarize_session: h } });
    }
    expect(job(s)).toMatchObject({ status: "queued", attempts: 0 });
    const wait = Date.parse(job(s).run_after as string) - Date.now();
    expect(wait).toBeGreaterThan(60_000);
    expect(wait).toBeLessThanOrEqual(5 * 60_000);
    s.store.close();
  });

  it("limited: waits until the reset, keeps attempts at 0, and embed jobs still run in the same drain", async () => {
    const s = setup();
    queueOnly(s, seed(s));
    writeTx(s.store, () => enqueue(s.store.db, "embed_memory", { memoryId: "m1" }));
    const limited = notReady("limited", 3 * HOUR) as Extract<AskResult, { kind: "not_ready" }>;
    const embed = vi.fn(async () => "done" as const);
    const result = await drain({
      store: s.store,
      handlers: { summarize_session: handler(fakeAsk(limited).ask), embed_memory: embed },
    });
    expect(embed).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ claimed: 2, done: 1, waiting: 1 });
    expect(job(s)).toMatchObject({
      status: "queued",
      attempts: 0,
      run_after: limited.retryAt.toISOString(),
    });
    expect(row(s).summarized_bytes).toBe(0);
    s.store.close();
  });

  it("after a limit, other jobs of the same handler do not ask until the retry time", async () => {
    const s = setup();
    const a = seed(s, { id: "sess-a" });
    const b = seed(s, { id: "sess-b" });
    let clock = new Date();
    const retryAt = new Date(clock.getTime() + 5 * 60_000);
    let calls = 0;
    const h = handler(
      async (store) => {
        calls++;
        writeTx(store, () => setMeta(store.db, "claude_not_ready_until", retryAt.toISOString()));
        return { kind: "not_ready", why: "limited", retryAt };
      },
      () => clock,
    );
    expect(await h(s.store, { sessionId: a })).toEqual({ waitUntil: retryAt });
    expect(await h(s.store, { sessionId: b })).toEqual({ waitUntil: retryAt });
    expect(calls).toBe(1);
    clock = new Date(retryAt.getTime() + 1000);
    await h(s.store, { sessionId: b });
    expect(calls).toBe(2);
    s.store.close();
  });

  it("backlog jobs run at least backlogGapSeconds apart (injected clock); others are not paced", async () => {
    const s = setup();
    const a = seed(s, { id: "sess-a" });
    const b = seed(s, { id: "sess-b" });
    const c = seed(s, { id: "sess-c" });
    let clock = new Date();
    const fake = fakeAsk(ok(answer("x", [])));
    const h = handler(fake.ask, () => clock);

    expect(await h(s.store, { sessionId: a, backlog: true })).toBe("done");
    expect(getMeta(s.store.db, "last_backlog_summary_at")).toBe(clock.toISOString());
    expect(await h(s.store, { sessionId: c })).toBe("done");

    const early = await h(s.store, { sessionId: b, backlog: true });
    expect(early).toEqual({ waitUntil: new Date(clock.getTime() + 120_000) });
    expect(fake.calls).toHaveLength(2);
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

  it("skips cleanly, without asking, when there is nothing to do", async () => {
    const s = setup();
    seed(s, { id: "no-transcript", withTranscript: false });
    seed(s, { id: "still-open", ended: false });
    const done = seed(s, { id: "up-to-date" });
    s.store.db
      .prepare("update session set summarized_bytes = transcript_bytes where id = ?")
      .run(done);
    seed(s, { id: "empty-text", text: `${JSON.stringify({ type: "queue-operation" })}\n` });
    const fake = fakeAsk(ok(answer()));
    const h = handler(fake.ask);
    for (const id of ["gone", "no-transcript", "still-open", "up-to-date", "empty-text"]) {
      expect(await h(s.store, { sessionId: id })).toBe("done");
    }
    expect(fake.calls).toEqual([]);
    // An empty condensed transcript counts as summarized, so capture does not queue it again.
    expect(row(s, "empty-text").summarized_bytes).toBe(row(s, "empty-text").transcript_bytes);
    expect(readFileSync(join(s.dataDir, "logs", "summarizer.log"), "utf8")).toContain("skipped");
    await expect(h(s.store, {})).rejects.toThrow(/sessionId/);
    s.store.close();
  });
});

describe("summarizer duplicate hints", () => {
  it("a duplicate memory_save in summarizer mode does not point at memory_update or force", async () => {
    const s = setup();
    const id = seed(s);
    const input = { title: "Prefers pnpm", body: "Uses pnpm.", kind: "preference" as const };
    const first = await saveMemory(s.store, "summarizer", input, { boundSessionId: id });
    expect(first.status).toBe("saved");
    const again = await saveMemory(s.store, "summarizer", input, { boundSessionId: id });
    expect(again.status).toBe("duplicate");
    if (again.status !== "duplicate") return;
    expect(again.hint).not.toMatch(/memory_update|force/);
    expect(again.hint).not.toContain("memory_link");
    expect(again.hint).toContain("distinct title");

    // Everyone else keeps the old advice.
    const plain = await saveMemory(s.store, "claude-code", input);
    expect(plain.status === "duplicate" && plain.hint).toMatch(/memory_update/);
    s.store.close();
  });
});

describe("from hook to briefing", () => {
  it("a session end, a capture, a summary, then a new session start lists the summary", async () => {
    const dataDir = freshDataDir();
    const projectsDir = join(freshDataDir(), "projects");
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const transcript = join(projectsDir, "C--Work-demo-project", `${sessionId}.jsonl`);
    mkdirSync(join(projectsDir, "C--Work-demo-project"), { recursive: true });
    writeFileSync(transcript, readFileSync(SHORT));

    // As after `kepler connect`: summaries start from a date before this transcript.
    const store = openStore({ dataDir });
    writeTx(store, () => setMeta(store.db, "auto_summarize_since", "2026-12-01T00:00:00.000Z"));
    store.close();

    const startWorker = vi.fn();
    const previous = process.env.KEPLER_DATA_DIR;
    process.env.KEPLER_DATA_DIR = dataDir;
    try {
      sessionEnd(
        { session_id: sessionId, cwd: "C:\\Work\\demo-project", transcript_path: transcript },
        KEPLER_JS,
        { env: { ...process.env, KEPLER_DATA_DIR: dataDir }, startWorker },
      );
    } finally {
      if (previous === undefined) delete process.env.KEPLER_DATA_DIR;
      else process.env.KEPLER_DATA_DIR = previous;
    }
    expect(startWorker).toHaveBeenCalledTimes(1);

    // In this process: a spawned worker would call the real provider.
    const after = openStore({ dataDir });
    const drained = await drain({
      store: after,
      handlers: {
        capture_session: captureHandler({ projectsDir }),
        summarize_session: handler(fakeAsk(ok(answer())).ask),
      },
    });
    after.close();
    expect(drained).toMatchObject({ done: 2, failed: 0 });

    const r = runKepler(["hook", "session-start"], {
      dataDir,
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
  async function summarizedThenDeleted() {
    const s = setup();
    const fake = fakeAsk(ok(answer("A summary.", [])));
    const h = handler(fake.ask);
    seed(s, { id: ID });
    expect(await h(s.store, { sessionId: ID })).toBe("done");
    const oldSummary = row(s, ID).summary_memory_id as string;
    expect(oldSummary).toBeTruthy();
    forgetMemory(s.store, "user", { id: oldSummary });
    deleteMemoryForever(s.store, { id: oldSummary });
    s.store.db.prepare("delete from job").run();
    return { s, oldSummary, h, fake };
  }

  const summaryJobs = (s: Setup) =>
    (
      s.store.db
        .prepare("select count(*) as n from job where kind = 'summarize_session'")
        .get() as { n: number }
    ).n;

  it("Summarize now writes a fresh summary instead of skipping it as nothing new", async () => {
    const { s, oldSummary, h, fake } = await summarizedThenDeleted();
    retrySummary(s.store, { session_id: ID });
    const result = await drain({ store: s.store, handlers: { summarize_session: h } });
    expect(result).toMatchObject({ done: 1, failed: 0 });

    // The AI was asked a second time, from the start of the transcript, and a new summary exists.
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1]?.prompt).toContain("We plan the launch.");
    expect(fake.calls[1]?.prompt).not.toContain("<existing-summary>");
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
    const { s, fake } = await summarizedThenDeleted();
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
    expect(fake.calls).toHaveLength(1);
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
