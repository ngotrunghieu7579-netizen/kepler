import { describe, expect, it } from "vitest";
import { writeTopicsConfig } from "../src/config.js";
import { topicRows } from "../src/db/topics.js";
import { KeplerError } from "../src/errors.js";
import { MAX_BLUEPRINT_TOPICS } from "../src/knowledge/project-blueprint.js";
import { createProject, createProjectInput } from "../src/ops/projects.js";
import { freshStore } from "./helpers.js";

const projectCount = (s: ReturnType<typeof freshStore>) =>
  (s.db.prepare("select count(*) as n from project").get() as { n: number }).n;

function tree(s: ReturnType<typeof freshStore>, projectId: string) {
  const { topics } = topicRows(s.db, projectId);
  const name = new Map(topics.map((t) => [t.id, t.name]));
  return topics.map((t) => ({
    name: t.name,
    parent: t.parentId ? name.get(t.parentId) : null,
    creator: t.creator,
  }));
}

async function refused(fn: () => unknown): Promise<KeplerError> {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(KeplerError);
    return e as KeplerError;
  }
  throw new Error("expected a refusal");
}

describe("project_create with a blueprint", () => {
  it("creates no topics for an old call, nor for an empty blueprint, whoever calls", () => {
    const s = freshStore();
    const a = createProject(s, "claude-code", { name: "Old call" });
    const b = createProject(s, "codex", { name: "Empty", blueprint: [] });
    expect(a).not.toHaveProperty("topics");
    expect(b).not.toHaveProperty("topics");
    expect(topicRows(s.db).topics).toEqual([]);
  });

  it("creates a nested tree for the user, depth first, in the same project", () => {
    const s = freshStore();
    const p = createProject(s, "user", {
      name: "Shop",
      blueprint: [
        { name: "Product", children: [{ name: "Roadmap" }] },
        {
          name: "Backend",
          children: [{ name: "API", children: [{ name: "Payments webhooks" }] }, { name: "Data" }],
        },
        { name: "Notes" },
      ],
    });
    expect(tree(s, p.id)).toEqual([
      { name: "Product", parent: null, creator: "user" },
      { name: "Roadmap", parent: "Product", creator: "user" },
      { name: "Backend", parent: null, creator: "user" },
      { name: "API", parent: "Backend", creator: "user" },
      { name: "Payments webhooks", parent: "API", creator: "user" },
      { name: "Data", parent: "Backend", creator: "user" },
      { name: "Notes", parent: null, creator: "user" },
    ]);
    expect(p.topics?.map((t) => t.name)).toEqual(tree(s, p.id).map((t) => t.name));
  });

  it("refuses a repeated name anywhere in the tree, and writes nothing", async () => {
    const s = freshStore();
    const e = await refused(() =>
      createProject(s, "user", {
        name: "Dup",
        blueprint: [
          { name: "Frontend", children: [{ name: "Testing" }] },
          { name: "Backend", children: [{ name: "testing" }] },
        ],
      }),
    );
    expect(e.code).toBe("invalid");
    expect(e.message).toContain("Testing");
    const loose = await refused(() =>
      createProject(s, "user", {
        name: "Dup",
        blueprint: [{ name: "Front-end" }, { name: "Frontend" }],
      }),
    );
    expect(loose.message).toContain("name the same topic");
    expect(projectCount(s)).toBe(0);
  });

  it("refuses a tree deeper than the topic depth limit", () => {
    let node: { name: string; children?: unknown[] } = { name: "L6" };
    for (let i = 5; i >= 1; i--) node = { name: `L${i}`, children: [node] };
    expect(createProjectInput.safeParse({ name: "Deep", blueprint: [node] }).success).toBe(false);
    node = { name: "L5" };
    for (let i = 4; i >= 1; i--) node = { name: `L${i}`, children: [node] };
    expect(createProjectInput.safeParse({ name: "Deep", blueprint: [node] }).success).toBe(true);
  });

  it("refuses more than the topic limit", async () => {
    const s = freshStore();
    const blueprint = Array.from({ length: 25 }, (_, i) => ({
      name: `Area ${i}`,
      children: Array.from({ length: 4 }, (_, j) => ({ name: `Area ${i} part ${j}` })),
    }));
    const e = await refused(() => createProject(s, "user", { name: "Big", blueprint }));
    expect(e.message).toContain(`at most ${MAX_BLUEPRINT_TOPICS}`);
    expect(projectCount(s)).toBe(0);
  });

  it("lets an agent pass a blueprint only when the user allows agents to name topics", async () => {
    const s = freshStore();
    const blueprint = [{ name: "Infrastructure", children: [{ name: "CI" }] }];
    const e = await refused(() => createProject(s, "claude-code", { name: "Agent", blueprint }));
    expect(e.code).toBe("denied");
    expect(projectCount(s)).toBe(0);

    writeTopicsConfig(s.dataDir, { agentsMayCreate: true });
    const p = createProject(s, "claude-code", { name: "Agent", blueprint });
    expect(tree(s, p.id)).toEqual([
      { name: "Infrastructure", parent: null, creator: "claude-code" },
      { name: "CI", parent: "Infrastructure", creator: "claude-code" },
    ]);
  });

  it("writes no topics when the project itself is refused", async () => {
    const s = freshStore();
    createProject(s, "user", { name: "Taken" });
    const e = await refused(() =>
      createProject(s, "user", { name: "taken", blueprint: [{ name: "Anything" }] }),
    );
    expect(e.code).toBe("conflict");
    expect(projectCount(s)).toBe(1);
    expect(topicRows(s.db).topics).toEqual([]);
  });
});
