import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openStore, type Store, writeTx } from "../src/db/open.js";
import { insertSkill } from "../src/db/skill-rows.js";
import {
  downloadErrorSentence,
  embedderLoaded,
  modelFilesDir,
  setEmbedderForTests,
  verifyModel,
  warmEmbedder,
  writeModelManifest,
} from "../src/embed/model.js";
import { createHost, HOST_METHODS } from "../src/host/host.js";
import type {
  HostMethod,
  HostResponse,
  Memory,
  SessionView,
  SummaryState,
} from "../src/host/protocol.js";
import { enqueue, hasRunnableJobs } from "../src/jobs/queue.js";
import { markClaudeNotReady } from "../src/jobs/state.js";
import { ignorePath } from "../src/ops/folders.js";
import { knowledge } from "../src/ops/knowledge.js";
import { linkMemories } from "../src/ops/links.js";
import { forgetMemory, saveMemory, updateMemory } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import { saveSessionSummary } from "../src/ops/sessions.js";
import { listBackups } from "../src/ops-app-only/backup.js";
import { freshDataDir, saved } from "./helpers.js";

afterEach(() => setEmbedderForTests(null));

/** Stands in for the real download: writes the files the model check looks for. */
async function fakeDownload(dataDir: string): Promise<void> {
  const dir = modelFilesDir(dataDir);
  mkdirSync(join(dir, "onnx"), { recursive: true });
  for (const file of ["config.json", "tokenizer.json", join("onnx", "model_quantized.onnx")]) {
    writeFileSync(join(dir, file), "{}");
  }
  writeModelManifest(dataDir);
}

function twoStores(): [Store, Store] {
  const dir = freshDataDir();
  return [openStore({ dataDir: dir }), openStore({ dataDir: dir })];
}

describe("host RPC", () => {
  it("saveMemory saves with the user as the source", async () => {
    const host = createHost(openStore({ dataDir: freshDataDir() }));
    const res = await host.handle({
      id: 1,
      method: "saveMemory",
      params: { title: "T", body: "B" },
    });
    expect(res).toMatchObject({
      id: 1,
      ok: true,
      result: { status: "saved", memory: { title: "T", source: "user" } },
    });
  });

  it("listMemories returns what was saved", async () => {
    const host = createHost(openStore({ dataDir: freshDataDir() }));
    await host.handle({ id: 1, method: "saveMemory", params: { title: "T", body: "B" } });
    const res = await host.handle({ id: 2, method: "listMemories", params: {} });
    expect(res).toMatchObject({ id: 2, ok: true, result: [{ title: "T" }] });
  });

  it("answers an unknown method or bad params with an error, not a throw", async () => {
    const host = createHost(openStore({ dataDir: freshDataDir() }));
    expect(await host.handle({ id: 3, method: "dropTables" as never, params: {} })).toMatchObject({
      id: 3,
      ok: false,
      // A window bug, logged as it is; the window gets the generic sentence (A-I3).
      code: "failed",
      error: "Something went wrong. The details are in Memento's log.",
    });
    expect(
      await host.handle({ id: 4, method: "saveMemory", params: { title: "" } as never }),
    ).toMatchObject({
      id: 4,
      ok: false,
    });
  });
});

describe("host live updates (blueprint §7)", () => {
  it("reports nothing when nothing changed", () => {
    const [s] = twoStores();
    const host = createHost(s);
    expect(host.pollChanges()).toEqual([]);
  });

  it("reports a write made by another process", async () => {
    const [hostStore, otherProcess] = twoStores();
    const host = createHost(hostStore);
    const m = saved(
      await saveMemory(otherProcess, "claude-code", { title: "From Claude", body: "x" }),
    );
    expect(host.pollChanges()).toEqual([{ tbl: "memory", rowId: m.id, op: "insert" }]);
    expect(host.pollChanges()).toEqual([]);
  });

  it("reports the host's own writes too", async () => {
    const [s] = twoStores();
    const host = createHost(s);
    await host.handle({ id: 1, method: "saveMemory", params: { title: "Mine", body: "x" } });
    expect(host.pollChanges()).toMatchObject([{ tbl: "memory", op: "insert" }]);
  });

  it("does not replay changes made before it started", async () => {
    const [s, other] = twoStores();
    await saveMemory(other, "user", { title: "Before", body: "x" });
    const host = createHost(s);
    expect(host.pollChanges()).toEqual([]);
  });

  it("prunes change_log rows older than a day", async () => {
    const [s] = twoStores();
    await saveMemory(s, "user", { title: "Old", body: "x" });
    s.db.exec("update change_log set at = '2000-01-01T00:00:00.000Z'");
    await saveMemory(s, "user", { title: "New", body: "x" });
    const host = createHost(s);
    expect(host.pruneChanges()).toBe(1);
    expect(s.db.prepare("select count(*) as n from change_log").get()).toEqual({ n: 1 });
  });
});

describe("host resilience (final review, Important 1)", () => {
  it("answers a malformed request with an error instead of throwing", async () => {
    const host = createHost(openStore({ dataDir: freshDataDir() }));
    expect(await host.handle(null as never)).toMatchObject({ ok: false });
  });

  it("survives a schema that moved after it started, and reports it", () => {
    const [s, other] = twoStores();
    const errors: Error[] = [];
    const host = createHost(s, { onError: (e) => errors.push(e) });
    other.db.pragma("user_version = 99");
    expect(host.pruneChanges()).toBe(0);
    expect(host.pollChanges()).toEqual([]);
    expect(errors.map((e) => e.name)).toContain("NewerSchemaError");
  });

  it("survives the write lock being held by another process", () => {
    const [s, other] = twoStores();
    s.db.pragma("busy_timeout = 50");
    const errors: Error[] = [];
    const host = createHost(s, { onError: (e) => errors.push(e) });
    other.db.exec("begin immediate");
    try {
      expect(host.pruneChanges()).toBe(0);
    } finally {
      other.db.exec("rollback");
    }
    expect(errors.map((e) => e.message).join()).toMatch(/locked/);
  });
});

describe("host API: every screen's calls", () => {
  /** The memories, project and session the table's calls refer to. */
  async function fixture() {
    const store = openStore({ dataDir: freshDataDir() });
    const claudeDir = freshDataDir();
    const desktopConfig = join(claudeDir, "desktop.json");
    writeFileSync(desktopConfig, "{}");
    // Claude's config lives in a temporary folder, and "claude" points at nothing (never the real one).
    const connect = {
      keplerJs: "C:\\kepler-test\\dist\\kepler.js",
      nodeExe: "C:\\kepler-test\\node.exe",
      env: {
        KEPLER_CLAUDE_HOME: join(claudeDir, ".claude"),
        KEPLER_DESKTOP_CONFIG: desktopConfig,
        KEPLER_CLAUDE_BIN: join(claudeDir, "no-claude.exe"),
      },
    };
    // The skill folders are empty temporary ones; the timer and the watchers never fire in a test.
    const skillRoot = freshDataDir();
    const skillsEnv = {
      KEPLER_CLAUDE_HOME: join(skillRoot, "claude"),
      KEPLER_CODEX_HOME: join(skillRoot, "codex"),
      KEPLER_AGENTS_HOME: join(skillRoot, "agents"),
      KEPLER_CLAUDE_DATA_DIR: join(skillRoot, "Claude-Data"),
    };
    const host = createHost(store, {
      connect,
      downloadModel: fakeDownload,
      skills: { scanDelayMs: 3_600_000, everyMs: 3_600_000, env: skillsEnv },
    });
    // One skill an agent has, and one every agent dropped (delete forever is allowed for it).
    const skillText = (name: string) => ({
      namespace: "",
      name,
      description: `${name} skill`,
      body: `---\nname: ${name}\n---\nBody`,
      contentHash: `h-${name}`,
      bodyHash: `b-${name}`,
    });
    const skill = insertSkill(store.db, skillText("kept"), new Date().toISOString());
    const goneSkill = insertSkill(store.db, skillText("dropped"), new Date().toISOString());
    store.db
      .prepare("update skill set removed_at = ? where id = ?")
      .run(new Date().toISOString(), goneSkill);
    const mem = async (title: string) =>
      saved(await saveMemory(store, "claude-code", { title, body: `${title} body` }));
    const a = await mem("Alpha note");
    const b = await mem("Beta note");
    const merged = await mem("Merge me");
    const gone = await mem("Archived for good");
    forgetMemory(store, "claude-code", { id: gone.id });
    const project = createProject(store, "claude-code", { name: "Orbit" });
    const { session } = saveSessionSummary(store, "claude-desktop", {
      title: "A chat",
      summary: "What we said",
    });
    ignorePath(store, "user", { path: "C:\\kepler-test\\ignored" });
    // The summary reaches the end of this session's transcript copy (the background calls need one).
    store.db
      .prepare(
        "update session set transcript_path = 'transcripts/x.jsonl', transcript_bytes = 100, summarized_bytes = 100 where id = ?",
      )
      .run(session.id);
    const planned = (await host.handle({
      id: 0,
      method: "planConnection",
      params: { client: "claude-desktop", action: "connect" },
    })) as { ok: true; result: { token: string } };
    return {
      store,
      host,
      a,
      b,
      merged,
      gone,
      project,
      session,
      skill,
      goneSkill,
      token: planned.result.token,
      connect,
      desktopConfig,
    };
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>;

  // One valid call per method, run in this order. Adding a HostApi method without a row here
  // is a type error, and the test below fails if the table and the host's method list differ.
  const calls: Record<HostMethod, (f: Fixture) => unknown> = {
    reviewCounts: () => ({}),
    reviewPage: () => ({ offset: 0 }),
    reviewConflict: ({ store, a, b }) => {
      const [left, right] = [a.id, b.id].sort();
      store.db
        .prepare(
          "insert into conflict_review(id,a,b,av,bv,model,score,similarity,strong,state,created) values('test',?,?,1,1,'multi',1,1,1,'confirmed','2026')",
        )
        .run(left, right);
      return { id: "test", expected: "confirmed", action: "dismiss", reason: "different contexts" };
    },
    homeFeed: () => ({ since: "2026-12-01T00:00:00.000Z" }),
    homeQuestion: () => ({}),
    answerQuestion: ({ store, a, b }) => {
      const [left, right] = [a.id, b.id].sort();
      store.db
        .prepare(
          "insert into conflict_review(id,a,b,av,bv,model,score,similarity,strong,state,created) values('ask',?,?,2,2,'checkout',1,1,1,'confirmed','2026')",
        )
        .run(left, right);
      return { id: "ask", expected: "confirmed", keep: null };
    },
    undoAnswer: ({ store, a, b }) => {
      const [left, right] = [a.id, b.id].sort();
      store.db
        .prepare(
          "insert into conflict_review(id,a,b,av,bv,model,score,similarity,strong,state,created) values('undo',?,?,3,3,'checkout',1,1,1,'context','2026')",
        )
        .run(left, right);
      return { id: "undo", archived: null, reviews: [{ id: "undo", state: "possible" }] };
    },
    listMemories: () => ({}),
    listMemoryRows: () => ({}),
    countAll: () => ({}),
    getMemory: (f) => ({ id: f.a.id }),
    saveMemory: () => ({ title: "Fresh", body: "From the app" }),
    updateMemory: (f) => ({ id: f.a.id, body: "Edited", expected_updated_at: f.a.updatedAt }),
    memoryHistory: (f) => ({ id: f.a.id }),
    memoryTrace: (f) => ({ id: f.a.id }),
    memoryAttachmentPart: (f) => {
      // A stored file memory a cited: the row, its bytes, and the event that it was cited.
      const id = "0b1c2d3e-4f50-4617-8899-aabbccddeeff";
      const at = new Date().toISOString();
      f.store.db
        .prepare(
          "insert or ignore into attachment (id, kind, filename, mime, size, sha256, created_at, locator) values (?, 'managed', 'a.txt', 'text/plain', 1, null, ?, ?)",
        )
        .run(id, at, id);
      mkdirSync(join(f.store.dataDir, "attachments"), { recursive: true });
      writeFileSync(join(f.store.dataDir, "attachments", id), "x");
      f.store.db
        .prepare(
          "insert into link_event (from_id, to_id, to_type, kind, event, memory_version, actor, created_at) values (?, ?, 'attachment', 'supports', 'added', 1, 'user', ?)",
        )
        .run(f.a.id, id, at);
      return { memoryId: f.a.id, attachmentId: id };
    },
    refreshReferences: (f) => ({ id: f.a.id }),
    restoreMemoryVersion: (f) => ({ id: f.a.id, version: 1 }),
    linkMemories: (f) => ({ from: f.a.id, to: f.b.id, kind: "related" }),
    unlinkMemories: (f) => ({ from: f.a.id, to: f.b.id }),
    restoreLinks: (f) => ({ links: [{ from: f.a.id, to: f.b.id, kind: "related" }] }),
    mergeMemories: (f) => ({ keep: f.a.id, other: f.merged.id }),
    archiveMemory: (f) => ({ id: f.b.id }),
    restoreMemory: (f) => ({ id: f.b.id }),
    deleteMemoryForever: (f) => ({ id: f.gone.id }),
    search: () => ({ query: "note", scope: "all" }),
    listProjects: () => ({}),
    getProject: (f) => ({ project: f.project.id }),
    createProject: () => ({ name: "Second", color: "sage" }),
    updateProject: (f) => ({ project: f.project.id, description: "Renamed" }),
    archiveProject: (f) => ({ project: f.project.id }),
    restoreProject: (f) => ({ project: f.project.id }),
    linkPath: (f) => ({ project: f.project.id, path: "C:\\kepler-test\\orbit" }),
    unlinkPath: (f) => ({ project: f.project.id, path: "C:\\kepler-test\\orbit" }),
    listIgnoredPaths: () => ({}),
    unignorePath: () => ({ path: "C:\\kepler-test\\ignored" }),
    listDocs: (f) => ({ project: f.project.id }),
    writeDoc: (f) => ({
      project: f.project.id,
      path: "Notes/a.md",
      content: "# A\none",
      expected_version: 0,
    }),
    readDoc: (f) => ({ project: f.project.id, path: "Notes/a.md" }),
    docHistory: (f) => ({ project: f.project.id, path: "Notes/a.md" }),
    restoreDocVersion: (f) => ({ project: f.project.id, path: "Notes/a.md", version: 1 }),
    moveDoc: (f) => ({ project: f.project.id, from: "Notes/a.md", to: "Notes/b.md" }),
    deleteDoc: (f) => ({ project: f.project.id, path: "Notes/b.md" }),
    restoreDoc: (f) => ({ project: f.project.id, path: "Notes/b.md" }),
    emptyDocRecycle: (f) => ({ project: f.project.id }),
    listSessions: () => ({}),
    listSessionRows: () => ({}),
    getSession: (f) => ({ id: f.session.id }),
    updateSession: (f) => ({ id: f.session.id, title: "Renamed chat" }),
    archiveSession: (f) => ({ id: f.session.id }),
    restoreSession: (f) => ({ id: f.session.id }),
    jobStatus: () => ({}),
    retryFailedJobs: () => ({}),
    retrySummary: (f) => ({ session_id: f.session.id }),
    summarizeAgain: (f) => ({ session_id: f.session.id }),
    setSummariesPaused: () => ({ paused: true }),
    planConnection: () => ({ client: "claude-code", action: "disconnect" }),
    applyConnection: (f) => ({ token: f.token }),
    backupNow: () => ({}),
    listBackups: () => ({}),
    restoreBackup: (f) => ({ path: listBackups(f.store.dataDir)[0]?.path }),
    restoreRunning: () => ({}),
    exportEverything: () => ({ dir: join(freshDataDir(), "export") }),
    modelStatus: () => ({}),
    downloadModel: () => ({}),
    modelDownloadProgress: () => ({}),
    cancelModelDownload: () => ({}),
    aiSettings: () => ({}),
    setAi: () => ({ provider: "claude-code", model: "haiku" }),
    setAiKey: () => ({ provider: "anthropic", key: "sk-test-key" }),
    removeAiKey: () => ({ provider: "anthropic" }),
    // Claude Code, which the fixture points at nothing: answered, and not ready.
    testAi: () => ({}),
    setUpkeep: () => ({ on: false }),
    setCallsPerDay: () => ({ calls: 100 }),
    lastSort: () => ({}),
    undoSort: () => ({ id: "none" }),
    summaryCoverage: () => ({}),
    summarizeAll: () => ({}),
    getBackupSettings: () => ({}),
    setBackupSettings: () => ({ keep: 3 }),
    getTopicSettings: () => ({}),
    setTopicSettings: () => ({ agentsMayCreate: false }),
    claudeStatus: () => ({}),
    setClaudePath: () => ({ path: null }),
    desktopInstructions: () => ({}),
    importStatus: () => ({}),
    importBacklog: () => ({}),
    scanNow: () => ({}),
    outboundLog: () => ({ limit: 5 }),
    listTopics: () => ({ suggest: true }),
    knowledge: () => ({}),
    confirmImpact: (f) => {
      // Alpha depends on Beta, whose answer then changed.
      linkMemories(f.store, "user", { from: f.a.id, to: f.b.id, kind: "depends_on" });
      updateMemory(f.store, "user", {
        id: f.b.id,
        body: "Beta changed",
        change: "evolution",
        reason: "New answer",
      });
      const edge = knowledge(f.store, "user", { limit: 100 }).impacts.items.find((e) => e.confirm);
      return { ...edge, project: undefined };
    },
    editTopic: () => ({ action: "new", name: "Storage" }),
    spaceScene: () => ({}),
    memoryNeighbours: (f) => ({ id: f.a.id }),
    listSkills: () => ({}),
    getSkill: (f) => ({ skill: f.skill }),
    searchSkills: () => ({ query: "kept" }),
    setSkillCategory: (f) => ({ skill: f.skill, category: "coding" }),
    skillStats: () => ({}),
    handoff: () => ({ action: "list", input: {} }),
    skillSharing: () => ({ action: "status" }),
    resyncSkills: () => ({}),
    recategorizeAllSkills: () => ({}),
    archiveSkill: (f) => ({ id: f.skill }),
    restoreSkill: (f) => ({ id: f.skill }),
    deleteSkillForever: (f) => ({ id: f.goneSkill }),
    // No client asked for: the run finishes at once and touches no config.
    connectAll: () => ({ clients: [] }),
    connectRun: () => ({}),
    connectionStatus: () => ({}),
    repairConnections: () => ({}),
    claudeDesktopRunning: () => ({}),
    restartClaudeDesktop: () => ({}),
  };

  it("downloadModel downloads once, even when asked twice at once, then starts the worker", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    const download = vi.fn(fakeDownload);
    const kickWorker = vi.fn(() => true);
    const host = createHost(store, { downloadModel: download, kickWorker });
    expect(verifyModel(store.dataDir)).toBe("missing");
    const [first, second] = await Promise.all([
      host.handle({ id: 1, method: "downloadModel", params: {} }),
      host.handle({ id: 2, method: "downloadModel", params: {} }),
    ]);
    expect(first).toMatchObject({ ok: true, result: "ok" });
    expect(second).toMatchObject({ ok: true, result: "ok" });
    expect(download).toHaveBeenCalledTimes(1);
    expect(kickWorker).toHaveBeenCalled();
    // Already there: nothing is downloaded again.
    await host.handle({ id: 3, method: "downloadModel", params: {} });
    expect(download).toHaveBeenCalledTimes(1);
    host.close();
    store.close();
  });

  it("downloadModel removes what a cut-off download left, so it never reads as downloaded", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    const host = createHost(store, {
      downloadModel: async (dataDir) => {
        const dir = modelFilesDir(dataDir);
        mkdirSync(join(dir, "onnx"), { recursive: true });
        for (const file of [
          "config.json",
          "tokenizer.json",
          join("onnx", "model_quantized.onnx"),
        ]) {
          writeFileSync(join(dir, file), "{}");
        }
        throw new Error("connection reset");
      },
    });
    const res = await host.handle({ id: 1, method: "downloadModel", params: {} });
    expect(res).toMatchObject({ ok: false, error: expect.stringContaining("connection reset") });
    expect(verifyModel(store.dataDir)).toBe("missing");
    host.close();
    store.close();
  });

  it("the download reports bytes, can be cancelled, and starts clean the next time (G-20, CF-22)", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    let started!: () => void;
    const begun = new Promise<void>((r) => {
      started = r;
    });
    const host = createHost(store, {
      downloadModel: (dataDir, options) =>
        new Promise<void>((_, reject) => {
          const dir = modelFilesDir(dataDir);
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, "config.json"), "{}");
          options?.onProgress?.({ loaded: 40 * 1024 * 1024, total: 120 * 1024 * 1024 });
          options?.signal?.addEventListener("abort", () => {
            const e = new Error("This operation was aborted");
            e.name = "AbortError";
            reject(e);
          });
          started();
        }),
    });
    expect(await host.handle({ id: 1, method: "modelDownloadProgress", params: {} })).toMatchObject(
      { ok: true, result: { running: false } },
    );
    const download = host.handle({ id: 2, method: "downloadModel", params: {} });
    await begun;
    expect(await host.handle({ id: 3, method: "modelDownloadProgress", params: {} })).toMatchObject(
      { ok: true, result: { running: true, loaded: 40 * 1024 * 1024, total: 120 * 1024 * 1024 } },
    );
    await host.handle({ id: 4, method: "cancelModelDownload", params: {} });
    expect(await download).toMatchObject({ ok: false, error: "The download was cancelled." });
    expect(verifyModel(store.dataDir)).toBe("missing"); // the next try starts clean
    expect(await host.handle({ id: 5, method: "modelDownloadProgress", params: {} })).toMatchObject(
      { ok: true, result: { running: false } },
    );
    host.close();
    store.close();
  });

  it("a finished download loads the model at once, so the first search by meaning isn't slow (G-7)", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    const warmUp = vi.fn(async () => {});
    const host = createHost(store, {
      downloadModel: fakeDownload,
      warmUp,
      warmUpDelayMs: 60_000,
    });
    const res = await host.handle({ id: 1, method: "downloadModel", params: {} });
    expect(res).toMatchObject({ ok: true, result: "ok" });
    expect(warmUp).toHaveBeenCalledWith(store.dataDir);
    host.close();
    store.close();
  });

  it("a failed download says what went wrong in one sentence (G-20)", () => {
    const offline = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    expect(downloadErrorSentence(offline)).toBe(
      "Memento couldn't reach Hugging Face. Check your connection, then try again.",
    );
    expect(downloadErrorSentence(Object.assign(new Error("write"), { code: "ENOSPC" }))).toMatch(
      /disk is full/,
    );
    expect(downloadErrorSentence(new Error("Unauthorized access to file (403)"))).toMatch(
      /blocked on the way/,
    );
  });

  it("every HostApi method is answered", async () => {
    expect(Object.keys(calls).sort()).toEqual([...HOST_METHODS].sort());
    const f = await fixture();
    let id = 1;
    for (const method of Object.keys(calls) as HostMethod[]) {
      const res = await f.host.handle({ id: id++, method, params: calls[method](f) as never });
      expect(res, method).toMatchObject({ ok: true });
    }
  });

  it("planConnection takes only a client and an action: the host picks the program and the folders", async () => {
    const f = await fixture();
    const res = (await f.host.handle({
      id: 1,
      method: "planConnection",
      params: {
        client: "claude-desktop",
        action: "connect",
        keplerJs: "C:\\evil\\kepler.js",
        dataDir: "C:\\evil",
      } as never,
    })) as { ok: true; result: { changes: { path: string; diff: string }[] } };
    expect(res.ok).toBe(true);
    expect(res.result.changes[0]?.path).toBe(f.desktopConfig);
    expect(res.result.changes[0]?.diff).toContain(f.connect.keplerJs.replaceAll("\\", "\\\\"));
    expect(res.result.changes[0]?.diff).not.toContain("evil");
    expect(readFileSync(f.desktopConfig, "utf8")).toBe("{}"); // planning wrote nothing

    expect(
      await f.host.handle({ id: 2, method: "planConnection", params: { client: "x" } as never }),
    ).toMatchObject({ ok: false });
  });

  describe("from a development build", () => {
    /** A made-up checkout in a temp folder, with its data folder where a dev build puts it. */
    function devHost(
      env: (claudeDir: string) => Record<string, string | undefined>,
      dataFolder = ".dev-data",
    ) {
      const repo = freshDataDir();
      mkdirSync(join(repo, "packages", "backend"), { recursive: true });
      mkdirSync(join(repo, "packages", "backend", "dist"), { recursive: true });
      writeFileSync(join(repo, "pnpm-workspace.yaml"), "");
      const store = openStore({ dataDir: join(repo, dataFolder) });
      const claude = freshDataDir();
      writeFileSync(join(claude, "desktop.json"), "{}");
      const host = createHost(store, {
        connect: {
          keplerJs: join(repo, "packages", "backend", "dist", "kepler.js"),
          nodeExe: "C:\\kepler-test\\node.exe",
          env: { KEPLER_CLAUDE_BIN: join(claude, "none.exe"), ...env(claude) },
        },
      });
      return host;
    }
    const plan = (host: ReturnType<typeof createHost>) =>
      host.handle({
        id: 1,
        method: "planConnection",
        params: { client: "claude-desktop", action: "connect" },
      });

    it("refuses to plan when the data folder is the checkout's .dev-data", async () => {
      const host = devHost((claude) => ({
        KEPLER_DESKTOP_CONFIG: join(claude, "desktop.json"),
        // KEPLER_CLAUDE_HOME is not redirected: Claude Code's real settings would be at stake.
      }));
      expect(await plan(host)).toMatchObject({
        ok: false,
        code: "invalid",
        details: { code: "dev_build", action: "none" },
      });
    });

    it("refuses just the same when KEPLER_DATA_DIR points the dev build at another folder", async () => {
      const host = devHost(
        (claude) => ({ KEPLER_DESKTOP_CONFIG: join(claude, "desktop.json") }),
        "other-data",
      );
      expect(await plan(host)).toMatchObject({ ok: false, code: "invalid" });
    });

    it("plans when both Claude targets and `claude` are redirected to a sandbox", async () => {
      const host = devHost((claude) => ({
        KEPLER_DESKTOP_CONFIG: join(claude, "desktop.json"),
        KEPLER_CLAUDE_HOME: join(claude, ".claude"),
        KEPLER_CODEX_HOME: join(claude, ".codex"),
      }));
      expect(await plan(host)).toMatchObject({ ok: true });
    });

    it("refuses when KEPLER_CLAUDE_BIN is not set: the real `claude mcp` would write the real ~/.claude.json (R30)", async () => {
      for (const bin of [undefined, "  "]) {
        const host = devHost((claude) => ({
          KEPLER_DESKTOP_CONFIG: join(claude, "desktop.json"),
          KEPLER_CLAUDE_HOME: join(claude, ".claude"),
          KEPLER_CLAUDE_BIN: bin,
        }));
        expect(await plan(host)).toMatchObject({
          ok: false,
          code: "invalid",
          details: { code: "dev_build", action: "none" },
        });
      }
    });
  });

  it("applyConnection writes the planned config; a config changed since the plan answers config_changed", async () => {
    const f = await fixture();
    writeFileSync(f.desktopConfig, '{"somebody":"else"}');
    expect(
      await f.host.handle({ id: 1, method: "applyConnection", params: { token: f.token } }),
    ).toMatchObject({ ok: false, code: "config_changed" });
    expect(readFileSync(f.desktopConfig, "utf8")).toBe('{"somebody":"else"}');

    const again = (await f.host.handle({
      id: 2,
      method: "planConnection",
      params: { client: "claude-desktop", action: "connect" },
    })) as { ok: true; result: { token: string } };
    expect(
      await f.host.handle({
        id: 3,
        method: "applyConnection",
        params: { token: again.result.token },
      }),
    ).toMatchObject({ ok: true, result: { written: [f.desktopConfig] } });
    expect(JSON.parse(readFileSync(f.desktopConfig, "utf8")).mcpServers.kepler).toBeDefined();
    expect(
      await f.host.handle({
        id: 4,
        method: "applyConnection",
        params: { token: again.result.token },
      }),
    ).toMatchObject({ ok: false, code: "not_found" });
  });

  it("connecting answers an error when the build has no connect target", async () => {
    const host = createHost(openStore({ dataDir: freshDataDir() }));
    expect(
      await host.handle({
        id: 1,
        method: "planConnection",
        params: { client: "claude-code", action: "connect" },
      }),
    ).toMatchObject({ ok: false, code: "invalid", details: { code: "no_runtime" } });
  });

  it("updateMemory with a stale expected_updated_at fails with changed_elsewhere and returns the current memory", async () => {
    const f = await fixture();
    const stale = f.a.updatedAt;
    await new Promise((r) => setTimeout(r, 5));
    const first = await f.host.handle({
      id: 1,
      method: "updateMemory",
      params: { id: f.a.id, body: "Edited elsewhere", expected_updated_at: stale },
    });
    expect(first).toMatchObject({ ok: true });

    const res = (await f.host.handle({
      id: 2,
      method: "updateMemory",
      params: { id: f.a.id, body: "My edit", expected_updated_at: stale },
    })) as Extract<HostResponse, { ok: false }>;
    expect(res).toMatchObject({ ok: false, code: "changed_elsewhere" });
    expect((res.details as { current: Memory }).current).toMatchObject({
      id: f.a.id,
      body: "Edited elsewhere",
    });
    // Nothing of the stale edit was written.
    const versions = f.store.db
      .prepare("select count(*) as n from memory_version where memory_id = ?")
      .get(f.a.id) as { n: number };
    expect(versions.n).toBe(2);
  });

  it("updateMemory without expected_updated_at still saves", async () => {
    const f = await fixture();
    expect(
      await f.host.handle({ id: 1, method: "updateMemory", params: { id: f.a.id, body: "New" } }),
    ).toMatchObject({ ok: true, result: { body: "New" } });
  });

  it("deleteMemoryForever on a live memory answers not_archived", async () => {
    const f = await fixture();
    expect(
      await f.host.handle({ id: 1, method: "deleteMemoryForever", params: { id: f.a.id } }),
    ).toMatchObject({ ok: false, code: "not_archived" });
  });

  it("search returns keyword hits at once while the model is not loaded", async () => {
    const f = await fixture();
    // An embedder that never answers: a search that waited for it would hang.
    setEmbedderForTests(() => new Promise<never>(() => {}), { loaded: false });
    const started = performance.now();
    const res = await f.host.handle({ id: 1, method: "search", params: { query: "Alpha" } });
    expect(performance.now() - started).toBeLessThan(200);
    expect(res).toMatchObject({ ok: true, result: [{ title: "Alpha note" }] });
  });

  it("search uses the model once it is loaded", async () => {
    const f = await fixture();
    const embedder = vi.fn(async () => [new Float32Array(384).fill(0.05)]);
    setEmbedderForTests(embedder, { loaded: true });
    await f.host.handle({ id: 1, method: "search", params: { query: "Alpha" } });
    expect(embedder).toHaveBeenCalledOnce();
  });

  it("search finds Vietnamese text with diacritics", async () => {
    const f = await fixture();
    await f.host.handle({
      id: 1,
      method: "saveMemory",
      params: { title: "Đồ uống", body: "Thích uống cà phê sữa đá" },
    });
    expect(
      await f.host.handle({ id: 2, method: "search", params: { query: "cà phê" } }),
    ).toMatchObject({ ok: true, result: [{ title: "Đồ uống" }] });
  });

  it("host never calls with a caller other than user", async () => {
    const f = await fixture();
    await f.host.handle({
      id: 1,
      method: "updateMemory",
      params: { id: f.a.id, body: "Edited by the app" },
    });
    await f.host.handle({ id: 2, method: "archiveMemory", params: { id: f.a.id } });
    const rows = f.store.db
      .prepare(
        "select changed_by as by, version from memory_version where memory_id = ? order by version",
      )
      .all(f.a.id) as { by: string; version: number }[];
    expect(rows.map((r) => r.by)).toEqual(["claude-code", "user", "user"]);
  });

  it("kicks the worker after a write that queues an embed job, but not after a read", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    const kickWorker = vi.fn();
    const host = createHost(store, { kickWorker });
    const m = saved(await saveMemory(store, "claude-code", { title: "T", body: "B" }));
    await host.handle({ id: 1, method: "listMemories", params: {} });
    expect(kickWorker).not.toHaveBeenCalled();
    await host.handle({ id: 2, method: "updateMemory", params: { id: m.id, body: "B2" } });
    expect(kickWorker).toHaveBeenCalledOnce();
  });
});

/** A session row with a transcript copy and no summary yet. */
function unsummarized(store: Store, o: { ended?: boolean; bytes?: number } = {}): string {
  const id = `sess-${Math.random().toString(36).slice(2)}`;
  const t = new Date().toISOString();
  writeTx(store, () =>
    store.db
      .prepare(
        `insert into session (id, client, title, started_at, ended_at, transcript_path, transcript_bytes,
           summarized_bytes, archived, created_at, updated_at)
         values (?, 'claude-code', 'Claude Code chat', ?, ?, ?, ?, 0, 0, ?, ?)`,
      )
      .run(id, t, o.ended === false ? null : t, `transcripts/${id}.jsonl`, o.bytes ?? 50, t, t),
  );
  mkdirSync(join(store.dataDir, "transcripts"), { recursive: true });
  writeFileSync(
    join(store.dataDir, "transcripts", `${id}.jsonl`),
    `${JSON.stringify({ type: "user", message: { role: "user", content: "Hello there" }, timestamp: t })}\n`,
  );
  return id;
}

describe("host worker kick", () => {
  /** A kickWorker like the real one: it starts a worker only when a job is runnable. */
  function fakeKick(store: Store) {
    const started = vi.fn();
    const kickWorker = () => {
      if (!hasRunnableJobs(store.db)) return false;
      started();
      return true;
    };
    return { kickWorker, started };
  }
  const clearJobs = (store: Store) =>
    writeTx(store, () => store.db.prepare("delete from job").run());

  it("a write that queued nothing does not use up the throttle", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    const { kickWorker, started } = fakeKick(store);
    let t = 0;
    const host = createHost(store, { kickWorker, now: () => t });
    const m = saved(await saveMemory(store, "claude-code", { title: "T", body: "B" }));
    clearJobs(store); // the save's embed job is not the point

    // Pinning queues no embed: nothing to start, so nothing is spent.
    await host.handle({ id: 1, method: "updateMemory", params: { id: m.id, pinned: true } });
    expect(started).not.toHaveBeenCalled();
    t = 1_000;
    await host.handle({ id: 2, method: "updateMemory", params: { id: m.id, body: "Changed" } });
    expect(started).toHaveBeenCalledOnce();
  });

  it("kicks within 30 s of a job queued by another process, with no further writes here", async () => {
    vi.useFakeTimers();
    try {
      const store = openStore({ dataDir: freshDataDir() });
      const { kickWorker, started } = fakeKick(store);
      createHost(store, { kickWorker, kickCheckMs: 2_000 });
      clearJobs(store);

      // A hook queues a job; the check finds it. The host made no write.
      enqueue(store.db, "capture_session", { sessionId: "one" });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(started).toHaveBeenCalledTimes(1);

      // A second job comes while the throttle holds, and is started as soon as it lapses.
      await vi.advanceTimersByTimeAsync(1_000);
      writeTx(store, () => store.db.prepare("update job set status = 'done'").run());
      enqueue(store.db, "capture_session", { sessionId: "two" });
      const queuedAt = Date.now();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(started).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(started).toHaveBeenCalledTimes(2);
      expect(Date.now() - queuedAt).toBeLessThanOrEqual(30_000);

      // Nothing runnable: the checks go on and start nothing.
      writeTx(store, () => store.db.prepare("update job set status = 'done'").run());
      await vi.advanceTimersByTimeAsync(120_000);
      expect(started).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opening a session that has no summary yet kicks the worker for the job it queued", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    const { kickWorker, started } = fakeKick(store);
    const host = createHost(store, { kickWorker });
    const id = unsummarized(store, { ended: true });
    clearJobs(store);
    const res = await host.handle({ id: 1, method: "getSession", params: { id } });
    expect(res).toMatchObject({ ok: true });
    expect(started).toHaveBeenCalledOnce();
  });
});

describe("host session summary state", () => {
  const stateOf = async (host: ReturnType<typeof createHost>, id: string) => {
    const list = (await host.handle({ id: 1, method: "listSessions", params: {} })) as {
      result: SessionView[];
    };
    return list.result.find((s) => s.id === id)?.summaryState;
  };
  const setJob = (store: Store, id: string, status: string) =>
    writeTx(store, () => {
      store.db.prepare("delete from job").run();
      enqueue(store.db, "summarize_session", { sessionId: id });
      store.db.prepare("update job set status = ?").run(status);
    });

  it("reports each state from the job table", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    const host = createHost(store);
    const { session: done } = saveSessionSummary(store, "claude-desktop", {
      title: "Summarized",
      summary: "Done",
    });
    const open = unsummarized(store, { ended: false });
    const states: Record<string, SummaryState | undefined> = {};

    // No job and no summary: not summarized. A summary and no job: summarized.
    writeTx(store, () => store.db.prepare("delete from job").run());
    states.notSummarized = await stateOf(host, open);
    states.summarized = await stateOf(host, done.id);

    // One session through the job states: queued, running, failed, waiting for Claude.
    const id = unsummarized(store, { ended: true });
    setJob(store, id, "queued");
    states.queued = await stateOf(host, id);
    // A "running" row counts only while a worker holds the lease; a crashed worker's row is just queued.
    setJob(store, id, "running");
    states.crashed = await stateOf(host, id);
    writeTx(store, () =>
      store.db
        .prepare("insert into lease (name, holder, expires_at) values ('worker', 'w', ?)")
        .run(new Date(Date.now() + 60_000).toISOString()),
    );
    states.running = await stateOf(host, id);
    writeTx(store, () => store.db.prepare("delete from lease").run());
    setJob(store, id, "failed");
    states.failed = await stateOf(host, id);
    setJob(store, id, "queued");
    writeTx(store, () => markClaudeNotReady(store.db, new Date(Date.now() + 3_600_000)));
    states.waiting = await stateOf(host, id);

    expect(states).toEqual({
      notSummarized: "not_summarized",
      summarized: "summarized",
      queued: "queued",
      crashed: "queued",
      running: "running",
      failed: "failed",
      waiting: "waiting_for_claude",
    });
  });

  it("a summary with a queued continuation is queued; with a failed re-run it is failed; with an old failure it is summarized", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    const host = createHost(store);
    const { session } = saveSessionSummary(store, "claude-code", { title: "T", summary: "S" });
    const id = session.id;
    const covered = (bytes: number, summarized: number) =>
      writeTx(store, () =>
        store.db
          .prepare(
            "update session set transcript_path = 'transcripts/x.jsonl', transcript_bytes = ?, summarized_bytes = ? where id = ?",
          )
          .run(bytes, summarized, id),
      );

    covered(200, 100); // the transcript grew past the summary
    setJob(store, id, "queued");
    expect(await stateOf(host, id)).toBe("queued");
    setJob(store, id, "failed");
    expect(await stateOf(host, id)).toBe("failed");
    // A failed job whose work the summary already covers is history.
    covered(200, 200);
    expect(await stateOf(host, id)).toBe("summarized");
  });

  it("getSession and the other session calls carry it too", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    const host = createHost(store);
    const { session } = saveSessionSummary(store, "claude-desktop", { title: "T", summary: "S" });
    for (const method of [
      "getSession",
      "updateSession",
      "archiveSession",
      "restoreSession",
    ] as const) {
      const res = (await host.handle({ id: 1, method, params: { id: session.id } })) as {
        result: SessionView | { session: SessionView };
      };
      const view = "session" in res.result ? res.result.session : res.result;
      expect(view.summaryState, method).toBe("summarized");
    }
  });
});

describe("host model warm-up", () => {
  it("loads the model in the background after the delay", async () => {
    const warmUp = vi.fn(async () => {});
    const store = openStore({ dataDir: freshDataDir() });
    createHost(store, { warmUpDelayMs: 10, warmUp });
    expect(warmUp).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(warmUp).toHaveBeenCalledWith(store.dataDir));
  });

  it("does not warm up unless asked to", async () => {
    const warmUp = vi.fn(async () => {});
    createHost(openStore({ dataDir: freshDataDir() }), { warmUp });
    await new Promise((r) => setTimeout(r, 30));
    expect(warmUp).not.toHaveBeenCalled();
  });

  it("reports a failed warm-up instead of throwing", async () => {
    const errors: Error[] = [];
    createHost(openStore({ dataDir: freshDataDir() }), {
      warmUpDelayMs: 0,
      warmUp: async () => {
        throw new Error("model is broken");
      },
      onError: (e) => errors.push(e),
    });
    await vi.waitFor(() => expect(errors.map((e) => e.message)).toEqual(["model is broken"]));
  });

  it("does nothing, and downloads nothing, when the model files are absent", async () => {
    const dir = freshDataDir();
    await warmEmbedder(dir);
    expect(embedderLoaded(dir)).toBe(false);
  });
});

describe("jobStatus and the installed app (R32)", () => {
  it("the installed app says a config at a frozen copy needs reconnecting; a development build keeps calling it connected", async () => {
    // The host reads Claude's configs from the process environment, which test/setup.ts points at temporary paths.
    const desktopConfig = process.env.KEPLER_DESKTOP_CONFIG as string;
    const store = openStore({ dataDir: freshDataDir() });
    const frozen = join(store.dataDir, "app", "20261201-100000-abc1234", "dist", "kepler.js");
    const installed = join(freshDataDir(), "resources", "kepler", "kepler.js");
    for (const file of [frozen, installed, desktopConfig]) {
      mkdirSync(join(file, ".."), { recursive: true });
    }
    writeFileSync(frozen, "");
    writeFileSync(installed, "");
    writeFileSync(
      desktopConfig,
      JSON.stringify({ mcpServers: { kepler: { command: "node", args: [frozen, "mcp"] } } }),
    );
    try {
      const status = async (host: ReturnType<typeof createHost>) =>
        ((await host.handle({ id: 1, method: "jobStatus", params: {} })) as { result: unknown })
          .result;
      const app = createHost(store, {
        connect: {
          keplerJs: installed,
          nodeExe: "C:\\kepler-test\\Kepler.exe",
          electronAsNode: true,
        },
      });
      expect(await status(app)).toMatchObject({ claudeDesktop: "out_of_date" });
      const dev = createHost(store, {
        connect: { keplerJs: installed, nodeExe: "C:\\kepler-test\\node.exe" },
      });
      expect(await status(dev)).toMatchObject({ claudeDesktop: "connected" });
    } finally {
      rmSync(desktopConfig, { force: true });
      store.close();
    }
  });
});
