import { describe, expect, it, vi } from "vitest";
import { openStore } from "../src/db/open.js";
import {
  type Context,
  change,
  create,
  deleteArchived,
  get,
  history,
  list,
} from "../src/handoffs/core.js";
import { saveMemory } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import { freshStore } from "./helpers.js";

function context(): Context {
  return {
    store: freshStore(),
    hours: 24,
    client: "Writer",
    connection: "a",
    grants: [],
    allows: () => true,
  };
}
const work = {
  general: true,
  title: "Field notes",
  objective: "Review interviews",
  tasks: [{ text: "Compare notes" }],
} as const;
const base = { ...work, tasks: [...work.tasks] };
describe("handoffs", () => {
  it("requires useful context, validates edits and preserves the original revision", () => {
    const a = context();
    for (const body of [{}, { objective: "  " }, { tasks: [{ text: "Done", done: true }] }])
      expect(() => create(a, { general: true, title: "Title", ...body })).toThrow();
    const { id } = create(a, { ...base, objective: undefined, status: "draft" });
    expect(() =>
      change(a, "update", { id, expected_version: 1, patch: { title: "  " } }),
    ).toThrow();
    change(a, "update", { id, expected_version: 1, patch: { title: "Published" }, publish: true });
    expect(get(a, { id })).toMatchObject({
      title: "Published",
      total: 1,
      objective: "Compare notes",
      status: "open",
      revision: 2,
    });
    expect(history(a, { id, revision: 1 }).snapshot?.title).toBe("Field notes");
    expect(() => change(a, "claim", { id, expected_version: 1 })).toThrow(/changed/);
  });
  it("isolates General, project, memory and direct history access", async () => {
    const a = context(),
      project = createProject(a.store, "user", { name: "Research" });
    const b = { ...a, allows: (p: string | null) => p === project.id };
    const memory = await saveMemory(a.store, "user", {
      title: "Field",
      body: "Remember to consent",
      kind: "note",
      project: project.id,
    });
    if (memory.status !== "saved") throw Error("Expected saved memory");
    const { id } = create(a, base);
    expect(() => create(a, { ...base, memories: [memory.memory.id] })).toThrow();
    const p = create(b, {
      ...base,
      general: undefined,
      project: "Research",
      memories: [memory.memory.id],
    });
    expect(get(b, p).resources[0]?.state).toBe("current");
    expect(list(b, {}).total).toBe(1);
    expect(list(a, { general: true }).items.map((r) => r.id)).toEqual([id]);
    expect(() => get(b, { id })).toThrow();
    expect(() => history(b, { id })).toThrow();
    expect(() => change(b, "claim", { id, expected_version: 1 })).toThrow();
    expect(() => create(b, base)).toThrow();
    expect(() => list(a, { project: project.id, general: true })).toThrow();
  });
  it("recovers a stale claim at the boundary, rejects old tokens and keeps provenance across restart", () => {
    const a = context(),
      b = { ...a, client: "Researcher", connection: "b" };
    const { id } = create(a, base);
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);
    try {
      const first = change(a, "claim", { id, expected_version: 1 });
      vi.setSystemTime(start + 86400000 - 1);
      expect(() => change(b, "claim", { id, expected_version: 2, takeover: true })).toThrow();
      vi.setSystemTime(start + 86400000);
      expect(list(b, { eligible: true }).total).toBe(1);
      const second = change(b, "claim", { id, expected_version: 2, takeover: true });
      expect(() =>
        change(a, "complete", { id, expected_version: 3, claim_token: first.claim_token }),
      ).toThrow();
      change(b, "complete", { id, expected_version: 3, claim_token: second.claim_token });
      const store = openStore({ dataDir: a.store.dataDir });
      try {
        expect(get({ ...b, store }, { id }).status).toBe("completed");
        expect(history({ ...b, store }, { id }).items.map((x) => x.actor.client)).toEqual([
          "Researcher",
          "Researcher",
          "Writer",
          "Writer",
        ]);
      } finally {
        store.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });
  it("rechecks inactivity after a save and resists a second takeover or stale claim", () => {
    const a = context(),
      b = { ...a, connection: "b" };
    const { id } = create(a, base);
    const first = change(a, "claim", { id, expected_version: 1 });
    const tick = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(tick + 86400001);
      change(a, "update", {
        id,
        expected_version: 2,
        claim_token: first.claim_token,
        patch: { summary: "Three interviews complete" },
      });
      expect(() => change(b, "claim", { id, expected_version: 2, takeover: true })).toThrow();
      expect(() => change(b, "claim", { id, expected_version: 3, takeover: true })).toThrow();
      change({ ...a, desktop: true }, "release", { id, expected_version: 3 }, true);
      const next = change(b, "claim", { id, expected_version: 4 });
      expect(() =>
        change(a, "release", { id, expected_version: 5, claim_token: first.claim_token }),
      ).toThrow();
      expect(get(b, next)).toMatchObject({ summary: "Three interviews complete", total: 1 });
    } finally {
      vi.useRealTimers();
    }
  });
  it("lets the app change open work without a claim, and agents only after one", () => {
    const agent = context(),
      app = { ...agent, connection: "desktop", desktop: true };
    const { id } = create(agent, base);
    const patch = { summary: "Edited in the app" };
    expect(() => change(agent, "update", { id, expected_version: 1, patch })).toThrow(/claim/);
    expect(() => change(agent, "complete", { id, expected_version: 1 })).toThrow(/Claim/);
    expect(change(app, "update", { id, expected_version: 1, patch }).status).toBe("open");
    // An agent that read the older revision is told, then claims the current one.
    expect(() => change(agent, "claim", { id, expected_version: 1 })).toThrow();
    change(agent, "claim", { id, expected_version: 2 });
    expect(() => change(app, "update", { id, expected_version: 3, patch })).toThrow();
    expect(() => change(app, "complete", { id, expected_version: 3 })).toThrow();
    const second = create(agent, base);
    const next = create(app, { ...base, parent_id: second.id, parent_expected_version: 1 });
    expect(get(app, second)).toMatchObject({ status: "archived", successor_id: next.id });
    const third = create(agent, base);
    expect(change(app, "complete", { id: third.id, expected_version: 1 }).status).toBe("completed");
  });
  it("persists draft succession without changing the parent until publish", () => {
    const c = context(),
      p = create(c, base);
    const claim = change(c, "claim", { id: p.id, expected_version: 1 });
    const draft = create(c, { ...base, parent_id: p.id, status: "draft" });
    expect(get(c, p).status).toBe("in_progress");
    change(c, "update", {
      id: draft.id,
      expected_version: 1,
      parent_expected_version: 2,
      claim_token: claim.claim_token,
      patch: {},
      publish: true,
    });
    expect(get(c, p).successor_id).toBe(draft.id);
    expect(list(c, { status: "open", limit: 1 }).items[0]?.id).toBe(draft.id);
  });
  it("publishes exactly one successor and rolls both sides back on failure", () => {
    const a = context(),
      first = create(a, base);
    const claim = change(a, "claim", { id: first.id, expected_version: 1 });
    const child = {
      ...base,
      parent_id: first.id,
      parent_expected_version: 2,
      claim_token: claim.claim_token,
    };
    expect(() => create(a, { ...child, objective: undefined, tasks: [] })).toThrow();
    expect(get(a, first).status).toBe("in_progress");
    const next = create(a, child);
    expect(get(a, first)).toMatchObject({ status: "archived", successor_id: next.id });
    expect(() => create(a, child)).toThrow();
    expect(list(a, {}).items.map((r) => r.id)).toEqual([next.id]);
    deleteArchived({ ...a, desktop: true }, { id: first.id, expected_version: 3 });
    expect(get(a, next).parent_id).toBe(first.id);
  });
});
