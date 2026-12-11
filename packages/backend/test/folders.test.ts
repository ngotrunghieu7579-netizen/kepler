import path from "node:path";
import { describe, expect, it } from "vitest";
import { folderContains, matchProjectForCwd, normalizeFolder } from "../src/db/folders.js";
import { KeplerError } from "../src/errors.js";
import { ignorePath, linkPath, unignorePath, unlinkPath } from "../src/ops/folders.js";
import { saveMemory } from "../src/ops/memory.js";
import { archiveProject, createProject, getProject } from "../src/ops/projects.js";
import { freshStore, saved } from "./helpers.js";

// Paths are written with forward slashes; w() gives the Windows form the code stores.
const w = (s: string) => s.replaceAll("/", path.win32.sep);
const k = (p: string) => normalizeFolder(p).key;

function addSession(s: ReturnType<typeof freshStore>, id: string, cwd: string) {
  const now = new Date().toISOString();
  s.db
    .prepare(
      `insert into session (id, client, cwd, title, started_at, created_at, updated_at)
       values (?, 'claude-code', ?, 't', ?, ?, ?)`,
    )
    .run(id, cwd, now, now, now);
}

describe("normalizeFolder", () => {
  it("normalizes case, slashes and trailing separators", () => {
    expect(normalizeFolder("c:/users/x/repo/").key).toBe(normalizeFolder(w("C:/Users/x/Repo")).key);
    expect(normalizeFolder(w("C:/Users/x/Repo/."))).toEqual({
      key: w("c:/users/x/repo"),
      path: w("C:/Users/x/Repo"),
    });
    expect(normalizeFolder("C:/").key).toBe(w("c:/"));
  });

  it("refuses relative and drive-relative paths", () => {
    for (const p of ["repo", "../x", "C:foo"]) {
      expect(() => normalizeFolder(p)).toThrow(KeplerError);
      try {
        normalizeFolder(p);
      } catch (e) {
        expect((e as KeplerError).code).toBe("invalid");
      }
    }
  });
});

describe("folderContains", () => {
  it("matches the same folder or a real subfolder only", () => {
    expect(folderContains(k("C:/a/repo"), k("C:/a/repo2"))).toBe(false);
    expect(folderContains(k("C:/a/repo"), k("C:/a/repo/src"))).toBe(true);
    expect(folderContains(k("C:/a/repo"), k("C:/a/repo"))).toBe(true);
    expect(folderContains(k("C:/"), k("C:/a"))).toBe(true);
  });
});

describe("linking", () => {
  it("links, moves a link between projects, and unlinks", () => {
    const s = freshStore();
    createProject(s, "user", { name: "A" });
    createProject(s, "user", { name: "B" });
    // C:\w doesn't exist on this PC: it is linked, with a note saying so (B-13).
    expect(linkPath(s, "user", { project: "A", path: "C:/w/" })).toEqual({
      project: "A",
      path: w("C:/w"),
      movedFrom: null,
      filedSessions: 0,
      note: expect.stringContaining("doesn't exist yet"),
    });
    const moved = linkPath(s, "user", { project: "B", path: "c:/w" });
    expect(moved.movedFrom).toBe("A");
    expect(getProject(s, "user", { project: "A" }).paths).toEqual([]);
    // The folder keeps the spelling it was first linked with (B-29).
    expect(getProject(s, "user", { project: "B" }).paths).toEqual([w("C:/w")]);

    expect(() => unlinkPath(s, "user", { project: "A", path: "C:/w" })).toThrow(/not linked/);
    expect(() => unlinkPath(s, "user", { project: "B", path: "C:/nope" })).toThrow(KeplerError);
    unlinkPath(s, "user", { project: "B", path: "C:/W" });
    expect(getProject(s, "user", { project: "B" }).paths).toEqual([]);
    s.close();
  });

  it("matches the longest link; archived projects match nothing", () => {
    const s = freshStore();
    const a = createProject(s, "user", { name: "A" });
    const b = createProject(s, "user", { name: "B" });
    linkPath(s, "user", { project: "A", path: "C:/w" });
    linkPath(s, "user", { project: "B", path: "C:/w/app" });
    expect(matchProjectForCwd(s.db, "C:/w/app/src")).toEqual({ projectId: b.id });
    expect(matchProjectForCwd(s.db, "C:/w/other")).toEqual({ projectId: a.id });
    expect(matchProjectForCwd(s.db, "C:/w2")).toBeNull();
    archiveProject(s, "user", { project: "B" });
    expect(matchProjectForCwd(s.db, "C:/w/app/src")).toEqual({ projectId: a.id });
    archiveProject(s, "user", { project: "A" });
    expect(matchProjectForCwd(s.db, "C:/w/app/src")).toBeNull();
    s.close();
  });

  it("linking a parent folder doesn't take a session that belongs to a deeper folder", () => {
    const s = freshStore();
    const parent = createProject(s, "user", { name: "Parent" });
    createProject(s, "user", { name: "Child" });
    linkPath(s, "user", { project: "Child", path: "C:/w/app/child" });
    ignorePath(s, "user", { path: "C:/w/app/scratch" });
    addSession(s, "in-child", w("C:/w/app/child/src"));
    addSession(s, "in-ignored", w("C:/w/app/scratch"));
    addSession(s, "in-parent", w("C:/w/app/other"));
    // The child session is unfiled (it was recorded before the child link existed).

    const r = linkPath(s, "user", { project: "Parent", path: "C:/w/app" });
    expect(r.filedSessions).toBe(1);
    const projectOf = (id: string) =>
      (
        s.db.prepare("select project_id from session where id = ?").get(id) as {
          project_id: string | null;
        }
      ).project_id;
    expect(projectOf("in-parent")).toBe(parent.id);
    expect(projectOf("in-child")).toBeNull();
    expect(projectOf("in-ignored")).toBeNull();
    s.close();
  });

  it("files unfiled sessions and moves their memories, with history", async () => {
    const s = freshStore();
    const b = createProject(s, "user", { name: "B" });
    addSession(s, "s1", w("C:/w/app/x"));
    addSession(s, "s2", w("C:/elsewhere"));
    const m = saved(await saveMemory(s, "claude-code", { title: "t", body: "b" }));
    s.db.prepare("update memory set session_id = 's1' where id = ?").run(m.id);

    const r = linkPath(s, "claude-code", { project: "B", path: "C:/w/app" });
    expect(r.filedSessions).toBe(1);
    expect(s.db.prepare("select project_id from session where id = 's1'").get()).toEqual({
      project_id: b.id,
    });
    expect(s.db.prepare("select project_id from session where id = 's2'").get()).toEqual({
      project_id: null,
    });
    expect(s.db.prepare("select project_id, scope from memory where id = ?").get(m.id)).toEqual({
      project_id: b.id,
      scope: "project",
    });
    const versions = s.db
      .prepare(
        `select version, project_id, scope, changed_by, reason from memory_version
         where memory_id = ? order by version`,
      )
      .all(m.id);
    expect(versions[1]).toEqual({
      version: 2,
      project_id: b.id,
      scope: "project",
      changed_by: "claude-code",
      reason: "session filed under B",
    });
    s.close();
  });
});

describe("ignoring", () => {
  it("refuses a linked folder; linking an ignored one clears the ignore", () => {
    const s = freshStore();
    const a = createProject(s, "user", { name: "A" });
    linkPath(s, "user", { project: "A", path: "C:/w" });
    try {
      ignorePath(s, "user", { path: "c:/W" });
      expect.unreachable();
    } catch (e) {
      expect((e as KeplerError).code).toBe("conflict");
      expect((e as KeplerError).message).toMatch(/unlink it first/);
    }

    ignorePath(s, "user", { path: "C:/x" });
    expect(matchProjectForCwd(s.db, "C:/x/y")).toEqual({ ignored: true });
    linkPath(s, "user", { project: "A", path: "C:/x" });
    expect(s.db.prepare("select count(*) as n from ignored_path").get()).toEqual({ n: 0 });
    expect(matchProjectForCwd(s.db, "C:/x/y")).toEqual({ projectId: a.id });

    ignorePath(s, "user", { path: "C:/x/y" });
    expect(matchProjectForCwd(s.db, "C:/x/y/z")).toEqual({ ignored: true });
    expect(matchProjectForCwd(s.db, "C:/x/q")).toEqual({ projectId: a.id });
    unignorePath(s, "user", { path: "C:/x/y" });
    expect(() => unignorePath(s, "user", { path: "C:/x/y" })).toThrow(KeplerError);
    s.close();
  });
});
