import { afterEach, describe, expect, it } from "vitest";
import { embedHandlers } from "../src/embed/handlers.js";
import { setEmbedderForTests } from "../src/embed/model.js";
import { drain } from "../src/jobs/worker.js";
import { writeDoc } from "../src/ops/docs.js";
import { forgetMemory, saveMemory } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import { searchMemory } from "../src/ops/search.js";
import { archiveSession, saveSessionSummary } from "../src/ops/sessions.js";
import { ftsQuery } from "../src/search/fts.js";
import { boost, rrf } from "../src/search/rank.js";
import { conceptEmbedder, freshStore, saved } from "./helpers.js";

const mem = async (s: ReturnType<typeof freshStore>, title: string, body: string, extra = {}) =>
  saved(await saveMemory(s, "user", { title, body, ...extra }));

describe("ftsQuery", () => {
  it("quotes tokens as prefixes, caps at 12, null when none", () => {
    expect(ftsQuery("black coffee")).toEqual({
      and: '"black"* "coffee"*',
      or: '"black"* OR "coffee"*',
    });
    expect(ftsQuery("a b c d e f g h i j k l m n")?.and.split(" ")).toHaveLength(12);
    expect(ftsQuery('" * - ( 🙂')).toBeNull();
    expect(ftsQuery("C++")?.and).toBe('"C"*');
  });
  it("keeps decomposed diacritics inside one token", () => {
    expect(ftsQuery("pho\u0302\u0309")?.and).toBe(`"${"pho\u0302\u0309".normalize("NFC")}"*`);
  });
});

describe("rank", () => {
  it("rrf sums reciprocal ranks", () => {
    const m = rrf([["a", "b"], ["b"]]);
    expect(m.get("a")).toBeCloseTo(1 / 61);
    expect(m.get("b")).toBeCloseTo(1 / 62 + 1 / 61);
  });
  it("boost multiplies by pin, project and recency", () => {
    const now = new Date("2026-12-03T00:00:00.000Z");
    const fresh = now.toISOString();
    expect(boost(1, { pinned: false, inProject: false, updatedAt: fresh }, now)).toBeCloseTo(1.25);
    expect(boost(1, { pinned: true, inProject: true, updatedAt: fresh }, now)).toBeCloseTo(1.75);
    const old = new Date(now.getTime() - 30 * 86_400_000).toISOString();
    expect(boost(1, { pinned: false, inProject: false, updatedAt: old }, now)).toBeCloseTo(1.125);
  });
});

describe("searchMemory", () => {
  it("never throws on hostile input", async () => {
    const s = freshStore();
    await mem(s, "Coffee: black", "no sugar");
    for (const q of [
      '"',
      "*",
      "-x",
      "AND",
      "C++",
      "(a",
      "🙂",
      "phở bò",
      "NEAR(",
      "a OR",
      "title:x",
    ]) {
      await expect(searchMemory(s, "user", { query: q })).resolves.toBeDefined();
    }
    expect(await searchMemory(s, "user", { query: "🙂" })).toEqual([]);
    s.close();
  });

  it("folds diacritics both ways", async () => {
    const s = freshStore();
    await mem(s, "Phở in Hanoi", "street food");
    await mem(s, "pho recipe", "broth notes");
    expect((await searchMemory(s, "user", { query: "pho" })).map((h) => h.title).sort()).toEqual([
      "Phở in Hanoi",
      "pho recipe",
    ]);
    expect(await searchMemory(s, "user", { query: "phở" })).toHaveLength(2);
    expect(
      (await searchMemory(s, "user", { query: "pho\u031b\u0309" })).map((h) => h.title).sort(),
    ).toEqual(["Ph\u1edf in Hanoi", "pho recipe"]);
    s.close();
  });

  it("matches AND first, falls back to OR", async () => {
    const s = freshStore();
    await mem(s, "Coffee: black", "no sugar");
    expect((await searchMemory(s, "user", { query: "black coffee" }))[0]?.title).toBe(
      "Coffee: black",
    );
    const or = await searchMemory(s, "user", { query: "coffee unicorn" });
    expect(or[0]?.title).toBe("Coffee: black");
    expect(or[0]?.snippet).toContain("[");
    s.close();
  });

  it("ranks pinned above equal unpinned, project above general", async () => {
    const s = freshStore();
    await mem(s, "Tea one", "green tea", { force: true });
    const p = await mem(s, "Tea one", "green tea", { force: true, pinned: true });
    expect((await searchMemory(s, "user", { query: "green tea" }))[0]?.id).toBe(p.id);

    createProject(s, "user", { name: "Atlas" });
    await mem(s, "Rice general", "jasmine rice");
    const inP = await mem(s, "Rice project", "jasmine rice", { project: "Atlas" });
    const hits = await searchMemory(s, "user", { query: "jasmine", project: "Atlas" });
    expect(hits).toHaveLength(2);
    expect(hits[0]?.id).toBe(inP.id);
    expect(hits[0]?.project?.name).toBe("Atlas");
    s.close();
  });

  it("project limits to that project plus general", async () => {
    const s = freshStore();
    createProject(s, "user", { name: "Atlas" });
    createProject(s, "user", { name: "Other" });
    await mem(s, "Mango a", "mango", { project: "Atlas" });
    await mem(s, "Mango b", "mango", { project: "Other" });
    await mem(s, "Mango c", "mango");
    const titles = (await searchMemory(s, "user", { query: "mango", project: "Atlas" })).map(
      (h) => h.title,
    );
    expect(titles.sort()).toEqual(["Mango a", "Mango c"]);
    s.close();
  });

  it("returns a session summary as a session with the session id", async () => {
    const s = freshStore();
    const { session } = saveSessionSummary(s, "claude-desktop", {
      title: "Launch chat",
      summary: "We discussed zeppelins.",
    });
    const hits = await searchMemory(s, "user", { query: "zeppelins" });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ type: "session", id: session.id, kind: "session_summary" });
    expect(await searchMemory(s, "user", { query: "zeppelins", kinds: ["note"] })).toEqual([]);
    archiveSession(s, "user", { id: session.id });
    expect(await searchMemory(s, "user", { query: "zeppelins" })).toEqual([]);
    expect(
      await searchMemory(s, "user", { query: "zeppelins", include_archived: true }),
    ).toHaveLength(1);
    s.close();
  });

  it("finds a document by a body word, once per document, and hides recycled", async () => {
    const s = freshStore();
    createProject(s, "user", { name: "Atlas" });
    writeDoc(s, "claude-code", {
      project: "Atlas",
      path: "plans/x.md",
      content: "# Plan\nintro\n\n## One\nquokka here\n\n## Two\nquokka again\n",
    });
    const hits = await searchMemory(s, "user", { query: "quokka" });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ type: "document", path: "plans/x.md", title: "Plan" });
    expect(hits[0]?.project?.name).toBe("Atlas");
    expect(await searchMemory(s, "user", { query: "quokka", kinds: ["note", "fact"] })).toEqual([]);
    s.db.prepare("update document set recycled = 1").run();
    expect(await searchMemory(s, "user", { query: "quokka" })).toEqual([]);
    expect(await searchMemory(s, "user", { query: "quokka", include_archived: true })).toHaveLength(
      1,
    );
    s.close();
  });

  it("hides archived memories and archived projects unless include_archived", async () => {
    const s = freshStore();
    createProject(s, "user", { name: "Atlas" });
    const m = await mem(s, "Old kiwi", "kiwi");
    const q = await mem(s, "Proj kiwi", "kiwi", { project: "Atlas" });
    forgetMemory(s, "user", { id: m.id });
    s.db.prepare("update project set archived = 1").run();
    expect(await searchMemory(s, "user", { query: "kiwi" })).toEqual([]);
    expect(
      (await searchMemory(s, "user", { query: "kiwi", include_archived: true }))
        .map((h) => h.id)
        .sort(),
    ).toEqual([m.id, q.id].sort());
    s.close();
  });

  it("respects limit", async () => {
    const s = freshStore();
    for (let i = 0; i < 5; i++) await mem(s, `Fig ${i}`, "fig");
    expect(await searchMemory(s, "user", { query: "fig", limit: 2 })).toHaveLength(2);
    s.close();
  });
});

describe("hybrid search", () => {
  afterEach(() => setEmbedderForTests(null));

  async function withVectors() {
    setEmbedderForTests(conceptEmbedder);
    const s = freshStore();
    return s;
  }
  const embedAll = (s: ReturnType<typeof freshStore>) =>
    drain({ store: s, handlers: embedHandlers });

  it("a meaning-only match (no shared words) is found", async () => {
    const s = await withVectors();
    await mem(s, "Morning espresso", "A double shot before work");
    await mem(s, "Package manager", "Uses pnpm");
    await embedAll(s);
    const hits = await searchMemory(s, "user", { query: "caffeine" });
    expect(hits.map((h) => h.title)).toEqual(["Morning espresso"]);
    expect(hits[0]?.snippet).toBe("A double shot before work");
    s.close();
  });

  it("an item in both lists outranks one in a single list", async () => {
    const s = await withVectors();
    const both = await mem(s, "Espresso order", "Two shots");
    const vecOnly = await mem(s, "Caffeine habit", "Mornings only");
    await embedAll(s);
    const hits = await searchMemory(s, "user", { query: "espresso" });
    expect(hits.map((h) => h.id)).toEqual([both.id, vecOnly.id]);
    s.close();
  });

  it("no model gives the same results as keyword search", async () => {
    const s = freshStore();
    await mem(s, "Morning espresso", "A double shot");
    await mem(s, "Espresso machine", "Descale monthly");
    const keyword = await searchMemory(s, "user", { query: "espresso" });
    expect(keyword).toHaveLength(2);
    setEmbedderForTests(conceptEmbedder); // model "present" but no vectors stored yet
    const hybrid = await searchMemory(s, "user", { query: "espresso" });
    expect(hybrid.map((h) => h.id).sort()).toEqual(keyword.map((h) => h.id).sort());
    s.close();
  });

  it("vector hits obey the archive and recycle rules", async () => {
    const s = await withVectors();
    createProject(s, "user", { name: "Atlas" });
    const m = await mem(s, "Old espresso", "x");
    await mem(s, "Project latte", "y", { project: "Atlas" });
    writeDoc(s, "claude-code", {
      project: "Atlas",
      path: "a.md",
      content: "caffeine notes for the cafe",
    });
    await embedAll(s);
    expect(await searchMemory(s, "user", { query: "caffeine" })).toHaveLength(3);
    // Vectors linger until the next embed job runs; the search must hide them anyway.
    forgetMemory(s, "user", { id: m.id });
    s.db.prepare("update document set recycled = 1").run();
    expect((await searchMemory(s, "user", { query: "caffeine" })).map((h) => h.title)).toEqual([
      "Project latte",
    ]);
    s.db.prepare("update project set archived = 1").run();
    expect(await searchMemory(s, "user", { query: "caffeine" })).toEqual([]);
    expect(
      await searchMemory(s, "user", { query: "caffeine", include_archived: true }),
    ).toHaveLength(3);
    s.close();
  });
});

describe("hybrid search edge cases", () => {
  afterEach(() => setEmbedderForTests(null));

  it("falls back to keyword results when embedding throws", async () => {
    const s = freshStore();
    await mem(s, "Morning espresso", "A double shot");
    setEmbedderForTests(async () => {
      throw new Error("model broke");
    });
    const hits = await searchMemory(s, "user", { query: "espresso" });
    expect(hits.map((h) => h.title)).toEqual(["Morning espresso"]);
    s.close();
  });

  it("drops a vector-only hit below the similarity floor", async () => {
    // Texts containing "near" sit at cosine 0.3 to the query, "far" at 0.2.
    const at = (c: number) =>
      Float32Array.from({ length: 384 }, (_, i) =>
        i === 0 ? c : i === 1 ? Math.sqrt(1 - c * c) : 0,
      );
    setEmbedderForTests(async (_d, texts) =>
      texts.map((t) => (/query/.test(t) ? at(1) : /near/.test(t) ? at(0.3) : at(0.2))),
    );
    const s = freshStore();
    await mem(s, "alpha", "near");
    await mem(s, "beta", "far");
    await drain({ store: s, handlers: embedHandlers });
    const hits = await searchMemory(s, "user", { query: "query" });
    expect(hits.map((h) => h.title)).toEqual(["alpha"]);
    s.close();
  });
});
