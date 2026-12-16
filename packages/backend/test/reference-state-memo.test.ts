// The app re-reads a memory's trace on many changes, so the read path stays cheap (final review I2):
// it never reads a local file (the worker hashes it and records its modification time), a found
// commit is kept for the process lifetime, a commit not found is asked again after a minute, and
// every commit a trace shows goes through one git per checkout.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, statSync, utimesSync, writeFileSync } from "node:fs";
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
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      spy.opened.push(String(args[0]));
      return fs.readFileSync(...args);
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

import { recordSessionCommits } from "../src/db/session-commits.js";
import { recordSessionStart } from "../src/db/session-writes.js";
import { linkMemories } from "../src/ops/links.js";
import { saveMemory } from "../src/ops/memory.js";
import { memoryTrace } from "../src/ops/trace.js";
import { runInCallScope } from "../src/provenance/scope.js";
import { commitState } from "../src/references/commits.js";
import { referenceState } from "../src/references/states.js";
import { freshStore, saved } from "./helpers.js";

afterEach(() => vi.useRealTimers());

function repoWithCommits(n: number): { repo: string; shas: string[] } {
  const repo = mkdtempSync(join(tmpdir(), "memo-git-"));
  execFileSync("git", ["-C", repo, "init", "-q"]);
  const shas: string[] = [];
  for (let i = 0; i < n; i++) {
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
      `c${i}`,
    ]);
    shas.push(execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim());
  }
  return { repo, shas };
}

it("never reads a local file: its size and the recorded modification time decide", () => {
  const store = freshStore();
  const file = join(mkdtempSync(join(tmpdir(), "memo-")), "demo.mp4");
  writeFileSync(file, "video");
  const id = randomUUID();
  store.db
    .prepare(
      "insert into attachment (id, kind, filename, mime, size, sha256, created_at, locator, recorded) values (?, 'local', 'demo.mp4', 'video/mp4', 5, ?, ?, ?, ?)",
    )
    .run(
      id,
      createHash("sha256").update("video").digest("hex"),
      new Date().toISOString(),
      file,
      JSON.stringify({ mtimeMs: statSync(file).mtimeMs }),
    );
  const ref = { toType: "attachment" as const, to: id, stamp: null, projectId: null };
  const state = () => referenceState(store.db, store.dataDir, ref, () => true).now;
  const reads = () => spy.opened.filter((p) => p === file).length;

  expect(state()).toEqual({ state: "current", text: "Now the same" });
  expect(state()).toEqual({ state: "current", text: "Now the same" });

  // Same size, a new modification time: modified, and not read to find out.
  writeFileSync(file, "vidEO");
  const later = new Date(Date.now() + 5000);
  utimesSync(file, later, later);
  expect(state()).toEqual({ state: "changed", text: "Modified since recorded" });

  // Another size: changed.
  writeFileSync(file, "video, longer");
  expect(state()).toEqual({ state: "changed", text: "Now changed" });
  expect(reads()).toBe(0);
});

it("a found commit is kept for the process lifetime; one not found is asked again after a minute", () => {
  const { repo, shas } = repoWithCommits(1);
  const head = shas[0] as string;
  const other = mkdtempSync(join(tmpdir(), "memo-git-"));
  execFileSync("git", ["-C", other, "init", "-q"]);
  vi.useFakeTimers({ toFake: ["Date"] });
  const before = spy.spawned;
  expect(commitState(head, [other, repo])).toBe("current");
  const first = spy.spawned - before;
  expect(first).toBeGreaterThan(0);
  expect(commitState(head, [repo, other])).toBe("current");
  expect(spy.spawned - before).toBe(first);
  vi.advanceTimersByTime(61_000);
  expect(commitState(head, [repo, other])).toBe("current");
  expect(spy.spawned - before).toBe(first);

  const gone = "0".repeat(40);
  const asked = spy.spawned;
  expect(commitState(gone, [repo])).toBe("missing");
  expect(spy.spawned - asked).toBe(1);
  expect(commitState(gone, [repo])).toBe("missing");
  expect(spy.spawned - asked).toBe(1);
  vi.advanceTimersByTime(61_000);
  expect(commitState(gone, [repo])).toBe("missing");
  expect(spy.spawned - asked).toBe(2);
});

it("asks git once per checkout for every commit a trace shows", async () => {
  const store = freshStore();
  const { repo, shas } = repoWithCommits(3);
  const [one, two, three] = shas as [string, string, string];
  recordSessionStart(store, {
    id: "s1",
    cwd: null,
    sourcePath: null,
    projectId: null,
    now: new Date(),
  });
  recordSessionCommits(
    store.db,
    "s1",
    [one, two, "f".repeat(40)].map((ref, i) => ({
      toolUseId: `t${i}`,
      kind: "commit" as const,
      ref,
      repo,
      title: null,
      url: null,
      at: null,
    })),
  );
  const id = saved(
    await runInCallScope({ automaticSession: "s1", toolUseId: null, localAccess: () => true }, () =>
      saveMemory(
        store,
        "claude-code",
        { title: "Ships the trace", body: "b" },
        { vectorCheck: false },
      ),
    ),
  ).id;
  const cited = randomUUID();
  store.db
    .prepare(
      "insert into attachment (id, kind, filename, mime, size, sha256, created_at, locator, recorded) values (?, 'commit', ?, 'text/uri-list', null, null, ?, ?, ?)",
    )
    .run(
      cited,
      `Commit ${three.slice(0, 7)}`,
      new Date().toISOString(),
      three,
      JSON.stringify({ sha: three, repo, at: new Date().toISOString() }),
    );
  linkMemories(store, "claude-code", { from: id, to: cited, kind: "supports" });

  const before = spy.spawned;
  const trace = memoryTrace(store, "user", { id });
  expect(spy.spawned - before).toBe(1);
  expect(trace.sessions?.[0]?.commits.map((c) => c.now.state)).toEqual([
    "current",
    "current",
    "missing",
  ]);
  expect(trace.references?.[0]?.now).toEqual({ state: "current", text: "In the checkout" });
});
