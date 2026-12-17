import { mkdtempSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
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

describe("references cited again (final review I5)", () => {
  const counts = (store: Store, id: string) => ({
    links: store.db
      .prepare("select count(*) from link where from_id = ? and to_type = 'attachment'")
      .pluck()
      .get(id),
    rows: store.db.prepare("select kind from attachment order by kind").pluck().all(),
    stored: readdirSync(storage(store.dataDir)).length,
  });

  it("preserves historical PR and same-size file snapshots when cited again", async () => {
    const store = freshStore();
    const call = await client(store);
    const file = join(store.dataDir, "large.bin");
    const cache = (state: string) =>
      writeFileSync(
        join(store.dataDir, "github-pr-cache.json"),
        JSON.stringify({
          cooldown: 0,
          entries: [{ key: "acme/app#42", state, title: "Fix", checked: Date.now() }],
        }),
      );
    const references = [
      { type: "pr", target: "acme/app#42" },
      { type: "file", target: file },
    ];
    cache("open");
    const bytes = Buffer.alloc(21 * 1024 * 1024);
    writeFileSync(file, bytes);
    utimesSync(file, 1000, 1000);
    const id = (await call("memory_save", { title: "Evidence", body: "first", references })).memory
      .id;
    cache("merged");
    bytes[0] = 1;
    writeFileSync(file, bytes);
    utimesSync(file, 2000, 2000);
    await call("memory_update", { id, body: "second", references });
    const old = (await call("memory_trace", { id, at_version: 1 })).references;
    const current = (await call("memory_trace", { id })).references;
    expect(old).toHaveLength(2);
    expect(current).toHaveLength(2);
    expect(old[0].recorded).toContain("open");
    expect(current[0].recorded).toContain("merged");
    expect(old[1].now.state).toBe("changed");
    expect(current[1].now.state).toBe("current");
    expect(current[1].id).not.toBe(old[1].id);
    writeFileSync(
      join(store.dataDir, "github-pr-cache.json"),
      JSON.stringify({ cooldown: 0, entries: [] }),
    );
    await call("memory_update", { id, body: "third", references });
    const unchecked = (await call("memory_trace", { id })).references;
    expect(unchecked).toHaveLength(2);
    expect(unchecked.find((r: { type: string }) => r.type === "pr").recorded).toContain(
      "not yet checked",
    );
    expect(unchecked.find((r: { type: string }) => r.type === "file").id).toBe(current[1].id);
  });

  it("the same references twice give one link per target and one stored file", async () => {
    const store = freshStore();
    const call = await client(store);
    const dir = mkdtempSync(join(tmpdir(), "again-"));
    const file = join(dir, "bug.png");
    writeFileSync(file, Buffer.from("89504e47", "hex"));
    const references = [
      { type: "file", target: file },
      { type: "url", target: "https://example.com/notes" },
      { type: "pr", target: "acme/app#36" },
      { type: "commit", target: "abcdef1234567" },
    ];
    const id = (await call("memory_save", { title: "Bug", body: "b", references })).memory.id;
    await call("memory_update", { id, body: "b2", references });
    expect(counts(store, id)).toEqual({
      links: 4,
      rows: ["commit", "managed", "pr", "url"],
      stored: 1,
    });
    // Each re-citation is logged against the new version.
    const trace = await call("memory_trace", { id, include: ["references"] });
    expect(trace.references.map((r: { addedInVersion: number }) => r.addedInVersion)).toEqual([
      2, 2, 2, 2,
    ]);
    // A file whose bytes changed is new evidence: a new copy.
    writeFileSync(file, Buffer.from("89504e470d0a", "hex"));
    await call("memory_update", { id, body: "b3", references: [{ type: "file", target: file }] });
    expect(counts(store, id)).toMatchObject({ links: 5, stored: 2 });
  });

  it("a reference given twice in one call is linked once", async () => {
    const store = freshStore();
    const call = await client(store);
    const file = join(mkdtempSync(join(tmpdir(), "again-")), "bug.png");
    writeFileSync(file, Buffer.from("89504e47", "hex"));
    const id = (
      await call("memory_save", {
        title: "Bug",
        body: "b",
        references: [
          { type: "url", target: "https://example.com/notes" },
          { type: "file", target: file },
          { type: "url", target: "https://example.com/notes" },
          { type: "file", target: file },
        ],
      })
    ).memory.id;
    expect(counts(store, id)).toEqual({ links: 2, rows: ["managed", "url"], stored: 1 });
  });

  it("a refused update that re-cites a stored file keeps the file", async () => {
    const store = freshStore();
    const call = await client(store);
    const file = join(mkdtempSync(join(tmpdir(), "again-")), "bug.png");
    writeFileSync(file, Buffer.from("89504e47", "hex"));
    const references = [{ type: "file", target: file }];
    const id = (await call("memory_save", { title: "Bug", body: "b", references })).memory.id;
    await expect(
      call("memory_update", {
        id,
        body: "b2",
        references,
        expected_updated_at: "2000-01-01T00:00:00.000Z",
      }),
    ).rejects.toThrow();
    expect(counts(store, id)).toEqual({ links: 1, rows: ["managed"], stored: 1 });
  });
});
