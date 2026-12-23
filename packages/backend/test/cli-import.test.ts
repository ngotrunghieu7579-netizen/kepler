import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type ImportDeps, runImportCommand } from "../src/cli/import.js";
import { getMeta } from "../src/db/meta.js";
import { openStore } from "../src/db/open.js";
import { readTranscriptMeta } from "../src/transcripts/read.js";
import { runKepler } from "./cli.js";
import { freshDataDir } from "./helpers.js";

const SHORT = join(import.meta.dirname, "fixtures", "transcripts", "short.jsonl");
const DAY = 86_400_000;
const NOW = new Date();
const RECENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OLD_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** Writes the short fixture as <projects>/<slug>/<id>.jsonl with every timestamp moved so the last is `daysAgo` before NOW. */
function place(projectsDir: string, id: string, daysAgo: number): void {
  const text = readFileSync(SHORT, "utf8");
  const last = Date.parse(readTranscriptMeta(SHORT).lastAt as string);
  const delta = NOW.getTime() - daysAgo * DAY - last;
  const shifted = text.replace(/"timestamp":"([^"]+)"/g, (_m, ts: string) => {
    return `"timestamp":"${new Date(Date.parse(ts) + delta).toISOString()}"`;
  });
  const folder = join(projectsDir, "C--Work-demo-project");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${id}.jsonl`), shifted);
}

interface Setup {
  dataDir: string;
  projectsDir: string;
  out: string[];
  workers: string[];
  deps: ImportDeps;
}

function setup(answer?: string): Setup {
  const dataDir = freshDataDir();
  const projectsDir = join(freshDataDir(), "projects");
  mkdirSync(projectsDir, { recursive: true });
  place(projectsDir, RECENT_ID, 5);
  place(projectsDir, OLD_ID, 60);
  const out: string[] = [];
  const workers: string[] = [];
  const deps: ImportDeps = {
    dataDir,
    projectsDir,
    now: NOW,
    out: (t) => out.push(t),
    err: (t) => out.push(t),
    interactive: answer !== undefined,
    ask: async (q) => {
      out.push(q);
      return answer ?? "";
    },
    startWorker: (script) => workers.push(script),
    keplerScript: "kepler.js",
  };
  return { dataDir, projectsDir, out, workers, deps };
}

function backlogJobs(dataDir: string): { payload: string; priority: number; status: string }[] {
  const store = openStore({ dataDir });
  try {
    return store.db
      .prepare("select payload, priority, status from job where kind = 'summarize_session'")
      .all() as { payload: string; priority: number; status: string }[];
  } finally {
    store.close();
  }
}

describe("kepler import", () => {
  it("copies both transcripts and offers only the 5-day-old one", async () => {
    const s = setup("y");
    const code = await runImportCommand([], s.deps);
    expect(code).toBe(0);
    const text = s.out.join("");
    expect(text).toContain("Copied 2 transcripts.");
    expect(text).toContain("Summarize the 1 session from the last 30 days");
    expect(text).toContain("on your Claude subscription");
    expect(text).toContain("about 2 min apart");
    expect(text).not.toMatch(/api key/i);
    const store = openStore({ dataDir: s.dataDir });
    try {
      for (const id of [RECENT_ID, OLD_ID]) {
        const row = store.db.prepare("select transcript_path from session where id = ?").get(id) as
          | { transcript_path: string | null }
          | undefined;
        expect(row?.transcript_path).toBe(join("transcripts", `${id}.jsonl`));
      }
      expect(getMeta(store.db, "auto_summarize_since")).toBe(NOW.toISOString());
    } finally {
      store.close();
    }
    const jobs = backlogJobs(s.dataDir);
    expect(jobs).toHaveLength(1);
    expect(JSON.parse(jobs[0]?.payload as string)).toEqual({ sessionId: RECENT_ID, backlog: true });
    expect(jobs[0]?.priority).toBe(5);
    expect(s.workers).toEqual(["kepler.js"]);
  });

  it("answering n queues nothing and starts no worker", async () => {
    const s = setup("n");
    expect(await runImportCommand([], s.deps)).toBe(0);
    expect(backlogJobs(s.dataDir)).toHaveLength(0);
    expect(s.workers).toEqual([]);
  });

  it("without a terminal and without --yes it asks nothing and queues nothing", async () => {
    const s = setup();
    expect(await runImportCommand([], s.deps)).toBe(0);
    expect(backlogJobs(s.dataDir)).toHaveLength(0);
    expect(s.out.join("")).toContain("--yes");
  });

  it("--yes skips the question", async () => {
    const s = setup();
    expect(await runImportCommand(["--yes"], s.deps)).toBe(0);
    expect(backlogJobs(s.dataDir)).toHaveLength(1);
  });

  it("running import again does not queue anything twice", async () => {
    const s = setup();
    await runImportCommand(["--yes"], s.deps);
    s.out.length = 0;
    expect(await runImportCommand(["--yes"], s.deps)).toBe(0);
    expect(backlogJobs(s.dataDir)).toHaveLength(1);
    expect(s.out.join("")).toContain("Nothing to summarize");
  });

  it("says so and exits 0 without asking when there are no sessions to offer", async () => {
    const s = setup("y");
    let asked = false;
    s.deps.ask = async () => {
      asked = true;
      return "y";
    };
    // Only the 60-day-old session exists.
    const projects = join(freshDataDir(), "projects");
    mkdirSync(projects, { recursive: true });
    place(projects, OLD_ID, 60);
    s.deps.projectsDir = projects;
    expect(await runImportCommand([], s.deps)).toBe(0);
    expect(asked).toBe(false);
    expect(s.out.join("")).toContain("Nothing to summarize");
    expect(backlogJobs(s.dataDir)).toHaveLength(0);
  });

  it("does not offer a session that already has a queued on-open summary job", async () => {
    const s = setup();
    await runImportCommand(["--yes"], s.deps);
    const store = openStore({ dataDir: s.dataDir });
    try {
      store.db.prepare("delete from job where kind = 'summarize_session'").run();
      store.db
        .prepare(
          `insert into job (kind, payload, status, attempts, priority, run_after, created_at, updated_at)
           values ('summarize_session', ?, 'queued', 0, 20, ?, ?, ?)`,
        )
        .run(
          JSON.stringify({ sessionId: RECENT_ID }),
          NOW.toISOString(),
          NOW.toISOString(),
          NOW.toISOString(),
        );
    } finally {
      store.close();
    }
    s.out.length = 0;
    await runImportCommand(["--yes"], s.deps);
    expect(s.out.join("")).toContain("Nothing to summarize");
    expect(backlogJobs(s.dataDir)).toHaveLength(1);
  });

  it("rejects an unknown argument", async () => {
    const s = setup();
    expect(await runImportCommand(["--bogus"], s.deps)).toBe(1);
  });

  it("the built kepler command runs it against an empty Claude home", () => {
    const home = freshDataDir();
    const r = runKepler(["import"], { dataDir: freshDataDir(), env: { KEPLER_CLAUDE_HOME: home } });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Copied 0 transcripts.");
    expect(r.stdout).toContain("Nothing to summarize");
  });

  it("does not offer an archived session or one with nothing new to summarize", async () => {
    const s = setup();
    await runImportCommand([], s.deps); // not interactive: copies, queues nothing
    const mark = (sql: string) => {
      const store = openStore({ dataDir: s.dataDir });
      try {
        store.db.prepare(sql).run(RECENT_ID);
      } finally {
        store.close();
      }
    };
    mark("update session set archived = 1 where id = ?");
    s.out.length = 0;
    await runImportCommand(["--yes"], s.deps);
    expect(s.out.join("")).toContain("Nothing to summarize");
    expect(backlogJobs(s.dataDir)).toHaveLength(0);

    mark("update session set archived = 0, summarized_bytes = transcript_bytes where id = ?");
    s.out.length = 0;
    await runImportCommand(["--yes"], s.deps);
    expect(s.out.join("")).toContain("Nothing to summarize");
    expect(backlogJobs(s.dataDir)).toHaveLength(0);
  });

  it("names the provider whose key pays", async () => {
    const s = setup("n");
    writeFileSync(
      join(s.dataDir, "config.json"),
      JSON.stringify({ ai: { provider: "openai", model: "test-model" } }),
    );
    await runImportCommand([], s.deps);
    expect(s.out.join("")).toContain("with test-model on your OpenAI API key");
  });

  it("names the configured model in the question", async () => {
    const haiku = setup("n");
    await runImportCommand([], haiku.deps);
    expect(haiku.out.join("")).toContain("with Claude Haiku on your Claude subscription");

    const custom = setup("n");
    writeFileSync(
      join(custom.dataDir, "config.json"),
      JSON.stringify({ summarizer: { model: "claude-sonnet-4-5" } }),
    );
    await runImportCommand([], custom.deps);
    expect(custom.out.join("")).toContain("with claude-sonnet-4-5 on your Claude subscription");
  });

  it("when the worker cannot start, says so and still exits 0 with the jobs queued", async () => {
    const s = setup();
    s.deps.startWorker = () => {
      throw new Error("spawn failed");
    };
    expect(await runImportCommand(["--yes"], s.deps)).toBe(0);
    expect(s.out.join("")).toContain(
      "Queued 1; the worker will start with the next Claude session.",
    );
    expect(backlogJobs(s.dataDir)).toHaveLength(1);
  });
});
