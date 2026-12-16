import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import type { Store } from "../src/db/open.js";
import { recordSessionCommits } from "../src/db/session-commits.js";
import { recordSessionSkills } from "../src/db/session-skills.js";
import { recordSessionStart } from "../src/db/session-writes.js";
import { createMcpServer } from "../src/mcp/server.js";
import { unlinkMemories } from "../src/ops/links.js";
import { memoryTrace } from "../src/ops/trace.js";
import { freshStore } from "./helpers.js";

const TOOL_ID = { "claudecode/toolUseId": "toolu_test_call" };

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
  return async (name: string, args: Record<string, unknown>) =>
    JSON.parse(
      (
        (await cl.callTool({ name, arguments: args, _meta: TOOL_ID })) as {
          content: { text: string }[];
        }
      ).content[0]?.text ?? "null",
    );
}

describe("memory_trace", () => {
  it("returns the evolution timeline with folded revisions", async () => {
    const store = freshStore();
    const call = await caller(store, null);
    const id = (await call("memory_save", { title: "Deploy target", body: "Fly.io" })).memory.id;
    await call("memory_update", { id, body: "Fly.io, ams" });
    await call("memory_update", {
      id,
      body: "Render",
      change: "evolution",
      reason: "Moved off Fly.io",
    });
    const trace = memoryTrace(store, "claude-code", { id, include: ["evolutions"] });
    expect(Object.keys(trace).sort()).toEqual([
      "atVersion",
      "evolutions",
      "id",
      "title",
      "version",
    ]);
    expect(trace.evolutions).toEqual([
      expect.objectContaining({ version: 3, reason: "Moved off Fly.io", revisionsBefore: 1 }),
    ]);
  });

  it("rebuilds the references cited at an earlier version", async () => {
    const store = freshStore();
    const call = await caller(store, null);
    const id = (
      await call("memory_save", {
        title: "Chose WAL",
        body: "b",
        references: [{ type: "url", target: "https://sqlite.org/wal.html" }],
      })
    ).memory.id;
    const first = memoryTrace(store, "user", { id }).references?.[0]?.id as string;
    await call("memory_update", { id, body: "b2" });
    unlinkMemories(store, "claude-code", { from: id, to: first });
    await call("memory_update", {
      id,
      body: "b3",
      references: [{ type: "url", target: "https://sqlite.org/lockingv3.html" }],
    });
    expect(
      memoryTrace(store, "user", { id, at_version: 1 }).references?.map((r) => r.recorded),
    ).toEqual(["https://sqlite.org/wal.html"]);
    expect(memoryTrace(store, "user", { id }).references?.map((r) => r.recorded)).toEqual([
      "https://sqlite.org/lockingv3.html",
    ]);
    expect(() => memoryTrace(store, "user", { id, at_version: 9 })).toThrow(/no version 9/);
  });

  it("shows the session behind each version, with its skills", async () => {
    const store = freshStore();
    recordSessionStart(store, {
      id: "s1",
      cwd: null,
      sourcePath: null,
      projectId: null,
      now: new Date(),
    });
    recordSessionSkills(store.db, "s1", [
      { toolUseId: "t1", name: "probe-skill", at: "2026-12-16T10:00:00.000Z", text: null },
    ]);
    const call = await caller(store, "s1");
    const id = (await call("memory_save", { title: "Uses pnpm", body: "pnpm 12" })).memory.id;
    expect(memoryTrace(store, "user", { id }).sessions).toEqual([
      expect.objectContaining({
        id: "s1",
        versions: [1],
        attribution: "automatic",
        skills: [expect.objectContaining({ name: "probe-skill", version: null })],
      }),
    ]);
  });

  it("is a listed MCP tool", async () => {
    const store = freshStore();
    const call = await caller(store, null);
    const id = (await call("memory_save", { title: "Uses pnpm", body: "pnpm 12" })).memory.id;
    expect(await call("memory_trace", { id })).toMatchObject({
      id,
      version: 1,
      evolutions: [],
      references: [],
      sessions: [],
    });
  });
});

describe("memory_trace details", () => {
  it("returns only the parts asked for, and the title at the version asked for", async () => {
    const store = freshStore();
    const call = await caller(store, null);
    const id = (await call("memory_save", { title: "Deploy target", body: "Fly.io" })).memory.id;
    await call("memory_update", {
      id,
      title: "Deploy target now",
      body: "Render",
      change: "evolution",
      reason: "Moved",
    });
    const trace = memoryTrace(store, "user", { id, at_version: 1, include: ["sessions"] });
    expect(trace).toEqual({ id, title: "Deploy target", version: 1, atVersion: 1, sessions: [] });
    expect(() => memoryTrace(store, "user", { id: "nope" })).toThrow(/No memory with id nope/);
  });

  it("an agent without a grant never gets a local file's now state", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const file = join(mkdtempSync(join(tmpdir(), "trace-")), "demo.mp4");
    writeFileSync(file, "x");
    const store = freshStore();
    const call = await caller(store, null);
    const id = (
      await call("memory_save", {
        title: "Demo recorded",
        body: "b",
        references: [{ type: "file", target: file }],
      })
    ).memory.id;
    const trace = await call("memory_trace", { id, include: ["references"] });
    expect(trace.references).toEqual([
      expect.objectContaining({
        type: "file",
        now: { state: "unavailable", text: "Not checked: no access granted" },
      }),
    ]);
  });
});

it("an evolution lists the references that arrived with it", async () => {
  const store = freshStore();
  const call = await caller(store, null);
  const id = (await call("memory_save", { title: "Auth", body: "Sessions" })).memory.id;
  await call("memory_update", {
    id,
    body: "Tokens",
    change: "evolution",
    reason: "Moved",
    references: [{ type: "url", target: "https://example.com/tokens" }],
  });
  const trace = memoryTrace(store, "user", { id, include: ["evolutions", "references"] });
  expect(trace.evolutions?.[0]?.referencesAdded).toEqual([trace.references?.[0]?.id]);
});
it("shows the session's commits through the session, not as references", async () => {
  const store = freshStore();
  recordSessionStart(store, {
    id: "s1",
    cwd: null,
    sourcePath: null,
    projectId: null,
    now: new Date(),
  });
  recordSessionCommits(store.db, "s1", [
    {
      toolUseId: "t1",
      kind: "pr",
      ref: "36",
      repo: "acme/app",
      title: null,
      url: "https://github.com/acme/app/pull/36",
      at: null,
    },
  ]);
  const call = await caller(store, "s1");
  const id = (await call("memory_save", { title: "Ship trace", body: "b" })).memory.id;
  const trace = memoryTrace(store, "user", { id });
  expect(trace.references).toEqual([]);
  expect(trace.sessions?.[0]?.commits).toEqual([
    expect.objectContaining({
      kind: "pr",
      ref: "36",
      now: { state: "unavailable", text: "Not checked yet" },
    }),
  ]);
});

it("marks the dependency that evolved, as the briefing and memory_get mean it (final review I1)", async () => {
  const store = freshStore();
  const call = await caller(store, null);
  const base = (await call("memory_save", { title: "Auth uses sessions", body: "Cookies" })).memory
    .id;
  const other = (await call("memory_save", { title: "Deploys on Fly", body: "Fly.io" })).memory.id;
  const dep = (
    await call("memory_save", {
      title: "Logout clears the cookie",
      body: "b",
      references: [
        { type: "memory", target: base, kind: "depends_on" },
        { type: "memory", target: other, kind: "depends_on" },
        { type: "memory", target: base, kind: "related" },
      ],
    })
  ).memory.id;
  const refs = async () =>
    (await call("memory_trace", { id: dep, include: ["references"] })).references as Record<
      string,
      unknown
    >[];

  // A revision changes the target, but not its answer: nothing is flagged.
  await call("memory_update", { id: base, body: "Cookies, 30 days" });
  for (const r of await refs()) expect(r).not.toHaveProperty("dependencyChanged");

  await call("memory_update", {
    id: base,
    body: "Tokens",
    change: "evolution",
    reason: "Moved to tokens",
  });
  const flagged = await refs();
  expect(flagged).toEqual([
    expect.objectContaining({
      id: base,
      kind: "depends_on",
      dependencyChanged: true,
      evolvedInVersion: 3,
    }),
    expect.objectContaining({ id: other, kind: "depends_on" }),
    expect.objectContaining({ id: base, kind: "related" }),
  ]);
  expect(flagged[1]).not.toHaveProperty("dependencyChanged");
  expect(flagged[1]).not.toHaveProperty("evolvedInVersion");
  expect(flagged[2]).not.toHaveProperty("dependencyChanged");
  expect((await call("memory_get", { id: dep })).note).toContain("dependency changed");

  // The dependent's own new version clears it, in the trace as everywhere else.
  await call("memory_update", { id: dep, body: "Logout revokes the token" });
  for (const r of await refs()) expect(r).not.toHaveProperty("dependencyChanged");
  expect((await call("memory_get", { id: dep })).note ?? "").not.toContain("dependency changed");
});

it("checks a session's commit under the grant of the session's project (final review minor 1)", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createProject } = await import("../src/ops/projects.js");
  const repo = mkdtempSync(join(tmpdir(), "trace-git-"));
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
  const store = freshStore();
  const project = createProject(store, "user", { name: "Atlas" }).id;
  recordSessionStart(store, {
    id: "s1",
    cwd: repo,
    sourcePath: null,
    projectId: project,
    now: new Date(),
  });
  recordSessionCommits(store.db, "s1", [
    { toolUseId: "t1", kind: "commit", ref: head, repo, title: null, url: null, at: null },
  ]);
  // The folder is granted for the project only, as the user grants it in Settings.
  const server = createMcpServer({
    store,
    env: {},
    sessionResolver: { name: "t", resolve: () => "s1" },
    localAccess: (projectId, path) => projectId === project && path === repo,
  });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const cl = new Client({ name: "claude-code", version: "1.0.0" });
  await cl.connect(c);
  const call = async (name: string, args: Record<string, unknown>) =>
    JSON.parse(
      (
        (await cl.callTool({ name, arguments: args, _meta: TOOL_ID })) as {
          content: { text: string }[];
        }
      ).content[0]?.text ?? "null",
    );
  const id = (await call("memory_save", { title: "Ships the trace", body: "b" })).memory.id;
  const trace = await call("memory_trace", { id, include: ["sessions"] });
  expect(trace.sessions[0].commits[0].now).toEqual({ state: "current", text: "In the checkout" });
});
