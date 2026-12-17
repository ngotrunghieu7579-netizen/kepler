import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { Store } from "../src/db/open.js";
import { storage } from "../src/handoffs/attachments.js";
import { linkMemories, unlinkMemories } from "../src/ops/links.js";
import { saveMemory } from "../src/ops/memory.js";
import { backupsDir } from "../src/ops-app-only/backup.js";
import { purge, reclaim, retained } from "../src/ops-app-only/handoff-storage.js";
import { freshStore, saved } from "./helpers.js";

async function memoryWithManagedFile(store: Store) {
  const m = saved(
    await saveMemory(
      store,
      "claude-code",
      { title: "Screenshot of the bug", body: "b" },
      { vectorCheck: false },
    ),
  ).id;
  const id = randomUUID();
  writeFileSync(join(storage(store.dataDir), id), "png bytes");
  store.db
    .prepare(
      "insert into attachment (id, kind, filename, mime, size, sha256, created_at, locator) values (?, 'managed', 'bug.png', 'image/png', 9, null, ?, ?)",
    )
    .run(id, new Date().toISOString(), id);
  linkMemories(store, "claude-code", { from: m, to: id, kind: "supports" });
  return { m, id };
}

it("reclaim keeps an attachment only a memory references", async () => {
  const store = freshStore();
  const { id } = await memoryWithManagedFile(store);
  mkdirSync(backupsDir(store.dataDir), { recursive: true });
  reclaim(store);
  expect(store.db.prepare("select count(*) from attachment where id = ?").pluck().get(id)).toBe(1);
  expect(existsSync(join(storage(store.dataDir), id))).toBe(true);
});

it("lists a memory attachment as retained only once the memory no longer links it", async () => {
  const store = freshStore();
  const { m, id } = await memoryWithManagedFile(store);
  expect(retained(store).map((r) => r.id)).not.toContain(id);
  expect(() => purge(store, id)).toThrow(/Remove it from its memory first/);
  unlinkMemories(store, "user", { from: m, to: id });
  expect(retained(store).map((r) => r.id)).toContain(id);
});

it("reclaim keeps the bytes after the memory unlinks them, pinned by the link history", async () => {
  const store = freshStore();
  const { m, id } = await memoryWithManagedFile(store);
  unlinkMemories(store, "user", { from: m, to: id });
  mkdirSync(backupsDir(store.dataDir), { recursive: true });
  reclaim(store);
  expect(store.db.prepare("select count(*) from attachment where id = ?").pluck().get(id)).toBe(1);
  expect(existsSync(join(storage(store.dataDir), id))).toBe(true);
});
