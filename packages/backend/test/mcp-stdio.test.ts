import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";
import { openStore } from "../src/db/open.js";
import { listMemories } from "../src/ops/memory.js";
import { KEPLER_JS } from "./cli.js";
import { freshDataDir } from "./helpers.js";

describe("kepler mcp (real process over stdio)", () => {
  it("saves a memory that another process can read", async () => {
    const dir = freshDataDir();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [KEPLER_JS, "mcp"],
      env: {
        ...(process.env as Record<string, string>),
        KEPLER_DATA_DIR: dir,
        KEPLER_CLIENT: "claude-code",
      },
      stderr: "pipe",
    });
    const client = new Client({ name: "stdio-test", version: "1.0.0" });
    await client.connect(transport);
    const result = await client.callTool({
      name: "memory_save",
      arguments: { title: "Over stdio", body: "Saved by a separate process." },
    });
    await client.close();

    expect(result.isError).toBeFalsy();
    const store = openStore({ dataDir: dir });
    expect(listMemories(store, "user", {})).toMatchObject([
      { title: "Over stdio", source: "claude-code" },
    ]);
    store.close();
  });
});
