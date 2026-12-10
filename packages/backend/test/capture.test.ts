import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { captureSession } from "../src/capture/capture.js";
import { sweep, sweepIfDue } from "../src/capture/sweep.js";
import { getMeta } from "../src/db/meta.js";
import { type Store, writeTx } from "../src/db/open.js";
import {
  recordSessionEnd,
  recordSessionStart,
  upsertCapturedSession,
} from "../src/db/session-writes.js";
import { drain } from "../src/jobs/worker.js";
import { linkPath } from "../src/ops/folders.js";
import { createProject } from "../src/ops/projects.js";
import { readTranscriptMeta } from "../src/transcripts/read.js";
import { freshDataDir, freshStore } from "./helpers.js";

const FIXTURES = join(import.meta.dirname, "fixtures", "transcripts");
const SHORT = join(FIXTURES, "short.jsonl");
const SHORT_ID = "11111111-1111-4111-8111-111111111111";
const SHORT_CWD = "C:\\Work\\demo-project";
const HOUR = 3_600_000;

const lastAt = new Date(readTranscriptMeta(SHORT).lastAt as string);

/** A temporary projects folder (Claude's `~/.claude/projects`). */
function freshProjectsDir(): string {
  const dir = join(freshDataDir(), "projects");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Puts a transcript at <projects>/<slug>/<id>.jsonl, optionally rewriting its cwd. */
function place(
  projectsDir: string,
  id: string,
  opts: { slug?: string; from?: string; cwd?: string } = {},
): string {
  const folder = join(projectsDir, opts.slug ?? "C--Work-demo-project");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${id}.jsonl`);
  let text = readFileSync(opts.from ?? SHORT, "utf8");
  if (opts.cwd)
    text = text.replaceAll(
      JSON.stringify(SHORT_CWD).slice(1, -1),
      JSON.stringify(opts.cwd).slice(1, -1),
    );
  writeFileSync(file, text);
  return file;
}

interface Row {
  title: string;
  client: string;
  project_id: string | null;
  cwd: string | null;
  started_at: string;
  ended_at: string | null;
  last_activity_at: string | null;
  source_path: string | null;
  transcript_path: string | null;
  transcript_bytes: number;
  summarized_bytes: number;
}

const row = (s: Store, id = SHORT_ID) =>
  s.db.prepare("select * from session where id = ?").get(id) as Row | undefined;

const jobs = (s: Store, kind: string) =>
  s.db
    .prepare("select payload, priority from job where kind = ? and status = 'queued'")
    .all(kind) as {
    payload: string;
    priority: number;
  }[];

function setSince(s: Store, iso: string) {
  s.db
    .prepare(
      "insert into meta (key, value) values ('auto_summarize_since', ?) on conflict(key) do update set value = excluded.value",
    )
    .run(iso);
}

function grew(timestamp: string): string {
  return JSON.stringify({
    type: "user",
    isSidechain: false,
    message: { role: "user", content: "more" },
    timestamp,
    cwd: SHORT_CWD,
    sessionId: SHORT_ID,
  });
}

describe("captureSession", () => {
  it("copies the transcript byte for byte and fills in the session row", () => {
    const s = freshStore();
    const projectsDir = freshProjectsDir();
    const source = place(projectsDir, SHORT_ID);
    captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now: lastAt });

    const copy = join(s.dataDir, "transcripts", `${SHORT_ID}.jsonl`);
    expect(readFileSync(copy).equals(readFileSync(SHORT))).toBe(true);
    expect(readdirSync(join(s.dataDir, "transcripts"))).toEqual([`${SHORT_ID}.jsonl`]);

    const r = row(s);
    expect(r?.client).toBe("claude-code");
    expect(r?.cwd).toBe(SHORT_CWD);
    expect(r?.source_path).toBe(source);
    expect(r?.transcript_path?.replaceAll("\\", "/")).toBe(`transcripts/${SHORT_ID}.jsonl`);
    expect(r?.transcript_bytes).toBe(readFileSync(SHORT).length);
    const meta = readTranscriptMeta(SHORT);
    expect(r?.started_at).toBe(meta.firstAt);
    expect(r?.last_activity_at).toBe(meta.lastAt);
    expect(r?.title).toBe(meta.title);
    s.close();
  });

  it("uses source_path when the row has it, and is idempotent", () => {
    const s = freshStore();
    const projectsDir = freshProjectsDir();
    const source = place(projectsDir, SHORT_ID);
    const t = new Date().toISOString();
    s.db
      .prepare(
        `insert into session (id, client, cwd, title, started_at, source_path, created_at, updated_at)
         values (?, 'claude-code', ?, 'Claude Code in demo-project', ?, ?, ?, ?)`,
      )
      .run(SHORT_ID, SHORT_CWD, t, source, t, t);
    const opts = { projectsDir, now: lastAt };
    captureSession(s, { sessionId: SHORT_ID }, opts);
    const first = row(s);
    captureSession(s, { sessionId: SHORT_ID }, opts);
    expect(row(s)?.transcript_bytes).toBe(first?.transcript_bytes);
    expect(readdirSync(join(s.dataDir, "transcripts"))).toEqual([`${SHORT_ID}.jsonl`]);
    s.close();
  });

  it("does not copy a source_path outside the projects folder, or one that is not a .jsonl", () => {
    const s = freshStore();
    const projectsDir = freshProjectsDir();
    const outside = join(freshDataDir(), "elsewhere.jsonl");
    writeFileSync(outside, readFileSync(SHORT));
    const inside = place(projectsDir, "other-id");
    const t = new Date().toISOString();
    for (const source of [outside, inside.replace(".jsonl", ".txt")]) {
      s.db.prepare("delete from session where id = ?").run(SHORT_ID);
      s.db
        .prepare(
          `insert into session (id, client, cwd, title, started_at, source_path, created_at, updated_at)
           values (?, 'claude-code', ?, 't', ?, ?, ?, ?)`,
        )
        .run(SHORT_ID, SHORT_CWD, t, source, t, t);
      expect(() =>
        captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now: lastAt }),
      ).not.toThrow();
      expect(existsSync(join(s.dataDir, "transcripts", `${SHORT_ID}.jsonl`))).toBe(false);
      expect(row(s)?.transcript_path).toBeNull();
    }
    s.close();
  });

  it("falls back to the lookup by session id when source_path is outside the projects folder", () => {
    const s = freshStore();
    const projectsDir = freshProjectsDir();
    place(projectsDir, SHORT_ID);
    const outside = join(freshDataDir(), "elsewhere.jsonl");
    writeFileSync(outside, "{}");
    const t = new Date().toISOString();
    s.db
      .prepare(
        `insert into session (id, client, cwd, title, started_at, source_path, created_at, updated_at)
         values (?, 'claude-code', ?, 't', ?, ?, ?, ?)`,
      )
      .run(SHORT_ID, SHORT_CWD, t, outside, t, t);
    captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now: lastAt });
    const copy = join(s.dataDir, "transcripts", `${SHORT_ID}.jsonl`);
    expect(readFileSync(copy).equals(readFileSync(SHORT))).toBe(true);
    s.close();
  });

  it("copies again when the source grew", () => {
    const s = freshStore();
    const projectsDir = freshProjectsDir();
    const source = place(projectsDir, SHORT_ID);
    captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now: lastAt });
    appendFileSync(
      source,
      `${JSON.stringify({ type: "user", isSidechain: false, message: { role: "user", content: "more" }, timestamp: "2026-12-02T22:00:00.000Z", cwd: SHORT_CWD, sessionId: SHORT_ID })}\n`,
    );
    captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now: lastAt });
    const copy = join(s.dataDir, "transcripts", `${SHORT_ID}.jsonl`);
    expect(readFileSync(copy).equals(readFileSync(source))).toBe(true);
    expect(row(s)?.last_activity_at).toBe("2026-12-02T22:00:00.000Z");
    s.close();
  });

  it("keeps the copy and throws when the file can't be read, so the job retries", async () => {
    const s = freshStore();
    const projectsDir = freshProjectsDir();
    const folder = join(projectsDir, "C--Work-x");
    mkdirSync(folder, { recursive: true });
    const id = "99999999-9999-4999-8999-999999999999";
    writeFileSync(join(folder, `${id}.jsonl`), "this is not json\n{broken\n");
    expect(() => captureSession(s, { sessionId: id }, { projectsDir, now: lastAt })).toThrow();
    expect(existsSync(join(s.dataDir, "transcripts", `${id}.jsonl`))).toBe(true);

    // Through the worker: the job goes back to the queue with an attempt counted, not lost.
    writeTx(s, () => {
      s.db
        .prepare(
          "insert into job (kind, payload, status, attempts, priority, run_after, created_at, updated_at) values ('capture_session', ?, 'queued', 0, 30, '2000-01-01', '2000-01-01', '2000-01-01')",
        )
        .run(JSON.stringify({ sessionId: id }));
    });
    const { captureHandler } = await import("../src/capture/capture.js");
    const result = await drain({
      store: s,
      handlers: { capture_session: captureHandler({ projectsDir }) },
    });
    expect(result.claimed).toBe(1);
    const job = s.db.prepare("select status, attempts, last_error from job").get() as {
      status: string;
      attempts: number;
      last_error: string;
    };
    expect(job.status).toBe("queued");
    expect(job.attempts).toBe(1);
    expect(job.last_error).toBeTruthy();
    s.close();
  });

  it("finishes quietly when an ended session never wrote a transcript", () => {
    const s = freshStore();
    const projectsDir = freshProjectsDir();
    const ended = new Date("2026-12-08T15:42:23.857Z");
    recordSessionStart(s, {
      id: SHORT_ID,
      cwd: SHORT_CWD,
      sourcePath: join(projectsDir, "C--Work-demo-project", `${SHORT_ID}.jsonl`),
      projectId: null,
      now: new Date(ended.getTime() - 3000),
    });
    writeTx(s, () =>
      recordSessionEnd(s, { id: SHORT_ID, cwd: null, sourcePath: null, now: ended }),
    );
    // Just after it ended the file may still be on its way: retry.
    expect(() =>
      captureSession(
        s,
        { sessionId: SHORT_ID },
        { projectsDir, now: new Date(ended.getTime() + 60_000) },
      ),
    ).toThrow(/not found/i);
    // Five minutes on, nothing will come: done, no summary queued, nothing copied.
    captureSession(
      s,
      { sessionId: SHORT_ID },
      { projectsDir, now: new Date(ended.getTime() + 300_000) },
    );
    expect(jobs(s, "summarize_session")).toHaveLength(0);
    expect(row(s)?.transcript_path).toBeNull();
    s.close();
  });

  it("throws when no transcript can be found", () => {
    const s = freshStore();
    expect(() =>
      captureSession(s, { sessionId: "nope" }, { projectsDir: freshProjectsDir(), now: lastAt }),
    ).toThrow(/not found|find/i);
    s.close();
  });

  describe("summaries", () => {
    function setup() {
      const s = freshStore();
      const projectsDir = freshProjectsDir();
      const source = place(projectsDir, SHORT_ID);
      setSince(s, "2026-12-01T00:00:00.000Z");
      return { s, projectsDir, source };
    }

    it("idle under 2 h queues no summary; over 2 h ends the session and queues one", () => {
      const { s, projectsDir } = setup();
      captureSession(
        s,
        { sessionId: SHORT_ID },
        { projectsDir, now: new Date(lastAt.getTime() + HOUR) },
      );
      expect(row(s)?.ended_at).toBeNull();
      expect(jobs(s, "summarize_session")).toEqual([]);

      captureSession(
        s,
        { sessionId: SHORT_ID },
        { projectsDir, now: new Date(lastAt.getTime() + 3 * HOUR) },
      );
      expect(row(s)?.ended_at).not.toBeNull();
      expect(jobs(s, "summarize_session")).toEqual([
        { payload: JSON.stringify({ sessionId: SHORT_ID }), priority: 20 },
      ]);
      s.close();
    });

    it("a session the hook ended is summarized at once", () => {
      const { s, projectsDir } = setup();
      const t = new Date(lastAt.getTime() + 1000).toISOString();
      s.db
        .prepare(
          `insert into session (id, client, title, started_at, ended_at, created_at, updated_at)
           values (?, 'claude-code', 'Claude Code session', ?, ?, ?, ?)`,
        )
        .run(SHORT_ID, t, t, t, t);
      captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now: lastAt });
      expect(jobs(s, "summarize_session")).toHaveLength(1);
      s.close();
    });

    it("a session from before auto_summarize_since is copied but not summarized", () => {
      const { s, projectsDir } = setup();
      setSince(s, "2026-12-03T00:00:00.000Z");
      captureSession(
        s,
        { sessionId: SHORT_ID },
        { projectsDir, now: new Date(lastAt.getTime() + 5 * HOUR) },
      );
      expect(row(s)?.ended_at).not.toBeNull();
      expect(existsSync(join(s.dataDir, "transcripts", `${SHORT_ID}.jsonl`))).toBe(true);
      expect(jobs(s, "summarize_session")).toEqual([]);
      s.close();
    });

    it("without auto_summarize_since nothing is summarized automatically", () => {
      const s = freshStore();
      const projectsDir = freshProjectsDir();
      place(projectsDir, SHORT_ID);
      captureSession(
        s,
        { sessionId: SHORT_ID },
        { projectsDir, now: new Date(lastAt.getTime() + 5 * HOUR) },
      );
      expect(jobs(s, "summarize_session")).toEqual([]);
      s.close();
    });

    it("a resumed session is live again: no summary mid-run, one once it goes idle", () => {
      const s = freshStore();
      const projectsDir = freshProjectsDir();
      const source = place(projectsDir, SHORT_ID);
      const at = (ms: number) => new Date(lastAt.getTime() + ms);
      // Start, end (the hook), resume (session-start with source resume).
      recordSessionStart(s, {
        id: SHORT_ID,
        cwd: SHORT_CWD,
        sourcePath: source,
        projectId: null,
        now: at(-600_000),
      });
      writeTx(s, () =>
        recordSessionEnd(s, { id: SHORT_ID, cwd: null, sourcePath: null, now: at(1000) }),
      );
      captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now: at(2000) });
      expect(jobs(s, "summarize_session")).toHaveLength(1);
      s.db.prepare("delete from job").run();
      recordSessionStart(s, {
        id: SHORT_ID,
        cwd: SHORT_CWD,
        sourcePath: source,
        projectId: null,
        now: at(HOUR),
      });
      expect(row(s)?.ended_at).toBeNull();

      appendFileSync(
        source,
        `${grew(at(90 * 60_000).toISOString())}
`,
      );
      captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now: at(2 * HOUR) });
      expect(row(s)?.ended_at).toBeNull();
      expect(jobs(s, "summarize_session")).toEqual([]);

      captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now: at(4 * HOUR) });
      expect(row(s)?.ended_at).toBe(at(90 * 60_000).toISOString());
      expect(jobs(s, "summarize_session")).toHaveLength(1);
      s.close();
    });

    it("clears ended_at on the sweep path too, when the transcript grew past it", () => {
      const s = freshStore();
      const projectsDir = freshProjectsDir();
      const source = place(projectsDir, SHORT_ID);
      const at = (ms: number) => new Date(lastAt.getTime() + ms);
      captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now: at(5 * HOUR) });
      expect(row(s)?.ended_at).not.toBeNull();
      appendFileSync(
        source,
        `${grew(at(5 * HOUR).toISOString())}
`,
      );
      captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now: at(5 * HOUR + 60_000) });
      expect(row(s)?.ended_at).toBeNull();
      s.close();
    });

    it("a session that grows after its summary is queued for a new one, even from before the cut-off", () => {
      const { s, projectsDir, source } = setup();
      const later = new Date(lastAt.getTime() + 5 * HOUR);
      captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now: later });
      // Summarized: the summary covers the whole file, and the queued job has run.
      const bytes = row(s)?.transcript_bytes ?? 0;
      s.db.prepare("update session set summarized_bytes = ?, summary_memory_id = 'm1'").run(bytes);
      s.db.prepare("delete from job where kind = 'summarize_session'").run();
      setSince(s, "2026-12-30T00:00:00.000Z"); // now the session counts as old

      captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now: later });
      expect(jobs(s, "summarize_session")).toEqual([]); // nothing new to summarize

      appendFileSync(
        source,
        `${JSON.stringify({ type: "user", isSidechain: false, message: { role: "user", content: "more" }, timestamp: "2026-12-02T22:00:00.000Z", cwd: SHORT_CWD, sessionId: SHORT_ID })}\n`,
      );
      captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now: later });
      expect(jobs(s, "summarize_session")).toHaveLength(1);
      s.close();
    });
  });

  describe("the session row", () => {
    it("fills a project only when empty, replaces only a placeholder title", () => {
      const s = freshStore();
      const projectsDir = freshProjectsDir();
      place(projectsDir, SHORT_ID);
      createProject(s, "user", { name: "Demo" });
      linkPath(s, "user", { project: "Demo", path: SHORT_CWD });
      captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now: lastAt });
      const demo = s.db.prepare("select id from project where name = 'Demo'").get() as {
        id: string;
      };
      expect(row(s)?.project_id).toBe(demo.id);

      createProject(s, "user", { name: "Other" });
      const other = s.db.prepare("select id from project where name = 'Other'").get() as {
        id: string;
      };
      s.db.prepare("update session set project_id = ?, title = 'My own title'").run(other.id);
      appendFileSync(
        join(projectsDir, "C--Work-demo-project", `${SHORT_ID}.jsonl`),
        `${JSON.stringify({ type: "custom-title", customTitle: "Renamed in Claude" })}\n`,
      );
      captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now: lastAt });
      expect(row(s)?.project_id).toBe(other.id);
      expect(row(s)?.title).toBe("My own title");
      s.close();
    });
  });
});

describe("upsertCapturedSession", () => {
  it("keeps a recorded last_activity_at when the transcript has none", () => {
    const s = freshStore();
    const base = {
      id: "s1",
      cwd: null,
      sourcePath: null,
      transcriptPath: "transcripts/s1.jsonl",
      transcriptBytes: 10,
      startedAt: null,
      lastActivityAt: null,
      title: null,
      endedAt: null,
      now: new Date("2026-12-03T10:00:00Z"),
    };
    writeTx(s, () => upsertCapturedSession(s, base));
    expect(row(s, "s1")?.title).toBe("Claude Code session");
    expect(row(s, "s1")?.started_at).toBe("2026-12-03T10:00:00.000Z");
    writeTx(s, () =>
      upsertCapturedSession(s, {
        ...base,
        lastActivityAt: "2026-12-03T09:00:00.000Z",
        title: "Real title",
      }),
    );
    expect(row(s, "s1")?.title).toBe("Real title");
    writeTx(s, () => upsertCapturedSession(s, base));
    expect(row(s, "s1")?.last_activity_at).toBe("2026-12-03T09:00:00.000Z");
    s.close();
  });
});

describe("sweep", () => {
  const now = new Date(lastAt.getTime() + 10 * HOUR);

  it("queues a capture for a session Kepler has no row for, and writes last_sweep_at", () => {
    const s = freshStore();
    const projectsDir = freshProjectsDir();
    place(projectsDir, SHORT_ID);
    expect(sweep(s, { now, projectsDir })).toEqual({ queued: 1 });
    expect(jobs(s, "capture_session")).toEqual([
      { payload: JSON.stringify({ sessionId: SHORT_ID }), priority: 30 },
    ]);
    expect(getMeta(s.db, "last_sweep_at")).toBe(now.toISOString());
    s.close();
  });

  it("ignores subfolders, .desktop-released.json files, empty folders and the data folder's own sessions", () => {
    const s = freshStore();
    const projectsDir = freshProjectsDir();
    place(projectsDir, SHORT_ID, { slug: "C--Work-a", cwd: s.dataDir.toUpperCase() });
    // The same, with the data folder written in another case and with a subfolder.
    const nested = join(projectsDir, "C--Work-b", "subagents");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, "x.jsonl"), readFileSync(SHORT));
    mkdirSync(join(projectsDir, "C--Work-c", "memory"), { recursive: true });
    mkdirSync(join(projectsDir, "C--Work-d"), { recursive: true });
    writeFileSync(join(projectsDir, "C--Work-d", "abc.desktop-released.json"), "{}");
    writeFileSync(join(projectsDir, "stray.jsonl"), readFileSync(SHORT));
    expect(sweep(s, { now, projectsDir })).toEqual({ queued: 0 });
    expect(jobs(s, "capture_session")).toEqual([]);
    expect(getMeta(s.db, "last_sweep_at")).toBe(now.toISOString());
    s.close();
  });

  it("copes with a missing projects folder", () => {
    const s = freshStore();
    expect(sweep(s, { now, projectsDir: join(freshDataDir(), "none") })).toEqual({ queued: 0 });
    s.close();
  });

  it("queues again only when something changed or the session went idle", () => {
    const s = freshStore();
    const projectsDir = freshProjectsDir();
    const source = place(projectsDir, SHORT_ID);
    setSince(s, "2026-12-01T00:00:00.000Z");
    // Captured while active (an hour of quiet).
    captureSession(
      s,
      { sessionId: SHORT_ID },
      { projectsDir, now: new Date(lastAt.getTime() + HOUR) },
    );
    s.db.prepare("delete from job").run();
    // Make the file look as it did when captured.
    utimesSync(source, new Date(lastAt.getTime() - 5000), new Date(lastAt.getTime() - 5000));
    // Updated_at is "now": the stored row is newer than the file.
    s.db
      .prepare("update session set updated_at = ?")
      .run(new Date(lastAt.getTime() + HOUR).toISOString());

    // Still within 2 h: nothing to do.
    expect(sweep(s, { now: new Date(lastAt.getTime() + HOUR), projectsDir })).toEqual({
      queued: 0,
    });
    // Idle and not ended: capture to end it.
    expect(sweep(s, { now: new Date(lastAt.getTime() + 3 * HOUR), projectsDir })).toEqual({
      queued: 1,
    });
    s.db.prepare("delete from job").run();

    // The file grew: capture.
    appendFileSync(source, '{"type":"queue-operation"}\n');
    s.db.prepare("update session set ended_at = ?").run(lastAt.toISOString());
    expect(sweep(s, { now: new Date(lastAt.getTime() + 3 * HOUR), projectsDir })).toEqual({
      queued: 1,
    });
    s.db.prepare("delete from job").run();

    // Same size, newer mtime than the row: capture.
    captureSession(
      s,
      { sessionId: SHORT_ID },
      { projectsDir, now: new Date(lastAt.getTime() + 3 * HOUR) },
    );
    s.db.prepare("delete from job").run();
    s.db
      .prepare("update session set updated_at = ?")
      .run(new Date(lastAt.getTime() + HOUR).toISOString());
    utimesSync(
      source,
      new Date(lastAt.getTime() + 2 * HOUR),
      new Date(lastAt.getTime() + 2 * HOUR),
    );
    expect(sweep(s, { now: new Date(lastAt.getTime() + 3 * HOUR), projectsDir })).toEqual({
      queued: 1,
    });
    s.close();
  });

  it("a finished, unchanged session is left alone", () => {
    const s = freshStore();
    const projectsDir = freshProjectsDir();
    place(projectsDir, SHORT_ID);
    captureSession(s, { sessionId: SHORT_ID }, { projectsDir, now });
    s.db.prepare("delete from job").run();
    // updated_at is set by the capture to a real "now" that is later than the file.
    s.db
      .prepare("update session set updated_at = ?")
      .run(new Date(Date.now() + 1000).toISOString());
    expect(sweep(s, { now, projectsDir })).toEqual({ queued: 0 });
    s.close();
  });

  it("records source_path for a known session that has none", () => {
    const s = freshStore();
    const projectsDir = freshProjectsDir();
    const source = place(projectsDir, SHORT_ID);
    const t = new Date().toISOString();
    s.db
      .prepare(
        `insert into session (id, client, cwd, title, started_at, created_at, updated_at)
         values (?, 'claude-code', ?, 'Claude Code session', ?, ?, ?)`,
      )
      .run(SHORT_ID, SHORT_CWD, t, t, t);
    sweep(s, { now, projectsDir });
    expect(row(s)?.source_path).toBe(source);
    s.close();
  });

  it("sweepIfDue runs at most every 15 minutes", () => {
    const s = freshStore();
    const projectsDir = freshProjectsDir();
    expect(sweepIfDue(s, { now, projectsDir })).toEqual({ queued: 0 });
    expect(sweepIfDue(s, { now: new Date(now.getTime() + 14 * 60_000), projectsDir })).toBeNull();
    expect(sweepIfDue(s, { now: new Date(now.getTime() + 15 * 60_000), projectsDir })).toEqual({
      queued: 0,
    });
    s.close();
  });
});
