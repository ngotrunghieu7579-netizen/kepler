import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it, vi } from "vitest";
import type { Store } from "../src/db/open.js";
import { getSkillByIdentity } from "../src/db/skill-rows.js";
import { createMcpServer } from "../src/mcp/server.js";
import { linkMemories } from "../src/ops/links.js";
import { forgetMemory } from "../src/ops/memory.js";
import { deleteMemoryForever } from "../src/ops-app-only/memory.js";
import { deleteSkillForever } from "../src/ops-app-only/skills.js";
import { syncSkills } from "../src/skills/sync.js";
import { freshStore } from "./helpers.js";

vi.mock("../src/hook/session-end.js", () => ({ startDetachedWorker: vi.fn() }));

async function caller(store: Store) {
  const server = createMcpServer({
    store,
    env: { KEPLER_CLIENT: "claude-code" },
    localAccess: () => true,
  });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const cl = new Client({ name: "claude-code", version: "1.0.0" });
  await cl.connect(c);
  return async (name: string, args: Record<string, unknown>) =>
    JSON.parse(
      ((await cl.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0]
        ?.text ?? "null",
    );
}

it("memory_trace names a memory that was deleted forever", async () => {
  const store = freshStore();
  const call = await caller(store);
  const gone = (await call("memory_save", { title: "Old decision", body: "b" })).memory.id;
  const citing = (await call("memory_save", { title: "Builds on it", body: "c" })).memory.id;
  linkMemories(store, "claude-code", { from: citing, to: gone, kind: "depends_on" });
  await call("memory_update", { id: citing, body: "c2" });
  forgetMemory(store, "user", { id: gone });
  deleteMemoryForever(store, { id: gone });
  const trace = await call("memory_trace", { id: citing, at_version: 1, include: ["references"] });
  expect(trace.references).toEqual([
    expect.objectContaining({
      id: gone,
      title: "Deleted memory",
      now: { state: "missing", text: "Now deleted" },
    }),
  ]);
});

it("memory_get names a skill that was deleted forever", async () => {
  const store = freshStore();
  const call = await caller(store);
  const root = mkdtempSync(join(tmpdir(), "gone-skill-"));
  try {
    const file = join(root, "gone", "SKILL.md");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "---\nname: gone\ndescription: A gone skill.\n---\nTea.\n");
    const keep = join(root, "kept", "SKILL.md");
    mkdirSync(dirname(keep), { recursive: true });
    writeFileSync(keep, "---\nname: kept\ndescription: A kept skill.\n---\nCoffee.\n");
    const sources = [
      {
        id: "claude-code",
        agent: "claude-code",
        scope: "user",
        root,
        layout: "plain",
        namespace: "",
      },
    ] as never;
    await syncSkills(store, { sources });
    const skill = (getSkillByIdentity(store.db, "", "gone") as { id: string }).id;
    const memory = (await call("memory_save", { title: "Uses it", body: "b" })).memory.id;
    await call("memory_link", { from: memory, to: skill, kind: "supports" });
    expect((await call("memory_get", { id: memory })).links[0].title).toBe("gone");
    rmSync(join(root, "gone"), { recursive: true });
    await syncSkills(store, { sources, now: () => new Date(Date.now() - 60_000) });
    await syncSkills(store, { sources });
    deleteSkillForever(store, { id: skill });
    expect((await call("memory_get", { id: memory })).links).toEqual([
      expect.objectContaining({ id: skill, type: "skill", title: "Removed skill" }),
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
