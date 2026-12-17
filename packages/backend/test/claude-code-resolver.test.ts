// The Claude Code resolver, end to end with real processes. This test process plays claude.exe:
// it starts the real `kepler mcp` as its own direct child (so the server's process.ppid is this
// process) and runs the real session hooks with CLAUDE_PID set to its own pid, as Claude Code does.
// Shape recorded by the session-id spike (docs/plans/2026-12-16-session-id-spike.md, private repo).
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";
import { endLiveSession, readLiveSession, writeLiveSession } from "../src/db/live-sessions.js";
import { openStore } from "../src/db/open.js";
import { claudeCodeResolver } from "../src/provenance/claude-code.js";
import { noResolver, resolverFor } from "../src/provenance/resolver.js";
import { KEPLER_JS, runKepler } from "./cli.js";
import { freshDataDir } from "./helpers.js";

/** The environment without anything the outer Claude Code session leaked into this test run. */
function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && !/^(CLAUDE|ANTHROPIC)/.test(k)) env[k] = v;
  return env;
}

/** As real Claude Code sends with each tool call; attribution needs it. */
const TOOL_ID = { "claudecode/toolUseId": "toolu_test_call" };

function hook(dir: string, event: "session-start" | "session-end", input: object) {
  const r = runKepler(["hook", event], {
    dataDir: dir,
    stdin: JSON.stringify(input),
    env: { ...cleanEnv(), CLAUDE_PID: String(process.pid) },
  });
  expect(r.code).toBe(0);
}

async function connect(dir: string, name = "claude-code") {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [KEPLER_JS, "mcp"],
    env: { ...cleanEnv(), KEPLER_DATA_DIR: dir, KEPLER_CLIENT: "claude-code" },
    stderr: "pipe",
  });
  const client = new Client({ name, version: "1.0.0" });
  await client.connect(transport);
  return client;
}

function firstVersionSession(dir: string, title: string) {
  const store = openStore({ dataDir: dir });
  try {
    return store.db
      .prepare(
        `select v.session_id, v.attribution from memory_version v join memory m on m.id = v.memory_id
         where m.title = ? and v.version = 1`,
      )
      .get(title);
  } finally {
    store.close();
  }
}

describe("the Claude Code resolver", () => {
  it("resolves per call, after the session changes", async () => {
    const dir = freshDataDir();
    hook(dir, "session-start", { session_id: "abc-1", source: "startup", cwd: dir });
    const client = await connect(dir);
    try {
      await client.callTool({
        name: "memory_save",
        arguments: { title: "First", body: "one" },
        _meta: TOOL_ID,
      });
      // /clear: Claude Code ends the old session, then starts a new one in the same claude.exe.
      hook(dir, "session-end", { session_id: "abc-1", reason: "clear" });
      hook(dir, "session-start", { session_id: "abc-2", source: "clear", cwd: dir });
      await client.callTool({
        name: "memory_save",
        arguments: { title: "Second", body: "two" },
        _meta: TOOL_ID,
      });
      hook(dir, "session-end", { session_id: "abc-2", reason: "exit" });
      await client.callTool({
        name: "memory_save",
        arguments: { title: "Third", body: "three" },
        _meta: TOOL_ID,
      });
    } finally {
      await client.close();
    }
    expect(firstVersionSession(dir, "First")).toEqual({
      session_id: "abc-1",
      attribution: "automatic",
    });
    expect(firstVersionSession(dir, "Second")).toEqual({
      session_id: "abc-2",
      attribution: "automatic",
    });
    expect(firstVersionSession(dir, "Third")).toEqual({ session_id: null, attribution: null });
  }, 60_000);

  it("records an automatic session only when the call carries a tool id", async () => {
    const dir = freshDataDir();
    hook(dir, "session-start", { session_id: "abc-1", source: "startup", cwd: dir });
    const client = await connect(dir);
    try {
      await client.callTool({ name: "memory_save", arguments: { title: "No id", body: "a" } });
      await client.callTool({
        name: "memory_save",
        arguments: { title: "With id", body: "b" },
        _meta: TOOL_ID,
      });
    } finally {
      await client.close();
    }
    expect(firstVersionSession(dir, "No id")).toEqual({ session_id: null, attribution: null });
    expect(firstVersionSession(dir, "With id")).toEqual({
      session_id: "abc-1",
      attribution: "automatic",
    });
  }, 60_000);

  it("attributes nothing for a client that is not Claude Code", async () => {
    const dir = freshDataDir();
    hook(dir, "session-start", { session_id: "abc-1", source: "startup", cwd: dir });
    const client = await connect(dir, "codex");
    try {
      await client.callTool({ name: "memory_save", arguments: { title: "Other", body: "x" } });
    } finally {
      await client.close();
    }
    expect(firstVersionSession(dir, "Other")).toEqual({ session_id: null, attribution: null });
  }, 60_000);
});

describe("live-sessions records", () => {
  it("the hook writes nothing without CLAUDE_PID", () => {
    const dir = freshDataDir();
    const r = runKepler(["hook", "session-start"], {
      dataDir: dir,
      stdin: JSON.stringify({ session_id: "abc-1", source: "startup" }),
      // runKepler merges process.env back in, so blank the outer session's CLAUDE_PID explicitly.
      env: { ...cleanEnv(), CLAUDE_PID: "" },
    });
    expect(r.code).toBe(0);
    expect(existsSync(join(dir, "live-sessions"))).toBe(false);
  });

  it("the newest record wins, and an ending session removes only its own record", () => {
    const dir = freshDataDir();
    const pid = process.pid;
    writeLiveSession(dir, pid, { sessionId: "s1", source: "startup", now: new Date(1_000) });
    writeLiveSession(dir, pid, { sessionId: "s2", source: "clear", now: new Date(2_000) });
    expect(readLiveSession(dir, pid)).toBe("s2");
    // /clear's SessionEnd for s1 may run after s2 started: it must not drop s2's record.
    endLiveSession(dir, pid, "s1");
    expect(readLiveSession(dir, pid)).toBe("s2");
    endLiveSession(dir, pid, "s2");
    expect(readLiveSession(dir, pid)).toBeNull();
  });

  it("drops records of processes that have exited, and old temp files, before writing", () => {
    const dir = freshDataDir();
    const gone = 2_147_483_000; // no process has this id
    writeLiveSession(dir, gone, { sessionId: "stale", source: "startup", now: new Date() });
    const tmp = join(dir, "live-sessions", String(process.pid), ".x.json.1.tmp");
    mkdirSync(dirname(tmp), { recursive: true });
    writeFileSync(tmp, "{}");
    utimesSync(tmp, new Date(0), new Date(0));
    writeLiveSession(dir, process.pid, { sessionId: "fresh", source: "startup", now: new Date() });
    expect(readLiveSession(dir, gone)).toBeNull();
    expect(existsSync(join(dir, "live-sessions", String(gone)))).toBe(false);
    expect(existsSync(tmp)).toBe(false);
    expect(readLiveSession(dir, process.pid)).toBe("fresh");
  });

  it("reads only its own claude.exe's records", () => {
    const dir = freshDataDir();
    writeLiveSession(dir, process.pid, { sessionId: "mine", source: "startup", now: new Date() });
    writeLiveSession(dir, process.ppid, {
      sessionId: "theirs",
      source: "startup",
      now: new Date(),
    });
    expect(claudeCodeResolver(dir, process.pid).resolve()).toBe("mine");
    expect(claudeCodeResolver(dir, process.ppid).resolve()).toBe("theirs");
  });

  it("a corrupt, odd or mismatched record resolves to null, never throws", () => {
    const dir = freshDataDir();
    const resolve = () => claudeCodeResolver(dir, process.pid).resolve();
    expect(resolve()).toBeNull();
    const folder = join(dir, "live-sessions", String(process.pid));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "s1.json"), "not json");
    expect(resolve()).toBeNull();
    writeFileSync(
      join(folder, "s1.json"),
      JSON.stringify({ sessionId: "../evil", at: "2026-12-16T00:00:00.000Z" }),
    );
    expect(resolve()).toBeNull();
    // The content names another session than the file: not trusted.
    writeFileSync(
      join(folder, "s1.json"),
      JSON.stringify({ sessionId: "s2", at: "2026-12-16T00:00:00.000Z" }),
    );
    expect(resolve()).toBeNull();
  });

  it("resolverFor picks Claude Code only for the claude-code client", () => {
    expect(resolverFor("claude-code", {}, freshDataDir()).name).toBe("claude-code");
    expect(resolverFor("claude-ai", {}, freshDataDir())).toBe(noResolver);
    expect(
      resolverFor("claude-code", { KEPLER_SUMMARIZER_SESSION: "s" }, freshDataDir()).name,
    ).toBe("summarizer");
  });
});
