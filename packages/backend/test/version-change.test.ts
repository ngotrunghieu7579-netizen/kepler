import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createMcpServer } from "../src/mcp/server.js";
import { memoryHistory, saveMemory, updateMemory } from "../src/ops/memory.js";
import { freshStore, saved } from "./helpers.js";

async function deployMemory() {
  const store = freshStore();
  const m = saved(
    await saveMemory(
      store,
      "claude-code",
      { title: "Deploy target", body: "Fly.io" },
      { vectorCheck: false },
    ),
  );
  return { store, id: m.id };
}

describe("change tags", () => {
  it("an update without change is a revision", async () => {
    const { store, id } = await deployMemory();
    updateMemory(store, "claude-code", { id, body: "Fly.io, region ams" });
    expect(memoryHistory(store, "claude-code", { id }).map((v) => v.change)).toEqual([
      "revision",
      "revision",
    ]);
  });

  it("records an evolution with its reason", async () => {
    const { store, id } = await deployMemory();
    updateMemory(store, "claude-code", {
      id,
      body: "Render",
      change: "evolution",
      reason: "Moved off Fly.io",
    });
    expect(memoryHistory(store, "claude-code", { id })[1]).toMatchObject({
      version: 2,
      change: "evolution",
      reason: "Moved off Fly.io",
      sessionId: null,
      attribution: null,
    });
  });

  it("refuses an evolution without a reason and saves nothing", async () => {
    const { store, id } = await deployMemory();
    expect(() =>
      updateMemory(store, "claude-code", { id, body: "Render", change: "evolution" }),
    ).toThrow(/reason/);
    expect(memoryHistory(store, "claude-code", { id })).toHaveLength(1);
  });

  it("refuses an evolution that changes neither title nor body", async () => {
    const { store, id } = await deployMemory();
    expect(() =>
      updateMemory(store, "claude-code", { id, pinned: true, change: "evolution", reason: "x" }),
    ).toThrow(/title or body/);
    expect(memoryHistory(store, "claude-code", { id })).toHaveLength(1);
  });

  it("refuses an evolution that repeats the current text", async () => {
    const { store, id } = await deployMemory();
    expect(() =>
      updateMemory(store, "claude-code", { id, body: "Fly.io", change: "evolution", reason: "x" }),
    ).toThrow(/title or body/);
  });

  it("every other version writer stays a revision", async () => {
    const { store, id } = await deployMemory();
    updateMemory(store, "claude-code", { id, pinned: true });
    updateMemory(store, "claude-code", { id, title: "Deploy host" });
    expect(memoryHistory(store, "claude-code", { id }).map((v) => v.change)).toEqual([
      "revision",
      "revision",
      "revision",
    ]);
  });
});

describe("the overriding rule: calls made as today return the same shape", () => {
  it("memory_update without change and memory_history keep their keys over MCP", async () => {
    const { store, id } = await deployMemory();
    const server = createMcpServer({ store, env: {} });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "claude-code", version: "1.0.0" });
    await client.connect(clientSide);
    const json = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      const [first] = res.content as { text: string }[];
      return JSON.parse(first?.text ?? "null");
    };

    const updated = await json("memory_update", { id, body: "Fly.io, region ams" });
    expect(Object.keys(updated).sort()).toEqual(
      [
        "archived",
        "body",
        "createdAt",
        "id",
        "kind",
        "pinned",
        "projectId",
        "scope",
        "sessionId",
        "source",
        "title",
        "updatedAt",
      ].sort(),
    );

    const history = await json("memory_history", { id });
    expect(history).toHaveLength(2);
    for (const row of history) {
      expect(Object.keys(row).sort()).toEqual(
        [
          "archived",
          "attribution",
          "body",
          "change",
          "changedBy",
          "createdAt",
          "kind",
          "pinned",
          "projectId",
          "reason",
          "sessionId",
          "title",
          "version",
        ].sort(),
      );
    }
  });
});
