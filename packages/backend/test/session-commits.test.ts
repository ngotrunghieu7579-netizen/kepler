import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { captureSession, scanStoredSession } from "../src/capture/capture.js";
import { migrate } from "../src/db/migrate.js";
import { recordSessionCommits, sessionCommitsOf } from "../src/db/session-commits.js";
import { withGists, withSummaryStates } from "../src/jobs/summary-state.js";
import { listSessionRows } from "../src/ops/sessions.js";
import { sessionCommits } from "../src/transcripts/commits.js";
import { freshStore } from "./helpers.js";

const use = (id: string, command: string) => ({
  type: "assistant",
  cwd: "C:\\repo",
  timestamp: "2026-12-16T10:00:00.000Z",
  message: {
    role: "assistant",
    content: [{ type: "tool_use", id, name: "Bash", input: { command } }],
  },
});
const result = (id: string, text: string, isError = false) => ({
  type: "user",
  timestamp: "2026-12-16T10:00:01.000Z",
  message: {
    role: "user",
    content: [
      {
        type: "tool_result",
        tool_use_id: id,
        content: text,
        ...(isError ? { is_error: true } : {}),
      },
    ],
  },
});

describe("session commits", () => {
  it("handles multiline scripts and ignores failed plain-text PR creation", () => {
    const url = "https://github.com/acme/app/pull/42";
    expect(
      sessionCommits([
        use("a", "git add .\n  git commit -m fix"),
        result("a", "[main abcdef1] fix"),
        use("b", "git push\r\n  gh pr create --fill"),
        result("b", `Process exited with code 0\r\nOutput:\r\n${url}`),
        use("c", "gh pr create"),
        result(
          "c",
          `Wall time: 1 seconds\nProcess exited with code 1\nOutput:\nAlready exists: ${url}`,
        ),
        use("d", "gh pr create"),
        result("d", `Exit code: 1\r\nOutput:\r\n${url}`),
      ]).map((c) => c.toolUseId),
    ).toEqual(["a", "b"]);
  });

  it("reads a commit from git commit output", () => {
    expect(
      sessionCommits([
        use("t1", 'git commit -m "Add trace"'),
        result("t1", "[feat/x 1a2b3c4] Add trace\n 2 files changed"),
      ]),
    ).toEqual([
      {
        toolUseId: "t1",
        kind: "commit",
        ref: "1a2b3c4",
        repo: "C:\\repo",
        title: "Add trace",
        url: null,
        at: "2026-12-16T10:00:00.000Z",
      },
    ]);
  });

  it("reads a PR from gh pr create output", () => {
    expect(
      sessionCommits([
        use("t2", "gh pr create --fill"),
        result("t2", "https://github.com/acme/app/pull/36\n"),
      ])[0],
    ).toMatchObject({
      kind: "pr",
      ref: "36",
      repo: "acme/app",
      url: "https://github.com/acme/app/pull/36",
    });
  });

  it("reads output given as an array of text blocks", () => {
    const blocks = {
      ...result("t6", ""),
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "t6",
            content: [{ type: "text", text: "[main 9f8e7d6] Fix" }],
          },
        ],
      },
    };
    expect(sessionCommits([use("t6", "git commit -am Fix"), blocks])[0]).toMatchObject({
      ref: "9f8e7d6",
      title: "Fix",
    });
  });

  it("ignores failed commands and look-alike output from other commands", () => {
    expect(
      sessionCommits([
        use("t3", 'git commit -m "x"'),
        result("t3", "[main 1a2b3c4] x", true),
        use("t4", "git log -1"),
        result("t4", "[main 1a2b3c4] x"),
        use("t5", "cat notes.txt"),
        result("t5", "https://github.com/acme/app/pull/9"),
      ]),
    ).toEqual([]);
  });
});

describe("session commits at capture", () => {
  const sessionId = "a1111111-2222-3333-4444-555555555555";
  function projectsWith(lines: Record<string, unknown>[]) {
    const projects = mkdtempSync(join(tmpdir(), "projects-"));
    mkdirSync(join(projects, "slug"));
    const header = {
      type: "user",
      sessionId,
      cwd: "C:\\repo",
      timestamp: "2026-12-16T09:59:00.000Z",
      message: { role: "user", content: "commit it" },
    };
    writeFileSync(
      join(projects, "slug", `${sessionId}.jsonl`),
      `${[header, ...lines].map((l) => JSON.stringify({ sessionId, ...l })).join("\n")}\n`,
    );
    return projects;
  }

  it("captures a session's commits and PRs, once, and never on a memory", () => {
    const store = freshStore();
    const projects = projectsWith([
      use("t1", 'git -C "C:\\other repo" commit -m "Add trace"'),
      result("t1", "[main (root-commit) 1a2b3c4] Add trace"),
      use("t2", "git push && gh pr create --fill"),
      result("t2", "Creating pull request\nhttps://github.com/acme/app/pull/36"),
    ]);
    captureSession(store, { sessionId }, { projectsDir: projects });
    captureSession(store, { sessionId }, { projectsDir: projects });
    const timeline = withGists(
      store.db,
      withSummaryStates(store.db, listSessionRows(store, "user")),
    );
    const output = timeline.find((row) => row.id === sessionId);
    expect(output?.code).toEqual(sessionCommitsOf(store.db, sessionId));
    expect(sessionCommitsOf(store.db, sessionId)).toEqual([
      {
        kind: "commit",
        ref: "1a2b3c4",
        repo: "C:\\other repo",
        title: "Add trace",
        url: null,
        at: "2026-12-16T10:00:00.000Z",
      },
      {
        kind: "pr",
        ref: "36",
        repo: "acme/app",
        title: null,
        url: "https://github.com/acme/app/pull/36",
        at: "2026-12-16T10:00:00.000Z",
      },
    ]);
    expect(store.db.prepare("select count(*) from link").pluck().get()).toBe(0);
  });

  it("queues and scans a stored Codex rollout on upgrade from schema 19", () => {
    const store = freshStore();
    const relative = join("transcripts", `${sessionId}.jsonl`);
    mkdirSync(join(store.dataDir, "transcripts"), { recursive: true });
    writeFileSync(
      join(store.dataDir, relative),
      `${[
        { type: "session_meta", payload: { id: sessionId, cwd: "C:\\repo" } },
        {
          type: "response_item",
          payload: {
            type: "function_call",
            name: "exec_command",
            call_id: "c1",
            arguments: JSON.stringify({ cmd: "git commit -m fix" }),
          },
        },
        {
          type: "response_item",
          payload: { type: "function_call_output", call_id: "c1", output: "[main abcdef1] fix" },
        },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n")}\n`,
    );
    store.db
      .prepare(
        "insert into session (id,client,title,started_at,created_at,updated_at,transcript_path) values (?,'codex','test','now','now','now',?)",
      )
      .run(sessionId, relative);
    store.db.pragma("user_version = 19");
    migrate(store.db);
    expect(
      store.db.prepare("select payload from job where kind='scan_session'").pluck().all(),
    ).toEqual([JSON.stringify({ sessionId })]);
    scanStoredSession(store, sessionId);
    expect(sessionCommitsOf(store.db, sessionId)).toEqual([
      expect.objectContaining({ ref: "abcdef1" }),
    ]);
  });

  it("an older session gets its commits from Kepler's own copy", () => {
    const store = freshStore();
    const projects = projectsWith([
      use("t1", 'git commit -m "Fix"'),
      result("t1", "[main 9f8e7d6] Fix"),
    ]);
    captureSession(store, { sessionId }, { projectsDir: projects });
    store.db.prepare("delete from session_commit").run();
    rmSync(projects, { recursive: true, force: true });
    scanStoredSession(store, sessionId);
    expect(sessionCommitsOf(store.db, sessionId)).toEqual([
      expect.objectContaining({ ref: "9f8e7d6", title: "Fix" }),
    ]);
  });
});

it("recording the same commits again changes nothing and refreshes no one (final review minor 6)", () => {
  const store = freshStore();
  const commits = [
    {
      toolUseId: "t1",
      kind: "commit" as const,
      ref: "abc1234",
      repo: "C:\\repo",
      title: null,
      url: null,
      at: null,
    },
  ];
  const changes = () =>
    store.db.prepare("select count(*) from change_log where row_id = 's1'").pluck().get();
  recordSessionCommits(store.db, "s1", commits);
  const once = changes();
  expect(once).toBeGreaterThan(0);
  recordSessionCommits(store.db, "s1", commits);
  expect(changes()).toBe(once);
  expect(store.db.prepare("select count(*) from session_commit").pluck().get()).toBe(1);
});
