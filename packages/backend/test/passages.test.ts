import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setUpkeep } from "../src/ai/upkeep.js";
import { candidates } from "../src/contradictions/candidates.js";
import { checkConflicts } from "../src/contradictions/handler.js";
import type { Store } from "../src/db/open.js";
import { storedVector } from "../src/db/topics.js";
import { embedHandlers } from "../src/embed/handlers.js";
import { setEmbedderForTests } from "../src/embed/model.js";
import { embedPassageJob, passages, startPassageBackfill } from "../src/embed/passages.js";
import { drain } from "../src/jobs/worker.js";
import { createMcpServer } from "../src/mcp/server.js";
import { writeDoc } from "../src/ops/docs.js";
import { linkMemories } from "../src/ops/links.js";
import { forgetMemory, restoreMemory, saveMemory, updateMemory } from "../src/ops/memory.js";
import { archiveProject, createProject, restoreProject } from "../src/ops/projects.js";
import { searchMemory } from "../src/ops/search.js";
import { saveSessionSummary } from "../src/ops/sessions.js";
import { compare } from "../src/summarize/compare.js";
import { fakeAsk, ok } from "./fake-ask.js";
import { freshStore, saved } from "./helpers.js";

const SEARCH = "KEPLER_FACT_SEARCH";
const MAINT = "KEPLER_FACT_MAINTENANCE";
const body = `${"The garden is large. ".repeat(30)}Automatic maintenance is off unless explicitly enabled.`;
const query = "scheduled upkeep";
// Whole notes with garden content are orthogonal to the upkeep query.
function vector(t: string) {
  const v = new Float32Array(384);
  v[/garden/i.test(t) ? 0 : /upkeep|maintenance/i.test(t) ? 1 : 2] = 1;
  return v;
}
const local = async (_dir: string, texts: string[]) => texts.map(vector);
let s: Store;
beforeEach(() => {
  vi.stubEnv(SEARCH, "1");
  vi.stubEnv(MAINT, "1");
  s = freshStore();
  setEmbedderForTests(local);
});
afterEach(() => {
  setEmbedderForTests(null);
  vi.unstubAllEnvs();
});
async function add(title: string, text = body, project?: string) {
  return saved(
    await saveMemory(
      s,
      "codex",
      { title, body: text, force: true, project },
      { vectorCheck: false },
    ),
  );
}
async function run() {
  const r = await drain({ store: s, handlers: embedHandlers });
  expect(r.failed).toBe(0);
}
const search = (project?: string) => searchMemory(s, "codex", { query, project });
const count = () => s.db.prepare("select count(*) from memory_passage").pluck().get();
const find = (
  m: { id: string; title: string; body: string; projectId: string | null },
  cross = true,
) => candidates(s.db, m, storedVector(s.db, m.id) as Float32Array, cross, { dataDir: s.dataDir });

it("uses the original passage offsets even at the end of long lists", () => {
  const text = `  First. \r\n${"One; ".repeat(135)}${"😀".repeat(300)}\n Last!`;
  const parts = passages(text);
  expect(parts.at(-1)?.text).toBe("Last!");
  for (const p of parts) {
    expect(text.slice(p.start, p.end)).toBe(p.text);
    expect(p.text.length).toBeLessThanOrEqual(480);
    expect(p.text).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
  }
});
it("returns one MCP result with original context and falls back without a usable index", async () => {
  const note = await add("Orchard");
  await run();
  expect(count()).toBe(2);
  vi.stubEnv(SEARCH, "shadow");
  expect(await search()).toEqual([]);
  vi.stubEnv(SEARCH, "1");
  const hits = await search();
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({
    id: note.id,
    snippet: expect.stringContaining("off unless explicitly enabled"),
  });
  const server = createMcpServer({ store: s, env: { KEPLER_CLIENT: "codex" } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "codex", version: "1" });
  await server.connect(b);
  await client.connect(a);
  try {
    const result = await client.callTool({ name: "memory_search", arguments: { query } });
    expect(JSON.stringify(result.content)).toContain("off unless explicitly enabled");
  } finally {
    await client.close();
    await server.close();
  }
  s.db.exec("update memory_passage set generation='old'");
  expect(await search()).toEqual([]);
  startPassageBackfill(s);
  await run();
  expect(await search()).toHaveLength(1);
  s.db.exec("update memory_passage set embedding=x'00'");
  expect((await searchMemory(s, "codex", { query: "Orchard" }))[0]?.id).toBe(note.id);
});
it("respects scope, kinds, sections, project visibility, moves, edits and deletion", async () => {
  const a = createProject(s, "user", { name: "First" }).id;
  const b = createProject(s, "user", { name: "Second" }).id;
  const n = await add("Garden rules", body, a);
  await run();
  expect(await search(b)).toHaveLength(0);
  expect(await search(a)).toHaveLength(1);
  expect(await searchMemory(s, "codex", { query, section: "all" })).toHaveLength(0);
  expect(await searchMemory(s, "codex", { query, kinds: ["event"] })).toHaveLength(0);
  archiveProject(s, "user", { project: a });
  expect(await search()).toHaveLength(0);
  expect(await searchMemory(s, "codex", { query, include_archived: true })).toHaveLength(1);
  restoreProject(s, "user", { project: a });
  updateMemory(s, "user", { id: n.id, project: b, kind: "event" });
  expect(count()).toBe(0);
  await run();
  expect(await search(a)).toHaveLength(0);
  expect(await searchMemory(s, "codex", { query, project: b, kinds: ["event"] })).toHaveLength(1);
  updateMemory(s, "user", { id: n.id, body: "Orchard garden." });
  expect(count()).toBe(0);
  await run();
  expect(await search()).toHaveLength(0);
  s.db.prepare("delete from memory where id=?").run(n.id);
  expect(count()).toBe(0);
});
it("resumes a local backfill without changing notes or scheduling paid jobs", async () => {
  vi.stubEnv(MAINT, "");
  vi.stubEnv(SEARCH, "");
  for (let i = 0; i < 10; i++) await add(`Orchard ${i}`);
  await run();
  expect(count()).toBe(0);
  vi.stubEnv(SEARCH, "1");
  setEmbedderForTests(null);
  expect(await embedPassageJob(s, {})).toBe("wait");
  setEmbedderForTests(local);
  await embedPassageJob(s, {});
  expect(count()).toBe(16);
  startPassageBackfill(s);
  await run();
  startPassageBackfill(s);
  await run();
  expect(count()).toBe(20);
  expect(s.db.prepare("select count(*) from memory_version").pluck().get()).toBe(10);
  expect(s.db.prepare("select count(*) from job where kind='check_conflicts'").pluck().get()).toBe(
    0,
  );
  expect(s.db.prepare("select count(*) from conflict_review").pluck().get()).toBe(0);
  expect(s.db.prepare("select count(*) from ai_run").pluck().get()).toBe(0);
});
it("discards late embeddings and recovers after a failed batch", async () => {
  const n = await add("Orchard");
  setEmbedderForTests(async () => {
    throw Error("unavailable");
  });
  await expect(embedPassageJob(s, { memoryId: n.id })).rejects.toThrow("unavailable");
  expect(count()).toBe(0);
  setEmbedderForTests(async (dir, texts) => {
    updateMemory(s, "user", { id: n.id, body: "Garden only." });
    return local(dir, texts);
  });
  await embedPassageJob(s, { memoryId: n.id });
  expect(count()).toBe(0);
  setEmbedderForTests(local);
  await run();
  expect(count()).toBe(1);
  expect(await search()).toHaveLength(0);
});
it("adds a buried conflict, checks complete notes and stops after the settled revision", async () => {
  const a = await add("Orchard");
  const b = await add("Policy", "Maintenance is mandatory.");
  await run();
  vi.stubEnv(MAINT, "shadow");
  expect(find(b)).toEqual([]);
  vi.stubEnv(MAINT, "1");
  expect(find(b).map((x) => x.id)).toEqual([a.id]);
  setUpkeep(s, true);
  const fake = fakeAsk(ok({ pairs: ["m1.1 incompatible m2.31"] }));
  await checkConflicts(fake.ask)(s, { memoryId: b.id });
  expect(fake.calls).toHaveLength(2);
  expect(fake.calls[0]?.prompt).toContain("The garden is large");
  expect(s.db.prepare("select verdict from conflict_review").pluck().get()).toBe("conflict");
  expect(find(b)).toEqual([]);
});
it("keeps pre-save matches temporary and confined to the same project", async () => {
  const project = createProject(s, "user", { name: "Website" }).id;
  await add("Orchard");
  await add("Other", body, project);
  await run();
  setUpkeep(s, true);
  const fake = fakeAsk(ok({ pairs: ["m1.1 identical m2.31"] }));
  const result = await compare(s, fake.ask, [
    {
      title: "Rules",
      body: "Automatic maintenance is off unless explicitly enabled.",
      kind: "fact",
      projectId: null,
    },
  ]);
  expect(fake.calls[0]?.prompt).toContain("Orchard");
  expect(fake.calls[0]?.prompt).not.toContain("Other");
  expect(result?.same.size).toBe(0);
  expect(count()).toBe(4);
});
it("limits additional notes before dropping settled pairs", async () => {
  for (let i = 0; i < 7; i++) await add(`Orchard ${i}`);
  const b = await add("Policy", "Maintenance is mandatory.");
  await run();
  const first = find(b);
  expect(first).toHaveLength(4);
  const [x, y] = [b.id, first[0]?.id].sort();
  s.db
    .prepare("insert into conflict_judged(a,b,av,bv,verdict,at) values(?,?,1,1,'uncertain','now')")
    .run(x, y);
  expect(find(b).map((r) => r.id)).toEqual(first.slice(1).map((r) => r.id));
});

it("keeps all 28 existing choices, including the four other projects can occupy", async () => {
  const project = createProject(s, "user", { name: "Other" }).id;
  for (let i = 0; i < 20; i++) await add(`Primary ${i}`, "Maintenance is enabled.");
  for (let i = 0; i < 4; i++) await add(`Elsewhere ${i}`, "Maintenance is enabled.", project);
  const keys = ["alpha.ts", "beta.ts", "gamma.ts", "delta.ts"];
  for (const key of keys) await add(key, `Garden file ${key}`);
  const other = await add("Orchard");
  const note = await add("Policy", `Maintenance is enabled. ${keys.join(" ")}`);
  await run();
  vi.stubEnv(MAINT, "");
  const baseline = find(note).map((x) => x.id);
  expect(baseline).toHaveLength(28);
  vi.stubEnv(MAINT, "1");
  expect(find(note).map((x) => x.id)).toEqual(baseline);
  expect(baseline).not.toContain(other.id);
});

it("retains archive and replacement rules and keeps documents and sessions separate", async () => {
  const n = await add("Orchard");
  await run();
  forgetMemory(s, "user", { id: n.id });
  expect(count()).toBe(0);
  restoreMemory(s, "user", { id: n.id });
  await run();
  expect(await search()).toHaveLength(1);
  const replacement = await add("New garden", "Vegetables grow in the garden.");
  linkMemories(s, "user", { from: replacement.id, to: n.id, kind: "supersedes" });
  expect(await search()).toHaveLength(0);
  expect((await searchMemory(s, "codex", { query, include_superseded: true }))[0]).toMatchObject({
    id: n.id,
    replacedBy: { id: replacement.id },
  });
  createProject(s, "user", { name: "Atlas" });
  saveSessionSummary(s, "claude-desktop", { title: "Call", summary: "History of zeppelins." });
  writeDoc(s, "claude-code", { project: "Atlas", path: "airships.md", content: "More zeppelins." });
  await run();
  expect(s.db.prepare("select count(distinct memory_id) from memory_passage").pluck().get()).toBe(
    2,
  );
  const hits = await searchMemory(s, "codex", { query: "zeppelins" });
  expect(hits.map((h) => h.type)).toEqual(expect.arrayContaining(["document", "session"]));
});
