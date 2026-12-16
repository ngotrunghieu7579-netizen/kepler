// The app re-reads a memory's trace on many changes: an unchanged local file is hashed once, and a
// commit's answer is kept for a minute, so a refetch neither re-reads a large file nor spawns git.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const spy = vi.hoisted(() => ({ opened: [] as string[], spawned: 0 }));

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      spy.opened.push(String(args[0]));
      return fs.openSync(...args);
    },
  };
});
vi.mock("node:child_process", async (importOriginal) => {
  const cp = await importOriginal<typeof import("node:child_process")>();
  return {
    ...cp,
    spawnSync: (...args: Parameters<typeof cp.spawnSync>) => {
      spy.spawned++;
      return cp.spawnSync(...args);
    },
  };
});

import { commitState } from "../src/references/commits.js";
import { referenceState } from "../src/references/states.js";
import { freshStore } from "./helpers.js";

afterEach(() => vi.useRealTimers());

it("a second state of an unchanged local file does not read it again; a changed one does", () => {
  const store = freshStore();
  const file = join(mkdtempSync(join(tmpdir(), "memo-")), "demo.mp4");
  writeFileSync(file, "video");
  const id = randomUUID();
  store.db
    .prepare(
      "insert into attachment (id, kind, filename, mime, size, sha256, created_at, locator) values (?, 'local', 'demo.mp4', 'video/mp4', 5, ?, ?, ?)",
    )
    .run(id, createHash("sha256").update("video").digest("hex"), new Date().toISOString(), file);
  const ref = { toType: "attachment" as const, to: id, stamp: null, projectId: null };
  const reads = () => spy.opened.filter((p) => p === file).length;

  expect(referenceState(store.db, store.dataDir, ref, () => true).now?.state).toBe("current");
  expect(reads()).toBe(1);
  expect(referenceState(store.db, store.dataDir, ref, () => true).now?.state).toBe("current");
  expect(reads()).toBe(1);

  // Same size, new bytes and a new modification time: read again, and changed.
  writeFileSync(file, "vidEO");
  const later = new Date(Date.now() + 5000);
  utimesSync(file, later, later);
  expect(referenceState(store.db, store.dataDir, ref, () => true).now?.state).toBe("changed");
  expect(reads()).toBe(2);
});

it("a commit's answer is kept for a minute, whatever order the checkouts come in", () => {
  const repo = mkdtempSync(join(tmpdir(), "memo-git-"));
  const other = mkdtempSync(join(tmpdir(), "memo-git-"));
  for (const dir of [repo, other]) execFileSync("git", ["-C", dir, "init", "-q"]);
  execFileSync("git", [
    "-C",
    repo,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "x",
  ]);
  const head = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  vi.useFakeTimers({ toFake: ["Date"] });
  const before = spy.spawned;
  expect(commitState(head, [other, repo])).toBe("current");
  const first = spy.spawned - before;
  expect(first).toBeGreaterThan(0);
  expect(commitState(head, [repo, other])).toBe("current");
  expect(spy.spawned - before).toBe(first);
  vi.advanceTimersByTime(61_000);
  expect(commitState(head, [repo, other])).toBe("current");
  expect(spy.spawned - before).toBeGreaterThan(first);
});
