// Spec §6.3: what Claude Desktop saves is visible to Claude Code, through two separate stores
// on one data folder (two processes in real life).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { openStore } from "../src/db/open.js";
import { createMcpServer } from "../src/mcp/server.js";
import { freshDataDir } from "./helpers.js";

async function connect(dataDir: string, clientName: string) {
  const server = createMcpServer({ store: openStore({ dataDir }), env: {} });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: clientName, version: "1.0.0" });
  await client.connect(clientSide);
  return async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    const [first] = r.content as { text: string }[];
    expect(r.isError, first?.text).toBeFalsy();
    return first?.text ?? "";
  };
}

describe("two clients, one data folder", () => {
  it("Claude Code sees what Claude Desktop planned", async () => {
    const dir = freshDataDir();
    const desktop = await connect(dir, "claude-ai");
    const code = await connect(dir, "claude-code");

    await desktop("project_create", { name: "Thesis" });
    await desktop("session_save_summary", {
      title: "Planned the thesis chapters",
      summary: "Agreed on four chapters; the survey chapter goes first.",
      project: "thesis",
    });
    await code("project_link_path", { project: "Thesis", path: freshDataDir() });

    expect(await code("memory_briefing", { project: "Thesis" })).toContain(
      "Planned the thesis chapters",
    );
    const { sessions } = JSON.parse(await code("session_list", { project: "Thesis" })) as {
      sessions: { client: string }[];
    };
    expect(sessions.map((s) => s.client)).toEqual(["claude-desktop"]);
  });
});
