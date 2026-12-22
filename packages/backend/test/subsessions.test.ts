import { appendFileSync, mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { captureHandler, captureSession } from "../src/capture/capture.js";
import { queueClaudeChildren, sweep } from "../src/capture/sweep.js";
import { backlogCandidates } from "../src/import/backlog.js";
import { withGists, withSummaryStates } from "../src/jobs/summary-state.js";
import { createProject } from "../src/ops/projects.js";
import {
  getSession,
  listSessionRows,
  saveSessionSummary,
  updateSession,
} from "../src/ops/sessions.js";
import { freshDataDir, freshStore } from "./helpers.js";

function fixture() {
  const store = freshStore(),
    projectsDir = freshDataDir(),
    root = "root",
    folder = join(projectsDir, "slug"),
    children = join(folder, root, "subagents");
  const options = {
    projectsDir,
    codexSessionsDir: freshDataDir(),
    now: new Date("2027-01-10T10:00:00Z"),
  };
  const source = join(folder, `${root}.jsonl`);
  const line = (content: string, more: object = {}) =>
    `${JSON.stringify({
      sessionId: root,
      type: "user",
      timestamp: "2027-01-09T09:00:00Z",
      message: { role: "user", content },
      ...more,
    })}\n`;
  mkdirSync(children, { recursive: true });
  writeFileSync(source, line("Main topic") + line("hidden", { isSidechain: true, agentId: "one" }));
  const capture = () => captureSession(store, { sessionId: root }, options);
  const rows = () =>
    withGists(store.db, withSummaryStates(store.db, listSessionRows(store, "user")));
  const add = (agentId: string, description: string, parentAgentId?: string) => {
    const base = join(children, `agent-${agentId}`);
    writeFileSync(
      `${base}.jsonl`,
      line(`Task ${agentId}`, { isSidechain: true, agentId }) +
        line("wrong agent", { isSidechain: true, agentId: "foreign" }) +
        line("injected", { isSidechain: true, agentId, isMeta: true }),
    );
    writeFileSync(
      `${base}.meta.json`,
      JSON.stringify({ description, finished: true, parentAgentId }),
    );
    return `${base}.jsonl`;
  };
  return { store, options, children, capture, rows, add, line, root, source };
}

describe("Claude Code subagents", () => {
  it("keeps nested transcripts independent and preserves edits on a repeat capture", () => {
    const { store, options, add, capture, rows, root } = fixture();
    add("child", "Review parser", "one");
    add("one", "Review code");
    capture();
    const project = createProject(store, "user", { name: "Test" });
    const one = rows().find((r) => r.title === "Review code");
    const child = rows().find((r) => r.title === "Review parser");
    if (!one || !child) throw Error("missing Claude child");
    expect(one.parentSessionId).toBe(root);
    expect(child.parentSessionId).toBe(one.id);
    captureSession(store, { sessionId: child.id }, options);
    const detail = getSession(store, "user", { id: child.id });
    expect(detail.transcript).toMatchObject({ available: true, text: "User: Task child" });
    expect(
      store.db.prepare("select count(*) as n from job where kind='summarize_session'").get(),
    ).toEqual({ n: 0 });
    expect(backlogCandidates(store, options.now, options.now.toISOString())).toEqual([root]);
    expect(getSession(store, "user", { id: root }).transcript).toMatchObject({
      text: "User: Main topic",
    });
    updateSession(store, "user", { id: one.id, title: "Renamed", project: project.id });
    capture();
    expect(rows()).toHaveLength(3);
    expect(rows().find((r) => r.id === one.id)).toMatchObject({
      title: "Renamed",
      projectId: project.id,
    });
  });
  it("requires hook evidence inside the data folder and excludes the summarizer workspace", () => {
    const { store, options, capture, root, add } = fixture();
    capture();
    add("agent", "Check work");
    const cwd = store.db.prepare("update session set cwd=? where id=?");
    cwd.run(store.dataDir, root);
    expect(queueClaudeChildren(store, options.projectsDir)).toBe(0);
    store.db
      .prepare(
        "insert into session_briefing (session_id,at,source,text,memories) values (?,?,'hook','','[]')",
      )
      .run(root, options.now.toISOString());
    cwd.run(join(store.dataDir, "summarizer"), root);
    expect(queueClaudeChildren(store, options.projectsDir)).toBe(0);
    cwd.run(join(store.dataDir, "old-project"), root);
    expect(queueClaudeChildren(store, options.projectsDir)).toBe(1);
  });

  it("discovers historical children on upgrade even with an empty job queue", async () => {
    const { store, options, capture, add, rows } = fixture();
    capture();
    add("history", "Existing task");
    expect(queueClaudeChildren(store, options.projectsDir)).toBe(1);
    expect(queueClaudeChildren(store, options.projectsDir)).toBe(0);
    const { payload } = store.db
      .prepare("select payload from job where kind='capture_session'")
      .get() as { payload: string };
    await captureHandler(options)(store, JSON.parse(payload));
    expect(rows().map((r) => r.title)).toContain("Existing task");
  });
  it("finds late children under an unchanged root and refreshes appended messages", async () => {
    const { store, options, capture, add, rows, root, line } = fixture();
    capture();
    const project = createProject(store, "user", { name: "Parent project" });
    updateSession(store, "user", { id: root, project: project.id });
    const file = add("new", "Late task");
    expect(sweep(store, options).queued).toBe(1);
    const { payload } = store.db
      .prepare("select payload from job where kind='capture_session'")
      .get() as { payload: string };
    expect(JSON.parse(payload)).toEqual({ sessionId: root, childrenOnly: true });
    const run = () => captureHandler(options)(store, JSON.parse(payload));
    await run();
    const child = rows().find((r) => r.parentSessionId === root);
    if (!child) throw Error("missing late child");
    expect(child.projectId).toBe(project.id);
    expect(sweep(store, options).queued).toBe(0);
    appendFileSync(file, line("Update", { agentId: "new", isSidechain: true }));
    utimesSync(file, options.now, options.now);
    await run();
    expect(rows()).toHaveLength(2);
    expect(getSession(store, "user", { id: child.id }).transcript).toMatchObject({
      text: expect.stringContaining("Update"),
    });
  });
  it("rejects copied, foreign and mismatched sessions and ignores linked folders", () => {
    const { store, children, add, line, rows, capture, options, root } = fixture();
    const file = add("copy", "Duplicate");
    writeFileSync(
      file,
      line("Foreign", { agentId: "copy", sessionId: "different", isSidechain: true }),
    );
    writeFileSync(join(children, "agent-other.jsonl"), line("No sidechain", { agentId: "other" }));
    writeFileSync(
      join(children, "agent-ok.jsonl"),
      line("Fallback title", { agentId: "ok", isSidechain: true }),
    );
    const outside = freshDataDir();
    mkdirSync(join(outside, "subagents"));
    writeFileSync(
      join(outside, "subagents", "agent-linked.jsonl"),
      line("linked", { agentId: "linked", isSidechain: true, sessionId: "second" }),
    );
    writeFileSync(
      join(options.projectsDir, "slug", "second.jsonl"),
      line("second", { sessionId: "second" }),
    );
    symlinkSync(outside, join(options.projectsDir, "slug", "second"), "junction");
    capture();
    captureSession(store, { sessionId: "second" }, options);
    expect(rows()).toHaveLength(3);
    expect(
      rows()
        .filter((r) => r.parentSessionId === root)
        .map((r) => r.title),
    ).toEqual(["Fallback title"]);
  });
});

describe("explicit session links from configured agents", () => {
  it.each(["cursor", "copilot", "gemini-cli", "antigravity", "zed"] as const)(
    "links only same-client sessions for %s",
    (client) => {
      const store = freshStore(),
        project = createProject(store, "user", { name: "Demo" });
      const input = { title: "Root", summary: "Work" };
      const root = saveSessionSummary(store, client, { ...input, project: project.id }).session;
      const child = saveSessionSummary(store, client, {
        ...input,
        title: "Review",
        parent_session_id: root.id,
      }).session;
      expect(child.projectId).toBe(project.id);
      expect(
        store.db.prepare("select parent_session_id from session_parent where id=?").get(child.id),
      ).toEqual({ parent_session_id: root.id });
      for (const other of [
        "claude-desktop",
        "claude-code",
        "codex",
        client === "zed" ? "cursor" : "zed",
      ] as const) {
        expect(() =>
          saveSessionSummary(store, other, { ...input, parent_session_id: root.id }),
        ).toThrow();
      }
      const otherProject = createProject(store, "user", { name: "Private" });
      expect(() =>
        saveSessionSummary(store, client, {
          ...input,
          parent_session_id: root.id,
          project: otherProject.id,
        }),
      ).toThrow();
      expect(listSessionRows(store, "user")).toHaveLength(2);
    },
  );
});
