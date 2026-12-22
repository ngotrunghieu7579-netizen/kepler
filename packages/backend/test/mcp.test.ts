import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { openStore, type Store } from "../src/db/open.js";
import { callerFor, createMcpServer, INSTRUCTIONS } from "../src/mcp/server.js";
import { defineTool, registerTools } from "../src/mcp/tools.js";
import { listMemories } from "../src/ops/memory.js";
import type { SearchHit } from "../src/types.js";
import { freshDataDir } from "./helpers.js";

async function connect(store: Store, clientName: string, env: Record<string, string> = {}) {
  const server = createMcpServer({ store, env });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: clientName, version: "1.0.0" });
  await client.connect(clientSide);
  return client;
}

function text(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const [first] = result.content as { type: string; text: string }[];
  return first?.text ?? "";
}

describe("callerFor", () => {
  it("maps the client names Claude sends", () => {
    expect(callerFor("claude-code", {})).toBe("claude-code");
    expect(callerFor("claude-ai", {})).toBe("claude-desktop");
  });

  it("falls back to KEPLER_CLIENT for an unknown name", () => {
    expect(callerFor("something-else", { KEPLER_CLIENT: "claude-code" })).toBe("claude-code");
    expect(callerFor(undefined, { KEPLER_CLIENT: "claude-desktop" })).toBe("claude-desktop");
  });

  it("ignores a KEPLER_CLIENT that isn't a Claude client", () => {
    expect(callerFor("something-else", { KEPLER_CLIENT: "user" })).toBe("claude-desktop");
  });
});

describe("MCP server", () => {
  it("lists exactly the 62 tools", async () => {
    const client = await connect(openStore({ dataDir: freshDataDir() }), "claude-code");
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "memory_briefing",
        "memory_search",
        "memory_list",
        "memory_stats",
        "memory_get",
        "memory_save",
        "memory_update",
        "memory_update_many",
        "memory_review",
        "memory_merge",
        "memory_forget",
        "memory_restore",
        "memory_history",
        "memory_trace",
        "memory_restore_version",
        "topic_list",
        "topic_edit",
        "knowledge_get",
        "memory_link",
        "memory_unlink",
        "project_list",
        "project_get",
        "project_create",
        "project_update",
        "project_archive",
        "project_restore",
        "project_link_path",
        "project_unlink_path",
        "project_ignore_path",
        "project_unignore_path",
        "project_list_ignored_paths",
        "session_save_summary",
        "session_list",
        "session_get",
        "session_update",
        "session_archive",
        "session_restore",
        "doc_list",
        "doc_read",
        "doc_write",
        "doc_edit",
        "doc_move",
        "doc_delete",
        "doc_restore",
        "doc_history",
        "doc_restore_version",
        "skill_list",
        "skill_get",
        "skill_search",
        "skill_set_category",
        "handoff_create",
        "handoff_list",
        "handoff_get",
        "handoff_claim",
        "handoff_update",
        "handoff_release",
        "handoff_complete",
        "handoff_archive",
        "handoff_history",
        "handoff_attachment_add",
        "handoff_attachment_get",
        "handoff_attachment_remove",
      ].sort(),
    );
  });

  it("sends the save and Desktop guidance as the server instructions", async () => {
    const client = await connect(openStore({ dataDir: freshDataDir() }), "claude-code");
    expect(client.getInstructions()).toBe(INSTRUCTIONS);
    expect(INSTRUCTIONS).toContain("memory_briefing");
  });

  it.each(["cursor", "copilot", "gemini-cli", "antigravity", "zed"])(
    "accepts an explicit parent through the %s MCP connection",
    async (agent) => {
      const store = openStore({ dataDir: freshDataDir() });
      const client = await connect(store, "editor", { KEPLER_CLIENT: agent });
      try {
        const save = async (title: string, parent_session_id?: string) => {
          const response = await client.callTool({
            name: "session_save_summary",
            arguments: { title, summary: `Saved by ${agent}`, parent_session_id },
          });
          expect(response.isError).toBeFalsy();
          return JSON.parse(text(response)).session.id;
        };
        const root = await save("Parent");
        const child = await save("Review", root);
        expect(
          store.db.prepare("select parent_session_id from session_parent where id=?").get(child),
        ).toEqual({ parent_session_id: root });
      } finally {
        await client.close();
        store.close();
      }
    },
  );

  it("memory_save saves with the client as the source", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    const client = await connect(store, "claude-code");
    const result = await client.callTool({
      name: "memory_save",
      arguments: { title: "Prefers pnpm", body: "Uses pnpm for every repo.", kind: "preference" },
    });
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(text(result))).toMatchObject({ status: "saved" });
    const [saved] = listMemories(store, "user", {});
    expect(saved).toMatchObject({
      title: "Prefers pnpm",
      kind: "preference",
      source: "claude-code",
    });
  });

  it("project_list_ignored_paths lists what project_ignore_path ignored, and forgets unignored ones", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    const client = await connect(store, "claude-code");
    const list = async () =>
      JSON.parse(
        text(await client.callTool({ name: "project_list_ignored_paths", arguments: {} })),
      );
    expect(await list()).toEqual([]);
    const scratch = String.raw`C:\scratch`;
    const play = String.raw`C:\tmp\play`;
    const paths = async () =>
      ((await list()) as { path: string }[]).map((i) => i.path.toLowerCase());
    await client.callTool({ name: "project_ignore_path", arguments: { path: scratch } });
    await client.callTool({ name: "project_ignore_path", arguments: { path: play } });
    expect(await paths()).toEqual([scratch.toLowerCase(), play.toLowerCase()]);
    const [first] = (await list()) as { createdAt: string }[];
    expect(Number.isNaN(Date.parse(first?.createdAt ?? ""))).toBe(false);
    await client.callTool({ name: "project_unignore_path", arguments: { path: scratch } });
    expect(await paths()).toEqual([play.toLowerCase()]);
  });

  it("memory_search returns SearchHits", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    const client = await connect(store, "claude-ai");
    await client.callTool({ name: "memory_save", arguments: { title: "Coffee", body: "Black" } });
    await client.callTool({ name: "memory_save", arguments: { title: "Tea", body: "Green" } });
    const result = await client.callTool({ name: "memory_search", arguments: { query: "coffee" } });
    const found = JSON.parse(text(result)) as SearchHit[];
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      type: "memory",
      title: "Coffee",
      pinned: false,
      project: null,
    });
    expect(typeof found[0]?.score).toBe("number");
  });

  it("returns a duplicate save as a result, not an error", async () => {
    const client = await connect(openStore({ dataDir: freshDataDir() }), "claude-code");
    const args = { title: "Prefers pnpm", body: "Uses pnpm for every repo." };
    await client.callTool({ name: "memory_save", arguments: args });
    const again = await client.callTool({ name: "memory_save", arguments: args });
    expect(again.isError).toBeFalsy();
    expect(JSON.parse(text(again))).toMatchObject({ status: "duplicate" });
  });

  it("turns a KeplerError into a tool error", async () => {
    const client = await connect(openStore({ dataDir: freshDataDir() }), "claude-code");
    const result = await client.callTool({ name: "memory_get", arguments: { id: "nope" } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/No memory/);
  });

  it("refuses a doc_write on a read-only store", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    const client = await connect({ ...store, readOnly: true }, "claude-ai");
    const result = await client.callTool({
      name: "doc_write",
      arguments: { project: "x", path: "a.md", content: "hi" },
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/Memento was updated/);
  });

  it("logs the client name to logs/clients.log, never to stdout", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    await connect(store, "claude-code");
    const log = readFileSync(join(store.dataDir, "logs", "clients.log"), "utf8");
    expect(log).toMatch(
      /client="claude-code" version="1\.0\.0" KEPLER_CLIENT="" caller=claude-code/,
    );
  });

  it("answers a refused write with a tool error Claude can read", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    const client = await connect({ ...store, readOnly: true }, "claude-ai");
    const result = await client.callTool({
      name: "memory_save",
      arguments: { title: "T", body: "B" },
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/Memento was updated/);
  });
});

describe("worker kick throttle", () => {
  it("kicks the worker once for two quick writes, again after 30 s", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    let clock = 1_000_000;
    const kickWorker = vi.fn();
    const server = createMcpServer({ store, env: {}, kickWorker, now: () => clock });
    const [c, s] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    const client = new Client({ name: "claude-code", version: "1.0.0" });
    await client.connect(c);
    const save = (title: string) =>
      client.callTool({ name: "memory_save", arguments: { title, body: `${title} body text` } });
    await save("One");
    await save("Two");
    expect(kickWorker).toHaveBeenCalledTimes(1);
    await client.callTool({ name: "memory_search", arguments: { query: "one" } });
    clock += 30_000;
    await save("Three");
    expect(kickWorker).toHaveBeenCalledTimes(2);
  });
});

describe("registerTools error and output handling", () => {
  async function callCustom(op: () => unknown, writes = true, onWrite = () => {}) {
    const store = openStore({ dataDir: freshDataDir() });
    const server = new McpServer({ name: "t", version: "0" });
    registerTools(
      server,
      store,
      () => "claude-code",
      [
        defineTool({
          name: "t_tool",
          title: "T",
          description: "d",
          input: z.object({}),
          op,
          writes,
        }),
      ],
      onWrite,
    );
    const [c, s] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    const client = new Client({ name: "x", version: "1" });
    await client.connect(c);
    return client.callTool({ name: "t_tool", arguments: {} });
  }

  it("turns a ZodError from an op into one sentence about its first issue, with its path", async () => {
    const schema = z.object({ a: z.object({ b: z.string() }), c: z.number() });
    const r = await callCustom(() => schema.parse({ a: {}, c: "x" }));
    expect(r.isError).toBe(true);
    expect(text(r)).toBe("a.b is missing: pass text.");
  });

  it("words an issue with no path, and survives symbol paths", async () => {
    const r1 = await callCustom(() => {
      throw new z.ZodError([{ code: "custom", path: [], message: "bad" }]);
    });
    expect(text(r1)).toBe("bad.");
    const r2 = await callCustom(() => {
      throw new z.ZodError([{ code: "custom", path: [Symbol("k")], message: "bad" }]);
    });
    expect(text(r2)).toBe("Symbol(k) is not valid: bad.");
  });

  it("returns OK for an op with no result", async () => {
    const r = await callCustom(() => undefined);
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe("OK");
  });

  it("still succeeds when onWrite throws", async () => {
    const r = await callCustom(
      () => "done",
      true,
      () => {
        throw new Error("spawn failed");
      },
    );
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe("done");
  });
});
