import type { DocListEntry } from "@kepler/backend/protocol";
import { describe, expect, it } from "vitest";
import { aroundChanges } from "../src/renderer/src/sheets/docs/DocHistory";
import {
  buildTree,
  docFileName,
  docTarget,
  nameProblem,
  parseDocTarget,
  pathTaken,
  recycledDocs,
  resolveDocLink,
  type TreeNode,
} from "../src/renderer/src/sheets/docs/tree-model";

const doc = (path: string, over: Partial<DocListEntry> = {}): DocListEntry => ({
  path,
  title: path,
  updatedAt: "2026-12-01T10:00:00.000Z",
  recycled: false,
  missing: false,
  ...over,
});

/** The tree as indented lines: "Plans/" for a folder, "v1" for a document. */
function outline(nodes: TreeNode[], depth = 0): string[] {
  return nodes.flatMap((n) => [
    `${"  ".repeat(depth)}${n.name}${n.type === "folder" ? (n.pending ? "/ (pending)" : "/") : ""}`,
    ...(n.type === "folder" ? outline(n.children, depth + 1) : []),
  ]);
}

describe("the documents tree", () => {
  it("makes folders from paths, folders first, names in natural order", () => {
    const tree = buildTree([
      doc("readme.md"),
      doc("Plans/v10.md"),
      doc("Plans/v2.md"),
      doc("Plans/Old/first.md"),
      doc("Architecture.md"),
      doc("gone.md", { recycled: true }),
    ]);
    expect(outline(tree)).toEqual([
      "Plans/",
      "  Old/",
      "    first",
      "  v2",
      "  v10",
      "Architecture",
      "readme",
    ]);
  });

  it("shows a folder made in the window until a document makes it real", () => {
    expect(outline(buildTree([doc("a.md")], ["Notes", "Plans/Drafts"]))).toEqual([
      "Notes/ (pending)",
      "Plans/ (pending)",
      "  Drafts/ (pending)",
      "a",
    ]);
    expect(outline(buildTree([doc("Notes/a.md")], ["notes"]))).toEqual(["Notes/", "  a"]);
  });

  it("lists recycled documents newest first", () => {
    const docs = [
      doc("a.md", { recycled: true, updatedAt: "2026-12-01T00:00:00.000Z" }),
      doc("b.md"),
      doc("c.md", { recycled: true, updatedAt: "2026-12-03T00:00:00.000Z" }),
    ];
    expect(recycledDocs(docs).map((d) => d.path)).toEqual(["c.md", "a.md"]);
  });

  it("checks a typed name and adds .md once", () => {
    expect(nameProblem("Plan v2")).toBeNull();
    expect(nameProblem("  ")).toMatch(/name/);
    expect(nameProblem("a/b")).toMatch(/can't contain/);
    expect(nameProblem(".hidden")).toMatch(/dot/);
    expect(nameProblem("ends.")).toMatch(/end/);
    expect(docFileName(" Plan ")).toBe("Plan.md");
    expect(docFileName("Plan.MD")).toBe("Plan.md");
  });

  it("knows a taken path whatever the case, folders included", () => {
    const docs = [doc("Plans/v1.md"), doc("old.md", { recycled: true })];
    expect(pathTaken(docs, "plans/V1.md")).toBe(true);
    expect(pathTaken(docs, "plans")).toBe(true);
    expect(pathTaken(docs, "old.md")).toBe(false);
    expect(pathTaken(docs, "Plan")).toBe(false);
  });
});

describe("links between documents", () => {
  const docs = [
    doc("Plans/v1.md"),
    doc("Plans/Old/first.md"),
    doc("readme.md"),
    doc("My notes.md"),
  ];
  const from = "Plans/v2.md";

  it("resolves a relative link to a document of the project", () => {
    expect(resolveDocLink(from, "v1.md", docs)).toBe("Plans/v1.md");
    expect(resolveDocLink(from, "./Old/first.md#intro", docs)).toBe("Plans/Old/first.md");
    expect(resolveDocLink(from, "../readme.md", docs)).toBe("readme.md");
    expect(resolveDocLink(from, "/readme.md", docs)).toBe("readme.md");
    expect(resolveDocLink(from, "../My%20notes.md", docs)).toBe("My notes.md");
    expect(resolveDocLink(from, "V1.MD", docs)).toBe("Plans/v1.md");
  });

  it("leads nowhere for web addresses, other files, missing documents and paths above the project", () => {
    for (const href of [
      "https://example.com/a.md",
      "file:///C:/Windows/a.md",
      "//server/share/a.md",
      "#heading",
      "picture.png",
      "nothing.md",
      "../../outside.md",
      "%E0%A4%A.md",
    ]) {
      expect(resolveDocLink(from, href, docs), href).toBeNull();
    }
  });
});

describe("opening the Projects sheet at a document", () => {
  it("carries the project and the path in one target", () => {
    expect(parseDocTarget(docTarget("p1", "Plans/v1.md"))).toEqual({
      projectId: "p1",
      path: "Plans/v1.md",
    });
    expect(parseDocTarget(docTarget("p1", null))).toEqual({ projectId: "p1", path: null });
    expect(parseDocTarget("p1")).toBeNull();
  });
});

describe("comparing two versions of a long document", () => {
  it("shortens long unchanged text to what surrounds the changes", () => {
    const long = "word ".repeat(200);
    const ops = aroundChanges([
      { op: "same", text: long },
      { op: "add", text: "new" },
      { op: "same", text: "short" },
      { op: "del", text: "old" },
      { op: "same", text: long },
    ]);
    expect(ops[0]?.text.startsWith("\n[…]\n")).toBe(true); // nothing before the first change is kept
    expect(ops[0]?.text.length).toBeLessThan(200);
    expect(ops[2]?.text).toBe("short");
    expect(ops[4]?.text.endsWith("\n[…]\n")).toBe(true);
    expect(ops.filter((o) => o.op !== "same")).toHaveLength(2);
  });
});
