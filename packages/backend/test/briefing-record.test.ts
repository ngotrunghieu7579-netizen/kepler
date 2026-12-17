import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { openStore, type Store } from "../src/db/open.js";
import { recordSessionStart } from "../src/db/session-writes.js";
import { createMcpServer } from "../src/mcp/server.js";
import { saveMemory } from "../src/ops/memory.js";
import { memoryTrace } from "../src/ops/trace.js";
import { runKepler } from "./cli.js";
import { fastestOf, freshDataDir, freshStore, saved } from "./helpers.js";

const TOOL_ID = { "claudecode/toolUseId": "toolu_test_call" };

it("the session-start hook records the exact briefing and the memory versions in it", async () => {
  const dir = freshDataDir();
  const seed = openStore({ dataDir: dir });
  const pinned = saved(
    await saveMemory(
      seed,
      "claude-code",
      { title: "Always use pnpm", body: "pnpm 12", pinned: true },
      { vectorCheck: false },
    ),
  );
  seed.close();
  const run = await fastestOf(() =>
    runKepler(["hook", "session-start"], {
      dataDir: dir,
      stdin: JSON.stringify({ session_id: "brief-1", source: "startup" }),
    }),
  );
  expect(run.code).toBe(0);
  const store = openStore({ dataDir: dir });
  const row = store.db
    .prepare(
      "select text, memories, source from session_briefing where session_id = 'brief-1' order by id desc limit 1",
    )
    .get() as {
    text: string;
    memories: string;
    source: string;
  };
  store.close();
  expect(row.source).toBe("hook");
  expect(row.text.trim()).toBe(run.stdout.trim());
  expect(JSON.parse(row.memories)).toContainEqual({ id: pinned.id, version: 1 });
});

it("memory_briefing is recorded for a session Kepler resolved itself, and not otherwise", async () => {
  const store = freshStore();
  const pinned = saved(
    await saveMemory(
      store,
      "claude-code",
      { title: "Always use pnpm", body: "pnpm 12", pinned: true },
      { vectorCheck: false },
    ),
  );
  recordSessionStart(store, {
    id: "s-brief",
    cwd: null,
    sourcePath: null,
    projectId: null,
    now: new Date(),
  });
  for (const session of ["s-brief", null]) {
    const server = createMcpServer({
      store,
      env: {},
      sessionResolver: { name: "t", resolve: () => session },
    });
    const [c, sv] = InMemoryTransport.createLinkedPair();
    await server.connect(sv);
    const client = new Client({ name: "claude-code", version: "1.0.0" });
    await client.connect(c);
    await client.callTool({ name: "memory_briefing", arguments: {}, _meta: TOOL_ID });
  }
  const rows = store.db
    .prepare("select session_id, source, memories from session_briefing")
    .all() as { session_id: string; source: string; memories: string }[];
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ session_id: "s-brief", source: "memory_briefing" });
  expect(JSON.parse(rows[0]?.memories ?? "[]")).toContainEqual({ id: pinned.id, version: 1 });
});

async function caller(store: Store, session: string | null) {
  const server = createMcpServer({
    store,
    env: {},
    sessionResolver: { name: "t", resolve: () => session },
  });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const cl = new Client({ name: "claude-code", version: "1.0.0" });
  await cl.connect(c);
  return async (name: string, args: Record<string, unknown>) => {
    const r = (await cl.callTool({ name, arguments: args, _meta: TOOL_ID })) as {
      content: { text: string }[];
    };
    const text = r.content[0]?.text ?? "null";
    try {
      return JSON.parse(text);
    } catch {
      return text; // memory_briefing answers in plain text
    }
  };
}

it("memory_briefing over MCP is recorded for the resolved session, and session_get returns it on request", async () => {
  const store = freshStore();
  recordSessionStart(store, {
    id: "s1",
    cwd: null,
    sourcePath: null,
    projectId: null,
    now: new Date(),
  });
  const call = await caller(store, "s1");
  const id = (
    await call("memory_save", { title: "Always use pnpm", body: "pnpm 12", pinned: true })
  ).memory.id;
  await call("memory_briefing", {});
  expect(memoryTrace(store, "user", { id }).sessions?.[0]?.briefings).toEqual([
    expect.objectContaining({ source: "memory_briefing", version: 1 }),
  ]);
  const plain = await call("session_get", { id: "s1" });
  expect(plain).not.toHaveProperty("briefings");
  const withBriefings = await call("session_get", { id: "s1", include_briefings: true });
  expect(withBriefings.briefings[0].memories).toContainEqual({ id, version: 1 });
});
