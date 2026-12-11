import { describe, expect, it } from "vitest";
import { chunkMarkdown } from "../src/docs/chunks.js";
import { docRelPath, projectDir } from "../src/docs/paths.js";
import { KeplerError } from "../src/errors.js";

describe("docRelPath", () => {
  it("refuses unsafe or malformed paths", () => {
    for (const bad of [
      "../x.md",
      "C:\\x.md",
      "/x.md",
      "a/../../x.md",
      ".recycle/x.md",
      "CON.md",
      "a:b.md",
      "notes.txt",
      "",
      "a//b.md",
      "./x.md",
      "lpt1.md",
      ".Recycle/x.md",
      ".RECYCLE/y.md",
      ".recycle./x.md",
      "a /b.md",
      "a./b.md",
      "con .md",
      "a/b\u0001.md",
      "a/b\u0000.md",
      "a/b<c>.md",
      `${"a".repeat(148)}.md`,
      // B-28: device names Windows also reserves, bidirectional controls, a leading space, and
      // .recycle at any depth.
      "CONIN$.md",
      "conout$.md",
      "COM¹.md",
      "lpt³.md",
      "x‮gnp.md",
      "a⁦b.md",
      " lead.md",
      "sub/ lead/x.md",
      "sub/.recycle/x.md",
      "sub/.Recycle/deeper/x.md",
    ]) {
      expect(() => docRelPath(bad, {}), bad).toThrow(KeplerError);
    }
  });

  it("still accepts names that only look like device names", () => {
    for (const ok of [
      "console.md",
      "COM10.md",
      "a/conin.md",
      "recycle/x.md",
      "sub/.recycled/x.md",
    ]) {
      expect(docRelPath(ok), ok).toBe(ok);
    }
  });

  it("accepts a path of exactly 150 characters", () => {
    expect(docRelPath(`${"a".repeat(147)}.md`)).toHaveLength(150);
  });

  it("normalizes backslashes and accepts any-case .md", () => {
    expect(docRelPath("Plans\\v1.md", {})).toBe("Plans/v1.md");
    expect(docRelPath("a/B.MD")).toBe("a/B.MD");
  });

  it("validates folders: no .md, same other rules", () => {
    expect(docRelPath("Plans/Old", { folder: true })).toBe("Plans/Old");
    expect(() => docRelPath("Plans.md", { folder: true })).toThrow(KeplerError);
    expect(() => docRelPath("Plans/", { folder: true })).toThrow(KeplerError);
    expect(() => docRelPath(".recycle", { folder: true })).toThrow(KeplerError);
    expect(() => docRelPath(".Recycle", { folder: true })).toThrow(KeplerError);
  });

  it("puts a project's documents under projects/<slug>", () => {
    expect(projectDir({ dataDir: "C:\\d" }, { slug: "memory-app" }).replace(/\\/g, "/")).toBe(
      "C:/d/projects/memory-app",
    );
  });
});

describe("chunkMarkdown", () => {
  it("splits at headings, keeps the lead text, drops empty sections", () => {
    const chunks = chunkMarkdown("Intro\n\n# A\nalpha\n\n## B\n\n## C\ngamma\n");
    expect(chunks).toEqual([
      { heading: "", text: "Intro" },
      { heading: "A", text: "alpha" },
      { heading: "C", text: "gamma" },
    ]);
  });

  it("does not split at a # inside a code fence", () => {
    const chunks = chunkMarkdown("# A\n```\n# not a heading\n```\n");
    expect(chunks).toHaveLength(1);
  });

  it("splits a section over 1,500 characters at blank lines", () => {
    const para = "x".repeat(700);
    const chunks = chunkMarkdown(`# Big\n${para}\n\n${para}\n\n${para}`);
    expect(chunks.length).toBe(2);
    for (const c of chunks) {
      expect(c.heading).toBe("Big");
      expect(c.text.length).toBeLessThanOrEqual(1_500);
    }
  });
});
