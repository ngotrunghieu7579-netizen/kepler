import { describe, expect, it } from "vitest";
import { NewerSchemaError, type Store } from "../src/db/open.js";
import { KeplerError } from "../src/errors.js";
import { saveMemory } from "../src/ops/memory.js";
import {
  archiveProject,
  createProject,
  getProject,
  listProjects,
  resolveProject,
  restoreProject,
  updateProject,
} from "../src/ops/projects.js";
import { PROJECT_RAMPS } from "../src/types.js";
import { freshStore, saved } from "./helpers.js";

describe("projects", () => {
  it("creates with slug memory-app and ramp slate-blue, then sage", () => {
    const s = freshStore();
    const a = createProject(s, "user", { name: "Memory app" });
    expect(a).toMatchObject({
      slug: "memory-app",
      color: "slate-blue",
      archived: false,
      createdBy: "user",
    });
    const b = createProject(s, "claude-code", { name: "Other" });
    expect(b.color).toBe("sage");
    expect(createProject(s, "user", { name: "Memory-app!" }).slug).toBe("memory-app-2");
    s.close();
  });

  it("new projects take the first unused ramp, then cycle", () => {
    const s = freshStore();
    expect(PROJECT_RAMPS).toEqual([
      "slate-blue",
      "sage",
      "mauve",
      "steel-teal",
      "dusty-rose",
      "iris",
      "deep-ocean",
      "plum",
      "moss",
      "glacier",
    ]);
    const colors = Array.from({ length: PROJECT_RAMPS.length + 1 }, (_, i) =>
      createProject(s, "user", { name: `P${i}` }),
    ).map((p) => p.color);
    expect(colors).toEqual([...PROJECT_RAMPS, "slate-blue"]);
    s.close();
  });

  it("rejects a color that is not a ramp", () => {
    const s = freshStore();
    expect(() => createProject(s, "user", { name: "X", color: "sky" as never })).toThrow();
    s.close();
  });

  it("surface override is stored and cleared", () => {
    const s = freshStore();
    const p = createProject(s, "user", { name: "Atlas" });
    expect(p.surface).toBeNull();
    expect(updateProject(s, "user", { project: "Atlas", surface: "rock-02" }).surface).toBe(
      "rock-02",
    );
    expect(updateProject(s, "user", { project: "Atlas", name: "Atlas 2" }).surface).toBe("rock-02");
    expect(updateProject(s, "user", { project: "Atlas 2", surface: null }).surface).toBeNull();
    expect(() => updateProject(s, "user", { project: "Atlas 2", surface: "Rock 02!" })).toThrow();
    expect(createProject(s, "user", { name: "B", surface: "ice-01" }).surface).toBe("ice-01");
    s.close();
  });

  it("brief_with is stored as project ids, kept when other fields change, and cleared", () => {
    const s = freshStore();
    const a = createProject(s, "user", { name: "Atlas" });
    const b = createProject(s, "user", { name: "Beacon" });
    expect(a.briefWith).toEqual([]);
    const c = createProject(s, "user", { name: "Cairn", brief_with: ["atlas", b.id, "ATLAS"] });
    expect(c.briefWith).toEqual([a.id, b.id]);
    expect(updateProject(s, "user", { project: "Cairn", description: "d" }).briefWith).toEqual([
      a.id,
      b.id,
    ]);
    expect(updateProject(s, "user", { project: "Cairn", brief_with: [] }).briefWith).toEqual([]);
    s.close();
  });

  it("brief_with rejects itself and unknown projects", () => {
    const s = freshStore();
    const a = createProject(s, "user", { name: "Atlas" });
    expect(() => updateProject(s, "user", { project: "Atlas", brief_with: [a.id] })).toThrow(
      /itself/,
    );
    expect(() => updateProject(s, "user", { project: "Atlas", brief_with: ["Atlas"] })).toThrow(
      KeplerError,
    );
    expect(() => updateProject(s, "user", { project: "Atlas", brief_with: ["Nope"] })).toThrow(
      /No project/,
    );
    expect(() => createProject(s, "user", { name: "B", brief_with: ["Nope"] })).toThrow(
      /No project/,
    );
    expect(listProjects(s, "user")).toHaveLength(1);
    expect(getProject(s, "user", { project: "Atlas" }).project.briefWith).toEqual([]);
    s.close();
  });

  it("a second 'Memory App' is a conflict", () => {
    const s = freshStore();
    createProject(s, "user", { name: "Memory app" });
    expect(() => createProject(s, "user", { name: "Memory App" })).toThrow(KeplerError);
    try {
      createProject(s, "user", { name: "Memory App" });
    } catch (e) {
      expect((e as KeplerError).code).toBe("conflict");
    }
    s.close();
  });

  it("resolves by id, slug and any-case name", () => {
    const s = freshStore();
    const p = createProject(s, "user", { name: "Memory app" });
    expect(resolveProject(s, p.id).id).toBe(p.id);
    expect(resolveProject(s, "memory-app").id).toBe(p.id);
    expect(resolveProject(s, "MEMORY APP").id).toBe(p.id);
    s.close();
  });

  it("unknown name lists suggestions", () => {
    const s = freshStore();
    createProject(s, "user", { name: "Memory app" });
    expect(() => resolveProject(s, "memry app")).toThrow(/Did you mean: Memory app/);
    s.close();
  });

  it("archive hides it from listProjects unless include_archived", () => {
    const s = freshStore();
    createProject(s, "user", { name: "Memory app" });
    archiveProject(s, "user", { project: "memory-app" });
    expect(listProjects(s, "user", {})).toHaveLength(0);
    expect(listProjects(s, "user", { include_archived: true })).toHaveLength(1);
    expect(restoreProject(s, "user", { project: "memory-app" }).archived).toBe(false);
    expect(listProjects(s, "user", {})).toHaveLength(1);
    s.close();
  });

  it("rename keeps the slug", () => {
    const s = freshStore();
    createProject(s, "user", { name: "Memory app" });
    const p = updateProject(s, "user", { project: "memory-app", name: "Kepler" });
    expect(p).toMatchObject({ name: "Kepler", slug: "memory-app" });
    s.close();
  });

  it("read-only store refuses create", () => {
    const s = freshStore();
    const ro: Store = { ...s, readOnly: true };
    expect(() => createProject(ro, "user", { name: "X" })).toThrow(NewerSchemaError);
    s.close();
  });

  it("getProject returns pinned memories; listProjects counts unarchived ones", async () => {
    const s = freshStore();
    const p = createProject(s, "user", { name: "Memory app" });
    const m = saved(await saveMemory(s, "user", { title: "T", body: "B", pinned: true }));
    s.db
      .prepare("update memory set project_id = ?, scope = 'project' where id = ?")
      .run(p.id, m.id);
    expect(getProject(s, "user", { project: "memory-app" }).pinned.map((x) => x.id)).toEqual([
      m.id,
    ]);
    expect(listProjects(s, "user", {})[0]).toMatchObject({ memoryCount: 1, paths: [] });
    s.close();
  });
});
