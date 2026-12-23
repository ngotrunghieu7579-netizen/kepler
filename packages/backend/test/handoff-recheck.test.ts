// The recheck summary at handoff pickup (issue #61).
import { describe, expect, it } from "vitest";
import type { Store } from "../src/db/open.js";
import { type Context, change, create, get } from "../src/handoffs/core.js";
import { recheck } from "../src/handoffs/recheck.js";
import { handoffTools } from "../src/mcp/tools/handoffs.js";
import { linkMemories } from "../src/ops/links.js";
import { forgetMemory, type SaveMemoryInput, saveMemory, updateMemory } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import { handoff as desktop, type HandoffResults } from "../src/ops-app-only/handoffs.js";
import { freshStore } from "./helpers.js";

const save = async (store: Store, title: string, rest: Partial<SaveMemoryInput> = {}) => {
  const r = await saveMemory(store, "claude-code", { title, body: `${title}.`, ...rest });
  if (r.status !== "saved") throw new Error("not saved");
  return r.memory;
};
const context = (store: Store, allows: Context["allows"] = () => true): Context => ({
  store,
  hours: 24,
  client: "test",
  connection: "a",
  grants: [],
  allows,
});
const start = (store: Store, project: string, memories: string[]) =>
  create(context(store), { project, title: "Ship it", objective: "Ship the export", memories }).id;
const look = (store: Store, id: string, allows?: Context["allows"]) => {
  const c = context(store, allows);
  return recheck(c, get(c, { id }))?.items;
};
const evolve = (store: Store, id: string) =>
  updateMemory(store, "user", { id, body: "New answer.", change: "evolution", reason: "Moved on" });
const setup = () => {
  const store = freshStore();
  return { store, project: createProject(store, "user", { name: "Dispatch" }).id };
};

describe("handoff recheck", () => {
  it("shows nothing when every linked memory still holds, also after a pin", async () => {
    const { store, project } = setup();
    const m = await save(store, "Queue", { project });
    const h = start(store, project, [m.id]);
    updateMemory(store, "user", { id: m.id, pinned: true });
    expect(look(store, h)).toBeUndefined();
    expect(look(store, start(store, project, []))).toBeUndefined();
  });

  it("groups what one change affects into one item", async () => {
    const { store, project } = setup();
    const base = await save(store, "Port number", { project });
    const a = await save(store, "Proxy setup", { project });
    const b = await save(store, "Health check", { project });
    for (const m of [a, b])
      linkMemories(store, "user", { from: m.id, to: base.id, kind: "depends_on" });
    const without = start(store, project, [a.id, b.id]);
    const withBase = start(store, project, [base.id, a.id, b.id]);
    evolve(store, base.id);
    expect(look(store, without)).toMatchObject([
      {
        cause: "changed",
        text: "2 linked memories depend on “Port number”, which changed.",
        by: { id: base.id },
      },
    ]);
    const items = look(store, withBase);
    expect(items).toHaveLength(1);
    expect(items?.[0]?.memories.map((m) => m.id).sort()).toEqual([base.id, a.id, b.id].sort());
  });

  it("shows one disagreement for two linked memories, until it is resolved", async () => {
    const { store, project } = setup();
    const a = await save(store, "Use tabs", { project });
    const b = await save(store, "Use spaces", { project });
    const h = start(store, project, [a.id, b.id]);
    linkMemories(store, "user", { from: a.id, to: b.id, kind: "conflicts_with" });
    const items = look(store, h);
    expect(items).toHaveLength(1);
    expect(items?.[0]).toMatchObject({ cause: "disagreement" });
    expect(items?.[0]?.memories).toHaveLength(2);
    expect(items?.[0]?.memories[0]).toMatchObject({ saved_by: "claude-code" });
    linkMemories(store, "user", { from: a.id, to: b.id, kind: "supersedes" });
    expect(look(store, h)).toMatchObject([
      { cause: "replaced", by: { id: a.id }, memories: [{ id: b.id }] },
    ]);
  });

  it("says once that a memory was archived", async () => {
    const { store, project } = setup();
    const m = await save(store, "Queue", { project });
    const h = start(store, project, [m.id]);
    forgetMemory(store, "user", { id: m.id });
    expect(look(store, h)).toMatchObject([{ cause: "archived", text: "“Queue” was archived." }]);
  });

  it("does not name a memory this connection cannot read", async () => {
    const { store, project } = setup();
    const other = createProject(store, "user", { name: "Other" }).id;
    const secrets = await Promise.all(
      ["Secret one", "Secret two", "Secret three"].map((t) => save(store, t, { project: other })),
    );
    const [clash, newer, base] = secrets as [
      (typeof secrets)[0],
      (typeof secrets)[0],
      (typeof secrets)[0],
    ];
    const a = await save(store, "Use tabs", { project });
    const b = await save(store, "Old plan", { project });
    const d = await save(store, "Proxy setup", { project });
    linkMemories(store, "user", { from: a.id, to: clash.id, kind: "conflicts_with" });
    linkMemories(store, "user", { from: newer.id, to: b.id, kind: "supersedes" });
    linkMemories(store, "user", { from: d.id, to: base.id, kind: "depends_on" });
    evolve(store, base.id);
    const h = start(store, project, [a.id, b.id, d.id]);
    const items = look(store, h, (p) => p === project);
    expect(items?.map((i) => i.cause).sort()).toEqual(["changed", "disagreement", "replaced"]);
    const text = JSON.stringify(items);
    expect(text).not.toContain("Secret");
    for (const m of secrets) expect(text).not.toContain(m.id);
  });

  it("is the same for agents and the app, comes first, and is never saved", async () => {
    const { store, project } = setup();
    const m = await save(store, "Queue", { project });
    const id = start(store, project, [m.id]);
    evolve(store, m.id);
    const agent = (await handoffTools({}, () => "Test")
      .find((t) => t.name === "handoff_get")
      ?.op(store, "codex", { id })) as Record<string, unknown>;
    const app = desktop(store, { action: "get", input: { id } }) as HandoffResults["get"];
    expect(agent.recheck).toEqual(app.recheck);
    expect(app.recheck?.items).toHaveLength(1);
    expect(Object.keys(agent)[0]).toBe("recheck");

    const { claim_token } = change(context(store), "claim", { id, expected_version: 1 });
    change(context(store), "complete", { id, expected_version: 2, claim_token });
    const saved = store.db.prepare("select snapshot from handoff_revision").pluck().all();
    expect(JSON.stringify(saved)).not.toContain("recheck");
    // Finished work is a record: nobody picks it up.
    expect(look(store, id)).toBeUndefined();
  });
});
