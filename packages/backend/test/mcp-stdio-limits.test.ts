// B-1: one oversized JSON-RPC line must not end `kepler mcp`. A real child over stdio, raw lines.
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { KEPLER_JS } from "./cli.js";
import { freshDataDir } from "./helpers.js";

interface Reply {
  id: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

function start(): {
  child: ChildProcessWithoutNullStreams;
  replies: Reply[];
  stderr: () => string;
  exited: Promise<number | null>;
} {
  const child = spawn(process.execPath, [KEPLER_JS, "mcp"], {
    env: { ...process.env, KEPLER_DATA_DIR: freshDataDir(), KEPLER_CLIENT: "claude-code" },
  });
  const replies: Reply[] = [];
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d: string) => {
    out += d;
    for (let i = out.indexOf("\n"); i !== -1; i = out.indexOf("\n")) {
      const line = out.slice(0, i);
      out = out.slice(i + 1);
      if (line.trim()) replies.push(JSON.parse(line) as Reply);
    }
  });
  child.stderr.on("data", (d) => {
    err += String(d);
  });
  child.stdin.on("error", () => {}); // an EPIPE after an exit is checked through `exited`
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  return { child, replies, stderr: () => err, exited };
}

/** Writes a buffer in 64 KB pieces, waiting for drain like a real client. */
async function writeAll(child: ChildProcessWithoutNullStreams, data: Buffer): Promise<void> {
  for (let i = 0; i < data.length; i += 65_536) {
    if (child.exitCode !== null) return;
    if (!child.stdin.write(data.subarray(i, i + 65_536))) {
      // A child that exited never drains: stop writing then.
      const gone = await Promise.race([
        new Promise((r) => child.stdin.once("drain", () => r(false))),
        new Promise((r) => child.once("exit", () => r(true))),
      ]);
      if (gone || child.exitCode !== null) return;
    }
  }
}

async function waitFor(replies: Reply[], id: number, ms = 20_000): Promise<Reply> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const hit = replies.find((r) => r.id === id);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`no reply to ${id}`);
}

const line = (msg: unknown) => Buffer.from(`${JSON.stringify(msg)}\n`);

describe("kepler mcp: a call before initialize (B-31)", () => {
  it("is refused, and the same call works after initialize", async () => {
    const { child, replies, exited } = start();
    const stats = (id: number) =>
      line({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "memory_stats" } });
    await writeAll(child, stats(1));
    const early = await waitFor(replies, 1);
    expect(early.result).toBeUndefined();
    expect(early.error?.message).toMatch(/Send initialize before calling a tool\./);
    await writeAll(
      child,
      line({
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "claude-code", version: "1" },
        },
      }),
    );
    await waitFor(replies, 2);
    await writeAll(
      child,
      Buffer.concat([line({ jsonrpc: "2.0", method: "notifications/initialized" }), stats(3)]),
    );
    expect(JSON.stringify((await waitFor(replies, 3)).result)).toContain("memories");
    child.stdin.end();
    await exited;
  }, 30_000);
});

describe("kepler mcp: an oversized line (B-1)", () => {
  it("answers a 16 MB line with an error and keeps serving", async () => {
    const { child, replies, stderr, exited } = start();
    let exitCode: number | null | "running" = "running";
    void exited.then((c) => {
      exitCode = c;
    });
    await writeAll(
      child,
      line({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "claude-code", version: "1" },
        },
      }),
    );
    await waitFor(replies, 1);
    await writeAll(child, line({ jsonrpc: "2.0", method: "notifications/initialized" }));

    // The JS SDK client puts id last, so the id is found at the end of the line.
    const huge = line({
      method: "tools/call",
      params: {
        name: "memory_save",
        arguments: { title: "Huge", body: "x".repeat(16 * 1024 * 1024) },
      },
      jsonrpc: "2.0",
      id: 6,
    });
    // The next message arrives in the same chunk as the end of the huge line.
    const next = line({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "memory_stats", arguments: {} },
    });
    await writeAll(child, Buffer.concat([huge, next]));

    const refused = await waitFor(replies, 6);
    expect(refused.error?.message).toMatch(/larger than 8 MB/);
    const stats = await waitFor(replies, 7);
    expect(stats.error).toBeUndefined();
    expect(JSON.stringify(stats.result)).toContain("memories");
    expect(exitCode).toBe("running");

    child.stdin.end();
    expect(await exited).toBe(0); // a normal end of stdin is still a clean exit
    expect(stderr()).toMatch(/larger than 8 MB/);
  }, 60_000);
});
