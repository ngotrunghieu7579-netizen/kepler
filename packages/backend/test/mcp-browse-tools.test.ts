// The tools added so Claude, Codex and Desktop can browse and tidy the store, not only search it:
// memory_list, memory_stats, memory_update_many, doc_edit, session_list's new filters and
// memory_briefing's folder path.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import type { Store } from "../src/db/open.js";
import { KeplerError } from "../src/errors.js";
import { createMcpServer } from "../src/mcp/server.js";
import { getBriefing } from "../src/ops/briefing.js";
import { keplerStats } from "../src/ops/counts.js";
import { docHistory, editDoc, readDoc, writeDoc } from "../src/ops/docs.js";
import { ignorePath, linkPath } from "../src/ops/folders.js";
import {
  browseMemories,
  forgetMemory,
  memoryHistory,
  saveMemory,
  updateMemories,
} from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import { listSessions, saveSessionSummary } from "../src/ops/sessions.js";
import { freshStore, saved } from "./helpers.js";

async function save(
  s: Store,
  title: string,
  extra: { project?: string; kind?: "fact" | "decision" | "note"; pinned?: boolean } = {},
) {
  return saved(await saveMemory(s, "claude-code", { title, body: `${title} body`, ...extra }));
}

describe("memory_list (browseMemories)", () => {
  it("lists every active memory, newest change first, with snippets and project names", async () => {
    const s = freshStore();
    createProject(s, "user", { name: "Kepler" });
    await save(s, "First");
    await save(s, "Second", { project: "Kepler" });
    const page = browseMemories(s, "codex", {});
    expect(page.total).toBe(2);
    expect(page.nextOffset).toBeNull();
    expect(page.memories.map((m) => m.title)).toEqual(["Second", "First"]);
    expect(page.memories[0]).toMatchObject({ snippet: "Second body", project: { name: "Kepler" } });
    expect(page.memories[0]).not.toHaveProperty("body");
  });

  it("pages with offset and next offset", async () => {
    const s = freshStore();
    for (const t of ["A", "B", "C", "D", "E"]) await save(s, t);
    const one = browseMemories(s, "codex", { limit: 2, sort: "title" });
    expect(one.memories.map((m) => m.title)).toEqual(["A", "B"]);
    expect(one).toMatchObject({ total: 5, offset: 0, nextOffset: 2 });
    const last = browseMemories(s, "codex", { limit: 2, sort: "title", offset: 4 });
    expect(last.memories.map((m) => m.title)).toEqual(["E"]);
    expect(last.nextOffset).toBeNull();
  });

  it("filters by project, general, kind, pinned and archived", async () => {
    const s = freshStore();
    createProject(s, "user", { name: "Kepler" });
    await save(s, "General fact", { kind: "fact", pinned: true });
    await save(s, "Kepler decision", { project: "Kepler", kind: "decision" });
    const gone = await save(s, "Old note");
    forgetMemory(s, "user", { id: gone.id });
    const titles = (input: Parameters<typeof browseMemories>[2]) =>
      browseMemories(s, "codex", input).memories.map((m) => m.title);
    expect(titles({ project: "Kepler" })).toEqual(["Kepler decision"]);
    expect(titles({ general: true })).toEqual(["General fact"]);
    expect(titles({ kinds: ["decision"] })).toEqual(["Kepler decision"]);
    expect(titles({ pinned: true })).toEqual(["General fact"]);
    expect(titles({ archived: true })).toEqual(["Old note"]);
    expect(() => browseMemories(s, "codex", { project: "Kepler", general: true })).toThrow(
      KeplerError,
    );
  });

  it("leaves session summaries out unless asked for", async () => {
    const s = freshStore();
    await save(s, "A memory");
    saveSessionSummary(s, "claude-desktop", { title: "Chat", summary: "We talked." });
    expect(browseMemories(s, "codex", {}).memories.map((m) => m.title)).toEqual(["A memory"]);
    const summaries = browseMemories(s, "codex", { kinds: ["session_summary"] });
    expect(summaries.memories.map((m) => m.title)).toEqual(["Chat"]);
  });

  it("reads several memories by id with full bodies, archived ones too", async () => {
    const s = freshStore();
    const a = await save(s, "Alpha");
    const b = await save(s, "Beta");
    await save(s, "Gamma");
    forgetMemory(s, "user", { id: b.id });
    const page = browseMemories(s, "codex", { ids: [a.id, b.id], include_body: true });
    expect(page.memories.map((m) => [m.title, m.body, m.archived])).toEqual([
      ["Beta", "Beta body", true],
      ["Alpha", "Alpha body", false],
    ]);
  });

  it("filters by change date and refuses a date it cannot read", async () => {
    const s = freshStore();
    await save(s, "Now");
    expect(browseMemories(s, "codex", { changed_since: "2000-01-01" }).total).toBe(1);
    expect(browseMemories(s, "codex", { changed_before: "2000-01-01" }).total).toBe(0);
    expect(() => browseMemories(s, "codex", { changed_since: "last week" })).toThrow(/ISO date/);
  });
});

describe("memory_update_many (updateMemories)", () => {
  it("moves, pins and archives many memories, one history version each", async () => {
    const s = freshStore();
    createProject(s, "user", { name: "Kepler" });
    const a = await save(s, "A");
    const b = await save(s, "B");
    const r = updateMemories(s, "codex", {
      ids: [a.id, b.id],
      project: "Kepler",
      pinned: true,
      reason: "tidy",
    });
    expect(r).toMatchObject({ changed: 2, unchanged: 0 });
    const moved = browseMemories(s, "codex", { project: "Kepler", pinned: true });
    expect(moved.total).toBe(2);
    const history = memoryHistory(s, "user", { id: a.id });
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({ changedBy: "codex", reason: "tidy" });

    updateMemories(s, "codex", { ids: [a.id, b.id], archived: true });
    expect(browseMemories(s, "codex", {}).total).toBe(0);
    updateMemories(s, "codex", { ids: [a.id], archived: false });
    expect(browseMemories(s, "codex", {}).memories.map((m) => m.title)).toEqual(["A"]);
  });

  it("counts memories already as asked as unchanged", async () => {
    const s = freshStore();
    const a = await save(s, "A", { pinned: true });
    const b = await save(s, "B");
    expect(updateMemories(s, "codex", { ids: [a.id, b.id], pinned: true })).toMatchObject({
      changed: 1,
      unchanged: 1,
    });
  });

  it("changes nothing when one id is wrong", async () => {
    const s = freshStore();
    const a = await save(s, "A");
    expect(() => updateMemories(s, "codex", { ids: [a.id, "nope"], pinned: true })).toThrow(
      /No memory with id nope/,
    );
    expect(browseMemories(s, "codex", { pinned: true }).total).toBe(0);
  });

  it("refuses an empty change and moving a session summary apart from its session", async () => {
    const s = freshStore();
    createProject(s, "user", { name: "Kepler" });
    const a = await save(s, "A");
    expect(() => updateMemories(s, "codex", { ids: [a.id] })).toThrow(/Nothing to change/);
    const { summary } = saveSessionSummary(s, "claude-desktop", { title: "Chat", summary: "x" });
    expect(() => updateMemories(s, "codex", { ids: [summary.id], project: "Kepler" })).toThrow(
      /session_update/,
    );
  });
});

describe("memory_stats (keplerStats)", () => {
  it("counts memories, sessions, projects and documents", async () => {
    const s = freshStore();
    createProject(s, "user", { name: "Kepler" });
    await save(s, "General", { kind: "fact", pinned: true });
    await save(s, "In Kepler", { project: "Kepler", kind: "decision" });
    const old = await save(s, "Old");
    forgetMemory(s, "user", { id: old.id });
    saveSessionSummary(s, "claude-desktop", { title: "Chat", summary: "x", project: "Kepler" });
    writeDoc(s, "user", { project: "Kepler", path: "Plan.md", content: "# Plan" });

    const stats = keplerStats(s, "codex", {});
    expect(stats.memories).toEqual({
      active: 2,
      archived: 1,
      pinned: 1,
      general: 1,
      inArchivedProjects: 0,
      byKind: { decision: 1, fact: 1 },
      bySource: { "claude-code": 2 },
    });
    expect(stats.sessions).toMatchObject({
      active: 1,
      unsummarized: 0,
      unfiled: 0,
      byClient: { "claude-desktop": 1 },
    });
    expect(stats.projects).toEqual([
      expect.objectContaining({ name: "Kepler", memories: 1, sessions: 1, documents: 1 }),
    ]);
    expect(stats.documents).toEqual({ active: 1, recycled: 0 });
  });
});

describe("doc_edit (editDoc)", () => {
  function setup() {
    const s = freshStore();
    createProject(s, "user", { name: "Kepler" });
    writeDoc(s, "user", {
      project: "Kepler",
      path: "Plan.md",
      content: "# Plan\n\nStep one.\nStep two.\n",
    });
    return s;
  }

  it("replaces each old text once and keeps the earlier version", () => {
    const s = setup();
    const r = editDoc(s, "codex", {
      project: "Kepler",
      path: "Plan.md",
      edits: [
        { old_text: "Step one.", new_text: "Step 1." },
        { old_text: "Step two.\n", new_text: "" },
      ],
      reason: "shorter",
    });
    expect(r).toEqual({ path: "Plan.md", version: 2, created: false });
    expect(readDoc(s, "user", { project: "Kepler", path: "Plan.md" }).content).toBe(
      "# Plan\n\nStep 1.\n",
    );
    expect(
      docHistory(s, "user", { project: "Kepler", path: "Plan.md" }).map((v) => v.version),
    ).toEqual([1, 2]);
  });

  it("saves nothing when an old text is missing or repeated", () => {
    const s = setup();
    const edit = (old_text: string) =>
      editDoc(s, "codex", {
        project: "Kepler",
        path: "Plan.md",
        edits: [
          { old_text: "Plan", new_text: "Roadmap" },
          { old_text, new_text: "x" },
        ],
      });
    expect(() => edit("Step three.")).toThrow(/not found/);
    expect(() => edit("Step")).toThrow(/occurs 2 times/);
    expect(readDoc(s, "user", { project: "Kepler", path: "Plan.md" })).toMatchObject({
      version: 1,
      content: "# Plan\n\nStep one.\nStep two.\n",
    });
  });

  it("matches plain line endings against a file saved with Windows ones", () => {
    const s = setup();
    const file = join(s.dataDir, "projects", "kepler", "Plan.md");
    writeFileSync(file, "# Plan\r\n\r\nStep one.\r\nStep two.\r\n");
    editDoc(s, "codex", {
      project: "Kepler",
      path: "Plan.md",
      edits: [{ old_text: "Step one.\nStep two.", new_text: "Done.\nNext." }],
    });
    expect(readFileSync(file, "utf8")).toBe("# Plan\r\n\r\nDone.\r\nNext.\r\n");
  });

  it("refuses an edit against a version that is no longer current", () => {
    const s = setup();
    expect(() =>
      editDoc(s, "codex", {
        project: "Kepler",
        path: "Plan.md",
        expected_version: 2,
        edits: [{ old_text: "Plan", new_text: "Roadmap" }],
      }),
    ).toThrow(/changed since/);
  });
});

describe("session_list's new filters", () => {
  it("lists unfiled and unsummarized sessions, pages, and stops at until", async () => {
    const s = freshStore();
    createProject(s, "user", { name: "Kepler" });
    saveSessionSummary(s, "claude-desktop", { title: "Filed", summary: "x", project: "Kepler" });
    saveSessionSummary(s, "claude-desktop", { title: "Unfiled", summary: "x" });
    s.db
      .prepare(
        `insert into session (id, client, project_id, title, started_at, archived, created_at, updated_at)
         values ('raw', 'claude-code', null, 'No summary', '2026-01-01T00:00:00.000Z', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run();
    const titles = (input: Parameters<typeof listSessions>[2]) =>
      listSessions(s, "codex", input).map((x) => x.title);
    expect(titles({ general: true }).sort()).toEqual(["No summary", "Unfiled"]);
    expect(titles({ unsummarized: true })).toEqual(["No summary"]);
    expect(titles({ until: "2026-02-01" })).toEqual(["No summary"]);
    expect(titles({ limit: 1, offset: 2 })).toEqual(["No summary"]);
    expect(() => listSessions(s, "codex", { project: "Kepler", general: true })).toThrow(
      KeplerError,
    );
  });
});

describe("memory_briefing with a folder path", () => {
  it("briefs the project a linked folder belongs to, from a subfolder too", async () => {
    const s = freshStore();
    createProject(s, "user", { name: "Kepler" });
    linkPath(s, "user", { project: "Kepler", path: "C:\\code\\kepler" });
    await save(s, "Kepler pinned rule", { project: "Kepler", pinned: true });
    const text = getBriefing(s, "codex", { path: "C:\\code\\kepler\\packages" });
    expect(text).toContain("## Project: Kepler");
    expect(text).toContain("Kepler pinned rule");
    expect(text).not.toContain("Ask the user once");
  });

  it("guesses from the folder name and asks the user to confirm", () => {
    const s = freshStore();
    createProject(s, "user", { name: "Memory app" });
    const text = getBriefing(s, "codex", { path: "D:\\work\\memory-app" });
    expect(text).toContain("Ask the user once whether D:\\work\\memory-app belongs to Memory app");
  });

  it("briefs no project for an ignored folder, and refuses a relative path", () => {
    const s = freshStore();
    createProject(s, "user", { name: "Scratch" });
    ignorePath(s, "user", { path: "C:\\tmp\\scratch" });
    expect(getBriefing(s, "codex", { path: "C:\\tmp\\scratch" })).not.toContain("Scratch");
    expect(() => getBriefing(s, "codex", { path: "scratch" })).toThrow(/absolute folder path/);
  });
});

describe("through the MCP server", () => {
  it("Codex can list all memories with memory_list", async () => {
    const store = freshStore();
    await save(store, "Prefers pnpm");
    const server = createMcpServer({ store, env: {} });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "codex-mcp-client", version: "1.0.0" });
    await client.connect(clientSide);
    const result = await client.callTool({ name: "memory_list", arguments: {} });
    expect(result.isError).toBeFalsy();
    const [first] = result.content as { text: string }[];
    const page = JSON.parse(first?.text ?? "{}");
    expect(page.total).toBe(1);
    expect(page.memories[0].title).toBe("Prefers pnpm");
  });
});
