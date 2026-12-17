import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import type { Store } from "../src/db/open.js";
import { recordSessionStart } from "../src/db/session-writes.js";
import { createMcpServer } from "../src/mcp/server.js";
import { updateMemory } from "../src/ops/memory.js";
import type { SessionResolver } from "../src/provenance/resolver.js";
import { freshStore } from "./helpers.js";

const fixed = (id: string | null): SessionResolver => ({ name: "test", resolve: () => id });

async function connectWith(
  store: Store,
  resolver?: SessionResolver,
  env: Record<string, string> = {},
) {
  const server = createMcpServer({
    store,
    env,
    ...(resolver ? { sessionResolver: resolver } : {}),
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "claude-code", version: "1.0.0" });
  await client.connect(clientSide);
  return client;
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  // Real Claude Code sends a tool id with every call; pass null to send none.
  meta: Record<string, unknown> | null = { "claudecode/toolUseId": "toolu_test_call" },
) {
  const r = (await client.callTool({
    name,
    arguments: args,
    ...(meta ? { _meta: meta } : {}),
  })) as { isError?: boolean; content: { text: string }[] };
  return { isError: r.isError === true, text: r.content[0]?.text ?? "" };
}

const save = (
  client: Client,
  args: Record<string, unknown>,
  meta?: Record<string, unknown> | null,
) => call(client, "memory_save", args, meta);

const session = (store: Store, id: string) =>
  recordSessionStart(store, { id, cwd: null, sourcePath: null, projectId: null, now: new Date() });

const version1 = (store: Store, title: string) =>
  store.db
    .prepare(
      "select v.session_id, v.attribution from memory_version v join memory m on m.id = v.memory_id where m.title = ? and v.version = 1",
    )
    .get(title);

const toolUseId = (store: Store, title: string) =>
  (
    store.db
      .prepare(
        "select v.tool_use_id from memory_version v join memory m on m.id = v.memory_id where m.title = ? and v.version = 1",
      )
      .get(title) as { tool_use_id: string | null }
  ).tool_use_id;

describe("session provenance", () => {
  it("stamps the automatic session on a save", async () => {
    const store = freshStore();
    session(store, "s1");
    const client = await connectWith(store, fixed("s1"));
    expect((await save(client, { title: "Uses pnpm", body: "pnpm 12" })).isError).toBe(false);
    expect(version1(store, "Uses pnpm")).toEqual({ session_id: "s1", attribution: "automatic" });
  });

  it("uses an explicit session_id when nothing is automatic", async () => {
    const store = freshStore();
    session(store, "s2");
    const client = await connectWith(store, fixed(null));
    await save(client, { title: "Uses pnpm", body: "pnpm 12", session_id: "s2" });
    expect(version1(store, "Uses pnpm")).toEqual({ session_id: "s2", attribution: "explicit" });
  });

  it("refuses an explicit session_id that does not exist", async () => {
    const client = await connectWith(freshStore(), fixed(null));
    const r = await save(client, { title: "Uses pnpm", body: "pnpm 12", session_id: "nope" });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/No session with id nope/);
  });

  it("keeps the automatic session over a different explicit one, warns and logs", async () => {
    const store = freshStore();
    session(store, "s1");
    session(store, "s2");
    const client = await connectWith(store, fixed("s1"));
    const r = await save(client, { title: "Uses pnpm", body: "pnpm 12", session_id: "s2" });
    expect(JSON.parse(r.text).warning).toMatch(/s1.*s2/);
    expect(version1(store, "Uses pnpm")).toEqual({ session_id: "s1", attribution: "automatic" });
    // appendLog writes every log under <data>\logs.
    expect(readFileSync(join(store.dataDir, "logs", "sessions.log"), "utf8")).toMatch(/s2/);
  });

  it("passes on an explicit session_id equal to the automatic one as automatic, with no warning", async () => {
    const store = freshStore();
    session(store, "s1");
    const client = await connectWith(store, fixed("s1"));
    const r = await save(client, { title: "Uses pnpm", body: "pnpm 12", session_id: "s1" });
    expect(JSON.parse(r.text).warning).toBeUndefined();
    expect(version1(store, "Uses pnpm")).toEqual({ session_id: "s1", attribution: "automatic" });
  });

  it("answers a plain save with the same keys as before", async () => {
    const client = await connectWith(freshStore(), fixed(null));
    const r = await save(client, { title: "Uses pnpm", body: "pnpm 12" });
    expect(
      Object.keys(JSON.parse(r.text))
        .filter((k) => k !== "note")
        .sort(),
    ).toEqual(["memory", "status", "topic"]);
  });

  it("answers a plain memory_get with the same keys as before", async () => {
    const store = freshStore();
    session(store, "s1");
    const client = await connectWith(store, fixed("s1"));
    const saved = JSON.parse((await save(client, { title: "Uses pnpm", body: "pnpm 12" })).text);
    const r = await call(client, "memory_get", { id: saved.memory.id });
    const detail = JSON.parse(r.text);
    expect(Object.keys(detail).sort()).toEqual(["links", "memory", "project", "session"]);
    expect(Object.keys(detail.memory).sort()).toEqual(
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
    // The automatic session stamps the version only; the memory row keeps no session of its own.
    expect(detail.memory.sessionId).toBeNull();
    expect(detail.session).toBeNull();
  });

  it("gives the app's edits no session", async () => {
    const store = freshStore();
    const client = await connectWith(store, fixed("s1"));
    session(store, "s1");
    const id = JSON.parse((await save(client, { title: "Uses pnpm", body: "pnpm 12" })).text).memory
      .id;
    updateMemory(store, "user", { id, body: "pnpm 12.1" });
    expect(
      store.db
        .prepare(
          "select session_id, attribution from memory_version where memory_id = ? and version = 2",
        )
        .get(id),
    ).toEqual({ session_id: null, attribution: null });
  });

  it("stamps the automatic session on an update through a tool with no session parameter", async () => {
    const store = freshStore();
    session(store, "s1");
    const client = await connectWith(store, fixed("s1"));
    const id = JSON.parse((await save(client, { title: "Uses pnpm", body: "pnpm 12" })).text).memory
      .id;
    expect((await call(client, "memory_forget", { id })).isError).toBe(false);
    expect(
      store.db
        .prepare(
          "select session_id, attribution from memory_version where memory_id = ? and version = 2",
        )
        .get(id),
    ).toEqual({ session_id: "s1", attribution: "automatic" });
  });

  it("resolves the session on every call, never caching it", async () => {
    const store = freshStore();
    session(store, "s1");
    session(store, "s2");
    let current: string | null = "s1";
    const client = await connectWith(store, { name: "test", resolve: () => current });
    await save(client, { title: "First", body: "one" });
    current = "s2";
    await save(client, { title: "Second", body: "two" });
    expect(version1(store, "First")).toEqual({ session_id: "s1", attribution: "automatic" });
    expect(version1(store, "Second")).toEqual({ session_id: "s2", attribution: "automatic" });
  });

  it("attributes summarizer saves to their session", async () => {
    const store = freshStore();
    session(store, "s9");
    const client = await connectWith(store, undefined, { KEPLER_SUMMARIZER_SESSION: "s9" });
    await client.callTool({
      name: "memory_save",
      arguments: { title: "Ships Friday", body: "Release on Friday", kind: "decision" },
    });
    expect(version1(store, "Ships Friday")).toEqual({ session_id: "s9", attribution: "automatic" });
  });

  it("attributes the summarizer's session summary to its session", async () => {
    const store = freshStore();
    session(store, "s9");
    const client = await connectWith(store, undefined, { KEPLER_SUMMARIZER_SESSION: "s9" });
    const r = await call(client, "session_write_summary", {
      title: "Planned launch",
      summary: "We planned the launch.",
    });
    expect(r.isError).toBe(false);
    expect(version1(store, "Planned launch")).toEqual({
      session_id: "s9",
      attribution: "automatic",
    });
  });
});

describe("tool use id", () => {
  it("stores the call's claudecode/toolUseId on the version it writes", async () => {
    const store = freshStore();
    const client = await connectWith(store, fixed(null));
    await save(
      client,
      { title: "Uses pnpm", body: "pnpm 12" },
      { "claudecode/toolUseId": "toolu_test" },
    );
    expect(toolUseId(store, "Uses pnpm")).toBe("toolu_test");
  });

  it("stays null without _meta, or with a value that is not text", async () => {
    const store = freshStore();
    const client = await connectWith(store, fixed(null));
    await save(client, { title: "Plain", body: "no meta" }, null);
    await save(client, { title: "Numeric", body: "a number" }, { "claudecode/toolUseId": 42 });
    expect(toolUseId(store, "Plain")).toBeNull();
    expect(toolUseId(store, "Numeric")).toBeNull();
  });
});
