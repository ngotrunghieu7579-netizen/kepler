import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import type { Store } from "../src/db/open.js";
import { createMcpServer } from "../src/mcp/server.js";
import { memoryHistory } from "../src/ops/memory.js";
import { freshStore } from "./helpers.js";

async function caller(store: Store) {
  const server = createMcpServer({ store, env: { KEPLER_CLIENT: "claude-code" } });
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

it("memory_get on a plain memory answers exactly as before: no note, same keys", async () => {
  const call = await caller(freshStore());
  const id = (await call("memory_save", { title: "Uses pnpm", body: "pnpm 12" })).memory.id;
  const got = await call("memory_get", { id });
  expect(Object.keys(got).sort()).toEqual(["links", "memory", "project", "session"]);
});

it("memory_get adds one line when there is more", async () => {
  const store = freshStore();
  const call = await caller(store);
  const id = (
    await call("memory_save", {
      title: "Auth",
      body: "Sessions",
      references: [{ type: "url", target: "https://example.com/auth" }],
    })
  ).memory.id;
  await call("memory_update", {
    id,
    body: "Tokens",
    change: "evolution",
    reason: "Moved to tokens",
  });
  const day = memoryHistory(store, "user", { id })[1]?.createdAt.slice(0, 10);
  expect((await call("memory_get", { id })).note).toBe(
    `1 evolution, last ${day}: Moved to tokens; 1 reference. Read memory_trace for the details.`,
  );
});

it("memory_get counts only the new kinds of reference, and names a changed dependency", async () => {
  const store = freshStore();
  const call = await caller(store);
  const dep = (await call("memory_save", { title: "Database", body: "SQLite" })).memory.id;
  const other = (await call("memory_save", { title: "Other", body: "x" })).memory.id;
  const id = (await call("memory_save", { title: "Uses WAL", body: "WAL mode" })).memory.id;
  await call("memory_link", { from: id, to: other, kind: "related" });
  expect((await call("memory_get", { id })).note).toBeUndefined();
  await call("memory_link", { from: id, to: dep, kind: "depends_on" });
  await call("memory_update", {
    id: dep,
    body: "Postgres",
    change: "evolution",
    reason: "Moved to Postgres",
  });
  expect((await call("memory_get", { id })).note).toBe(
    "1 reference; dependency changed. Read memory_trace for the details.",
  );
});

it("memory_get cuts a long reason to 80 characters", async () => {
  const store = freshStore();
  const call = await caller(store);
  const id = (await call("memory_save", { title: "Plan", body: "A" })).memory.id;
  await call("memory_update", { id, body: "B", change: "evolution", reason: "x".repeat(120) });
  await call("memory_update", { id, body: "C", change: "evolution", reason: "y".repeat(120) });
  const note: string = (await call("memory_get", { id })).note;
  expect(note).toMatch(
    /^2 evolutions, last \d{4}-\d{2}-\d{2}: y{79}…\. Read memory_trace for the details\.$/,
  );
});
