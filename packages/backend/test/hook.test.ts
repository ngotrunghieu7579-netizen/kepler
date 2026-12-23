import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { setMeta } from "../src/db/meta.js";
import { openStore, type Store, writeTx } from "../src/db/open.js";
import { guessProject } from "../src/db/project-guess.js";
import { recordSessionStart } from "../src/db/session-writes.js";
import { sessionStart } from "../src/hook/session-start.js";
import { ignorePath, linkPath } from "../src/ops/folders.js";
import { saveMemory, saveMemoryRow } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import { saveSessionSummary, writeSessionSummary } from "../src/ops/sessions.js";
import { runKepler } from "./cli.js";
import { fastestOf, freshDataDir } from "./helpers.js";

const sessionStartInput = (cwd: string) =>
  JSON.stringify({
    session_id: "abc123",
    transcript_path: "C:\nowhereabc123.jsonl",
    cwd,
    hook_event_name: "SessionStart",
    source: "startup",
  });

describe("kepler hook session-start", () => {
  it("prints a briefing listing the newest pinned general memories", async () => {
    const dir = freshDataDir();
    const store = openStore({ dataDir: dir });
    for (let i = 1; i <= 17; i++) {
      await saveMemory(store, "claude-desktop", {
        title: `Memory ${i}`,
        body: `Body ${i}`,
        pinned: true,
      });
    }
    await saveMemory(store, "claude-desktop", { title: "Unpinned one", body: "Not pinned" });
    store.close();

    const r = runKepler(["hook", "session-start"], { dataDir: dir, stdin: sessionStartInput(dir) });
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
    for (let n = 17; n >= 3; n--) expect(r.stdout).toContain(`Memory ${n} (id `);
    expect(r.stdout).not.toContain("Memory 2 (id");
    expect(r.stdout).not.toContain("Memory 1 (id");
    expect(r.stdout).not.toContain("Unpinned one");
    expect(r.stdout).toContain("memory_search");
  });

  it("says so when there are no memories yet", () => {
    const dir = freshDataDir();
    const r = runKepler(["hook", "session-start"], { dataDir: dir, stdin: sessionStartInput(dir) });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Nothing saved in Memento yet.");
  });

  it("still briefs when stdin isn't valid JSON", () => {
    const dir = freshDataDir();
    const r = runKepler(["hook", "session-start"], { dataDir: dir, stdin: "not json" });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Memento");
  });
});

describe("kepler worker --drain", () => {
  it("claims nothing yet and exits 0", () => {
    const r = runKepler(["worker", "--drain"], { dataDir: freshDataDir() });
    expect(r.code).toBe(0);
  });
});

describe("the daily backup without the window (G-4)", () => {
  const dbs = (dir: string) =>
    existsSync(join(dir, "backups"))
      ? readdirSync(join(dir, "backups")).filter((n) => n.endsWith(".db"))
      : [];

  it("is made by `kepler worker --drain`, once a day", () => {
    const dir = freshDataDir();
    expect(runKepler(["worker", "--drain"], { dataDir: dir }).code).toBe(0);
    expect(dbs(dir)).toHaveLength(1);
    runKepler(["worker", "--drain"], { dataDir: dir });
    expect(dbs(dir)).toHaveLength(1);
  });

  it("is not made when daily backups are off", () => {
    const dir = freshDataDir();
    writeFileSync(join(dir, "config.json"), JSON.stringify({ backups: { daily: false } }));
    runKepler(["worker", "--drain"], { dataDir: dir });
    expect(dbs(dir)).toHaveLength(0);
  });
});

describe("kepler", () => {
  it("rejects an unknown command", () => {
    const r = runKepler(["frobnicate"], { dataDir: freshDataDir() });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("Usage: kepler");
  });
});

describe("kepler in a dev checkout (final review, Important 2)", () => {
  it("defaults to the repo's .dev-data, never the real Kepler folder, when KEPLER_DATA_DIR is unset", async () => {
    const { spawnSync } = await import("node:child_process");
    const { existsSync, mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { KEPLER_JS } = await import("./cli.js");
    const fakeHome = mkdtempSync(join(tmpdir(), "kepler-home-"));
    const env: NodeJS.ProcessEnv = { ...process.env, USERPROFILE: fakeHome, HOME: fakeHome };
    delete env.KEPLER_DATA_DIR;
    const r = spawnSync(process.execPath, [KEPLER_JS, "doctor"], { env, encoding: "utf8" });
    expect(r.status).toBe(0);
    const repo = join(KEPLER_JS, "..", "..", "..", "..");
    expect(r.stdout).toContain(`Data folder:  ${join(repo, ".dev-data")}`);
    expect(existsSync(join(fakeHome, "Kepler"))).toBe(false);
  });
});

// ---- Milestone 2, task 5: the hook records the session, guesses projects and briefs by source ----

const startInput = (o: { id?: string | null; cwd?: string; source?: string; path?: string }) =>
  JSON.stringify({
    ...(o.id === null ? {} : { session_id: o.id ?? "sess-1" }),
    transcript_path: o.path ?? "C:\\nowhere\\sess.jsonl",
    cwd: o.cwd,
    hook_event_name: "SessionStart",
    source: o.source ?? "startup",
  });

interface SessionRowForTest {
  id: string;
  client: string;
  project_id: string | null;
  cwd: string | null;
  title: string;
  source_path: string | null;
  last_activity_at: string | null;
}
const sessionRows = (dir: string): SessionRowForTest[] => {
  const s = openStore({ dataDir: dir });
  try {
    return s.db.prepare("select * from session order by rowid").all() as SessionRowForTest[];
  } finally {
    s.close();
  }
};
const realFolder = (): string => mkdtempSync(join(tmpdir(), "kepler-proj-"));

describe("session-start: recording and matching", () => {
  it("a linked folder gives the session its project, and the briefing names the project and the session id", () => {
    const dir = freshDataDir();
    const folder = realFolder();
    const sub = join(folder, "src");
    mkdirSync(sub);
    const s = openStore({ dataDir: dir });
    createProject(s, "user", { name: "Atlas" });
    linkPath(s, "user", { project: "Atlas", path: folder });
    s.close();

    const r = runKepler(["hook", "session-start"], {
      dataDir: dir,
      stdin: startInput({ id: "sess-linked", cwd: sub }),
    });
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("## Project: Atlas");
    expect(r.stdout).not.toContain("probably");
    expect(r.stdout).toContain("This session: id sess-linked");
    const rows = sessionRows(dir);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "sess-linked",
      client: "claude-code",
      cwd: sub,
      source_path: "C:\\nowhere\\sess.jsonl",
    });
    expect(rows[0]?.project_id).not.toBeNull();
    expect(rows[0]?.title).toBe(`Claude Code in ${basename(sub)}`);
    expect(rows[0]?.last_activity_at).not.toBeNull();
  });

  it("a relative path still prints a briefing, with no project and no guess", () => {
    const dir = freshDataDir();
    const s = openStore({ dataDir: dir });
    createProject(s, "user", { name: "Atlas" });
    s.close();
    const r = runKepler(["hook", "session-start"], {
      dataDir: dir,
      stdin: startInput({ id: "sess-rel", cwd: "atlas\\site" }),
    });
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("# Memento briefing");
    expect(r.stdout).not.toContain("probably");
    expect(r.stdout).not.toContain("Ask the user once");
    expect(sessionRows(dir).map((x) => [x.id, x.project_id])).toEqual([["sess-rel", null]]);
  });

  it("an ignored folder gives no project and no guess, even when a project name matches", () => {
    const dir = freshDataDir();
    const folder = join(realFolder(), "memory-app-dev");
    mkdirSync(folder);
    const s = openStore({ dataDir: dir });
    createProject(s, "user", { name: "Memory app" });
    ignorePath(s, "user", { path: folder });
    s.close();
    const r = runKepler(["hook", "session-start"], {
      dataDir: dir,
      stdin: startInput({ cwd: folder }),
    });
    expect(r.stdout).toContain("# Memento briefing");
    expect(r.stdout).not.toContain("probably");
    expect(r.stdout).not.toContain("Ask the user once");
    expect(sessionRows(dir)[0]?.project_id).toBeNull();
  });

  it("the folder memory-app-dev guesses the Memory app project, marks it, and asks once", () => {
    const dir = freshDataDir();
    const folder = "C:\\work\\memory-app-dev";
    const s = openStore({ dataDir: dir });
    createProject(s, "user", { name: "Memory app" });
    createProject(s, "user", { name: "Atlas" });
    s.close();
    const r = runKepler(["hook", "session-start"], {
      dataDir: dir,
      stdin: startInput({ cwd: folder }),
    });
    expect(r.stdout).toContain("## Project: Memory app (probably; not linked yet)");
    expect(r.stdout).toContain(
      `Ask the user once whether ${folder} belongs to Memory app. Then call \`project_link_path\`, or \`project_create\` and link, or \`project_ignore_path\` if it isn't a project.`,
    );
    expect(sessionRows(dir)[0]?.project_id).toBeNull(); // a guess is not a link
  });

  it("starts nothing and writes nothing when KEPLER_SUMMARIZER=1", () => {
    const dir = freshDataDir();
    const r = runKepler(["hook", "session-start"], {
      dataDir: dir,
      stdin: startInput({ cwd: dir }),
      env: { KEPLER_SUMMARIZER: "1" },
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe("");
    expect(existsSync(join(dir, "kepler.db"))).toBe(false);
  });

  it("says Memento could not read its store when the database is broken", () => {
    const dir = freshDataDir();
    writeFileSync(join(dir, "kepler.db"), "this is not a database, only text");
    const r = runKepler(["hook", "session-start"], {
      dataDir: dir,
      stdin: startInput({ cwd: dir }),
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("# Memento briefing\n\nMemento could not read its store just now.");
    expect(r.stdout).not.toContain("Kepler could not");
  });

  it("still briefs, without recording, when the session id is missing", () => {
    const dir = freshDataDir();
    const r = runKepler(["hook", "session-start"], {
      dataDir: dir,
      stdin: startInput({ id: null, cwd: dir }),
    });
    expect(r.stdout).toContain("# Memento briefing");
    expect(r.stdout).not.toContain("This session:");
    expect(sessionRows(dir)).toEqual([]);
  });
});

describe("session-start: the briefing by source (decision 9)", () => {
  const run = (dir: string, id: string, source: string) =>
    runKepler(["hook", "session-start"], {
      dataDir: dir,
      stdin: startInput({ id, cwd: dir, source }),
    });

  it("resume with nothing new prints nothing; with a new memory it prints a short note", async () => {
    const dir = freshDataDir();
    expect(run(dir, "s1", "startup").stdout).toContain("## Using Memento");
    const quiet = run(dir, "s1", "resume");
    expect(quiet.code).toBe(0);
    expect(quiet.stdout).toBe("");

    const s = openStore({ dataDir: dir });
    await saveMemory(s, "claude-desktop", { title: "Fresh decision", body: "Use sqlite." });
    saveSessionSummary(s, "claude-desktop", { title: "Planning chat", summary: "We planned." });
    s.close();

    const note = run(dir, "s1", "resume");
    expect(note.stdout).toContain("Fresh decision");
    expect(note.stdout).toContain("Planning chat");
    expect(note.stdout).not.toContain("## Using Memento");
    expect(note.stdout.length).toBeLessThan(1_500);
    expect(run(dir, "s1", "resume").stdout).toBe(""); // the note moves the marker forward
  });

  it("resume or fork with no previous row is treated as a startup", () => {
    const dir = freshDataDir();
    for (const [id, source] of [
      ["new-a", "resume"],
      ["new-b", "fork"],
    ] as const) {
      const r = run(dir, id, source);
      expect(r.stdout).toContain("## Using Memento");
      expect(r.stdout).toContain(`This session: id ${id}`);
    }
  });

  it("compact, clear and an unknown source give the full briefing", () => {
    const dir = freshDataDir();
    run(dir, "s2", "startup");
    for (const source of ["compact", "clear", "something-new"]) {
      expect(run(dir, "s2", source).stdout).toContain("## Using Memento");
    }
  });
});

describe("session-start: the light kick", () => {
  const marker = (dir: string) => join(dir, "logs", "worker-spike.log");
  const spike = { KEPLER_SPIKE_WORKER_SLEEP_MS: "200" };
  async function waitFor(check: () => boolean, ms: number): Promise<boolean> {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (check()) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return check();
  }

  it("starts the worker when no sweep has been recorded", async () => {
    const dir = freshDataDir();
    runKepler(["hook", "session-start"], { dataDir: dir, stdin: startInput({}), env: spike });
    expect(await waitFor(() => existsSync(marker(dir)), 10_000)).toBe(true);
  });

  it("starts the worker when a job is due, even right after a sweep", async () => {
    const dir = freshDataDir();
    const s = openStore({ dataDir: dir });
    writeTx(s, () => {
      s.db
        .prepare("insert into meta (key, value) values ('last_sweep_at', ?)")
        .run(new Date().toISOString());
      s.db
        .prepare(
          `insert into job (kind, payload, status, attempts, priority, run_after, created_at, updated_at)
           values ('capture_session', '{"sessionId":"x"}', 'queued', 0, 30, '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z')`,
        )
        .run();
    });
    s.close();
    runKepler(["hook", "session-start"], { dataDir: dir, stdin: startInput({}), env: spike });
    expect(await waitFor(() => existsSync(marker(dir)), 10_000)).toBe(true);
  });

  it("stays quiet when the last sweep is recent and nothing is due, and when KEPLER_SUMMARIZER=1", async () => {
    const dir = freshDataDir();
    const s = openStore({ dataDir: dir });
    writeTx(s, () => {
      s.db
        .prepare("insert into meta (key, value) values ('last_sweep_at', ?)")
        .run(new Date().toISOString());
    });
    s.close();
    runKepler(["hook", "session-start"], { dataDir: dir, stdin: startInput({}), env: spike });
    const other = freshDataDir();
    runKepler(["hook", "session-start"], {
      dataDir: other,
      stdin: startInput({}),
      env: { ...spike, KEPLER_SUMMARIZER: "1" },
    });
    await new Promise((r) => setTimeout(r, 1_500));
    expect(existsSync(marker(dir))).toBe(false);
    expect(existsSync(marker(other))).toBe(false);
  });
});

describe("session-start: speed", () => {
  it("stays well under 1,500 ms with 2,000 memories", async () => {
    const dir = freshDataDir();
    const s = openStore({ dataDir: dir });
    writeTx(s, () => {
      for (let i = 0; i < 2_000; i++) {
        saveMemoryRow(s.db, "claude-code", {
          title: `Memory ${i}`,
          body: `Body of memory ${i}`,
          kind: "fact",
          pinned: i % 3 === 0,
          projectId: null,
        });
      }
    });
    s.close();
    const r = await fastestOf(() =>
      runKepler(["hook", "session-start"], { dataDir: dir, stdin: startInput({ cwd: dir }) }),
    );
    console.log(`session-start with 2,000 memories: ${Math.round(r.ms)} ms`);
    expect(r.code).toBe(0);
    expect(r.ms).toBeLessThan(1_500);
  });
});

describe("recordSessionStart", () => {
  const at = (iso: string) => new Date(iso);
  const row = (s: Store, id: string) =>
    s.db.prepare("select * from session where id = ?").get(id) as SessionRowForTest & {
      started_at: string;
    };

  it("inserts once, then only refreshes activity, cwd and source path, and fills an empty project", () => {
    const dir = freshDataDir();
    const s = openStore({ dataDir: dir });
    const p = createProject(s, "user", { name: "Atlas" });
    const first = recordSessionStart(s, {
      id: "r1",
      cwd: "C:\\a\\b",
      sourcePath: "C:\\t\\1.jsonl",
      projectId: null,
      now: at("2026-12-03T10:00:00.000Z"),
    });
    expect(first).toEqual({ existed: false, previousActivityAt: null });
    expect(row(s, "r1")).toMatchObject({
      client: "claude-code",
      title: "Claude Code in b",
      project_id: null,
      last_activity_at: "2026-12-03T10:00:00.000Z",
    });

    const second = recordSessionStart(s, {
      id: "r1",
      cwd: "C:\\a\\c",
      sourcePath: "C:\\t\\2.jsonl",
      projectId: p.id,
      now: at("2026-12-03T11:00:00.000Z"),
    });
    expect(second).toEqual({ existed: true, previousActivityAt: "2026-12-03T10:00:00.000Z" });
    expect(row(s, "r1")).toMatchObject({
      cwd: "C:\\a\\c",
      source_path: "C:\\t\\2.jsonl",
      project_id: p.id,
      title: "Claude Code in b", // never renamed
      last_activity_at: "2026-12-03T11:00:00.000Z",
      started_at: "2026-12-03T10:00:00.000Z",
    });

    const other = createProject(s, "user", { name: "Other" });
    recordSessionStart(s, {
      id: "r1",
      cwd: "C:\\a\\c",
      sourcePath: null,
      projectId: other.id,
      now: at("2026-12-03T12:00:00.000Z"),
    });
    expect(row(s, "r1").project_id).toBe(p.id); // already set: kept
    expect(row(s, "r1").source_path).toBe("C:\\t\\2.jsonl"); // a missing path doesn't erase it
    s.close();
  });

  it("sets auto_summarize_since once", () => {
    const s = openStore({ dataDir: freshDataDir() });
    const meta = () =>
      (
        s.db.prepare("select value from meta where key = 'auto_summarize_since'").get() as
          | { value: string }
          | undefined
      )?.value;
    recordSessionStart(s, {
      id: "m1",
      cwd: null,
      sourcePath: null,
      projectId: null,
      now: at("2026-12-03T10:00:00.000Z"),
    });
    recordSessionStart(s, {
      id: "m2",
      cwd: null,
      sourcePath: null,
      projectId: null,
      now: at("2026-12-04T10:00:00.000Z"),
    });
    expect(meta()).toBe("2026-12-03T10:00:00.000Z");
    expect(row(s, "m1").title).toBe("Claude Code session");
    s.close();
  });
});

describe("guessProject", () => {
  const store = () => {
    const s = openStore({ dataDir: freshDataDir() });
    createProject(s, "user", { name: "Memory app" });
    createProject(s, "user", { name: "Atlas" });
    return s;
  };

  it("matches the folder name to a project by shared words or an edit distance of 2 or less", () => {
    const s = store();
    const guess = (cwd: string) => {
      const g = guessProject(s.db, cwd);
      return g
        ? (
            s.db.prepare("select name from project where id = ?").get(g.projectId) as {
              name: string;
            }
          ).name
        : null;
    };
    expect(guess("C:\\work\\memory-app-dev")).toBe("Memory app");
    expect(guess("C:\\work\\Memory_App")).toBe("Memory app");
    expect(guess("C:\\work\\memry-app")).toBe("Memory app");
    expect(guess("C:\\work\\atlas-site")).toBe("Atlas");
    expect(guess("C:\\work\\atlass")).toBe("Atlas");
    expect(guess("C:\\work\\totally-else")).toBeNull();
    expect(guess("C:\\work\\app-tools")).toBeNull(); // one shared word of a two-word name
    s.close();
  });

  it("skips archived projects", () => {
    const s = store();
    s.db.prepare("update project set archived = 1 where name = 'Atlas'").run();
    expect(guessProject(s.db, "C:\\work\\atlas-site")).toBeNull();
    s.close();
  });

  it("otherwise takes the project of the most recent session that has one", () => {
    const s = store();
    saveSessionSummary(s, "claude-code", { title: "Older", summary: "x", project: "Memory app" });
    saveSessionSummary(s, "claude-code", { title: "Newer", summary: "y", project: "Atlas" });
    saveSessionSummary(s, "claude-code", { title: "Unfiled", summary: "z" });
    s.db
      .prepare("update session set started_at = '2026-01-01T00:00:00.000Z' where title = 'Older'")
      .run();
    s.db
      .prepare("update session set started_at = '2026-02-01T00:00:00.000Z' where title = 'Newer'")
      .run();
    s.db
      .prepare("update session set started_at = '2026-03-01T00:00:00.000Z' where title = 'Unfiled'")
      .run();
    const g = guessProject(s.db, "C:\\somewhere\\else");
    const name = (
      s.db.prepare("select name from project where id = ?").get(g?.projectId) as { name: string }
    ).name;
    expect(name).toBe("Atlas");
    s.close();
  });

  it("returns null when there is nothing to go on", () => {
    const s = openStore({ dataDir: freshDataDir() });
    expect(guessProject(s.db, "C:\\work\\anything")).toBeNull();
    s.close();
  });
});

describe("session-start under trouble (task 6 review)", () => {
  it("still briefs within the limit when another process holds the write lock", async () => {
    const { dir, ...r } = await fastestOf(() => {
      const dir = freshDataDir();
      const holder = openStore({ dataDir: dir });
      holder.db.exec("begin immediate");
      try {
        const r = runKepler(["hook", "session-start"], {
          dataDir: dir,
          stdin: startInput({ id: "locked", cwd: dir }),
        });
        return { ...r, dir };
      } finally {
        holder.db.exec("rollback");
        holder.close();
      }
    });
    expect(r.code).toBe(0);
    expect(r.ms).toBeLessThan(1500);
    expect(r.stdout).toContain("Memento");
    expect(sessionRows(dir)).toEqual([]); // not recorded, but briefed
  });

  it("waits out a store that is locked for a moment instead of losing the briefing", async () => {
    const { spawn } = await import("node:child_process");
    const dir = freshDataDir();
    const s = openStore({ dataDir: dir });
    await saveMemory(s, "claude-desktop", { title: "Kept fact", body: "Kept.", pinned: true });
    s.close();
    // Another process owns the whole file, as a worker does while it opens or closes the store.
    const holder = spawn(
      process.execPath,
      [
        "-e",
        `const db = new (require("better-sqlite3"))(process.argv[1]);
         db.pragma("locking_mode = exclusive");
         db.exec("begin exclusive; commit");
         process.stdout.write("held");
         setTimeout(() => db.close(), 500);`,
        join(dir, "kepler.db"),
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const closed = new Promise((resolve) => holder.on("close", resolve));
    const before = process.env.KEPLER_DATA_DIR;
    try {
      await new Promise((resolve) => holder.stdout.once("data", resolve));
      process.env.KEPLER_DATA_DIR = dir;
      expect(sessionStart({ session_id: "s1", cwd: dir, source: "startup" })).toContain(
        "Kept fact",
      );
    } finally {
      process.env.KEPLER_DATA_DIR = before;
      await closed;
    }
    expect(sessionRows(dir)).toHaveLength(1);
  });

  it("exits within the limit even if Claude Code never closes stdin", async () => {
    const { spawn } = await import("node:child_process");
    const { KEPLER_JS } = await import("./cli.js");
    const r = await fastestOf(async () => {
      const child = spawn(process.execPath, [KEPLER_JS, "hook", "session-start"], {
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
      });
      return { code, ms: performance.now() - started };
    });
    expect(r.code).toBe(0);
    expect(r.ms).toBeLessThan(1500);
  });
});

describe("a summarized session in a guessed folder (final review, Important 3)", () => {
  const start = (dir: string, id: string, cwd: string) =>
    runKepler(["hook", "session-start"], {
      dataDir: dir,
      stdin: JSON.stringify({
        session_id: id,
        cwd,
        hook_event_name: "SessionStart",
        source: "startup",
      }),
    });

  it("shows up in the next briefing for the same folder, in any case, and not for another folder", () => {
    const dir = freshDataDir();
    const store = openStore({ dataDir: dir });
    createProject(store, "user", { name: "Atlas Site" });
    createProject(store, "user", { name: "Other Thing" });
    // A sweep just ran, so the hooks start no worker: one holding the database would make the next
    // hook skip recording its session (by design, after 250 ms), which a slow machine can hit.
    setMeta(store.db, "last_sweep_at", new Date().toISOString());
    store.close();

    const first = start(dir, "monday-1", "C:/work/atlas-site");
    expect(first.stdout).toContain("Ask the user once"); // a guess: the row stays unfiled
    const other = start(dir, "monday-other", "C:/work/other-thing");

    const s = openStore({ dataDir: dir });
    writeSessionSummary(s, "summarizer", {
      sessionId: "monday-1",
      title: "Planned the Atlas launch",
      summary: "We planned the launch.",
    });
    writeSessionSummary(s, "summarizer", {
      sessionId: "monday-other",
      title: "Elsewhere session",
      summary: "Something else.",
    });
    const row = s.db.prepare("select project_id from session where id = 'monday-1'").get() as {
      project_id: string | null;
    };
    expect(row.project_id).toBeNull();
    s.close();
    expect(other.code).toBe(0);

    const again = start(dir, "tuesday-1", "c:/WORK/Atlas-Site/");
    expect(again.stdout).toContain("(probably; not linked yet)");
    expect(again.stdout).toContain("Planned the Atlas launch");
    expect(again.stdout).not.toContain("Elsewhere session");

    const elsewhere = start(dir, "tuesday-2", "C:/work/other-thing");
    expect(elsewhere.stdout).toContain("Elsewhere session");
    expect(elsewhere.stdout).not.toContain("Planned the Atlas launch");
  });
});
