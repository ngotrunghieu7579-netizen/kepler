import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Store } from "../src/db/open.js";
import { KeplerError } from "../src/errors.js";
import {
  claudeNotReadyUntil,
  markClaudeNotReady,
  writeSummariesPaused,
} from "../src/jobs/state.js";
import { listLinks } from "../src/ops/links.js";
import { memoryHistory, saveMemory } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import {
  archiveSession,
  getSession,
  listSessions,
  restoreSession,
  saveSessionSummary,
  updateSession,
  writeSessionSummary,
} from "../src/ops/sessions.js";
import { freshStore, saved } from "./helpers.js";

describe("sessions", () => {
  it("desktop summary creates session + session_summary memory in the project", () => {
    const s = freshStore();
    createProject(s, "user", { name: "Atlas" });
    const { session, summary } = saveSessionSummary(s, "claude-desktop", {
      title: "Planning chat",
      summary: "We planned the launch.",
      project: "Atlas",
    });
    expect(session.client).toBe("claude-desktop");
    expect(session.summarized).toBe(true);
    expect(session.summaryMemoryId).toBe(summary.id);
    expect(session.startedAt).toBe(session.endedAt);
    expect(summary.kind).toBe("session_summary");
    expect(summary.sessionId).toBe(session.id);
    expect(summary.projectId).toBe(session.projectId);
    expect(summary.title).toBe("Planning chat");
    expect(summary.pinned).toBe(false);
    expect(() => saveSessionSummary(s, "user", { title: "x", summary: "y" })).toThrow(KeplerError);
    s.close();
  });

  it("list filters by project, client and since, newest first, archived hidden", () => {
    const s = freshStore();
    createProject(s, "user", { name: "Atlas" });
    const a = saveSessionSummary(s, "claude-desktop", {
      title: "A",
      summary: "a",
      project: "Atlas",
    });
    const b = saveSessionSummary(s, "claude-code", { title: "B", summary: "b", project: "Atlas" });
    const c = saveSessionSummary(s, "claude-code", { title: "C", summary: "c" });
    s.db
      .prepare("update session set started_at = '2026-01-01T00:00:00.000Z' where id = ?")
      .run(a.session.id);
    const all = listSessions(s, "user", {});
    expect(all.map((x) => x.title)).toEqual(["C", "B", "A"]);
    expect(listSessions(s, "user", { project: "Atlas" }).map((x) => x.title)).toEqual(["B", "A"]);
    expect(listSessions(s, "user", { client: "claude-code" }).map((x) => x.title)).toEqual([
      "C",
      "B",
    ]);
    expect(listSessions(s, "user", { since: "2026-06-01" }).map((x) => x.title)).toEqual([
      "C",
      "B",
    ]);
    expect(listSessions(s, "user", { limit: 1 })).toHaveLength(1);
    archiveSession(s, "user", { id: c.session.id });
    expect(listSessions(s, "user", {}).map((x) => x.title)).toEqual(["B", "A"]);
    expect(listSessions(s, "user", { include_archived: true })).toHaveLength(3);
    expect(restoreSession(s, "user", { id: c.session.id }).archived).toBe(false);
    expect(listSessions(s, "user", {})).toHaveLength(3);
    expect(b.session.id).toBeTruthy();
    s.close();
  });

  it("update summary → summary memory version 2", () => {
    const s = freshStore();
    const { session, summary } = saveSessionSummary(s, "claude-desktop", {
      title: "T",
      summary: "old",
    });
    const detail = updateSession(s, "user", { id: session.id, summary: "new" });
    const renamed = updateSession(s, "user", { id: session.id, title: "T2" });
    expect(detail.summary?.body).toBe("new");
    expect(detail.summary?.title).toBe("T");
    expect(renamed.summary?.title).toBe("T2");
    expect(renamed.session.title).toBe("T2");
    const h = memoryHistory(s, "user", { id: summary.id });
    expect(h.map((v) => v.version)).toEqual([1, 2, 3]);
    expect(h[1]?.reason).toBe("summary corrected");
    s.close();
  });

  it("move project moves the session's memories", () => {
    const s = freshStore();
    createProject(s, "user", { name: "Atlas" });
    const { session, summary } = saveSessionSummary(s, "claude-code", { title: "T", summary: "x" });
    s.db
      .prepare(
        "insert into memory (id, title, body, kind, scope, source, session_id, pinned, created_at, updated_at) values ('m2','Extra','b','note','general','claude-code',?,0,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')",
      )
      .run(session.id);
    const moved = updateSession(s, "user", { id: session.id, project: "Atlas" });
    expect(moved.session.projectId).not.toBeNull();
    expect(moved.summary?.projectId).toBe(moved.session.projectId);
    expect(moved.memories.map((m) => m.projectId)).toEqual([moved.session.projectId]);
    expect(memoryHistory(s, "user", { id: summary.id }).at(-1)?.reason).toBe(
      "session moved to Atlas",
    );
    const back = updateSession(s, "user", { id: session.id, project: null });
    expect(back.session.projectId).toBeNull();
    expect(back.memories[0]?.projectId).toBeNull();
    s.close();
  });

  it("get returns detail; unknown id → not_found", () => {
    const s = freshStore();
    const { session } = saveSessionSummary(s, "claude-code", { title: "T", summary: "x" });
    const d = getSession(s, "user", { id: session.id, include_transcript: true });
    expect(d.transcript).toEqual({
      available: false,
      note: "No transcript captured for this session.",
    });
    expect(d.summary?.body).toBe("x");
    expect(d.memories).toEqual([]);
    expect(() => getSession(s, "user", { id: "nope" })).toThrow(KeplerError);
    expect(() => archiveSession(s, "user", { id: "nope" })).toThrow(KeplerError);
    s.close();
  });

  it("since accepts offset datetimes and rejects unparseable values", () => {
    const s = freshStore();
    const early = saveSessionSummary(s, "claude-code", { title: "Early", summary: "e" });
    const late = saveSessionSummary(s, "claude-code", { title: "Late", summary: "l" });
    const set = s.db.prepare("update session set started_at = ? where id = ?");
    set.run("2026-06-01T07:30:00.000Z", early.session.id);
    set.run("2026-06-01T08:30:00.000Z", late.session.id);
    // 10:00+02:00 is 08:00Z.
    expect(
      listSessions(s, "user", { since: "2026-06-01T10:00:00+02:00" }).map((x) => x.title),
    ).toEqual(["Late"]);
    expect(() => listSessions(s, "user", { since: "not a date" })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    s.close();
  });

  it("get includes archived memories of the session, not the summary", () => {
    const s = freshStore();
    const { session } = saveSessionSummary(s, "claude-code", { title: "T", summary: "x" });
    s.db
      .prepare(
        "insert into memory (id, title, body, kind, scope, source, session_id, pinned, archived, created_at, updated_at) values ('m9','Old','b','note','general','claude-code',?,0,1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')",
      )
      .run(session.id);
    expect(getSession(s, "user", { id: session.id }).memories.map((m) => m.id)).toEqual(["m9"]);
    s.close();
  });
});

/** A captured session with no summary yet, as the capture hook leaves it. */
function bareSession(s: ReturnType<typeof freshStore>, id: string, projectId: string | null) {
  const t = "2026-12-02T10:00:00.000Z";
  s.db
    .prepare(
      `insert into session (id, client, project_id, title, started_at, created_at, updated_at)
       values (?, 'claude-code', ?, 'Claude Code in demo', ?, ?, ?)`,
    )
    .run(id, projectId, t, t, t);
}

describe("writeSessionSummary", () => {
  it("creates the summary memory for the bound session and renames the session", () => {
    const s = freshStore();
    const project = createProject(s, "user", { name: "Atlas" });
    bareSession(s, "sess-1", project.id);
    const { session, summary } = writeSessionSummary(s, "summarizer", {
      sessionId: "sess-1",
      title: "Wired up hooks",
      summary: "We wired the hooks.",
    });
    expect(session.id).toBe("sess-1");
    expect(session.title).toBe("Wired up hooks");
    expect(session.summaryMemoryId).toBe(summary.id);
    expect(summary).toMatchObject({
      kind: "session_summary",
      source: "summarizer",
      sessionId: "sess-1",
      projectId: project.id,
      title: "Wired up hooks",
      body: "We wired the hooks.",
    });
    expect(getSession(s, "user", { id: "sess-1" }).summary?.id).toBe(summary.id);
    s.close();
  });

  it("rewriting the summary keeps version 1 in its history", () => {
    const s = freshStore();
    bareSession(s, "sess-1", null);
    const first = writeSessionSummary(s, "summarizer", {
      sessionId: "sess-1",
      title: "First title",
      summary: "First body.",
    });
    const second = writeSessionSummary(s, "summarizer", {
      sessionId: "sess-1",
      title: "Second title",
      summary: "Second body.",
    });
    expect(second.summary.id).toBe(first.summary.id);
    expect(second.summary.body).toBe("Second body.");
    expect(second.session.title).toBe("Second title");
    const history = memoryHistory(s, "user", { id: first.summary.id });
    expect(history.map((v) => v.version)).toEqual([1, 2]);
    expect(history[0]).toMatchObject({ title: "First title", body: "First body." });
    expect(history[1]).toMatchObject({
      body: "Second body.",
      changedBy: "summarizer",
      reason: "summary updated (session continued)",
    });
    expect(s.db.prepare("select count(*) as n from memory").get()).toEqual({ n: 1 });
    s.close();
  });

  it("fails on a session that does not exist and writes nothing", () => {
    const s = freshStore();
    expect(() =>
      writeSessionSummary(s, "summarizer", { sessionId: "nope", title: "t", summary: "b" }),
    ).toThrow(expect.objectContaining({ code: "not_found" }));
    expect(s.db.prepare("select count(*) as n from memory").get()).toEqual({ n: 0 });
    s.close();
  });
});

describe("saveMemory bound to a session", () => {
  it("sets session_id, links derived_from the session, and shows up in session_get", async () => {
    const s = freshStore();
    bareSession(s, "sess-1", null);
    const memory = saved(
      await saveMemory(
        s,
        "summarizer",
        { title: "Uses pnpm", body: "Always pnpm.", kind: "preference" },
        { boundSessionId: "sess-1" },
      ),
    );
    expect(memory).toMatchObject({ sessionId: "sess-1", source: "summarizer", projectId: null });
    expect(listLinks(s.db, memory.id)).toEqual([
      {
        direction: "out",
        kind: "derived_from",
        id: "sess-1",
        type: "session",
        title: expect.any(String),
      },
    ]);
    expect(getSession(s, "user", { id: "sess-1" }).memories.map((m) => m.id)).toEqual([memory.id]);
    s.close();
  });

  it("defaults a decision to the session's project and everything else to general", async () => {
    const s = freshStore();
    const project = createProject(s, "user", { name: "Atlas" });
    bareSession(s, "sess-1", project.id);
    const bound = { boundSessionId: "sess-1" };
    const decision = saved(
      await saveMemory(
        s,
        "summarizer",
        { title: "Use SQLite", body: "Because.", kind: "decision" },
        bound,
      ),
    );
    const fact = saved(
      await saveMemory(
        s,
        "summarizer",
        { title: "Likes tea", body: "Green.", kind: "fact" },
        bound,
      ),
    );
    const explicit = saved(
      await saveMemory(
        s,
        "summarizer",
        { title: "Atlas fact", body: "x", kind: "fact", project: "Atlas" },
        bound,
      ),
    );
    expect(decision.projectId).toBe(project.id);
    expect(fact.projectId).toBeNull();
    expect(explicit.projectId).toBe(project.id);
    s.close();
  });

  it("still reports a duplicate and adds nothing", async () => {
    const s = freshStore();
    bareSession(s, "sess-1", null);
    const bound = { boundSessionId: "sess-1" };
    await saveMemory(s, "summarizer", { title: "Uses pnpm", body: "a" }, bound);
    const again = await saveMemory(s, "summarizer", { title: "Uses pnpm", body: "b" }, bound);
    expect(again.status).toBe("duplicate");
    expect(s.db.prepare("select count(*) as n from link").get()).toEqual({ n: 1 });
    s.close();
  });

  it("fails on a missing session without saving", async () => {
    const s = freshStore();
    await expect(
      saveMemory(s, "summarizer", { title: "x", body: "y" }, { boundSessionId: "nope" }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(s.db.prepare("select count(*) as n from memory").get()).toEqual({ n: 0 });
    s.close();
  });
});

describe("session_get transcripts and summarize-on-open", () => {
  const BACKGROUND = "A summary is being written in the background.";
  // The note promises a summary only when `claude` is there to write it (B-17): the fake one here.
  const FAKE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
  let savedBin: string | undefined;
  beforeEach(() => {
    savedBin = process.env.KEPLER_CLAUDE_BIN;
    process.env.KEPLER_CLAUDE_BIN = FAKE;
  });
  afterEach(() => {
    process.env.KEPLER_CLAUDE_BIN = savedBin;
  });

  /** A session row with a transcript copy of `lines` user messages (about 1,000 characters each). */
  function sessionWithCopy(
    s: Store,
    opts: { lines?: number; ended?: boolean; copy?: boolean; summary?: boolean } = {},
  ): string {
    const id = randomUUID();
    const rel = join("transcripts", `${id}.jsonl`);
    if (opts.copy !== false) {
      mkdirSync(join(s.dataDir, "transcripts"), { recursive: true });
      const text = Array.from({ length: opts.lines ?? 3 }, (_, i) =>
        JSON.stringify({
          type: "user",
          message: { role: "user", content: `${String(i).padStart(4, "0")} ${"x".repeat(990)}` },
        }),
      ).join("\n");
      writeFileSync(join(s.dataDir, rel), `${text}\n`);
    }
    const now = "2026-12-01T10:00:00.000Z";
    s.db
      .prepare(
        `insert into session (id, client, title, started_at, ended_at, archived, created_at, updated_at, transcript_path, transcript_bytes)
         values (:id, 'claude-code', 'A session', :now, :ended, 0, :now, :now, :path, 1)`,
      )
      .run({
        id,
        now,
        ended: opts.ended === false ? null : now,
        path: opts.copy === false ? null : rel,
      });
    if (opts.summary) {
      writeSessionSummary(s, "claude-code", { sessionId: id, title: "Sum", summary: "b" });
    }
    return id;
  }

  const jobs = (s: Store) =>
    s.db
      .prepare("select payload, priority, status from job where kind = 'summarize_session'")
      .all();

  it("pages are 20,000 characters, the last one shorter", () => {
    const s = freshStore();
    const id = sessionWithCopy(s, { lines: 45 }); // 45 x ~1,000 chars
    const first = getSession(s, "claude-code", { id }).transcript;
    expect(first.available).toBe(true);
    if (!first.available) return;
    expect(first.page).toBe(1);
    expect(first.pages).toBe(3);
    expect(first.text).toHaveLength(20_000);
    const last = getSession(s, "claude-code", { id, page: 3 }).transcript;
    if (!last.available) throw new Error("expected a page");
    expect(last.page).toBe(3);
    expect(last.text.length).toBeGreaterThan(0);
    expect(last.text.length).toBeLessThan(20_000);
    // The pages together are the whole condensed text.
    const second = getSession(s, "claude-code", { id, page: 2 }).transcript;
    if (!second.available) throw new Error("expected a page");
    expect(first.text + second.text + last.text).toContain("0044 ");
    s.close();
  });

  it("a page past the end is clamped to the last page", () => {
    const s = freshStore();
    const id = sessionWithCopy(s, { lines: 45 });
    const t = getSession(s, "claude-code", { id, page: 99 }).transcript;
    if (!t.available) throw new Error("expected a page");
    expect(t.page).toBe(3);
    expect(t.pages).toBe(3);
    s.close();
  });

  it("a summarized session returns no transcript unless asked", () => {
    const s = freshStore();
    const id = sessionWithCopy(s, { summary: true });
    const plain = getSession(s, "claude-code", { id });
    expect(plain.transcript.available).toBe(false);
    expect(plain.summary).not.toBeNull();
    expect(jobs(s)).toHaveLength(0);
    const asked = getSession(s, "claude-code", { id, include_transcript: true }).transcript;
    expect(asked.available).toBe(true);
    s.close();
  });

  it("a session with no transcript copy stays unavailable and queues nothing", () => {
    const s = freshStore();
    const id = sessionWithCopy(s, { copy: false });
    const t = getSession(s, "claude-code", { id, include_transcript: true }).transcript;
    expect(t).toEqual({ available: false, note: "No transcript captured for this session." });
    expect(jobs(s)).toHaveLength(0);
    s.close();
  });

  it("opening an unsummarized ended session twice queues exactly one job", () => {
    const s = freshStore();
    const id = sessionWithCopy(s);
    const a = getSession(s, "claude-code", { id }).transcript;
    const b = getSession(s, "claude-desktop", { id }).transcript;
    for (const t of [a, b]) {
      if (!t.available) throw new Error("expected a page");
      expect(t.note).toBe(BACKGROUND);
    }
    const rows = jobs(s) as { payload: string; priority: number }[];
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]?.payload ?? "")).toEqual({ sessionId: id });
    expect(rows[0]?.priority).toBe(20);
    s.close();
  });

  it("does not queue for the summarizer, an unfinished session, or a summarized one", () => {
    const s = freshStore();
    const a = sessionWithCopy(s);
    const t = getSession(s, "summarizer", { id: a }).transcript;
    if (!t.available) throw new Error("expected a page");
    expect(t.note).toBeUndefined();
    const b = sessionWithCopy(s, { ended: false });
    const open = getSession(s, "claude-code", { id: b }).transcript;
    if (!open.available) throw new Error("expected a page");
    expect(open.note).toBeUndefined();
    const c = sessionWithCopy(s, { summary: true });
    getSession(s, "claude-code", { id: c, include_transcript: true });
    expect(jobs(s)).toHaveLength(0);
    s.close();
  });

  it("says why no summary is coming when summaries are paused, claude isn't ready or isn't found (B-17)", () => {
    const s = freshStore();
    const note = () => {
      const t = getSession(s, "claude-code", { id: sessionWithCopy(s) }).transcript;
      if (!t.available) throw new Error("expected a page");
      return t.note;
    };
    writeSummariesPaused(s.db, true);
    expect(note()).toMatch(/^A summary is queued, but summaries are paused/);
    writeSummariesPaused(s.db, false);

    markClaudeNotReady(s.db, new Date(Date.now() + 60_000));
    expect(claudeNotReadyUntil(s.db)).not.toBeNull();
    expect(note()).toMatch(/^A summary is queued, but Claude Code can't write it right now/);
    s.db.prepare("delete from meta where key = 'claude_not_ready_until'").run();

    process.env.KEPLER_CLAUDE_BIN = join(s.dataDir, "no-claude.exe");
    expect(note()).toMatch(/^A summary is queued, but Claude Code wasn't found on this PC/);
    process.env.KEPLER_CLAUDE_BIN = FAKE;
    expect(note()).toBe(BACKGROUND);
    s.close();
  });

  it("a job already running counts as queued: the note shows, no second job", () => {
    const s = freshStore();
    const id = sessionWithCopy(s);
    getSession(s, "claude-code", { id });
    s.db.prepare("update job set status = 'running' where kind = 'summarize_session'").run();
    const t = getSession(s, "claude-code", { id }).transcript;
    if (!t.available) throw new Error("expected a page");
    expect(t.note).toBe(BACKGROUND);
    expect(jobs(s)).toHaveLength(1);
    s.close();
  });

  it("does not queue again when the session's latest summarize job failed, and shows no note", () => {
    const s = freshStore();
    const id = sessionWithCopy(s);
    const stamp = "2026-12-01T10:00:00.000Z";
    s.db
      .prepare(
        `insert into job (kind, payload, status, attempts, priority, run_after, created_at, updated_at)
         values ('summarize_session', ?, 'failed', 5, 20, ?, ?, ?)`,
      )
      .run(JSON.stringify({ sessionId: id, backlog: true }), stamp, stamp, stamp);
    const t = getSession(s, "claude-code", { id }).transcript;
    if (!t.available) throw new Error("expected a page");
    expect(t.note).toBeUndefined();
    expect(jobs(s)).toHaveLength(1); // only the failed one

    // A newer job that is not failed (the user retried) means it is pending again.
    s.db
      .prepare(
        `insert into job (kind, payload, status, attempts, priority, run_after, created_at, updated_at)
         values ('summarize_session', ?, 'queued', 0, 20, ?, ?, ?)`,
      )
      .run(JSON.stringify({ sessionId: id }), stamp, stamp, stamp);
    const again = getSession(s, "claude-code", { id }).transcript;
    if (!again.available) throw new Error("expected a page");
    expect(again.note).toBe(BACKGROUND);
    expect(jobs(s)).toHaveLength(2);
    s.close();
  });

  it("shows no note and queues nothing for a session the handler already marked summarized", () => {
    const s = freshStore();
    const id = sessionWithCopy(s);
    s.db.prepare("update session set summarized_bytes = transcript_bytes where id = ?").run(id);
    const t = getSession(s, "claude-code", { id }).transcript;
    if (!t.available) throw new Error("expected a page");
    expect(t.note).toBeUndefined();
    expect(jobs(s)).toHaveLength(0);
    s.close();
  });

  it("opens a session on a read-only store without failing", () => {
    const s = freshStore();
    const id = sessionWithCopy(s);
    const ro = { ...s, readOnly: true } as Store;
    const t = getSession(ro, "claude-code", { id }).transcript;
    if (!t.available) throw new Error("expected a page");
    expect(t.note).toBeUndefined();
    expect(jobs(s)).toHaveLength(0);
    s.close();
  });
});
