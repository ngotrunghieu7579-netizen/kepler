import { expect, it } from "vitest";
import { memoryHistory, saveMemory, updateMemory } from "../src/ops/memory.js";
import { freshStore, saved } from "./helpers.js";

it("pages and filters history, and returns everything by default", async () => {
  const store = freshStore();
  const id = saved(
    await saveMemory(store, "claude-code", { title: "Deploy", body: "v1" }, { vectorCheck: false }),
  ).id;
  updateMemory(store, "claude-code", { id, body: "v2" });
  updateMemory(store, "claude-code", { id, body: "v3", change: "evolution", reason: "r3" });
  updateMemory(store, "claude-code", { id, body: "v4" });
  updateMemory(store, "claude-code", { id, body: "v5", change: "evolution", reason: "r5" });
  const versions = (raw: Parameters<typeof memoryHistory>[2]) =>
    memoryHistory(store, "claude-code", raw).map((v) => v.version);
  expect(versions({ id })).toEqual([1, 2, 3, 4, 5]);
  expect(versions({ id, limit: 2 })).toEqual([1, 2]);
  expect(versions({ id, offset: 2, limit: 2 })).toEqual([3, 4]);
  expect(versions({ id, change: "evolution" })).toEqual([3, 5]);
  expect(versions({ id, change: "evolution", offset: 1 })).toEqual([5]);
});

it("a history call without the new parameters still lists every version over MCP", async () => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const { createMcpServer } = await import("../src/mcp/server.js");
  const store = freshStore();
  const id = saved(
    await saveMemory(store, "claude-code", { title: "Deploy", body: "v1" }, { vectorCheck: false }),
  ).id;
  updateMemory(store, "claude-code", { id, body: "v2" });
  const server = createMcpServer({ store, env: {} });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: "claude-code", version: "1.0.0" });
  await client.connect(c);
  const r = (await client.callTool({ name: "memory_history", arguments: { id } })) as {
    content: { text: string }[];
  };
  const rows = JSON.parse(r.content[0]?.text ?? "[]") as { version: number }[];
  expect(Array.isArray(rows)).toBe(true);
  expect(rows.map((v) => v.version)).toEqual([1, 2]);
});
