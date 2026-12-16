import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Store } from "../src/db/open.js";
import { storage } from "../src/handoffs/attachments.js";
import { createMcpServer } from "../src/mcp/server.js";
import { freshStore } from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());

async function client(store: Store, granted = true) {
  // The grant is the connection's; here a test seam stands in for a granted folder.
  const server = createMcpServer({
    store,
    env: { KEPLER_CLIENT: "claude-code" },
    localAccess: () => granted,
  });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const cl = new Client({ name: "claude-code", version: "1.0.0" });
  await cl.connect(c);
  return async (name: string, args: Record<string, unknown>) => {
    const r = (await cl.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    if (r.isError) throw new Error(r.content[0]?.text);
    return JSON.parse(r.content[0]?.text ?? "null");
  };
}
const events = (store: Store, id: string) =>
  store.db
    .prepare("select to_type, kind, memory_version from link_event where from_id = ? order by id")
    .all(id);

describe("references", () => {
  it("a save without references makes no network call, queues no reference job and answers as before", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const store = freshStore();
    const call = await client(store);
    const r = await call("memory_save", { title: "Uses pnpm", body: "pnpm 12" });
    expect(fetch).not.toHaveBeenCalled();
    expect(
      Object.keys(r)
        .filter((k) => k !== "note")
        .sort(),
    ).toEqual(["memory", "status", "topic"]);
    expect(store.db.prepare("select distinct kind from job").pluck().all()).not.toContain(
      "record_reference",
    );
    expect(store.db.prepare("select count(*) from attachment").pluck().get()).toBe(0);
  });

  it("links references, copies a small file and stamps them with version 1", async () => {
    const store = freshStore();
    const call = await client(store);
    const other = (await call("memory_save", { title: "Uses SQLite", body: "b" })).memory.id;
    const file = join(mkdtempSync(join(tmpdir(), "ref-")), "bug.png");
    writeFileSync(file, Buffer.from("89504e47", "hex"));
    const id = (
      await call("memory_save", {
        title: "Chose WAL mode",
        body: "Readers never block the writer",
        references: [
          { type: "memory", target: other, kind: "depends_on" },
          { type: "url", target: "https://sqlite.org/wal.html" },
          { type: "file", target: file },
        ],
      })
    ).memory.id;
    expect(events(store, id)).toEqual([
      { to_type: "memory", kind: "depends_on", memory_version: 1 },
      { to_type: "attachment", kind: "supports", memory_version: 1 },
      { to_type: "attachment", kind: "supports", memory_version: 1 },
    ]);
    expect(readdirSync(storage(store.dataDir))).toHaveLength(1);
  });

  it("references on an update arrive with the new version", async () => {
    const store = freshStore();
    const call = await client(store);
    const id = (await call("memory_save", { title: "Chose WAL mode", body: "b" })).memory.id;
    await call("memory_update", {
      id,
      body: "b2",
      references: [{ type: "url", target: "https://sqlite.org/wal.html" }],
    });
    expect(events(store, id)).toEqual([
      { to_type: "attachment", kind: "supports", memory_version: 2 },
    ]);
  });

  it("without a grant, records a file by its path only and copies nothing", async () => {
    const store = freshStore();
    const call = await client(store, false);
    const file = join(mkdtempSync(join(tmpdir(), "ref-")), "bug.png");
    writeFileSync(file, "x");
    await call("memory_save", {
      title: "T",
      body: "b",
      references: [{ type: "file", target: file }],
    });
    expect(store.db.prepare("select kind, size from attachment").get()).toEqual({
      kind: "local",
      size: null,
    });
    expect(readdirSync(storage(store.dataDir))).toEqual([]);
  });

  it("refuses a reference whose type does not match its id", async () => {
    const store = freshStore();
    const call = await client(store);
    const other = (await call("memory_save", { title: "Uses SQLite", body: "b" })).memory.id;
    await expect(
      call("memory_save", {
        title: "T",
        body: "b",
        references: [{ type: "session", target: other }],
      }),
    ).rejects.toThrow(/is a memory, not a session/);
  });

  it("refuses depends_on on something that is not a memory", async () => {
    const call = await client(freshStore());
    await expect(
      call("memory_save", {
        title: "T",
        body: "b",
        references: [{ type: "url", target: "https://x.org", kind: "depends_on" }],
      }),
    ).rejects.toThrow(/depends_on points at a memory/);
  });

  it("an unknown target refuses the whole save and leaves no copied file", async () => {
    const store = freshStore();
    const call = await client(store);
    const file = join(mkdtempSync(join(tmpdir(), "ref-")), "a.txt");
    writeFileSync(file, "a");
    await expect(
      call("memory_save", {
        title: "T",
        body: "b",
        references: [
          { type: "file", target: file },
          { type: "memory", target: "missing" },
        ],
      }),
    ).rejects.toThrow(/missing/);
    expect(store.db.prepare("select count(*) from memory").pluck().get()).toBe(0);
    expect(readdirSync(storage(store.dataDir))).toEqual([]);
  });
});

describe("references, failure paths and unchanged updates", () => {
  it("a duplicate save leaves no copied file", async () => {
    const store = freshStore();
    const call = await client(store);
    await call("memory_save", { title: "Uses WAL", body: "b" });
    const file = join(mkdtempSync(join(tmpdir(), "ref-")), "bug.png");
    writeFileSync(file, "x");
    const r = await call("memory_save", {
      title: "Uses WAL",
      body: "b",
      references: [{ type: "file", target: file }],
    });
    expect(r.status).toBe("duplicate");
    expect(readdirSync(storage(store.dataDir))).toEqual([]);
  });

  it("refuses derived_from on a file before copying it", async () => {
    const store = freshStore();
    const call = await client(store);
    const file = join(mkdtempSync(join(tmpdir(), "ref-")), "bug.png");
    writeFileSync(file, "x");
    await expect(
      call("memory_save", {
        title: "T",
        body: "b",
        references: [{ type: "file", target: file, kind: "derived_from" }],
      }),
    ).rejects.toThrow(/derived_from points at a memory, document or session/);
    expect(readdirSync(storage(store.dataDir))).toEqual([]);
  });

  it("memory_update without references answers with the same keys as before", async () => {
    const store = freshStore();
    const call = await client(store);
    const id = (await call("memory_save", { title: "Uses WAL", body: "b" })).memory.id;
    const r = await call("memory_update", { id, body: "b2" });
    expect(Object.keys(r).sort()).toEqual(
      [
        "id",
        "title",
        "body",
        "kind",
        "scope",
        "projectId",
        "source",
        "sessionId",
        "pinned",
        "archived",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
  });
});
