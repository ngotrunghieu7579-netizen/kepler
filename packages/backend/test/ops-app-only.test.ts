import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import type { Store } from "../src/db/open.js";
import { writeTx } from "../src/db/open.js";
import { KeplerError } from "../src/errors.js";
import { enqueue } from "../src/jobs/queue.js";
import { markClaudeNotReady } from "../src/jobs/state.js";
import { drain } from "../src/jobs/worker.js";
import { linkMemories } from "../src/ops/links.js";
import { forgetMemory, getMemoryDetail, memoryHistory, saveMemory } from "../src/ops/memory.js";
import { saveSessionSummary, writeSessionSummary } from "../src/ops/sessions.js";
import {
  CMD_REASON,
  jobStatus,
  plainReason,
  retryFailedJobs,
  retrySummary,
  setSummariesPaused,
  summarizeAgain,
  UNKNOWN_REASON,
} from "../src/ops-app-only/jobs.js";
import { deleteMemoryForever } from "../src/ops-app-only/memory.js";
import { freshDataDir, freshStore, saved } from "./helpers.js";

const count = (s: ReturnType<typeof freshStore>, sql: string, ...args: unknown[]) =>
  (s.db.prepare(sql).get(...args) as { n: number }).n;

async function mem(s: ReturnType<typeof freshStore>, title: string, body = `${title} body`) {
  return saved(await saveMemory(s, "claude-code", { title, body }));
}

describe("deleteMemoryForever", () => {
  it("deletes an archived memory with its versions, links, FTS row and vector row", async () => {
    const s = freshStore();
    const gone = await mem(s, "Gone", "zebrafish observation");
    const other = await mem(s, "Other");
    linkMemories(s, "claude-code", { from: gone.id, to: other.id, kind: "related" });
    linkMemories(s, "claude-code", { from: other.id, to: gone.id, kind: "derived_from" });
    forgetMemory(s, "user", { id: gone.id });

    const rowid = (
      s.db.prepare("select rowid from memory where id = ?").get(gone.id) as { rowid: number }
    ).rowid;
    s.db
      .prepare("insert into memory_vec (rowid, embedding) values (?, ?)")
      .run(BigInt(rowid), Buffer.from(new Float32Array(384).fill(0.1).buffer));
    const ftsHits = () =>
      count(s, "select count(*) as n from memory_fts where memory_fts match 'zebrafish'");
    // The checks below only mean something if the rows are there first.
    expect(ftsHits()).toBe(1);
    expect(count(s, "select count(*) as n from memory_vec where rowid = ?", BigInt(rowid))).toBe(1);
    expect(count(s, "select count(*) as n from memory_version where memory_id = ?", gone.id)).toBe(
      2,
    );

    expect(deleteMemoryForever(s, { id: gone.id })).toEqual({ id: gone.id });

    expect(count(s, "select count(*) as n from memory where id = ?", gone.id)).toBe(0);
    expect(count(s, "select count(*) as n from memory_version where memory_id = ?", gone.id)).toBe(
      0,
    );
    expect(
      count(s, "select count(*) as n from link where from_id = ? or to_id = ?", gone.id, gone.id),
    ).toBe(0);
    expect(ftsHits()).toBe(0);
    expect(count(s, "select count(*) as n from memory_vec where rowid = ?", BigInt(rowid))).toBe(0);
    // The other memory is untouched, and the app is told through the change log.
    expect(getMemoryDetail(s, "user", { id: other.id }).links).toEqual([]);
    expect(
      count(s, "select count(*) as n from change_log where tbl = 'memory' and op = 'delete'"),
    ).toBe(1);
    s.close();
  });

  it("clears the summary pointer of the session whose summary it was", async () => {
    const s = freshStore();
    const m = await mem(s, "Summary");
    const now = new Date().toISOString();
    s.db
      .prepare(
        "insert into session (id, client, title, started_at, summary_memory_id, created_at, updated_at) values ('sess1', 'claude-code', 'Chat', ?, ?, ?, ?)",
      )
      .run(now, m.id, now, now);
    forgetMemory(s, "user", { id: m.id });
    deleteMemoryForever(s, { id: m.id });
    expect(s.db.prepare("select summary_memory_id from session where id = 'sess1'").get()).toEqual({
      summary_memory_id: null,
    });
    s.close();
  });

  it("refuses a memory that isn't archived", async () => {
    const s = freshStore();
    const m = await mem(s, "Live");
    let error: unknown;
    try {
      deleteMemoryForever(s, { id: m.id });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(KeplerError);
    expect((error as KeplerError).code).toBe("not_archived");
    expect(count(s, "select count(*) as n from memory where id = ?", m.id)).toBe(1);
    s.close();
  });

  it("refuses an id that does not exist", () => {
    const s = freshStore();
    expect(() => deleteMemoryForever(s, { id: "nope" })).toThrow(KeplerError);
    s.close();
  });
});

/**
 * Files under src/mcp or src/cli that may import ops-app-only. Empty today: the MCP server
 * must never reach app-only operations, and no CLI command needs them yet. Add a path
 * (relative to src/, with forward slashes) when a CLI command genuinely does.
 */
const MAY_IMPORT_APP_ONLY: readonly string[] = [];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? sourceFiles(p) : /\.(ts|tsx|js|mjs)$/.test(name) ? [p] : [];
  });
}

describe("app-only operations stay out of reach", () => {
  it("mcp never imports ops-app-only", () => {
    const src = join(import.meta.dirname, "..", "src");
    const files = [...sourceFiles(join(src, "mcp")), ...sourceFiles(join(src, "cli"))];
    expect(files.length).toBeGreaterThan(0);
    // Static imports, re-exports, dynamic import() and require all name the folder in a string.
    const offenders = files
      .filter((f) => !MAY_IMPORT_APP_ONLY.includes(relative(src, f).replaceAll("\\", "/")))
      .filter((f) => /ops-app-only/.test(readFileSync(f, "utf8")));
    expect(offenders.map((f) => relative(src, f))).toEqual([]);
  });
});

const HOUR = 3_600_000;
/** Claude's config folders inside a temp folder, so a status check never reads the real ones. */
const ISOLATED = (() => {
  const root = freshDataDir();
  return {
    KEPLER_CLAUDE_HOME: join(root, ".claude"),
    KEPLER_DESKTOP_CONFIG: join(root, "desktop.json"),
  };
})();

interface JobRow {
  kind: string;
  status: string;
  attempts: number;
  priority: number;
  run_after: string;
  last_error: string | null;
  payload: string;
}
const jobRows = (s: Store) =>
  s.db.prepare("select * from job order by id").all() as unknown as JobRow[];
const clearJobs = (s: Store) => writeTx(s, () => s.db.prepare("delete from job").run());
const failAll = (s: Store) =>
  writeTx(s, () =>
    s.db.prepare("update job set status = 'failed', attempts = 5, last_error = 'boom'").run(),
  );

/** A Claude Code style session: a transcript copy that the summary covers up to `summarized` bytes. */
function transcribed(s: Store, opts: { summarized?: number; bytes?: number } = {}) {
  const { session } = saveSessionSummary(s, "claude-desktop", { title: "A chat", summary: "Text" });
  writeTx(s, () =>
    s.db
      .prepare(
        "update session set transcript_path = 'transcripts/x.jsonl', transcript_bytes = ?, summarized_bytes = ? where id = ?",
      )
      .run(opts.bytes ?? 100, opts.summarized ?? 100, session.id),
  );
  clearJobs(s);
  return session;
}

describe("retryFailedJobs", () => {
  it("re-queues failed jobs with attempts reset", () => {
    const s = freshStore();
    clearJobs(s);
    enqueue(s.db, "embed_memory", { id: "m1" });
    enqueue(s.db, "summarize_session", { sessionId: "s1" });
    enqueue(s.db, "capture_session", { sessionId: "s2" });
    failAll(s);
    writeTx(s, () =>
      s.db.prepare("update job set status = 'done' where kind = 'capture_session'").run(),
    );

    expect(retryFailedJobs(s)).toBe(2);
    const rows = jobRows(s);
    expect(rows.map((r) => r.status)).toEqual(["queued", "queued", "done"]);
    expect(rows.slice(0, 2).map((r) => [r.attempts, r.last_error])).toEqual([
      [0, null],
      [0, null],
    ]);
    expect(Date.parse(rows[0]?.run_after as string)).toBeLessThanOrEqual(Date.now());
    expect(retryFailedJobs(s)).toBe(0);
    s.close();
  });
});

describe("paused summaries", () => {
  it("are skipped by drain but embeds still run", async () => {
    const s = freshStore();
    clearJobs(s);
    enqueue(s.db, "embed_memory", { id: "m1" });
    enqueue(s.db, "summarize_session", { sessionId: "s1" });
    const handlers = {
      embed_memory: async () => "done" as const,
      summarize_session: async () => "done" as const,
    };

    setSummariesPaused(s, true);
    expect(jobStatus(s, { env: ISOLATED }).paused).toBe(true);
    const first = await drain({ store: s, handlers, holder: "a" });
    expect(first.done).toBe(1);
    expect(jobRows(s).map((r) => [r.kind, r.status])).toEqual([
      ["embed_memory", "done"],
      ["summarize_session", "queued"],
    ]);

    setSummariesPaused(s, false);
    expect(jobStatus(s, { env: ISOLATED }).paused).toBe(false);
    const second = await drain({ store: s, handlers, holder: "a" });
    expect(second.done).toBe(1);
    expect(jobRows(s).map((r) => r.status)).toEqual(["done", "done"]);
    s.close();
  });
});

describe("summarizeAgain", () => {
  it("queues a summary at priority 20 for a summarized session, and the old text stays in history", () => {
    const s = freshStore();
    const session = transcribed(s);
    summarizeAgain(s, { session_id: session.id });

    const [job] = jobRows(s);
    expect(job).toMatchObject({ kind: "summarize_session", status: "queued", priority: 20 });
    expect(JSON.parse(job?.payload as string)).toEqual({ sessionId: session.id });
    // The summarizer skips a session whose summary reaches the end of its transcript.
    const row = s.db.prepare("select summarized_bytes from session where id = ?").get(session.id);
    expect(row).toEqual({ summarized_bytes: 0 });

    // What the summarizer then does keeps the first summary as version 1.
    const { summary } = writeSessionSummary(s, "summarizer", {
      sessionId: session.id,
      title: "A chat",
      summary: "New text",
    });
    const versions = memoryHistory(s, "user", { id: summary.id });
    expect(versions.map((v) => v.body)).toContain("Text");
    expect(versions).toHaveLength(2);
    s.close();
  });

  it("refuses a session with no transcript, and one that does not exist", () => {
    const s = freshStore();
    const { session } = saveSessionSummary(s, "claude-desktop", { title: "T", summary: "S" });
    expect(() => summarizeAgain(s, { session_id: session.id })).toThrow(/no transcript/);
    expect(() => summarizeAgain(s, { session_id: "nope" })).toThrow(KeplerError);
    s.close();
  });
});

describe("retrySummary", () => {
  it("re-queues the failed job with attempts reset, and queues one when there is none", () => {
    const s = freshStore();
    const session = transcribed(s, { summarized: 0 });
    retrySummary(s, { session_id: session.id });
    expect(jobRows(s).map((r) => r.status)).toEqual(["queued"]);

    failAll(s);
    retrySummary(s, { session_id: session.id });
    const rows = jobRows(s);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "queued", attempts: 0, last_error: null });
    s.close();
  });

  it("leaves the failed jobs of other sessions alone", () => {
    const s = freshStore();
    const a = transcribed(s, { summarized: 0 });
    const b = transcribed(s, { summarized: 0 });
    enqueue(s.db, "summarize_session", { sessionId: a.id });
    enqueue(s.db, "summarize_session", { sessionId: b.id });
    failAll(s);
    retrySummary(s, { session_id: a.id });
    expect(jobRows(s).map((r) => r.status)).toEqual(["queued", "failed"]);
    s.close();
  });

  it("makes a summary that waits for Claude due now", () => {
    const s = freshStore();
    const session = transcribed(s, { summarized: 0 });
    const later = new Date(Date.now() + 6 * HOUR);
    enqueue(
      s.db,
      "summarize_session",
      { sessionId: session.id },
      { runAfter: later.toISOString() },
    );
    writeTx(s, () => markClaudeNotReady(s.db, later));
    expect(jobStatus(s, { env: ISOLATED }).waitingForClaude).toBe(1);

    retrySummary(s, { session_id: session.id });
    expect(Date.parse(jobRows(s)[0]?.run_after as string)).toBeLessThanOrEqual(Date.now());
    expect(jobStatus(s, { env: ISOLATED }).waitingForClaude).toBe(0);
    s.close();
  });
});

describe("jobStatus", () => {
  it("counts sessions waiting for Claude separately", () => {
    const s = freshStore();
    clearJobs(s);
    const later = new Date(Date.now() + 6 * HOUR);
    enqueue(s.db, "summarize_session", { sessionId: "a" }, { runAfter: later.toISOString() });
    enqueue(s.db, "summarize_session", { sessionId: "b" });
    enqueue(s.db, "embed_memory", { id: "m" });
    enqueue(s.db, "capture_session", { sessionId: "c" });
    failAll(s);
    enqueue(s.db, "embed_doc", { id: "d" });

    // Nothing says Claude is not ready: everything queued is just waiting.
    expect(jobStatus(s, { env: ISOLATED })).toMatchObject({
      waiting: 1,
      running: 0,
      failed: 4,
      waitingForClaude: 0,
    });
    clearJobs(s);
    enqueue(s.db, "summarize_session", { sessionId: "a" }, { runAfter: later.toISOString() });
    enqueue(s.db, "summarize_session", { sessionId: "b" });
    enqueue(s.db, "embed_memory", { id: "m" });
    writeTx(s, () => markClaudeNotReady(s.db, later));
    expect(jobStatus(s, { env: ISOLATED })).toMatchObject({
      waiting: 1,
      waitingForClaude: 2,
      failed: 0,
    });

    // The mark runs out: the summaries are just queued again.
    const afterwards = new Date(later.getTime() + 1000);
    expect(jobStatus(s, { env: ISOLATED, now: afterwards })).toMatchObject({
      waiting: 3,
      waitingForClaude: 0,
    });
    s.close();
  });

  it("counts a running job only while a worker holds the lease", () => {
    const s = freshStore();
    clearJobs(s);
    enqueue(s.db, "embed_memory", { id: "m" });
    writeTx(s, () => s.db.prepare("update job set status = 'running'").run());
    expect(jobStatus(s, { env: ISOLATED })).toMatchObject({ running: 0, waiting: 1 });
    writeTx(s, () =>
      s.db
        .prepare("insert into lease (name, holder, expires_at) values ('worker', 'w', ?)")
        .run(new Date(Date.now() + HOUR).toISOString()),
    );
    expect(jobStatus(s, { env: ISOLATED })).toMatchObject({ running: 1, waiting: 0 });
    s.close();
  });

  it("says why jobs failed: distinct first lines, newest first, with counts (G-17)", () => {
    const s = freshStore();
    clearJobs(s);
    for (const id of ["a", "b", "c"]) enqueue(s.db, "embed_memory", { id });
    const fail = (id: string, error: string, at: string) =>
      writeTx(s, () =>
        s.db
          .prepare(
            "update job set status = 'failed', last_error = ?, updated_at = ? where json_extract(payload, '$.id') = ?",
          )
          .run(error, at, id),
      );
    fail("a", "Claude Code is a .cmd install.\nat run (x.js:1)", "2026-12-08T10:00:00.000Z");
    fail("b", "Claude Code is a .cmd install.\nat run (x.js:2)", "2026-12-08T10:05:00.000Z");
    fail("c", `${"x".repeat(300)}`, "2026-12-08T11:00:00.000Z");
    const status = jobStatus(s, { env: ISOLATED });
    expect(status.failed).toBe(3);
    expect(status.failedReasons).toEqual([
      { reason: UNKNOWN_REASON, count: 1 },
      { reason: CMD_REASON, count: 2 },
    ]);
    s.close();
  });

  it("says each known failure in one plain sentence, and never the raw error (G-17, review)", () => {
    const raw = [
      "claude is installed as a .cmd shim; set summarizer.claudePath in config.json to claude.exe",
      "claude timed out after 600000 ms and was stopped",
      "claude exited with 1 and no JSON: Error: something at x.js:1",
      "claude printed JSON that is not a result object",
      "summarizer saved nothing",
      "could not start claude: spawn EACCES",
      "Transcript not found for session 1234.",
      String.raw`Transcript is empty: C:\Users\me\.claude\projects\x\1234.jsonl`,
      "Transcript has no readable lines: 1234.jsonl",
      String.raw`Could not read the transcript C:\x.jsonl: EBUSY`,
      "summarize_session job has no sessionId.",
      "getaddrinfo ENOTFOUND api.anthropic.com",
      "SQLITE_FULL: database or disk is full",
      String.raw`Load model from C:\Kepler\models\x\onnx\model_quantized.onnx failed: file doesn't exist`,
      "TypeError: Cannot read properties of undefined (reading 'x')",
    ];
    const reasons = raw.map((r) => plainReason(r));
    for (const [i, reason] of reasons.entries()) {
      // One line, starting with a capital and ending with a full stop.
      expect(reason, raw[i]).toMatch(/^[A-Z][^\n]*\.$/);
      expect(reason, raw[i]).not.toMatch(
        /claudePath|ENOTFOUND|SQLITE|EACCES|EBUSY|\.jsonl|\\|sessionId|JSON|TypeError|\d{4,}/,
      );
    }
    // Different kinds read differently; unknown ones share the fallback.
    // (Both "no JSON" forms mean the same to a person: Claude wrote no summary.)
    expect(reasons[2]).toBe(reasons[3]);
    expect(new Set([0, 1, 2, 4, 5, 6, 11, 12, 13, 14].map((i) => reasons[i])).size).toBe(10);
    expect(reasons.at(-1)).toBe(UNKNOWN_REASON);
    expect(plainReason(null)).toBe(UNKNOWN_REASON);
  });

  it("doesn't blame the search model for Claude's own model errors (fix round 2)", () => {
    const searchModel = plainReason(
      String.raw`Load model from C:\Kepler\models\x\onnx\model_quantized.onnx failed`,
    );
    expect(searchModel).toMatch(/search model/);
    for (const claude of [
      "There's an issue with the selected model (claude-haiku-4-5). It may not exist or you may not have access to it. Run /model to pick a different model.",
      "API Error: 404 model: claude-haiku-9 not found",
      "The model is overloaded. Try again later.",
    ]) {
      expect(plainReason(claude), claude).not.toBe(searchModel);
      expect(plainReason(claude), claude).not.toMatch(/search model/);
    }
  });
});

describe("jobStatus: Claude connections", () => {
  /** Temp paths for Claude's config: `.claude.json` sits beside the claude home, inside this folder. */
  function claudeEnv() {
    const root = freshDataDir();
    const home = join(root, ".claude");
    mkdirSync(home, { recursive: true });
    return {
      root,
      home,
      env: { KEPLER_CLAUDE_HOME: home, KEPLER_DESKTOP_CONFIG: join(root, "desktop.json") },
    };
  }
  /** A frozen copy folder with its kepler.js, as `kepler connect` makes. */
  function copy(s: Store, stamp: string): string {
    const keplerJs = join(s.dataDir, "app", `${stamp}-abc1234`, "dist", "kepler.js");
    mkdirSync(join(keplerJs, ".."), { recursive: true });
    writeFileSync(keplerJs, "");
    return keplerJs;
  }
  const hookGroup = (keplerJs: string, sub: string) => ({
    matcher: "",
    hooks: [{ type: "command", command: `"node" "${keplerJs}" hook ${sub}` }],
  });
  const mcpEntry = (keplerJs: string) => ({
    type: "stdio",
    command: "node",
    args: [keplerJs, "mcp"],
    env: {},
  });
  /** Kepler's plugin as Claude Code keeps it installed: its record, its cached copy, and turned on. */
  function connectCode(c: ReturnType<typeof claudeEnv>, keplerJs: string) {
    const installPath = join(c.home, "plugins", "cache", "kepler", "kepler", "1.0.1");
    mkdirSync(join(installPath, "hooks"), { recursive: true });
    writeFileSync(
      join(installPath, ".mcp.json"),
      JSON.stringify({ mcpServers: { kepler: mcpEntry(keplerJs) } }),
    );
    writeFileSync(
      join(installPath, "hooks", "hooks.json"),
      JSON.stringify({
        hooks: {
          SessionStart: [hookGroup(keplerJs, "session-start")],
          SessionEnd: [hookGroup(keplerJs, "session-end")],
          Stop: [hookGroup(keplerJs, "stop")],
          PostToolUse: [hookGroup(keplerJs, "progress")],
        },
      }),
    );
    writeFileSync(
      join(c.home, "plugins", "installed_plugins.json"),
      JSON.stringify({
        version: 2,
        plugins: { "kepler@kepler": [{ scope: "user", installPath, version: "1.0.1" }] },
      }),
    );
    writeFileSync(
      join(c.home, "settings.json"),
      JSON.stringify({ enabledPlugins: { "kepler@kepler": true } }),
    );
  }
  /** What Kepler wrote before it was a plugin: hooks in settings.json and a `kepler` MCP entry. */
  function connectCodeBeforePlugin(c: ReturnType<typeof claudeEnv>, keplerJs: string) {
    const settingsPath = join(c.home, "settings.json");
    const settings = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, "utf8")) : {};
    writeFileSync(
      settingsPath,
      JSON.stringify({
        ...settings,
        hooks: {
          SessionStart: [hookGroup(keplerJs, "session-start")],
          SessionEnd: [hookGroup(keplerJs, "session-end")],
        },
      }),
    );
    writeFileSync(
      join(c.home, ".claude.json"),
      JSON.stringify({ mcpServers: { kepler: mcpEntry(keplerJs) } }),
    );
  }
  const connectDesktop = (c: ReturnType<typeof claudeEnv>, keplerJs: string) =>
    writeFileSync(
      c.env.KEPLER_DESKTOP_CONFIG,
      JSON.stringify({
        mcpServers: {
          other: { command: "x" },
          kepler: { command: "node", args: [keplerJs, "mcp"] },
        },
      }),
    );

  it("says not_connected when neither client has Kepler", () => {
    const s = freshStore();
    const c = claudeEnv();
    expect(jobStatus(s, { env: c.env })).toMatchObject({
      claudeCode: "not_connected",
      claudeDesktop: "not_connected",
    });
    writeFileSync(c.env.KEPLER_DESKTOP_CONFIG, JSON.stringify({ mcpServers: { other: {} } }));
    expect(jobStatus(s, { env: c.env }).claudeDesktop).toBe("not_connected");
    s.close();
  });

  // Several Desktop configs (MSIX, plain) exist only on Windows.
  it.runIf(process.platform === "win32")(
    "reads only the newest Claude Desktop config: an older one with Memento's entry does not count",
    () => {
      const s = freshStore();
      const root = freshDataDir();
      const keplerJs = copy(s, "20261201-100000");
      const write = (path: string, config: object, mtime: number) => {
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(path, JSON.stringify(config));
        utimesSync(path, mtime, mtime);
      };
      const env = {
        KEPLER_CLAUDE_HOME: join(root, "claude"),
        LOCALAPPDATA: join(root, "local"),
        APPDATA: join(root, "roaming"),
      };
      const msix = join(
        env.LOCALAPPDATA,
        "Claude-Data",
        "claude_abc",
        "claude_desktop_config.json",
      );
      const classic = join(env.APPDATA, "Claude", "claude_desktop_config.json");
      const withKepler = { mcpServers: { kepler: { command: "node", args: [keplerJs, "mcp"] } } };
      write(classic, withKepler, 1_000_000);
      write(msix, { mcpServers: {} }, 2_000_000); // newer, no Memento: this is the one Desktop reads
      expect(jobStatus(s, { env }).claudeDesktop).toBe("not_connected");
      write(msix, withKepler, 3_000_000);
      expect(jobStatus(s, { env }).claudeDesktop).toBe("connected");
      s.close();
    },
  );

  it("says connected when the entries point at the newest copy", () => {
    const s = freshStore();
    const c = claudeEnv();
    copy(s, "20261101-100000");
    const newest = copy(s, "20261201-100000");
    connectCode(c, newest);
    connectDesktop(c, newest);
    expect(jobStatus(s, { env: c.env })).toMatchObject({
      claudeCode: "connected",
      claudeDesktop: "connected",
    });
    s.close();
  });

  it("says out_of_date for an older copy, a missing file, or a setup from before the plugin", () => {
    const s = freshStore();
    const c = claudeEnv();
    const old = copy(s, "20261101-100000");
    const newest = copy(s, "20261201-100000");
    connectCode(c, old);
    connectDesktop(c, old);
    expect(jobStatus(s, { env: c.env })).toMatchObject({
      claudeCode: "out_of_date",
      claudeDesktop: "out_of_date",
    });

    connectCode(c, join(s.dataDir, "app", "20261301-000000-gone", "dist", "kepler.js"));
    expect(jobStatus(s, { env: c.env }).claudeCode).toBe("out_of_date");

    // Before the plugin, even pointing at the newest copy: Reconnect moves it into the plugin.
    rmSync(join(c.home, "plugins"), { recursive: true });
    connectCodeBeforePlugin(c, newest);
    expect(jobStatus(s, { env: c.env }).claudeCode).toBe("out_of_date");
    // Both at once: the old entries would run Kepler twice.
    connectCode(c, newest);
    connectCodeBeforePlugin(c, newest);
    expect(jobStatus(s, { env: c.env }).claudeCode).toBe("out_of_date");
    s.close();
  });

  describe("in the installed app (R32)", () => {
    /** The installed app's own kepler.js, as `resources\kepler\kepler.js` beside Kepler.exe. */
    function installed(): string {
      const keplerJs = join(
        freshDataDir(),
        "Programs",
        "Memento",
        "resources",
        "kepler",
        "kepler.js",
      );
      mkdirSync(join(keplerJs, ".."), { recursive: true });
      writeFileSync(keplerJs, "");
      return keplerJs;
    }

    it("a config that points anywhere but the installed kepler.js needs reconnecting, even the newest frozen copy", () => {
      const s = freshStore();
      const c = claudeEnv();
      const app = installed();
      const frozen = copy(s, "20261201-100000");
      connectCode(c, frozen);
      connectDesktop(c, frozen);
      // A development build keeps its rule: the newest frozen copy is current.
      expect(jobStatus(s, { env: c.env })).toMatchObject({
        claudeCode: "connected",
        claudeDesktop: "connected",
      });
      expect(jobStatus(s, { env: c.env, installedKeplerJs: app })).toMatchObject({
        claudeCode: "out_of_date",
        claudeDesktop: "out_of_date",
      });
      s.close();
    });

    it("the installed kepler.js is connected, written in another case or with forward slashes", () => {
      const s = freshStore();
      const c = claudeEnv();
      const app = installed();
      connectCode(c, app);
      connectDesktop(c, app);
      expect(jobStatus(s, { env: c.env, installedKeplerJs: app })).toMatchObject({
        claudeCode: "connected",
        claudeDesktop: "connected",
      });
      if (process.platform === "win32") {
        const spelled = app.toUpperCase().replaceAll("\\", "/");
        connectDesktop(c, spelled);
        expect(jobStatus(s, { env: c.env, installedKeplerJs: app }).claudeDesktop).toBe(
          "connected",
        );
      }
      // Only the MCP entry still at a frozen copy: Claude Code needs reconnecting.
      writeFileSync(
        join(c.home, ".claude.json"),
        JSON.stringify({
          mcpServers: { kepler: { command: "x", args: [copy(s, "20261201-100000"), "mcp"] } },
        }),
      );
      expect(jobStatus(s, { env: c.env, installedKeplerJs: app }).claudeCode).toBe("out_of_date");
      s.close();
    });
  });
});
