import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NewerSchemaError, type Store } from "../src/db/open.js";
import { hashText } from "../src/docs/files.js";
import { KeplerError } from "../src/errors.js";
import {
  deleteDoc,
  docHistory,
  listDocs,
  moveDoc,
  readDoc,
  restoreDoc,
  restoreDocVersion,
  writeDoc,
} from "../src/ops/docs.js";
import { createProject, getProject } from "../src/ops/projects.js";
import { freshStore } from "./helpers.js";

function setup() {
  const s = freshStore();
  createProject(s, "user", { name: "Memory app" });
  const abs = (p: string) => join(s.dataDir, "projects", "memory-app", p);
  return { s, abs };
}
const P = "Memory app";

describe("documents", () => {
  it("writes into projects/<slug>, reads it back, version 1", () => {
    const { s, abs } = setup();
    const r = writeDoc(s, "claude-code", {
      project: P,
      path: "Plans\\v1.md",
      content: "# Plan\nhi",
    });
    expect(r).toEqual({ path: "Plans/v1.md", version: 1, created: true });
    expect(readFileSync(abs("Plans/v1.md"), "utf8")).toBe("# Plan\nhi");
    expect(readDoc(s, "user", { project: P, path: "Plans/v1.md" })).toEqual({
      path: "Plans/v1.md",
      title: "Plan",
      content: "# Plan\nhi",
      version: 1,
    });
    const jobs = s.db.prepare("select payload from job where kind = 'embed_doc'").all();
    expect(jobs).toHaveLength(1);
    s.close();
  });

  it("falls back to the file name for the title", () => {
    const { s } = setup();
    writeDoc(s, "user", { project: P, path: "notes.md", content: "no heading" });
    expect(listDocs(s, "user", { project: P })[0]?.title).toBe("notes");
    s.close();
  });

  it("refuses to write on a read-only store and leaves the file byte-identical", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "original" });
    const before = readFileSync(abs("a.md"));
    const ro: Store = { ...s, readOnly: true };
    expect(() => writeDoc(ro, "user", { project: P, path: "a.md", content: "changed" })).toThrow(
      NewerSchemaError,
    );
    expect(() => writeDoc(ro, "user", { project: P, path: "new.md", content: "x" })).toThrow(
      NewerSchemaError,
    );
    expect(readFileSync(abs("a.md")).equals(before)).toBe(true);
    expect(() => readFileSync(abs("new.md"))).toThrow();
    s.close();
  });

  it("records an outside edit as its own version", () => {
    const { s, abs } = setup();
    writeDoc(s, "claude-code", { project: P, path: "a.md", content: "one" });
    writeFileSync(abs("a.md"), "edited outside");
    const r = writeDoc(s, "claude-desktop", { project: P, path: "a.md", content: "three" });
    expect(r.version).toBe(3);
    const h = docHistory(s, "user", { project: P, path: "a.md" });
    expect(h.map((v) => v.changedBy)).toEqual(["claude-code", "outside-editor", "claude-desktop"]);
    expect(h[1]?.preview).toBe("edited outside");
    s.close();
  });

  it("records the outside edit even when the new content equals the last Kepler version", () => {
    const { s, abs } = setup();
    writeDoc(s, "claude-code", { project: P, path: "a.md", content: "one" });
    writeFileSync(abs("a.md"), "edited outside");
    const r = writeDoc(s, "claude-code", { project: P, path: "a.md", content: "one" });
    expect(r.version).toBe(3);
    expect(readFileSync(abs("a.md"), "utf8")).toBe("one");
    expect(docHistory(s, "user", { project: P, path: "a.md" }).map((v) => v.changedBy)).toEqual([
      "claude-code",
      "outside-editor",
      "claude-code",
    ]);
    s.close();
  });

  it("writing the same content twice stays at version 1", () => {
    const { s } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "same" });
    const again = writeDoc(s, "user", { project: P, path: "a.md", content: "same" });
    expect(again).toEqual({ path: "a.md", version: 1, created: false });
    expect(docHistory(s, "user", { project: P, path: "a.md" })).toHaveLength(1);
    s.close();
  });

  it("missing file: write just writes; read says missing on disk; a version still reads", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "one" });
    rmSync(abs("a.md"));
    expect(() => readDoc(s, "user", { project: P, path: "a.md" })).toThrow(/missing on disk/);
    expect(readDoc(s, "user", { project: P, path: "a.md", version: 1 }).content).toBe("one");
    const r = writeDoc(s, "user", { project: P, path: "a.md", content: "two" });
    expect(r).toEqual({ path: "a.md", version: 2, created: false });
    expect(docHistory(s, "user", { project: P, path: "a.md" }).map((v) => v.changedBy)).toEqual([
      "user",
      "user",
    ]);
    expect(readFileSync(abs("a.md"), "utf8")).toBe("two");
    s.close();
  });

  it("rolls the database back when the file cannot be written", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "one" });
    // A directory where the file should go makes the rename fail.
    mkdirSync(abs("c.md"), { recursive: true });
    expect(() => writeDoc(s, "user", { project: P, path: "c.md", content: "boom" })).toThrow();
    expect(listDocs(s, "user", { project: P }).map((d) => d.path)).toEqual(["a.md"]);
    expect(s.db.prepare("select count(*) as n from doc_version").get()).toEqual({ n: 1 });
    expect(s.db.prepare("select count(*) as n from job where kind = 'embed_doc'").get()).toEqual({
      n: 1,
    });
    s.close();
  });

  it("replaces chunks and finds them through full-text search", () => {
    const { s } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "# Intro\nzebrafish habitat\n" });
    const find = (q: string) =>
      s.db.prepare("select rowid from doc_chunk_fts where doc_chunk_fts match ?").all(q);
    expect(find("zebrafish")).toHaveLength(1);
    writeDoc(s, "user", { project: P, path: "a.md", content: "# Intro\nquokka only\n" });
    expect(find("zebrafish")).toHaveLength(0);
    expect(find("quokka")).toHaveLength(1);
    expect(s.db.prepare("select count(*) as n from doc_chunk").get()).toEqual({ n: 1 });
    s.close();
  });

  it("lists sorted, by folder, and widens with include_recycled", () => {
    const { s } = setup();
    for (const p of ["b.md", "Plans/z.md", "Plans/a.md", "Plansx/n.md"])
      writeDoc(s, "user", { project: P, path: p, content: "c" });
    expect(listDocs(s, "user", { project: P }).map((d) => d.path)).toEqual([
      "Plans/a.md",
      "Plans/z.md",
      "Plansx/n.md",
      "b.md",
    ]);
    expect(listDocs(s, "user", { project: P, folder: "Plans" }).map((d) => d.path)).toEqual([
      "Plans/a.md",
      "Plans/z.md",
    ]);
    s.db.prepare("update document set recycled = 1 where path = 'b.md'").run();
    expect(listDocs(s, "user", { project: P }).map((d) => d.path)).not.toContain("b.md");
    const all = listDocs(s, "user", { project: P, include_recycled: true });
    expect(all.find((d) => d.path === "b.md")?.recycled).toBe(true);
    expect(() => listDocs(s, "user", { project: P, folder: "../x" })).toThrow(KeplerError);
    s.close();
  });

  it("history previews 200 characters; unknown path or version is not_found", () => {
    const { s } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "y".repeat(500), reason: "first" });
    const h = docHistory(s, "user", { project: P, path: "a.md" });
    expect(h[0]).toMatchObject({ version: 1, changedBy: "user", reason: "first" });
    expect(h[0]?.preview).toHaveLength(200);
    expect(() => docHistory(s, "user", { project: P, path: "no.md" })).toThrow(KeplerError);
    expect(() => readDoc(s, "user", { project: P, path: "no.md" })).toThrow(/not|No/);
    expect(() => readDoc(s, "user", { project: P, path: "a.md", version: 9 })).toThrow(KeplerError);
    expect(() => restoreDocVersion(s, "user", { project: P, path: "a.md", version: 9 })).toThrow(
      KeplerError,
    );
    expect(() => readDoc(s, "user", { project: "Nope", path: "a.md" })).toThrow(KeplerError);
    s.close();
  });

  it("restores an old version as a new version", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "one" });
    writeDoc(s, "user", { project: P, path: "a.md", content: "two" });
    const r = restoreDocVersion(s, "claude-code", { project: P, path: "a.md", version: 1 });
    expect(r.version).toBe(3);
    expect(readFileSync(abs("a.md"), "utf8")).toBe("one");
    const h = docHistory(s, "user", { project: P, path: "a.md" });
    expect(h[2]).toMatchObject({ changedBy: "claude-code", reason: "restored version 1" });
    expect(hashText("one")).toBe(
      (s.db.prepare("select hash from document").get() as { hash: string }).hash,
    );
    s.close();
  });

  it("writes into an archived project; getProject lists the documents", () => {
    const { s } = setup();
    writeDoc(s, "user", { project: P, path: "Plans\\v1.md", content: "# V1" });
    s.db.prepare("update project set archived = 1").run();
    writeDoc(s, "user", { project: P, path: "late.md", content: "x" });
    const docs = getProject(s, "user", { project: P }).documents;
    expect(docs.map((d) => d.path)).toEqual(["Plans/v1.md", "late.md"]);
    expect(docs[0]).toMatchObject({ title: "V1", recycled: false });
    s.close();
  });

  it("keeps an untracked file that is already on disk as an outside version", () => {
    const { s, abs } = setup();
    mkdirSync(abs("."), { recursive: true });
    writeFileSync(abs("a.md"), "was here");
    const r = writeDoc(s, "user", { project: P, path: "a.md", content: "new" });
    expect(r).toEqual({ path: "a.md", version: 2, created: true });
    expect(docHistory(s, "user", { project: P, path: "a.md" })[0]?.changedBy).toBe(
      "outside-editor",
    );
    s.close();
  });

  it("treats paths that differ only in case as one document", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "a/B.md", content: "first" });
    const r = writeDoc(s, "claude-code", { project: P, path: "a/b.md", content: "second" });
    expect(r).toEqual({ path: "a/B.md", version: 2, created: false });
    expect(listDocs(s, "user", { project: P }).map((d) => d.path)).toEqual(["a/B.md"]);
    expect(listDocs(s, "user", { project: P, folder: "A" }).map((d) => d.path)).toEqual(["a/B.md"]);
    expect(readDoc(s, "user", { project: P, path: "A/b.MD" }).content).toBe("second");
    expect(docHistory(s, "user", { project: P, path: "a/b.md" }).map((v) => v.changedBy)).toEqual([
      "user",
      "claude-code",
    ]);
    expect(readFileSync(abs("a/B.md"), "utf8")).toBe("second");
    s.close();
  });

  it("rename a file keeps its history", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "one" });
    writeDoc(s, "user", { project: P, path: "a.md", content: "two" });
    expect(moveDoc(s, "claude-code", { project: P, from: "a.md", to: "x/b.md" })).toEqual({
      from: "a.md",
      to: "x/b.md",
      moved: 1,
    });
    expect(existsSync(abs("a.md"))).toBe(false);
    expect(readFileSync(abs("x/b.md"), "utf8")).toBe("two");
    expect(docHistory(s, "user", { project: P, path: "x/b.md" })).toHaveLength(2);
    expect(() => readDoc(s, "user", { project: P, path: "a.md" })).toThrow(KeplerError);
    s.close();
  });

  it("allows a case-only rename of the same document", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "a/b.md", content: "one" });
    moveDoc(s, "user", { project: P, from: "a/b.md", to: "a/B.md" });
    expect(listDocs(s, "user", { project: P }).map((d) => d.path)).toEqual(["a/B.md"]);
    expect(readdirSync(abs("a"))).toEqual(["B.md"]);
    s.close();
  });

  it("move a folder moves its two docs", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "Plans/a.md", content: "A" });
    writeDoc(s, "user", { project: P, path: "plans/sub/b.md", content: "B" });
    writeDoc(s, "user", { project: P, path: "Plansx/c.md", content: "C" });
    expect(moveDoc(s, "user", { project: P, from: "PLANS", to: "Old/Plans" })).toEqual({
      from: "PLANS",
      to: "Old/Plans",
      moved: 2,
    });
    expect(listDocs(s, "user", { project: P }).map((d) => d.path)).toEqual([
      "Old/Plans/a.md",
      "Old/Plans/sub/b.md",
      "Plansx/c.md",
    ]);
    expect(readFileSync(abs("Old/Plans/sub/b.md"), "utf8")).toBe("B");
    expect(existsSync(abs("Plans"))).toBe(false);
    expect(() => moveDoc(s, "user", { project: P, from: "Nope", to: "X" })).toThrow(KeplerError);
    expect(() => moveDoc(s, "user", { project: P, from: "Old", to: "Old/in" })).toThrow(
      KeplerError,
    );
    expect(() => moveDoc(s, "user", { project: P, from: "Old", to: "x.md" })).toThrow(KeplerError);
    s.close();
  });

  it("move onto an existing doc -> conflict, nothing moved", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "A" });
    writeDoc(s, "user", { project: P, path: "B.md", content: "B" });
    expect(() => moveDoc(s, "user", { project: P, from: "a.md", to: "b.md" })).toThrow(
      expect.objectContaining({ code: "conflict" }),
    );
    expect(readFileSync(abs("a.md"), "utf8")).toBe("A");
    expect(readFileSync(abs("B.md"), "utf8")).toBe("B");
    writeDoc(s, "user", { project: P, path: "d/x.md", content: "X" });
    writeDoc(s, "user", { project: P, path: "e/Y.md", content: "Y" });
    expect(() => moveDoc(s, "user", { project: P, from: "d", to: "E" })).toThrow(
      expect.objectContaining({ code: "conflict" }),
    );
    expect(listDocs(s, "user", { project: P }).map((d) => d.path)).toContain("d/x.md");
    s.close();
  });

  it("rolls the move back when the rename fails", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "A" });
    rmSync(abs("a.md"));
    expect(() => moveDoc(s, "user", { project: P, from: "a.md", to: "b.md" })).toThrow();
    expect(listDocs(s, "user", { project: P }).map((d) => d.path)).toEqual(["a.md"]);
    s.close();
  });

  it("delete -> file in .recycle, hidden from list, shown with include_recycled", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "Plans/v1.md", content: "one" });
    expect(deleteDoc(s, "user", { project: P, path: "plans/V1.md" })).toEqual({
      path: "Plans/v1.md",
      recycledPath: ".recycle/Plans/v1.md",
    });
    expect(existsSync(abs("Plans/v1.md"))).toBe(false);
    expect(readFileSync(abs(".recycle/Plans/v1.md"), "utf8")).toBe("one");
    expect(listDocs(s, "user", { project: P })).toEqual([]);
    const all = listDocs(s, "user", { project: P, include_recycled: true });
    expect(all.map((d) => [d.path, d.recycled])).toEqual([["Plans/v1.md", true]]);
    expect(() => deleteDoc(s, "user", { project: P, path: "Plans/v1.md" })).toThrow(KeplerError);
    // A second document with the same path goes to a timestamped name.
    writeDoc(s, "user", { project: P, path: "Plans/v1.md", content: "two" });
    const r = deleteDoc(s, "user", { project: P, path: "Plans/v1.md" });
    expect(r.recycledPath).toMatch(/^\.recycle\/Plans\/v1\.\d{14}\.md$/);
    expect(readFileSync(abs(r.recycledPath), "utf8")).toBe("two");
    s.close();
  });

  it("restore brings it back with history", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "a/v1.md", content: "one" });
    writeDoc(s, "user", { project: P, path: "a/v1.md", content: "two" });
    deleteDoc(s, "user", { project: P, path: "a/v1.md" });
    expect(restoreDoc(s, "claude-code", { project: P, path: "A/V1.md" })).toEqual({
      path: "a/v1.md",
    });
    expect(readFileSync(abs("a/v1.md"), "utf8")).toBe("two");
    expect(existsSync(abs(".recycle/a/v1.md"))).toBe(false);
    expect(docHistory(s, "user", { project: P, path: "a/v1.md" })).toHaveLength(2);
    expect(listDocs(s, "user", { project: P, include_recycled: true })).toHaveLength(1);
    expect(() => restoreDoc(s, "user", { project: P, path: "a/v1.md" })).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    s.close();
  });

  it("restore when the path is taken -> conflict", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "one" });
    deleteDoc(s, "user", { project: P, path: "a.md" });
    writeDoc(s, "user", { project: P, path: "A.md", content: "new" });
    expect(() => restoreDoc(s, "user", { project: P, path: "a.md" })).toThrow(
      expect.objectContaining({ code: "conflict" }),
    );
    expect(readFileSync(abs("A.md"), "utf8")).toBe("new");
    expect(readFileSync(abs(".recycle/a.md"), "utf8")).toBe("one");
    s.close();
  });

  it("refuses to move, delete or restore on a read-only store", () => {
    const { s } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "one" });
    const ro: Store = { ...s, readOnly: true };
    expect(() => moveDoc(ro, "user", { project: P, from: "a.md", to: "b.md" })).toThrow(
      NewerSchemaError,
    );
    expect(() => deleteDoc(ro, "user", { project: P, path: "a.md" })).toThrow(NewerSchemaError);
    expect(() => restoreDoc(ro, "user", { project: P, path: "a.md" })).toThrow(NewerSchemaError);
    s.close();
  });
});
