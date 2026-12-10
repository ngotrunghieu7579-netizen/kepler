import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { latestChangeId } from "../src/db/change-log.js";
import type { Store } from "../src/db/open.js";
import { slugOfEvent } from "../src/docs/watch.js";
import { KeplerError } from "../src/errors.js";
import { createHost } from "../src/host/host.js";
import { deleteDoc, docHistory, listDocs, readDoc, restoreDoc, writeDoc } from "../src/ops/docs.js";
import { createProject } from "../src/ops/projects.js";
import {
  emptyDocRecycle,
  listProjectDocs,
  readProjectDoc,
  reindexDocs,
  reindexDocsBySlug,
} from "../src/ops-app-only/docs.js";
import { freshStore } from "./helpers.js";

const P = "Memory app";

function setup() {
  const s = freshStore();
  createProject(s, "user", { name: P });
  const abs = (p: string) => join(s.dataDir, "projects", "memory-app", ...p.split("/"));
  /** Writes a file the way an outside editor would: no Kepler involved. */
  const outside = (p: string, content: string) => {
    mkdirSync(dirname(abs(p)), { recursive: true });
    writeFileSync(abs(p), content, "utf8");
  };
  return { s, abs, outside };
}

const count = (s: Store, sql: string) => (s.db.prepare(sql).get() as { n: number }).n;
const embedJobs = (s: Store) => count(s, "select count(*) n from job where kind = 'embed_doc'");

describe("re-indexing documents changed outside Kepler", () => {
  it("adopts a Markdown file that has no document: version 1 by the outside editor, searchable", () => {
    const { s, outside } = setup();
    outside("Plans/v1.md", "# The plan\nship it");

    expect(reindexDocs(s, { project: P })).toEqual({ adopted: 1, updated: 0, skipped: [] });

    expect(listDocs(s, "user", { project: P })).toMatchObject([
      { path: "Plans/v1.md", title: "The plan", recycled: false },
    ]);
    expect(docHistory(s, "user", { project: P, path: "Plans/v1.md" })).toMatchObject([
      { version: 1, changedBy: "outside-editor" },
    ]);
    expect(count(s, "select count(*) n from doc_chunk")).toBe(1);
    expect(embedJobs(s)).toBe(1);
    s.close();
  });

  it("records an outside edit as a new version, and re-indexes the text", () => {
    const { s, outside } = setup();
    writeDoc(s, "claude-code", { project: P, path: "a.md", content: "# A\none" });
    outside("a.md", "# A renamed\ntwo");

    expect(reindexDocsBySlug(s, "memory-app")).toMatchObject({ adopted: 0, updated: 1 });

    const history = docHistory(s, "user", { project: P, path: "a.md" });
    expect(history.map((v) => [v.version, v.changedBy])).toEqual([
      [1, "claude-code"],
      [2, "outside-editor"],
    ]);
    expect(listDocs(s, "user", { project: P })[0]?.title).toBe("A renamed");
    expect(readDoc(s, "user", { project: P, path: "a.md" })).toMatchObject({ version: 2 });
    const chunk = s.db.prepare("select text from doc_chunk").get() as { text: string };
    expect(chunk.text).toContain("two");
    expect(embedJobs(s)).toBe(1); // one waiting job per document, however often it changed
    s.close();
  });

  it("writes nothing when nothing differs", () => {
    const { s, outside } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "one" });
    outside("b.md", "two");
    reindexDocs(s);
    const before = latestChangeId(s.db);

    expect(reindexDocs(s)).toEqual({ adopted: 0, updated: 0, skipped: [] });
    expect(reindexDocs(s, { project: P })).toEqual({ adopted: 0, updated: 0, skipped: [] });

    expect(latestChangeId(s.db)).toBe(before);
    expect(count(s, "select count(*) n from doc_version")).toBe(2);
    s.close();
  });

  it("leaves alone the recycle folder, dot files, other file types, bad names and oversize files", () => {
    const { s, outside } = setup();
    writeDoc(s, "user", { project: P, path: "gone.md", content: "bye" });
    deleteDoc(s, "user", { project: P, path: "gone.md" }); // now in .recycle
    outside(".hidden.md", "x");
    outside(".obsidian/config.md", "x");
    outside("notes.txt", "x");
    outside("CON.md", "x");
    outside("huge.md", "x".repeat(200_001));
    outside("ok.md", "fine");

    const result = reindexDocs(s, { project: P });

    expect(result.adopted).toBe(1);
    expect(result.skipped.map((x) => x.path).sort()).toEqual(["CON.md", "huge.md"]);
    expect(listDocs(s, "user", { project: P }).map((d) => d.path)).toEqual(["ok.md"]);
    s.close();
  });

  it("matches a file to its document whatever the case of the path", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "Plans/V1.md", content: "one" });
    // The same file on Windows; an editor that rewrites it may report another case.
    writeFileSync(abs("plans/v1.md"), "two", "utf8");

    expect(reindexDocs(s, { project: P })).toMatchObject({ adopted: 0, updated: 1 });
    expect(listDocs(s, "user", { project: P }).map((d) => d.path)).toEqual(["Plans/V1.md"]);
    s.close();
  });

  it("a folder that belongs to no project is ignored", () => {
    const { s } = setup();
    mkdirSync(join(s.dataDir, "projects", "stray"), { recursive: true });
    writeFileSync(join(s.dataDir, "projects", "stray", "x.md"), "x");
    expect(reindexDocsBySlug(s, "stray")).toEqual({ adopted: 0, updated: 0, skipped: [] });
    expect(reindexDocs(s)).toEqual({ adopted: 0, updated: 0, skipped: [] });
    s.close();
  });
});

describe("what the Documents screen reads", () => {
  it("lists live and recycled documents and marks a live one whose file is gone", () => {
    const { s, abs, outside } = setup();
    writeDoc(s, "user", { project: P, path: "kept.md", content: "kept" });
    writeDoc(s, "user", { project: P, path: "lost.md", content: "lost" });
    writeDoc(s, "user", { project: P, path: "binned.md", content: "binned" });
    deleteDoc(s, "user", { project: P, path: "binned.md" });
    rmSync(abs("lost.md"));
    outside("new.md", "new");

    const docs = listProjectDocs(s, { project: P });

    expect(docs.map((d) => [d.path, d.recycled, d.missing])).toEqual([
      ["binned.md", true, false],
      ["kept.md", false, false],
      ["lost.md", false, true],
      ["new.md", false, false], // adopted by the listing
    ]);
    s.close();
  });

  it("opens a document with who wrote the version, when, and where the file is", () => {
    const { s, abs, outside } = setup();
    writeDoc(s, "claude-desktop", { project: P, path: "Plans/v1.md", content: "# Plan\none" });

    expect(readProjectDoc(s, { project: P, path: "Plans/v1.md" })).toMatchObject({
      path: "Plans/v1.md",
      title: "Plan",
      content: "# Plan\none",
      version: 1,
      changedBy: "claude-desktop",
      file: abs("Plans/v1.md"),
    });

    // An outside edit is folded in before the current text is shown.
    outside("Plans/v1.md", "# Plan\ntwo");
    expect(readProjectDoc(s, { project: P, path: "Plans/v1.md" })).toMatchObject({
      content: "# Plan\ntwo",
      version: 2,
      changedBy: "outside-editor",
    });
    // An old version says who wrote that one.
    expect(readProjectDoc(s, { project: P, path: "Plans/v1.md", version: 1 })).toMatchObject({
      content: "# Plan\none",
      version: 1,
      changedBy: "claude-desktop",
    });
    s.close();
  });
});

describe("a save that expects a version", () => {
  const refused = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      expect(error).toBeInstanceOf(KeplerError);
      expect((error as KeplerError).code).toBe("changed_elsewhere");
      return (error as KeplerError).details as { current: unknown };
    }
    throw new Error("the save was not refused");
  };

  it("goes through when the document is still at that version", () => {
    const { s } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "one", expected_version: 0 });
    expect(
      writeDoc(s, "user", { project: P, path: "a.md", content: "two", expected_version: 1 }),
    ).toMatchObject({ version: 2 });
    s.close();
  });

  it("is refused, and writes nothing, when someone saved a newer version", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "one" });
    writeDoc(s, "claude-code", { project: P, path: "a.md", content: "theirs" });

    const details = refused(() =>
      writeDoc(s, "user", { project: P, path: "a.md", content: "mine", expected_version: 1 }),
    );

    expect(details.current).toMatchObject({ version: 2, changedBy: "claude-code" });
    expect(readFileSync(abs("a.md"), "utf8")).toBe("theirs");
    expect(count(s, "select count(*) n from doc_version")).toBe(2);
    s.close();
  });

  it("is refused when the file was edited outside and not yet re-indexed", () => {
    const { s, abs, outside } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "one" });
    outside("a.md", "edited in another program");

    const details = refused(() =>
      writeDoc(s, "user", { project: P, path: "a.md", content: "mine", expected_version: 1 }),
    );

    expect(details.current).toMatchObject({ version: 2, changedBy: "outside-editor" });
    expect(readFileSync(abs("a.md"), "utf8")).toBe("edited in another program");
    expect(count(s, "select count(*) n from doc_version")).toBe(1);
    s.close();
  });

  it("0 means the document must not exist yet, as a document or as a file", () => {
    const { s, outside } = setup();
    writeDoc(s, "claude-code", { project: P, path: "a.md", content: "theirs" });
    refused(() =>
      writeDoc(s, "user", { project: P, path: "a.md", content: "mine", expected_version: 0 }),
    );
    outside("b.md", "a file nobody indexed");
    refused(() =>
      writeDoc(s, "user", { project: P, path: "b.md", content: "mine", expected_version: 0 }),
    );
    s.close();
  });

  it("says the document is gone when it was deleted meanwhile", () => {
    const { s } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "one" });
    deleteDoc(s, "claude-code", { project: P, path: "a.md" });
    const details = refused(() =>
      writeDoc(s, "user", { project: P, path: "a.md", content: "mine", expected_version: 1 }),
    );
    expect(details.current).toBeNull();
    s.close();
  });
});

describe("a document whose file was removed outside Kepler", () => {
  it("can still be deleted: the recycle folder gets the last version, and Restore brings it back", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "a.md", content: "last words" });
    rmSync(abs("a.md"));

    const { recycledPath } = deleteDoc(s, "user", { project: P, path: "a.md" });
    expect(readFileSync(abs(recycledPath), "utf8")).toBe("last words");

    restoreDoc(s, "user", { project: P, path: "a.md" });
    expect(readFileSync(abs("a.md"), "utf8")).toBe("last words");
    s.close();
  });
});

describe("emptying the recycle folder", () => {
  it("removes recycled documents for good and leaves live ones alone", () => {
    const { s, abs } = setup();
    writeDoc(s, "user", { project: P, path: "keep.md", content: "keep" });
    writeDoc(s, "user", { project: P, path: "Old/a.md", content: "a1" });
    writeDoc(s, "user", { project: P, path: "Old/a.md", content: "a2" });
    writeDoc(s, "user", { project: P, path: "b.md", content: "b" });
    deleteDoc(s, "user", { project: P, path: "Old/a.md" });
    deleteDoc(s, "user", { project: P, path: "b.md" });
    const [gone] = s.db.prepare("select id from document where recycled = 1").all() as {
      id: string;
    }[];
    s.db
      .prepare(
        "insert into link (from_id, to_id, to_type, kind, created_by, created_at) values ('m1', ?, 'document', 'related', 'user', 'now')",
      )
      .run(gone?.id);

    expect(emptyDocRecycle(s, { project: P })).toEqual({ removed: 2 });

    expect(listDocs(s, "user", { project: P, include_recycled: true }).map((d) => d.path)).toEqual([
      "keep.md",
    ]);
    expect(count(s, "select count(*) n from doc_version")).toBe(1);
    expect(count(s, "select count(*) n from doc_chunk")).toBe(1);
    expect(count(s, "select count(*) n from link")).toBe(0);
    expect(existsSync(abs(".recycle"))).toBe(false);
    expect(readFileSync(abs("keep.md"), "utf8")).toBe("keep");
    // Nothing to empty is not an error.
    expect(emptyDocRecycle(s, { project: P })).toEqual({ removed: 0 });
    s.close();
  });
});

describe("the folder watcher", () => {
  it("names the project a change belongs to and ignores dot names", () => {
    expect(slugOfEvent("memory-app\\Plans\\v1.md")).toBe("memory-app");
    expect(slugOfEvent("memory-app/Plans")).toBe("memory-app");
    expect(slugOfEvent("memory-app\\.recycle\\v1.md")).toBeUndefined();
    expect(slugOfEvent("memory-app\\.v1.md.1234.tmp")).toBeUndefined();
    expect(slugOfEvent("")).toBeUndefined();
  });

  /** Polls the host as the app does until `done` says the changes so far are enough. */
  async function changesUntil(
    host: ReturnType<typeof createHost>,
    done: (tables: string[]) => boolean,
  ): Promise<string[]> {
    const seen: string[] = [];
    for (let i = 0; i < 100 && !done(seen); i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      seen.push(...host.pollChanges().map((c) => c.tbl));
    }
    return seen;
  }

  it("the host adopts files found at start and re-indexes a file edited while it runs", async () => {
    const { s, outside } = setup();
    outside("before.md", "written while the app was closed");
    const errors: Error[] = [];
    let kicks = 0;
    const host = createHost(s, {
      onError: (e) => errors.push(e),
      kickWorker: () => {
        kicks += 1;
        return true;
      },
      docs: { scanDelayMs: 10, debounceMs: 50 },
    });
    try {
      await changesUntil(host, (tables) => tables.includes("document"));
      expect(listDocs(s, "user", { project: P }).map((d) => d.path)).toEqual(["before.md"]);
      expect(kicks).toBe(1);

      outside("Plans/during.md", "written while the app is open");
      await changesUntil(host, (tables) => tables.filter((t) => t === "document").length >= 2);
      expect(listDocs(s, "user", { project: P }).map((d) => d.path)).toEqual([
        "Plans/during.md",
        "before.md",
      ]);
      expect(errors).toEqual([]);
    } finally {
      host.close();
      s.close();
    }
  });
});
