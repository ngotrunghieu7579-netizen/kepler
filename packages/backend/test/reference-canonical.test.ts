// A grant covers a path only as written: a directory junction or link inside a granted folder must
// not reach a file outside it (final review I3). The check is Handoffs' canonicalFile, shared.
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import type { Store } from "../src/db/open.js";
import { pathGranted } from "../src/handoffs/access.js";
import { storage } from "../src/handoffs/attachments.js";
import { createMcpServer } from "../src/mcp/server.js";
import { recordReferenceHandler } from "../src/ops-app-only/reference-records.js";
import { MANAGED_MAX_BYTES } from "../src/references/attachments.js";
import { referenceState } from "../src/references/states.js";
import { freshStore } from "./helpers.js";

/** granted\ is the grant; granted\linked is a junction to the sibling outside\ folder. */
function junctioned() {
  const root = mkdtempSync(join(tmpdir(), "junction-"));
  const granted = join(root, "granted");
  const outside = join(root, "outside");
  mkdirSync(granted);
  mkdirSync(outside);
  symlinkSync(outside, join(granted, "linked"), "junction");
  const secret = join(outside, "secret.txt");
  writeFileSync(secret, "outside the grant");
  const inside = join(granted, "notes.txt");
  writeFileSync(inside, "inside the grant");
  return { granted, through: join(granted, "linked", "secret.txt"), inside };
}

async function caller(store: Store, granted: string) {
  const server = createMcpServer({
    store,
    env: { KEPLER_CLIENT: "claude-code" },
    localAccess: (projectId, path) =>
      pathGranted([{ project: null, path: granted, folder: true }], projectId, path),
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

const rows = (store: Store) =>
  store.db.prepare("select kind, filename, size, sha256 from attachment order by filename").all();

describe("a granted folder with a junction inside (final review I3)", () => {
  it("records a file reached through the junction by its path only, and copies nothing", async () => {
    const { granted, through, inside } = junctioned();
    const store = freshStore();
    const call = await caller(store, granted);
    const id = (
      await call("memory_save", {
        title: "Notes",
        body: "b",
        references: [
          { type: "file", target: through },
          { type: "file", target: inside },
        ],
      })
    ).memory.id;
    expect(rows(store)).toEqual([
      { kind: "managed", filename: "notes.txt", size: 16, sha256: expect.any(String) },
      { kind: "local", filename: "secret.txt", size: null, sha256: null },
    ]);
    expect(readdirSync(storage(store.dataDir))).toHaveLength(1);
    const trace = await call("memory_trace", { id, include: ["references"] });
    expect(trace.references[0]).toMatchObject({
      recorded: "secret.txt, when recorded",
      now: { state: "unavailable", text: "Not checked: no access granted" },
    });
  });

  it("tells nothing about what is behind the junction: a missing file or a folder is recorded by path", async () => {
    const { granted } = junctioned();
    const missing = join(granted, "linked", "nope.txt");
    const folder = join(granted, "linked", "sub");
    mkdirSync(folder);
    const store = freshStore();
    const call = await caller(store, granted);
    const saved = await call("memory_save", {
      title: "Notes",
      body: "b",
      references: [
        { type: "file", target: missing },
        { type: "file", target: folder },
      ],
    });
    expect(saved.memory?.id).toEqual(expect.any(String));
    expect(rows(store)).toEqual([
      { kind: "local", filename: "nope.txt", size: null, sha256: null },
      { kind: "local", filename: "sub", size: null, sha256: null },
    ]);
    const trace = await call("memory_trace", { id: saved.memory.id, include: ["references"] });
    for (const r of trace.references)
      expect(r.now).toEqual({ state: "unavailable", text: "Not checked: no access granted" });
  });

  it("a file missing from a granted folder reached directly still reads missing", () => {
    const { granted } = junctioned();
    const store = freshStore();
    const id = randomUUID();
    store.db
      .prepare(
        "insert into attachment (id, kind, filename, mime, size, sha256, created_at, locator) values (?, 'local', 'gone.txt', 'text/plain', 4, null, ?, ?)",
      )
      .run(id, new Date().toISOString(), join(granted, "gone.txt"));
    const ref = { toType: "attachment" as const, to: id, stamp: null, projectId: null };
    expect(referenceState(store.db, store.dataDir, ref, () => true).now).toEqual({
      state: "missing",
      text: "Now missing",
    });
  });

  it("never states a recorded file now reached through a junction", () => {
    const { through } = junctioned();
    const store = freshStore();
    const id = randomUUID();
    store.db
      .prepare(
        "insert into attachment (id, kind, filename, mime, size, sha256, created_at, locator) values (?, 'local', 'secret.txt', 'text/plain', 17, null, ?, ?)",
      )
      .run(id, new Date().toISOString(), through);
    const ref = { toType: "attachment" as const, to: id, stamp: null, projectId: null };
    expect(referenceState(store.db, store.dataDir, ref, () => true).now).toEqual({
      state: "unavailable",
      text: "Not checked: no access granted",
    });
  });

  it("the worker never hashes a file reached through a junction", async () => {
    const { granted } = junctioned();
    const big = join(granted, "linked", "big.mp4");
    writeFileSync(big, Buffer.alloc(MANAGED_MAX_BYTES + 1, 1));
    const store = freshStore();
    const id = randomUUID();
    store.db
      .prepare(
        "insert into attachment (id, kind, filename, mime, size, sha256, created_at, locator) values (?, 'local', 'big.mp4', 'video/mp4', ?, null, ?, ?)",
      )
      .run(id, MANAGED_MAX_BYTES + 1, new Date().toISOString(), big);
    await recordReferenceHandler(store, { attachmentId: id });
    expect(
      store.db.prepare("select sha256 from attachment where id = ?").pluck().get(id),
    ).toBeNull();
  });
});

it.runIf(process.platform === "darwin")(
  "matches only the Mac system aliases within a grant",
  () => {
    for (const root of ["/tmp", "/var"]) {
      const grants = [{ project: "shop", path: `/private${root}/notes`, folder: true }];
      expect(pathGranted(grants, "shop", `${root}/notes/item`)).toBe(true);
      expect(pathGranted(grants, "shop", `${root}/notes-other/item`)).toBe(false);
      expect(pathGranted(grants, "other", `${root}/notes/item`)).toBe(false);
      expect(pathGranted(grants, "shop", `${root}/notes/../outside`)).toBe(false);
    }
  },
);
