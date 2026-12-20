import { describe, expect, it } from "vitest";
import { buildBriefing, DESKTOP_BRIEFING_LINE } from "../src/briefing/briefing.js";
import {
  DESKTOP_GUIDANCE,
  DESKTOP_PREFERENCES_TEXT,
  SAVE_GUIDANCE,
} from "../src/briefing/guidance.js";
import { buildSinceNote } from "../src/briefing/since.js";
import { getBriefing } from "../src/ops/briefing.js";
import { writeDoc } from "../src/ops/docs.js";
import { forgetMemory, saveMemory } from "../src/ops/memory.js";
import { archiveProject, createProject, updateProject } from "../src/ops/projects.js";
import { archiveSession, saveSessionSummary } from "../src/ops/sessions.js";
import { freshStore, saved } from "./helpers.js";

const NL = "\n";

describe("briefing", () => {
  it("briefing has pinned general facts, the project's pinned memories and decisions, and its latest summaries newest first", async () => {
    const s = freshStore();
    const project = createProject(s, "user", { name: "Atlas", description: "The launch site." });
    createProject(s, "user", { name: "Other" });
    await saveMemory(s, "user", { title: "Likes tea", body: "Drinks tea.", pinned: true });
    await saveMemory(s, "user", { title: "Unpinned fact", body: "Not shown." });
    await saveMemory(s, "user", {
      title: "Atlas pinned",
      body: "Pinned in Atlas.",
      project: "Atlas",
      pinned: true,
    });
    await saveMemory(s, "user", {
      title: "Use Postgres",
      body: "Postgres, because of JSON.\nMore detail.",
      kind: "decision",
      project: "Atlas",
    });
    await saveMemory(s, "user", {
      title: "Pinned decision",
      body: "Listed once.",
      kind: "decision",
      project: "Atlas",
      pinned: true,
    });
    writeDoc(s, "user", { project: "Atlas", path: "plans/b.md", content: "# B" });
    writeDoc(s, "user", { project: "Atlas", path: "plans/a.md", content: "# A" });
    const old = saveSessionSummary(s, "claude-desktop", {
      title: "Old chat",
      summary: "one\n\ntwo\nthree\nfour",
      project: "Atlas",
    });
    saveSessionSummary(s, "claude-code", {
      title: "New chat",
      summary: "Newest.",
      project: "Atlas",
    });
    saveSessionSummary(s, "claude-code", {
      title: "Other chat",
      summary: "Elsewhere.",
      project: "Other",
    });
    s.db
      .prepare("update session set started_at = ? where id = ?")
      .run("2026-01-02T10:00:00.000Z", old.session.id);

    const text = buildBriefing(s, { projectId: project.id });
    expect(text.startsWith("# Memento briefing")).toBe(true);
    expect(text).toContain("## About you");
    expect(text).toMatch(/- Likes tea \(id [\w-]+\): Drinks tea\./);
    expect(text).not.toContain("Unpinned fact");
    expect(text).toContain("## Project: Atlas\n");
    expect(text).toContain("The launch site.");
    expect(text).toMatch(/Pinned:\n(?:- .*\n)*?- Atlas pinned \(id [\w-]+\): Pinned in Atlas\./);
    expect(text).toMatch(
      /Recent decisions:\n- Use Postgres \(id [\w-]+\): Postgres, because of JSON\.\n/,
    );
    expect(text.match(/Pinned decision/g)).toHaveLength(1);
    expect(text).toMatch(/Documents:\n- plans\/a\.md\n- plans\/b\.md/);
    expect(text).toContain("## Recent sessions");
    expect(text.indexOf("New chat")).toBeLessThan(text.indexOf("Old chat"));
    expect(text).toMatch(
      /- Old chat \(claude-desktop, 2026-01-02, id [\w-]+\)\n {2}one\n {2}two\n {2}three\n/,
    );
    expect(text).not.toContain("four");
    expect(text).not.toContain("Other chat");
    expect(text).toContain("## Using Memento");
    expect(text).toContain(SAVE_GUIDANCE);

    // Without a project: sessions come from everywhere, and there is no project section.
    const general = buildBriefing(s);
    expect(general).not.toContain("## Project");
    expect(general).toContain("Other chat");

    // The operation resolves the project by name.
    // Claude Desktop gets one more line: it sees no MCP instructions and no hook (CF-32).
    expect(getBriefing(s, "claude-desktop", { project: "atlas" })).toBe(
      `${text}\n\n${DESKTOP_BRIEFING_LINE}`,
    );
    expect(getBriefing(s, "claude-code", { project: "atlas" })).toBe(text);
    expect(() => getBriefing(s, "claude-desktop", { project: "Nope" })).toThrow(/No project/);
  });

  it("a project's briefing includes pinned memories of its brief_with projects", async () => {
    const s = freshStore();
    const shared = createProject(s, "user", { name: "Shared" });
    createProject(s, "user", { name: "Quiet" });
    createProject(s, "user", { name: "Gone" });
    const main = createProject(s, "user", {
      name: "Main",
      brief_with: ["Shared", "Quiet", "Gone"],
    });
    createProject(s, "user", { name: "Unlinked" });
    await saveMemory(s, "user", {
      title: "Shared pinned",
      body: "From shared.",
      project: "Shared",
      pinned: true,
    });
    await saveMemory(s, "user", { title: "Shared loose", body: "Nope.", project: "Shared" });
    await saveMemory(s, "user", {
      title: "Unlinked pinned",
      body: "Not briefed.",
      project: "Unlinked",
      pinned: true,
    });
    await saveMemory(s, "user", {
      title: "Gone pinned",
      body: "Archived project.",
      project: "Gone",
      pinned: true,
    });
    archiveProject(s, "user", { project: "Gone" });

    const text = buildBriefing(s, { projectId: main.id });
    expect(text).toMatch(/Pinned in Shared:\n- Shared pinned \(id [\w-]+\): From shared\./);
    expect(text).not.toContain("Shared loose");
    expect(text).not.toContain("Unlinked pinned");
    expect(text).not.toContain("Gone pinned");
    expect(text).not.toContain("Pinned in Quiet");
    // The link is one way: Shared's own briefing does not carry Main's memories.
    expect(buildBriefing(s, { projectId: shared.id })).not.toContain("Pinned in Main");
    updateProject(s, "user", { project: "Main", brief_with: [] });
    expect(buildBriefing(s, { projectId: main.id })).not.toContain("Shared pinned");
  });

  it("marks a guessed project in its heading", () => {
    const s = freshStore();
    const project = createProject(s, "user", { name: "Atlas" });
    const text = buildBriefing(s, { projectId: project.id, guessed: true });
    expect(text).toContain("## Project: Atlas (probably; not linked yet)");
    expect(buildBriefing(s, { projectId: project.id })).toContain("## Project: Atlas\n");
  });

  it("no archived items", async () => {
    const s = freshStore();
    const project = createProject(s, "user", { name: "Atlas" });
    const gone = createProject(s, "user", { name: "Gone" });
    const m = saved(
      await saveMemory(s, "user", { title: "Archived fact", body: "x", pinned: true }),
    );
    forgetMemory(s, "user", { id: m.id });
    const d = saved(
      await saveMemory(s, "user", {
        title: "Archived decision",
        body: "x",
        kind: "decision",
        project: "Atlas",
      }),
    );
    forgetMemory(s, "user", { id: d.id });
    const kept = saveSessionSummary(s, "claude-code", {
      title: "Archived session",
      summary: "x",
      project: "Atlas",
    });
    archiveSession(s, "user", { id: kept.session.id });
    saveSessionSummary(s, "claude-code", { title: "Gone session", summary: "x", project: "Gone" });
    await saveMemory(s, "user", { title: "Gone pinned", body: "x", project: "Gone", pinned: true });
    writeDoc(s, "user", { project: "Gone", path: "a.md", content: "a" });
    archiveProject(s, "user", { project: "Gone" });

    const text = buildBriefing(s, { projectId: project.id });
    for (const word of ["Archived fact", "Archived decision", "Archived session", "Gone session"]) {
      expect(text).not.toContain(word);
    }
    const archived = buildBriefing(s, { projectId: gone.id });
    expect(archived).not.toContain("## Project");
    expect(archived).not.toContain("Gone pinned");
    expect(archived).not.toContain("Gone session");
  });

  it("never longer than 8,000 characters with 500 pinned memories", async () => {
    const s = freshStore();
    createProject(s, "user", { name: "Atlas" });
    const long = "word ".repeat(150);
    for (let i = 0; i < 500; i++) {
      await saveMemory(s, "user", { title: `General ${i}`, body: long, pinned: true });
      await saveMemory(s, "user", {
        title: `Project ${i}`,
        body: long,
        project: "Atlas",
        pinned: true,
      });
      await saveMemory(s, "user", {
        title: `Decision ${i}`,
        body: long,
        kind: "decision",
        project: "Atlas",
      });
    }
    for (let i = 0; i < 40; i++) {
      writeDoc(s, "user", {
        project: "Atlas",
        path: `docs/${"long-name-".repeat(5)}${i}.md`,
        content: "x",
      });
    }
    for (let i = 0; i < 6; i++) {
      saveSessionSummary(s, "claude-code", {
        title: `Session ${i}`,
        summary: long,
        project: "Atlas",
      });
    }
    const project = createProject(s, "user", { name: "Second" });
    for (const projectId of [null, project.id]) {
      const text = buildBriefing(s, { projectId });
      expect(text.length).toBeLessThanOrEqual(8_000);
      expect(text).toContain("## Using Memento");
      expect(text).toContain(SAVE_GUIDANCE);
    }
    const atlas = getBriefing(s, "user", { project: "Atlas" });
    expect(atlas.length).toBeLessThanOrEqual(8_000);
    expect(atlas).toContain("- … more: use memory_search");
    expect(atlas).toContain("## Using Memento");
  }, 120_000); // 1,500 saves: a slow CI runner needs more than the default 20 s

  it("empty store says nothing saved yet and still has the guidance", () => {
    const text = buildBriefing(freshStore());
    expect(text).toMatch(/^# Memento briefing\n\nNothing saved in Memento yet\.\n/);
    expect(text).toContain("## Using Memento");
    expect(text).toContain(SAVE_GUIDANCE);
    for (const tool of ["memory_search", "memory_get", "session_get", "memory_save"]) {
      expect(text).toContain(tool);
    }
    expect(text).not.toContain("## About you");
  });

  it("caps a 20,000-char description and a long name, keeping the guidance", () => {
    const s = freshStore();
    const project = createProject(s, "user", {
      name: "N".repeat(100),
      description: "d".repeat(2_000),
    });
    s.db
      .prepare("update project set description = ?, name = ? where id = ?")
      .run("x".repeat(20_000), "P".repeat(9_000), project.id);
    const text = buildBriefing(s, { projectId: project.id });
    expect(text.length).toBeLessThanOrEqual(8_000);
    expect(text).toContain("## Using Memento");
    expect(text).toContain(SAVE_GUIDANCE);
    expect(text).not.toContain("x".repeat(601));
    expect(text).not.toContain("P".repeat(201));
    expect(text).toContain("…");
  });

  it("cuts a 300-char title to 200 characters", async () => {
    const s = freshStore();
    const m = saved(await saveMemory(s, "user", { title: "Short", body: "b", pinned: true }));
    s.db
      .prepare("update memory set title = ? where id = ?")
      .run("T".repeat(190) + "U".repeat(110), m.id);
    const text = buildBriefing(s);
    expect(text).toContain(`${"T".repeat(190)}${"U".repeat(9)}… (id `);
    expect(text).not.toContain("U".repeat(10));
  });

  it("trims lists with a 'more' line when many long items overflow, and never says nothing is saved", async () => {
    const s = freshStore();
    createProject(s, "user", { name: "Atlas" });
    const long = "word ".repeat(1_000);
    for (let i = 0; i < 15; i++) {
      await saveMemory(s, "user", {
        title: `Fact ${i} ${"t".repeat(190)}`,
        body: long,
        pinned: true,
      });
    }
    for (let i = 0; i < 10; i++) {
      await saveMemory(s, "user", {
        title: `Pin ${i} ${"t".repeat(190)}`,
        body: long,
        project: "Atlas",
        pinned: true,
      });
    }
    for (let i = 0; i < 30; i++) {
      writeDoc(s, "user", {
        project: "Atlas",
        path: `${String(i).padStart(2, "0")}${"d".repeat(140)}.md`,
        content: "x",
      });
    }
    for (let i = 0; i < 5; i++) {
      saveSessionSummary(s, "claude-code", {
        title: `Chat ${i}`,
        summary: [long, long, long].join(NL),
        project: "Atlas",
      });
    }
    const text = buildBriefing(s, {
      projectId: (s.db.prepare("select id from project").get() as { id: string }).id,
    });
    expect(text.length).toBeLessThanOrEqual(8_000);
    expect(text).not.toContain("Nothing saved");
    expect(text).toContain("## About you");
    expect(text).toContain("- … more: use memory_search");
    expect(text).toContain("## Using Memento");
  });

  it("shows the first non-blank body line", async () => {
    const s = freshStore();
    const body = ["", "", "   ", "  Real first line  ", "Second"].join(NL);
    await saveMemory(s, "user", { title: "Odd", body, pinned: true });
    expect(buildBriefing(s)).toMatch(/- Odd \(id [\w-]+\): Real first line\n/);
  });

  it("guidance constants name the tools", () => {
    expect(DESKTOP_GUIDANCE).toContain("memory_briefing");
    expect(DESKTOP_GUIDANCE).toContain("session_save_summary");
    expect(DESKTOP_PREFERENCES_TEXT).toContain("memory_briefing");
    expect(DESKTOP_PREFERENCES_TEXT).toContain("session_save_summary");
    expect(DESKTOP_PREFERENCES_TEXT).not.toContain("\n");
  });
});

describe("briefing: session id, guess question, empty state, since-note (milestone 2, task 5)", () => {
  it("tells Claude Code its own session id when given one", () => {
    const text = buildBriefing(freshStore(), { sessionId: "abc-123" });
    expect(text).toContain("This session: id abc-123");
    expect(buildBriefing(freshStore())).not.toContain("This session:");
  });

  it("a guess adds the question for the folder and project, placed ahead of the lists", () => {
    const s = freshStore();
    const p = createProject(s, "user", { name: "Atlas" });
    const text = buildBriefing(s, {
      projectId: p.id,
      guessed: true,
      folder: "C:\\work\\atlas-site",
    });
    expect(text).toContain(
      "Ask the user once whether C:\\work\\atlas-site belongs to Atlas. Then call `project_link_path`, or `project_create` and link, or `project_ignore_path` if it isn't a project.",
    );
    expect(text).toContain("## Project: Atlas (probably; not linked yet)");
    expect(text.indexOf("Ask the user once")).toBeLessThan(text.indexOf("## Project:"));
    const linked = buildBriefing(s, { projectId: p.id, folder: "C:\\work\\atlas-site" });
    expect(linked).not.toContain("Ask the user once");
  });

  it("says nothing saved only when there are no memories at all", async () => {
    const s = freshStore();
    createProject(s, "user", { name: "Atlas" });
    expect(buildBriefing(s)).toContain("Nothing saved in Memento yet.");

    await saveMemory(s, "user", { title: "Atlas note", body: "x", project: "Atlas" });
    createProject(s, "user", { name: "Beta" });
    const text = buildBriefing(s);
    expect(text).not.toContain("Nothing saved");
    expect(text).toContain("No general memory yet. Projects: Atlas, Beta.");

    await saveMemory(s, "user", { title: "General pin", body: "y", pinned: true });
    expect(buildBriefing(s)).not.toContain("No general memory yet");
  });

  it("leaves the project list out of the empty-general line when there are no projects", async () => {
    const s = freshStore();
    await saveMemory(s, "user", { title: "Unpinned", body: "y" });
    expect(buildBriefing(s)).toContain("No general memory yet.\n");
  });
});

describe("buildSinceNote", () => {
  const SINCE = "2026-12-03T10:00:00.000Z";
  const setCreated = (s: ReturnType<typeof freshStore>, title: string, iso: string) =>
    s.db
      .prepare("update memory set created_at = ?, updated_at = ? where title = ?")
      .run(iso, iso, title);

  it("lists memories and session summaries saved since, summaries apart from the memories", async () => {
    const s = freshStore();
    const atlas = createProject(s, "user", { name: "Atlas" });
    createProject(s, "user", { name: "Beta" });
    await saveMemory(s, "user", { title: "Old fact", body: "old" });
    await saveMemory(s, "user", { title: "New fact", body: "new line\nsecond" });
    await saveMemory(s, "user", {
      title: "New Atlas decision",
      body: "d",
      project: "Atlas",
      kind: "decision",
    });
    await saveMemory(s, "user", { title: "New Beta fact", body: "elsewhere", project: "Beta" });
    saveSessionSummary(s, "claude-desktop", {
      title: "Planning chat",
      summary: "Planned.",
      project: "Atlas",
    });
    saveSessionSummary(s, "claude-desktop", { title: "Beta chat", summary: "B.", project: "Beta" });
    setCreated(s, "Old fact", "2026-12-03T09:00:00.000Z");
    for (const t of [
      "New fact",
      "New Atlas decision",
      "New Beta fact",
      "Planning chat",
      "Beta chat",
    ]) {
      setCreated(s, t, "2026-12-03T11:00:00.000Z");
    }
    s.db.prepare("update session set started_at = '2026-12-03T11:00:00.000Z'").run();

    const note = buildSinceNote(s, { projectId: atlas.id, since: SINCE });
    expect(note).toContain("New fact");
    expect(note).toContain("New Atlas decision");
    expect(note).toContain("Planning chat");
    expect(note).not.toContain("Old fact");
    expect(note).not.toContain("Beta");
    // the summary memory is not repeated in the memory list
    expect(note.match(/Planning chat/g)).toHaveLength(1);
    expect(note).toContain("memory_get");

    const general = buildSinceNote(s, { projectId: null, since: SINCE });
    expect(general).toContain("New fact");
    expect(general).not.toContain("New Atlas decision");
  });

  it("returns an empty string when nothing is new", async () => {
    const s = freshStore();
    await saveMemory(s, "user", { title: "Old", body: "x" });
    setCreated(s, "Old", "2026-12-03T09:00:00.000Z");
    expect(buildSinceNote(s, { projectId: null, since: SINCE })).toBe("");
  });

  it("is capped with a more line", async () => {
    const s = freshStore();
    for (let i = 0; i < 30; i++)
      await saveMemory(s, "user", { title: `Fact ${i}`, body: `body ${i}` });
    s.db.prepare("update memory set created_at = '2026-12-03T11:00:00.000Z'").run();
    const note = buildSinceNote(s, { projectId: null, since: SINCE });
    expect(note).toContain("- … more: use memory_search");
    expect(note.length).toBeLessThan(3_000);
  });
});
