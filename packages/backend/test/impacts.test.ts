import { describe, expect, it } from "vitest";
import { writeDoc } from "../src/ops/docs.js";
import { knowledge } from "../src/ops/knowledge.js";
import { linkMemories } from "../src/ops/links.js";
import { type SaveMemoryInput, saveMemory, updateMemory } from "../src/ops/memory.js";
import { archiveProject, createProject } from "../src/ops/projects.js";
import { confirmImpact } from "../src/ops-app-only/impacts.js";
import { freshStore, saved } from "./helpers.js";

function fixture() {
  const store = freshStore();
  const project = createProject(store, "user", { name: "Dispatch" }).id;
  const save = async (title: string, body: string, extra: Partial<SaveMemoryInput> = {}) =>
    saved(
      await saveMemory(
        store,
        "user",
        { project, title, body, kind: "fact", force: true, ...extra },
        { vectorCheck: false },
      ),
    ).id;
  const read = (caller: "user" | "codex" = "user") =>
    knowledge(store, caller, { project, limit: 100 });
  type Edge = ReturnType<typeof read>["impacts"]["items"][number];
  const evolve = (id: string, body: string) =>
    updateMemory(store, "user", { id, body, change: "evolution", reason: "It changed" });
  const answer = ({ source, target, relation, previous, confirm }: Edge) => {
    if (!confirm) throw Error("This item cannot be confirmed");
    return confirmImpact(store, "user", {
      project,
      source: { id: source.id, version: source.version },
      target: { id: target.id, type: target.type },
      relation,
      confirm,
      previous: previous && { id: previous.id, version: previous.version },
    });
  };
  const only = () => {
    const [edge, ...rest] = read().impacts.items;
    if (!edge || rest.length) throw Error(`Expected one item, got ${rest.length + (edge ? 1 : 0)}`);
    return edge;
  };
  return { store, project, save, read, evolve, answer, only };
}

describe("still true", () => {
  it("hides a confirmed mention until either side changes", async () => {
    const { store, save, read, evolve, answer, only } = fixture();
    const engine = await save("Engine", "SQLite stores pending jobs.");
    const backups = await save("Backups", "Online snapshots because SQLite stays available.");
    evolve(engine, "PostgreSQL stores pending jobs.");
    expect(only().target.id).toBe(backups);
    answer(only());
    expect(read().impacts.total).toBe(0);
    expect(read("codex").impacts.total).toBe(0);
    updateMemory(store, "user", { id: backups, body: "Hourly snapshots because SQLite is up." });
    expect(only().target.id).toBe(backups);
    answer(only());
    expect(read().impacts.total).toBe(0);
    updateMemory(store, "user", { id: engine, body: "PostgreSQL stores all pending jobs." });
    expect(read().impacts.total).toBe(1);
  });

  it("clears a changed dependency and brings the memory back into the summary", async () => {
    const { save, read, evolve, answer, only } = fixture();
    const engine = await save("Engine", "The database stores pending work.");
    const recovery = await save("Recovery", "Run nightly exports.", {
      links: [{ to: engine, kind: "depends_on" }],
    });
    evolve(engine, "The database stores all work.");
    const status = () => read().records.items.find((m) => m.id === recovery)?.status;
    expect(status()).toBe("review");
    answer(only());
    expect(status()).toBe("current");
    expect(read().impacts.total).toBe(0);
  });

  it("records changed document evidence again", async () => {
    const { store, project, save, read, answer, only } = fixture();
    writeDoc(store, "user", { project, path: "a.md", content: "# Exports\nMidnight." });
    const doc = store.db.prepare("select id from document").pluck().get() as string;
    const id = await save("Export schedule", "Run at midnight.");
    linkMemories(store, "user", { from: id, to: doc, kind: "supports" });
    writeDoc(store, "user", { project, path: "a.md", expected_version: 1, content: "# E\nLater." });
    answer(only());
    expect(read().impacts.total).toBe(0);
    expect(read().current).toBe(1);
  });

  it("refuses an answer about versions the user did not see", async () => {
    const { store, save, read, evolve, answer, only } = fixture();
    const engine = await save("Engine", "SQLite stores pending jobs.");
    const backups = await save("Backups", "Online snapshots because SQLite stays available.");
    evolve(engine, "PostgreSQL stores pending jobs.");
    const seen = only();
    updateMemory(store, "user", { id: backups, body: "SQLite snapshots every hour." });
    expect(() => answer(seen)).toThrow(/changed/);
    expect(read().impacts.total).toBe(1);
    const latest = only();
    evolve(engine, "MariaDB stores pending jobs.");
    expect(() => answer(latest)).toThrow(/changed/);
  });

  it("shows the matches behind eight confirmed ones", async () => {
    const { save, read, evolve, answer } = fixture();
    const engine = await save("Engine", "SQLite stores pending jobs.");
    for (let i = 0; i < 10; i++) await save(`Backup ${i}`, `Snapshot ${i} reads SQLite.`);
    evolve(engine, "PostgreSQL stores pending jobs.");
    const first = read().impacts.items;
    expect(first).toHaveLength(8);
    for (const edge of first) answer(edge);
    expect(read().impacts.items).toHaveLength(2);
  });

  it("keeps a document match separate from a memory match", async () => {
    const { store, project, save, read, evolve, answer } = fixture();
    const engine = await save("Engine", "SQLite stores pending jobs.");
    const backups = await save("Backups", "Online snapshots because SQLite stays available.");
    writeDoc(store, "user", { project, path: "db.md", content: "# Guide\nOpen SQLite first." });
    evolve(engine, "PostgreSQL stores pending jobs.");
    const doc = read().impacts.items.find((e) => e.target.type === "document");
    if (!doc) throw Error("Missing the document match");
    answer(doc);
    expect(read().impacts.items.map((e) => e.target.id)).toEqual([backups]);
    writeDoc(store, "user", {
      project,
      path: "db.md",
      expected_version: 1,
      content: "# Guide\nOpen SQLite now.",
    });
    expect(read().impacts.total).toBe(2);
  });

  it("belongs to the user and to active projects", async () => {
    const { store, project, save, read, evolve, answer, only } = fixture();
    const engine = await save("Engine", "SQLite stores pending jobs.");
    await save("Backups", "Online snapshots because SQLite stays available.");
    evolve(engine, "PostgreSQL stores pending jobs.");
    const seen = only();
    expect(read("codex").impacts.items[0]).not.toHaveProperty("confirm");
    expect(() =>
      confirmImpact(store, "codex", {
        project,
        source: seen.source,
        target: seen.target,
        relation: seen.relation,
        confirm: seen.confirm ?? "",
        previous: seen.previous,
      }),
    ).toThrow(/user/);
    archiveProject(store, "user", { project });
    expect(() => answer(seen)).toThrow(/archived/i);
  });

  it("offers nothing to confirm when the evidence itself is gone", async () => {
    const { save, only } = fixture();
    const engine = await save("Engine", "The database stores pending work.");
    await save("Recovery", "Run nightly exports.", {
      links: [{ to: engine, kind: "supports" }],
    });
    await save("Storage", "Files store pending work.", {
      links: [{ to: engine, kind: "supersedes" }],
    });
    expect(only().review).toMatch(/superseded/);
    expect(only()).not.toHaveProperty("confirm");
  });

  it("does not blame a source for the replaced memory that cites it", async () => {
    const { store, project, save, read } = fixture();
    writeDoc(store, "user", { project, path: "a.md", content: "# Exports\nMidnight." });
    const doc = store.db.prepare("select id from document").pluck().get() as string;
    const old = await save("Export schedule", "Run at midnight.");
    linkMemories(store, "user", { from: old, to: doc, kind: "supports" });
    await save("New schedule", "Run at noon.", { links: [{ to: old, kind: "supersedes" }] });
    expect(read().impacts.items).toEqual([]);
  });

  it("puts what the user can answer first", async () => {
    const { save, read, evolve } = fixture();
    const engine = await save("Engine", "SQLite stores pending jobs.");
    const backups = await save("Backups", "Online snapshots because SQLite stays available.");
    const gone = await save("Files", "Files hold pending work.");
    await save("Recovery", "Run nightly exports.", { links: [{ to: gone, kind: "supports" }] });
    await save("Folders", "Folders hold pending work.", {
      links: [{ to: gone, kind: "supersedes" }],
    });
    evolve(engine, "PostgreSQL stores pending jobs.");
    expect(read().impacts.items.map((e) => [e.target.id, !!e.confirm])).toEqual([
      [backups, true],
      [gone, false],
    ]);
  });

  it("names the version a link was recorded at", async () => {
    const { store, save, evolve, only } = fixture();
    const engine = await save("Engine", "The database stores pending work.");
    evolve(engine, "The database stores all work.");
    updateMemory(store, "user", { id: engine, body: "The database stores all the work." });
    await save("Recovery", "Run nightly exports.", { links: [{ to: engine, kind: "supports" }] });
    updateMemory(store, "user", { id: engine, body: "The database stores every job." });
    expect(only()).toMatchObject({ since: 3, confirm: "4" });
  });

  it("is not undone or raised by pinning", async () => {
    const { store, save, read, evolve, answer, only } = fixture();
    const engine = await save("Engine", "SQLite stores pending jobs.");
    const backups = await save("Backups", "Online snapshots because SQLite stays available.");
    await save("Restore", "Practise it monthly.", { links: [{ to: backups, kind: "supports" }] });
    evolve(engine, "PostgreSQL stores pending jobs.");
    answer(only());
    for (const id of [engine, backups]) updateMemory(store, "user", { id, pinned: true });
    expect(read().impacts.items).toEqual([]);
    expect(read().current).toBe(3);
    // Answered while pinned, it stays answered when unpinned.
    updateMemory(store, "user", { id: backups, body: "Hourly snapshots because SQLite is up." });
    updateMemory(store, "user", { id: backups, pinned: false });
    for (const edge of read().impacts.items) answer(edge);
    updateMemory(store, "user", { id: backups, pinned: true });
    expect(read().impacts.items).toEqual([]);
  });

  it("offers no answer while the changed memory is disputed", async () => {
    const { store, save, read, evolve } = fixture();
    const engine = await save("Engine", "The database stores pending work.");
    const recovery = await save("Recovery", "Run nightly exports.", {
      links: [{ to: engine, kind: "depends_on" }],
    });
    evolve(engine, "The database stores all work.");
    const rival = await save("Rival", "Files store all work.");
    linkMemories(store, "user", { from: rival, to: engine, kind: "conflicts_with" });
    const edge = read().impacts.items.find((e) => e.source.id === recovery);
    expect(edge?.review).toMatch(/evolved/);
    expect(edge).not.toHaveProperty("confirm");
  });

  it("tells the window to refresh", async () => {
    const { store, save, evolve, answer, only } = fixture();
    const engine = await save("Engine", "SQLite stores pending jobs.");
    await save("Backups", "Online snapshots because SQLite stays available.");
    evolve(engine, "PostgreSQL stores pending jobs.");
    answer(only());
    expect(store.db.prepare("select tbl from change_log order by id desc").pluck().get()).toBe(
      "impact_dismissal",
    );
  });
});
