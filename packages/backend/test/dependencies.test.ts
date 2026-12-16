import { describe, expect, it } from "vitest";
import { buildBriefing } from "../src/briefing/briefing.js";
import { dependencyChanged } from "../src/db/dependencies.js";
import type { Store } from "../src/db/open.js";
import { linkMemories } from "../src/ops/links.js";
import { saveMemory, updateMemory } from "../src/ops/memory.js";
import { searchMemory } from "../src/ops/search.js";
import { freshStore, saved } from "./helpers.js";

async function dependent() {
  const store = freshStore();
  const base = saved(
    await saveMemory(
      store,
      "claude-code",
      { title: "Auth uses sessions", body: "Cookie sessions" },
      { vectorCheck: false },
    ),
  ).id;
  const dep = saved(
    await saveMemory(
      store,
      "claude-code",
      { title: "Logout clears the cookie", body: "Logout deletes it", pinned: true },
      { vectorCheck: false },
    ),
  ).id;
  linkMemories(store, "claude-code", { from: dep, to: base, kind: "depends_on" });
  return { store, base, dep };
}
const evolve = (store: Store, id: string) =>
  updateMemory(store, "claude-code", {
    id,
    body: "Tokens now",
    change: "evolution",
    reason: "Moved to tokens",
  });

describe("dependency changed", () => {
  it("flags on an evolution, never on a revision", async () => {
    const { store, base, dep } = await dependent();
    updateMemory(store, "claude-code", { id: base, body: "Cookie sessions, 30 days" });
    expect([...dependencyChanged(store.db, [dep])]).toEqual([]);
    evolve(store, base);
    expect([...dependencyChanged(store.db, [dep])]).toEqual([dep]);
  });

  it("clears when the dependent gets a new version", async () => {
    const { store, base, dep } = await dependent();
    evolve(store, base);
    updateMemory(store, "claude-code", { id: dep, body: "Logout revokes the token" });
    expect([...dependencyChanged(store.db, [dep])]).toEqual([]);
  });

  it("clears when memory_link confirms the link again", async () => {
    const { store, base, dep } = await dependent();
    evolve(store, base);
    linkMemories(store, "claude-code", { from: dep, to: base, kind: "depends_on" });
    expect([...dependencyChanged(store.db, [dep])]).toEqual([]);
  });

  it("says so in search hits and the briefing", async () => {
    const { store, base, dep } = await dependent();
    evolve(store, base);
    const hits = await searchMemory(store, "claude-code", { query: "Logout" });
    expect(hits.find((h) => h.id === dep)).toMatchObject({ dependencyChanged: true });
    expect(
      buildBriefing(store, { projectId: null, guessed: false, sessionId: null, folder: null }),
    ).toMatch(/Logout clears the cookie \(id [^)]*dependency changed/);
  });
});

describe("search without dependencies", () => {
  it("a plain hit keeps today's keys (no dependencyChanged)", async () => {
    const store = freshStore();
    await saveMemory(
      store,
      "claude-code",
      { title: "Uses WAL", body: "Journal mode" },
      { vectorCheck: false },
    );
    const [hit] = await searchMemory(store, "claude-code", { query: "WAL" });
    expect(Object.keys(hit ?? {}).sort()).toEqual(
      [
        "id",
        "type",
        "title",
        "snippet",
        "kind",
        "project",
        "pinned",
        "updatedAt",
        "score",
        "topic",
      ].sort(),
    );
  });
});
