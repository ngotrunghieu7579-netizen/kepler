import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { setUpkeep } from "../src/ai/upkeep.js";
import { migrate, SCHEMA_VERSION } from "../src/db/migrate.js";
import { create } from "../src/handoffs/core.js";
import { createMcpServer } from "../src/mcp/server.js";
import { writeDoc } from "../src/ops/docs.js";
import { knowledge } from "../src/ops/knowledge.js";
import { linkMemories } from "../src/ops/links.js";
import { forgetMemory, type SaveMemoryInput, saveMemory, updateMemory } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import { reviewConflict, reviewPage } from "../src/ops/reviews.js";
import { searchMemory } from "../src/ops/search.js";
import { editTopic } from "../src/ops/topics.js";
import { freshStore, saved } from "./helpers.js";

function fixture() {
  const store = freshStore();
  const project = createProject(store, "user", { name: "Dispatch" }).id;
  const section = (name: string, parentId?: string) => {
    const id = editTopic(store, "user", { project, action: "new", name, parentId }).topicId;
    if (!id) throw Error("Missing section");
    return id;
  };
  const backend = section("Backend"),
    storage = section("Database", backend),
    ops = section("Operations");
  const save = async (title: string, body: string, extra: Partial<SaveMemoryInput> = {}) =>
    saved(
      await saveMemory(
        store,
        "user",
        { project, title, body, topic: "Database", ...extra },
        { vectorCheck: false },
      ),
    ).id;
  const read = (section?: string) => knowledge(store, "user", { project, section });
  return { store, project, backend, storage, ops, save, read };
}
describe("knowledge projection", () => {
  it("rejects applying an old proposal over a concurrent source or structure change", async () => {
    const { store, save, read, project, ops } = fixture();
    const id = await save("Queue", "Save writes to a local queue.", { topic: undefined });
    const before = read();
    const pending = {
      action: "new",
      project,
      name: "Queue",
      expectedStructure: before.structure,
      ids: [id],
    } as const;
    updateMemory(store, "user", { id, body: "The worker writes directly." });
    expect(() =>
      editTopic(store, "user", { ...pending, ids: [id], expectedVersions: [{ id, version: 1 }] }),
    ).toThrow(/changed/);
    editTopic(store, "user", { action: "move", project, ids: [id], destination: ops });
    expect(() => editTopic(store, "user", { ...pending, ids: [id] })).toThrow(/changed/);
    expect(read().sections.map((t) => t.name)).not.toContain("Queue");
    expect(read(ops).records.items[0]?.id).toBe(id);
  });
  it("finds section body matches before ranking and refuses stale section selections", async () => {
    const { store, project, save, read, storage, backend } = fixture();
    const other = createProject(store, "user", { name: "Outside" }).id;
    await expect(
      save("Save race", "Must not leak.", {
        project: other,
        topic: undefined,
        section_id: storage,
      }),
    ).rejects.toThrow(/section/);
    expect(knowledge(store, "user", { project: other }).active).toBe(0);
    const id = await save("Engine", "Read the transaction log for recovery.", {
      topic: undefined,
      section_id: storage,
    });
    await save("Transaction log", "A personal claim.", { topic: undefined, project: undefined });
    await save("Transaction log", "A different section.", { topic: "Operations" });
    expect(read(storage).records.items[0]?.id).toBe(id);
    expect(
      (
        await searchMemory(store, "user", { project, section: backend, query: "transaction log" })
      ).map((m) => m.id),
    ).toEqual([id]);
    expect(
      await searchMemory(store, "user", { project, section: "unfiled", query: "transaction" }),
    ).toEqual([]);
    expect(
      await searchMemory(store, "user", { section: "all", query: "transaction" }),
    ).toHaveLength(1);
  });
  it("discovers shared evidence, notices a new document revision and clears the check on re-stamp", async () => {
    const { store, project, save, read, storage, ops } = fixture();
    const path = "schedule.md";
    writeDoc(store, "user", { project, path, content: "# Nightly exports\nRun at midnight." });
    const doc = store.db
      .prepare("select id from document where path=?")
      .pluck()
      .get(path) as string;
    const a = await save("Export schedule", "Run at midnight.", {
      links: [{ to: doc, kind: "supports" }],
    });
    await save("Monitor", "Check exports at 01:00.", {
      topic: "Operations",
      links: [{ to: doc, kind: "supports" }],
    });
    expect(read(storage).related[0]?.id).toBe(ops);
    expect(read(storage).facets[0]?.statements[0]?.context?.[0]?.target.path).toBe(path);
    expect(read().connections.items.some((e) => e.relation === "shared_evidence")).toBe(true);
    writeDoc(store, "user", {
      project,
      path,
      expected_version: 1,
      content: "# Nightly exports\nRun at 03:00.",
    });
    expect(read().current).toBe(0);
    expect(read().impacts.total).toBe(2);
    linkMemories(store, "user", { from: a, to: doc, kind: "supports" });
    expect(read().current).toBe(1);
  });
  it("groups repeated evidence with exact versions and separates unresolved information without editing sources", async () => {
    const { store, save, read, backend, storage, ops } = fixture();
    const a = await save(
      "Storage engine",
      "SQLite runs locally. Backups must be encrypted. Is replication needed?",
      { also_topics: ["Operations"] },
    );
    const b = await save("Local persistence", "SQLite runs locally.");
    const view = read(backend);
    expect(view.facets.map((f) => f.type)).toEqual(["implementation", "constraints", "questions"]);
    expect(view.facets[0]?.statements[0]).toMatchObject({
      support: 2,
      text: "SQLite runs locally.",
    });
    expect(view.related[0]).toMatchObject({ id: ops, count: 1 });
    expect(view.sections.find((t) => t.id === storage)?.count).toBe(2);
    expect(read().active).toBe(2);
    linkMemories(store, "user", { from: a, to: b, kind: "conflicts_with" });
    expect(read().review.items.map((r) => r.status)).toEqual(["conflicting", "conflicting"]);
    expect(read().facets).toHaveLength(0);
    linkMemories(store, "user", { from: b, to: a, kind: "supersedes" });
    expect(read().previous.items[0]?.id).toBe(a);
    expect(read().current).toBe(1);
    forgetMemory(store, "user", { id: b });
    expect(read().current).toBe(1);
    expect(read().facets[0]?.statements[0]?.sources[0]).toMatchObject({ id: a, version: 1 });
  });
  it("follows an evolution through dependencies, documents and active handoffs, including a cycle", async () => {
    const { store, project, save, read, ops } = fixture();
    const engine = await save("Storage engine", "SQLite stores all jobs.");
    const backup = await save("Snapshot schedule", "Nightly exports use the backup API.", {
      topic: "Operations",
      kind: "decision",
      links: [{ to: engine, kind: "depends_on" }],
    });
    const downstream = await save("Recovery", "Restore from the latest export.", {
      topic: "Operations",
      links: [{ to: backup, kind: "depends_on" }],
    });
    linkMemories(store, "user", { from: backup, to: downstream, kind: "depends_on" });
    writeDoc(store, "user", {
      project,
      path: "runbook.md",
      content: "# Recovery\nUse SQLite online backups.",
    });
    create(
      { store, hours: 24, client: "test", connection: "a", grants: [], allows: () => true },
      { project, title: "Verify failover", objective: "Rehearse rolling back", memories: [engine] },
    );
    expect(read().review.total).toBe(0);
    updateMemory(store, "user", {
      id: engine,
      body: "PostgreSQL stores all jobs.",
      change: "evolution",
      reason: "Need concurrent writers",
    });
    const result = read();
    expect(result.current).toBe(1);
    expect(result.history.items[0]?.prior).toContain("SQLite");
    expect(result.impacts.items.some((c) => c.target.path === "runbook.md")).toBe(true);
    expect(result.impacts.items.some((c) => c.target.title === "Verify failover")).toBe(true);
    expect(read(ops).review.total).toBe(2);
    expect(read().facets[0]?.statements[0]?.text).toContain("PostgreSQL");
    linkMemories(store, "user", { from: backup, to: engine, kind: "depends_on" });
    expect(read(ops).review.total).toBe(0);
  });
  it("respects scope and handoff grants over MCP, exposes no desktop membership list", async () => {
    const { store, project, save, storage } = fixture();
    const id = await save("Local persistence", "Only this project's claim.");
    const outside = createProject(store, "user", { name: "Elsewhere" }).id;
    const privateId = await save("Unrelated", "Different scope", {
      project: outside,
      topic: undefined,
    });
    linkMemories(store, "user", { from: id, to: privateId, kind: "related" });
    expect(() => knowledge(store, "user", { project: outside, section: storage })).toThrow();
    create(
      { store, hours: 24, client: "test", connection: "a", grants: [], allows: () => true },
      { project, title: "Restricted", objective: "Update credentials", memories: [id] },
    );
    const server = createMcpServer({ store, env: { KEPLER_HANDOFF_KEY: "wrong" } });
    const [one, two] = InMemoryTransport.createLinkedPair();
    await server.connect(one);
    const client = new Client({ name: "codex-mcp-client", version: "1" });
    await client.connect(two);
    try {
      const result = await client.callTool({
        name: "knowledge_get",
        arguments: { project, section: storage },
      });
      expect(result.isError).toBeFalsy();
      expect(JSON.stringify(result)).toContain(id);
      expect(JSON.stringify(result)).not.toMatch(/Restricted|Unrelated|membership/);
      expect(JSON.stringify(result)).not.toContain(privateId);
    } finally {
      await client.close();
    }
  });
  it("offers a reviewable subject without duplicates or agent writes, and ignores age", async () => {
    const { store, save, read, project } = fixture();
    for (const kind of ["Rotation", "Revocation", "Scopes"])
      await save(`OAuth ${kind}`, "Keep tokens private.", { topic: undefined });
    store.db.exec("update memory set created_at='2010-01-01',updated_at='2010-01-01'");
    expect(read().current).toBe(3);
    const offer = read("unfiled").suggestions[0];
    if (!offer) throw Error("Missing proposal");
    expect(offer.name).toBe("OAuth");
    expect(offer.sources.length).toBe(3);
    editTopic(store, "user", { project, action: "new", name: "OAuth" });
    expect(read().suggestions).toHaveLength(0);
  });
  it("backfills renamed checkout disputes, protects both revisions and honors user decisions", async () => {
    const { store, save, read, project } = fixture();
    const a = await save(
      "One checkout for development",
      "Work only in C:\\Users\\me\\Projects\\OldApp.",
      { kind: "decision" },
    );
    const b = await save(
      "Working copy",
      "The repo lives at C:\\Users\\me\\Projects\\NewApp. It was renamed from Projects\\OldApp.",
    );
    await save("Public repo", "Always use the GitHub repository owner/OldApp.");
    await save("Different checkout", "Use only C:\\Users\\me\\Projects\\OldApp.", {
      project: undefined,
      topic: undefined,
    });
    expect(read().disputes.total).toBe(1);
    // Simulate the installed schema containing both claims before this rule existed.
    store.db.exec("delete from conflict_review; pragma user_version=23");
    migrate(store.db);
    setUpkeep(store, true);
    setUpkeep(store, false);
    const result = read();
    expect(result.review.total).toBe(2);
    expect(result.current).toBe(1);
    expect(result.facets.flatMap((f) => f.statements.flatMap((s) => s.sources))).not.toContainEqual(
      expect.objectContaining({ id: a }),
    );
    const review = result.disputes.items[0]?.reviewId;
    if (!review) throw Error("Missing checkout review");
    expect(reviewPage(store, { id: review, offset: 0 })?.row.model).toBe("checkout");
    expect(knowledge(store, "codex", { project }).disputes.items[0]?.reviewId).toBe(review);
    // A pair under review is decided there, not linked by hand.
    expect(() => linkMemories(store, "codex", { from: a, to: b, kind: "conflicts_with" })).toThrow(
      /review/,
    );
    expect(() => updateMemory(store, "codex", { id: a, body: "Never mind." })).toThrow(/conflict/);
    const choice = {
      id: review,
      expected: "possible",
      action: "context",
      reason: "Separate build targets.",
    } as const;
    reviewConflict(store, "user", choice);
    updateMemory(store, "user", { id: a, pinned: true });
    expect(read().disputes.total).toBe(0);
    updateMemory(store, "user", {
      id: a,
      body: "Use only C:/Users/me/Projects/OldApp for builds.",
    });
    const second = read().disputes.items[0]?.reviewId;
    if (!second) throw Error("Missing revised review");
    expect(second).not.toBe(review);
    updateMemory(store, "user", { id: a, body: "Work only in C:/users/me/projects/newapp." });
    expect(() => reviewConflict(store, "user", { ...choice, id: second })).toThrow(/changed/);
    expect(read().disputes.total).toBe(0);
    expect(read().records.items.find((m) => m.id === b)?.version).toBe(1);
  });

  it("preserves spaces in bare, quoted and backticked Windows paths and stops at prose", async () => {
    const { save, read } = fixture();
    const dir = "C:\\Users\\me\\Memory app dev";
    await save("Primary checkout", `The only checkout is ${dir}. Switch branches there.`);
    await save("Working copy", `The working copy must always be \`${dir}\`.`);
    await save("Build workspace", `Work only in "${dir}" for builds.`);
    await save("Workspace instructions", "Work only in C:/users/me/Memory app dev for builds.");
    expect(read().disputes.total).toBe(0);
    await save("Separate checkout", "Develop only in C:\\Users\\me\\Memory archive.");
    expect(read().disputes.total).toBe(4);
  });

  it("separates rename endpoints with spaces and runs the backfill only at the final schema", async () => {
    const { store, save, read } = fixture();
    await save("Working copy", "The only checkout is C:\\Work\\Old project.");
    await save(
      "Checkout moved",
      "The checkout moved from C:\\Work\\Old project to C:\\Work\\New project.",
    );
    expect(read().disputes.total).toBe(1);
    const db = store.db;
    db.exec(`delete from conflict_review;
      pragma user_version=23;
      create temp trigger abort_review before insert on conflict_review begin
        select raise(abort,'test failure');
      end;`);
    expect(() => migrate(db)).toThrow(/test failure/);
    expect(db.pragma("user_version", { simple: true })).toBe(23);
    db.exec(`drop trigger abort_review;
      create temp table observed_schema (version integer);
      create temp trigger record_schema before insert on conflict_review begin
        insert into observed_schema select user_version from pragma_user_version;
      end;`);
    migrate(db);
    migrate(db);
    expect(db.prepare("select version from observed_schema").pluck().all()).toEqual([
      SCHEMA_VERSION,
    ]);
    expect(
      db.prepare("select value from meta where key='checkout_reviews_pending'").get(),
    ).toBeUndefined();
    expect(read().disputes.total).toBe(1);
  });

  it("detects changed canonical paths without a rename and ignores dates and incidental paths", async () => {
    const { save, read } = fixture();
    await save("Canonical checkout", "The canonical checkout is /work/one.");
    await save("Example checkout", "Never build in /work/two. Example checkout at /tmp/testing.");
    await save("Checkout guidelines", "Use /work/one for logs.");
    expect(read().review.total).toBe(0);
    await save("New workspace", "The canonical workspace is /work/two.");
    expect(read().review.total).toBe(2);
  });

  it("shares the impact budget fairly, groups lost terms by source and prioritizes verified links", async () => {
    const { store, project, save, read } = fixture();
    for (let i = 0; i < 38; i++) {
      const old = await save(
        `Prior ${i}`,
        "OldAPI" +
          i +
          " OldData" +
          i +
          " StoreKit" +
          i +
          " LegacyUI" +
          i +
          " CLI HOME GitHub Ctrl+K",
      );
      await save(`Current ${i}`, "Now uses the platform tools.", {
        links: [{ to: old, kind: "supersedes" }],
      });
    }
    const a = await save("Storage engine", "SQLite and WAL are available.");
    const b = await save("Importer", "SQLite powers imports.");
    const c = await save("Backup plan", "Use a daily backup.", {
      links: [{ to: a, kind: "depends_on" }],
    });
    writeDoc(store, "user", {
      project,
      path: "restore.md",
      content: "# Recovery\nUse SQLite online backups in WAL mode.",
    });
    writeDoc(store, "user", { project, path: "misc.md", content: "# GitHub\nCLI HOME Ctrl+K" });
    for (const id of [a, b])
      updateMemory(store, "user", {
        id,
        body: "PostgreSQL now stores the data.",
        change: "evolution",
        reason: "Parallel writers",
      });
    const view = read();
    expect(view.scan).toMatchObject({ partial: true, olderChanges: true, tested: 128 });
    expect(view.impacts.items[0]?.source.id).toBe(c);
    const docs = view.impacts.items.filter((e) => e.target.type === "document");
    expect(docs.map((e) => e.source.id).sort()).toEqual([a, b].sort());
    expect(docs.every((e) => e.target.path === "restore.md" && e.previous?.version === 1)).toBe(
      true,
    );
    expect(docs.find((e) => e.source.id === a)?.matches).toEqual(["SQLite", "WAL"]);
    writeDoc(store, "user", {
      project,
      path: "restore.md",
      expected_version: 1,
      content: "Use PostgreSQL.",
    });
    expect(read().impacts.items.some((e) => e.target.type === "document")).toBe(false);
  });

  it("answers architecture, dependency, rationale and change questions across unfiled sources and pages", async () => {
    const { store, project, save, read, storage } = fixture();
    const engine = await save("Storage engine", "SQLite stores pending jobs.", {
      topic: undefined,
    });
    const choice = await save(
      "Concurrency",
      "We chose SQLite WAL because offline writers must resume after restart.",
      { topic: undefined, kind: "decision", links: [{ to: engine, kind: "depends_on" }] },
    );
    const late = await save(
      "Operations manual",
      `${"Long unrelated text. ".repeat(110)}SQLite cannot run on network drives.`,
      { topic: undefined },
    );
    for (let i = 0; i < 12; i++)
      await save(`Experience ${i}`, `SQLite handles case ${i}.`, { topic: undefined });
    const readSubject = (statementOffset = 0) =>
      knowledge(store, "codex", { project, subject: "SQLite", statementOffset });
    const view = readSubject(),
      first = view.facets.flatMap((f) => f.statements);
    expect(
      first.some(
        (t) =>
          t.text.includes("because") &&
          t.sources[0]?.id === choice &&
          t.context?.some((e) => e.target.id === engine),
      ),
    ).toBe(true);
    expect(first.some((t) => t.text.includes("network drives") && t.sources[0]?.id === late)).toBe(
      true,
    );
    expect(
      knowledge(store, "codex", { project, section: storage, subject: "SQLite" }).facets,
    ).toHaveLength(0);
    const second = readSubject(8).facets.flatMap((f) => f.statements);
    expect(new Set([...first, ...second].map((s) => s.text)).size).toBe(15);
    const brief = read().briefs.items.find((g) => g.name === "SQLite");
    expect(new Set(brief?.statements.map((s) => s.source.id)).size).toBeGreaterThan(1);
    updateMemory(store, "user", {
      id: engine,
      body: "PostgreSQL stores jobs.",
      change: "evolution",
      reason: "More writers",
    });
    expect(JSON.stringify(readSubject().facets)).not.toContain(choice);
    expect(read().history.items[0]?.prior).toContain("SQLite");
  });

  it("preflights existing-topic matches, reports overlaps, and pages beyond 50 candidates", async () => {
    const { store, project, save, read } = fixture();
    const vector = new Float32Array(384);
    vector[0] = 1;
    const embed = (id: string) =>
      store.db
        .prepare("insert into memory_vec(rowid,embedding) select rowid,? from memory where id=?")
        .run(Buffer.from(vector.buffer), id);
    for (let i = 0; i < 3; i++) embed(await save(`Storage ${i}`, "Current evidence."));
    const excluded = await save("OAuth claim", "Already matches the database topic.", {
      topic: undefined,
    });
    embed(excluded);
    for (let i = 0; i < 55; i++)
      await save(`Dispatch OAuth ${i}`, "Authorization scopes.", { topic: undefined });
    for (let i = 0; i < 5; i++)
      await save(`Key rotation ${i}`, i === 0 ? "OAuth lifetime." : "A renewal.", {
        topic: undefined,
      });
    const view = read();
    expect(view.suggestions.map((g) => g.name)).not.toContain("Dispatch");
    const group = view.suggestions.find((g) => g.name === "OAuth");
    if (!group) throw Error("Missing OAuth group");
    expect(group.count).toBe(56);
    expect(group.sources).toHaveLength(56);
    expect(group.overlap).toBe(1);
    expect(group.sources.map((m) => m.id)).not.toContain(excluded);
    const tail = knowledge(store, "codex", { project, offset: 50, limit: 10 }).suggestions.find(
      (g) => g.name === "OAuth",
    );
    expect(tail?.sources).toEqual(group.sources.slice(50));
    writeFileSync(
      join(store.dataDir, "config.json"),
      JSON.stringify({ topics: { agentsMayCreate: true } }),
    );
    const accepted = editTopic(store, "codex", {
      project,
      action: "new",
      name: group.name,
      id: group.parentId,
      ids: group.sources.map((m) => m.id),
      expectedStructure: view.structure,
      expectedVersions: group.sources,
    });
    expect(read(accepted.topicId ?? "").active).toBe(56);
  });

  it("offers a reasoned link across sections, rejects stale confirmations and tracks the confirmed dependency", async () => {
    const { store, project, save, read } = fixture();
    const a = await save("Skill categories", "Categories map to icons.", {
      topic: "Skill library",
    });
    const b = await save("Skills sheet controls", "Icons indicate sync.", {
      topic: "Skills sheet",
    });
    const section = read().sections.find((s) => s.name === "Skills sheet")?.id;
    const v = read(section),
      pair = v.linkSuggestions.items[0];
    expect(pair?.via).toMatch(/section names/);
    expect(v.suggestedSections.map((s) => s.id)).toContain(
      v.sections.find((t) => t.name === "Skill library")?.id,
    );
    expect(v.connections.total).toBe(0);
    const expected = { projectId: project, from: 1, to: 1 };
    updateMemory(store, "user", { id: a, body: "Categories map to icons and tags." });
    const input = { from: b, to: a, kind: "depends_on" } as const;
    expect(() => linkMemories(store, "user", { ...input, expected })).toThrow(/changed/);
    linkMemories(store, "user", { ...input, expected: { ...expected, to: 2 } });
    expect(read(section).linkSuggestions.total).toBe(0);
    expect(read(section).related).toHaveLength(1);
    updateMemory(store, "user", {
      id: a,
      body: "Categories are retired.",
      change: "evolution",
      reason: "Use search.",
    });
    expect(read(section).review.items[0]?.id).toBe(b);
  });
  it("bounds the projection with thousands of memories and preserves paging", () => {
    const { store, project } = fixture();
    store.db
      .prepare(`with recursive x(n) as (select 1 union all select n+1 from x where n<4000)
 insert into memory (id,title,body,kind,scope,project_id,source,created_at,updated_at)
 select 'm'||n,'Database migration '||n,'Step '||n||' requires read-only traffic.','fact','project',?,'user','2024','2024' from x`)
      .run(project);
    const start = performance.now();
    const result = knowledge(store, "codex", { project, offset: 3995 });
    console.log("4000-record knowledge read (ms)", Math.round(performance.now() - start));
    expect(result.records.items.length).toBe(5);
    expect(result.active).toBe(4000);
    expect(JSON.stringify(result).length).toBeLessThan(40000);
  });
});
