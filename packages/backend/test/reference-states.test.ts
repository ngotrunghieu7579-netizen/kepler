import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stampOf } from "../src/db/link-events.js";
import { saveMemory, updateMemory } from "../src/ops/memory.js";
import { commitState } from "../src/references/commits.js";
import { referenceState } from "../src/references/states.js";
import { freshStore, saved } from "./helpers.js";

const yes = () => true;
const no = () => false;

describe("reference states", () => {
  it("a memory reference: recorded version first, then now", async () => {
    const store = freshStore();
    const id = saved(
      await saveMemory(
        store,
        "claude-code",
        { title: "Auth uses sessions", body: "b" },
        { vectorCheck: false },
      ),
    ).id;
    const stamp = stampOf(store.db, "memory", id);
    updateMemory(store, "claude-code", { id, body: "b2" });
    expect(
      referenceState(
        store.db,
        store.dataDir,
        { toType: "memory", to: id, stamp, projectId: null },
        yes,
      ),
    ).toEqual({
      type: "memory",
      title: "Auth uses sessions",
      recorded: "Version 1, when recorded",
      now: { state: "changed", text: "Now version 2" },
    });
  });

  it("local file state is unavailable without a grant", () => {
    const store = freshStore();
    const file = join(mkdtempSync(join(tmpdir(), "st-")), "demo.mp4");
    writeFileSync(file, "video");
    const id = randomUUID();
    store.db
      .prepare(
        "insert into attachment (id, kind, filename, mime, size, sha256, created_at, locator) values (?, 'local', 'demo.mp4', 'video/mp4', 5, ?, ?, ?)",
      )
      .run(id, createHash("sha256").update("video").digest("hex"), new Date().toISOString(), file);
    const ref = { toType: "attachment" as const, to: id, stamp: null, projectId: null };
    expect(referenceState(store.db, store.dataDir, ref, no).now).toEqual({
      state: "unavailable",
      text: "Not checked: no access granted",
    });
    expect(referenceState(store.db, store.dataDir, ref, yes).now?.state).toBe("current");
    writeFileSync(file, "video2");
    expect(referenceState(store.db, store.dataDir, ref, yes).now?.state).toBe("changed");
    unlinkSync(file);
    expect(referenceState(store.db, store.dataDir, ref, yes).now?.state).toBe("missing");
  });

  it("a commit is current in a checkout that has it, missing in one that does not", () => {
    const repo = mkdtempSync(join(tmpdir(), "git-"));
    const git = (...a: string[]) =>
      execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" }).trim();
    git("init", "-q");
    git(
      "-c",
      "user.email=t@example.com",
      "-c",
      "user.name=t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "first",
    );
    const head = git("rev-parse", "HEAD");
    expect(commitState(head, [repo])).toBe("current");
    expect(commitState("0".repeat(40), [repo])).toBe("missing");
    expect(commitState(head, [])).toBe("unavailable");
  });
});

describe("reference state texts", () => {
  const insert = (store: ReturnType<typeof freshStore>, row: Record<string, unknown>) => {
    const id = randomUUID();
    store.db
      .prepare(
        "insert into attachment (id, kind, filename, mime, size, sha256, created_at, locator, recorded) values (@id, @kind, @filename, 'x', @size, @sha256, @at, @locator, @recorded)",
      )
      .run({ id, size: null, sha256: null, recorded: null, at: new Date().toISOString(), ...row });
    return { toType: "attachment" as const, to: id, stamp: null, projectId: null };
  };

  it("formats sizes", async () => {
    const { formatSize } = await import("../src/references/states.js");
    expect([formatSize(4), formatSize(1536), formatSize(20 * 1024 * 1024)]).toEqual([
      "4 bytes",
      "1.5 KB",
      "20 MB",
    ]);
  });

  it("a PR: recorded state first, now from the cache", () => {
    const store = freshStore();
    const ref = insert(store, {
      kind: "pr",
      filename: "PR #36",
      locator: "https://github.com/acme/app/pull/36",
      recorded: JSON.stringify({
        repo: "acme/app",
        number: "36",
        state: "open",
        head: "a".repeat(40),
      }),
    });
    const s = () => referenceState(store.db, store.dataDir, ref, yes);
    expect(s()).toMatchObject({
      type: "pr",
      recorded: "PR #36, open, head aaaaaaa, when recorded",
      now: { state: "unavailable", text: "Not checked yet" },
    });
    writeFileSync(
      join(store.dataDir, "github-pr-cache.json"),
      JSON.stringify({
        cooldown: 0,
        entries: [
          { key: "acme/app#36", state: "merged", title: "t", head: "b".repeat(40), checked: 1 },
        ],
      }),
    );
    expect(s().now).toEqual({ state: "changed", text: "Now merged" });
  });

  it("a managed file is stored until purged; a URL has no now; an ungranted file shows its name only", () => {
    const store = freshStore();
    const managed = insert(store, { kind: "managed", filename: "bug.png", size: 4, locator: "x" });
    expect(referenceState(store.db, store.dataDir, managed, yes)).toMatchObject({
      recorded: "bug.png, 4 bytes, when recorded",
      now: { state: "missing", text: "Removed from Memento" },
    });
    const url = insert(store, {
      kind: "url",
      filename: "sqlite.org/wal.html",
      locator: "https://sqlite.org/wal.html",
    });
    expect(referenceState(store.db, store.dataDir, url, yes)).toMatchObject({
      type: "url",
      recorded: "https://sqlite.org/wal.html",
      now: null,
    });
    const local = insert(store, {
      kind: "local",
      filename: "demo.mp4",
      locator: "C:\\nowhere\\demo.mp4",
    });
    expect(referenceState(store.db, store.dataDir, local, no).recorded).toBe(
      "demo.mp4, when recorded",
    );
  });
});

describe("review fixes (Task 14)", () => {
  it("a checkout git cannot read is unavailable, not missing; a real repo answers", () => {
    const broken = mkdtempSync(join(tmpdir(), "broken-"));
    mkdirSync(join(broken, ".git"));
    expect(commitState("a".repeat(40), [broken])).toBe("unavailable");
    expect(commitState("--help", [broken])).toBe("unavailable");
    const repo = mkdtempSync(join(tmpdir(), "repo-"));
    const git = (...a: string[]) =>
      execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" }).trim();
    git("init", "-q");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "x",
    );
    const head = git("rev-parse", "HEAD");
    expect(commitState(head, [repo])).toBe("current");
    expect(commitState("0".repeat(40), [repo])).toBe("missing");
  });

  it("a local file recorded without a grant is only present, never the same", () => {
    const store = freshStore();
    const dir = mkdtempSync(join(tmpdir(), "local-"));
    const file = join(dir, "demo.mp4");
    writeFileSync(file, "x");
    const id = randomUUID();
    store.db
      .prepare(
        "insert into attachment (id, kind, filename, mime, size, sha256, created_at, locator) values (?, 'local', 'demo.mp4', 'x', null, null, ?, ?)",
      )
      .run(id, new Date().toISOString(), file);
    expect(
      referenceState(
        store.db,
        store.dataDir,
        { toType: "attachment", to: id, stamp: null, projectId: null },
        yes,
      ),
    ).toMatchObject({
      recorded: "demo.mp4, when recorded",
      now: { state: "unavailable", text: "Now present" },
    });
  });
});

describe("a PR recorded before its state was known (final review minor 2)", () => {
  it("reads as it is now, without the ring, once the cache has it", () => {
    const store = freshStore();
    const id = randomUUID();
    store.db
      .prepare(
        "insert into attachment (id, kind, filename, mime, size, sha256, created_at, locator, recorded) values (?, 'pr', 'PR #36', 'x', null, null, ?, ?, ?)",
      )
      .run(
        id,
        new Date().toISOString(),
        "https://github.com/acme/app/pull/36",
        JSON.stringify({ repo: "acme/app", number: "36" }),
      );
    const ref = { toType: "attachment" as const, to: id, stamp: null, projectId: null };
    const cache = (state: string) =>
      writeFileSync(
        join(store.dataDir, "github-pr-cache.json"),
        JSON.stringify({
          cooldown: 0,
          entries: [{ key: "acme/app#36", state, title: "t", head: "b".repeat(40), checked: 1 }],
        }),
      );
    cache("open");
    expect(referenceState(store.db, store.dataDir, ref, yes)).toMatchObject({
      recorded: "PR #36, state not yet checked",
      now: { state: "current", text: "Now open, head bbbbbbb" },
    });
    cache("merged");
    expect(referenceState(store.db, store.dataDir, ref, yes).now).toEqual({
      state: "current",
      text: "Now merged",
    });
  });
});
