import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it } from "vitest";
import { commitBinding, getPolicy, planBinding, savePolicy } from "../src/handoffs/access.js";
import { KEPLER_JS } from "./cli.js";
import { freshDataDir } from "./helpers.js";

async function connect(dir: string, name: string, key?: string) {
  const client = new Client({ name, version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [KEPLER_JS, "mcp"],
    env: {
      ...(process.env as Record<string, string>),
      KEPLER_DATA_DIR: dir,
      ...(key ? { KEPLER_HANDOFF_KEY: key } : {}),
    },
    stderr: "pipe",
  });
  await client.connect(transport);
  return client;
}
async function call(client: Client, tool: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name: `handoff_${tool}`, arguments: args });
  return result.structuredContent as Record<string, unknown>;
}
it("continues across independent stdio clients, atomically claims work and respects revocation", async () => {
  const dir = freshDataDir(),
    binding = planBinding(dir, "test", dir, "Reader", "connect", undefined);
  if (!binding.change) throw Error();
  commitBinding(binding.change);
  const a = await connect(dir, "Writer"),
    b = await connect(dir, "Reviewer", binding.key);
  try {
    expect(await call(a, "create", { title: "No context", general: true })).toMatchObject({
      code: "invalid",
    });
    const { id } = await call(a, "create", {
      title: "Check notes",
      general: true,
      objective: "Cite sources",
    });
    expect(id).toBeTruthy();
    expect(await call(b, "list", { general: true, status: "open", limit: 1 })).toMatchObject({
      items: [{ id }],
    });
    expect(await call(b, "get", { id })).toMatchObject({ origin: { client: "Writer" } });
    const race = await Promise.all(
      [a, b].map((c) => call(c, "claim", { id, expected_version: 1 })),
    );
    const winner = race.findIndex((r) => r.claim_token);
    expect(race.filter((r) => r.claim_token)).toHaveLength(1);
    expect(race[1 - winner]?.code).toBe("changed_elsewhere");
    const owner = winner === 0 ? a : b;
    expect(
      await call(owner, "release", {
        id,
        expected_version: 2,
        claim_token: race[winner]?.claim_token,
      }),
    ).toMatchObject({ status: "open" });
    const claim = await call(b, "claim", { id, expected_version: 3 });
    expect(
      await call(b, "update", {
        id,
        expected_version: 4,
        claim_token: claim.claim_token,
        patch: { summary: "Source checked" },
      }),
    ).toMatchObject({ revision: 5 });
    expect(
      await call(b, "complete", { id, expected_version: 5, claim_token: claim.claim_token }),
    ).toMatchObject({ status: "completed" });
    const p = getPolicy(dir);
    savePolicy(dir, {
      ...p,
      connections: p.connections.map((c) => ({ ...c, all: false, general: false })),
    });
    expect(await call(b, "get", { id })).toMatchObject({ code: "not_found" });
    expect(await call(b, "list", {})).toMatchObject({ total: 0 });
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
}, 30000);

it("describes self-contained work and preserves task instructions and checks across client updates", async () => {
  const dir = freshDataDir();
  const writer = await connect(dir, "Author"),
    reader = await connect(dir, "Reviewer");
  try {
    const { tools } = await writer.listTools();
    expect(writer.getInstructions()).toContain("without the chat");
    const instructions = writer.getInstructions();
    const description = (action: string) =>
      tools.find((t) => t.name === `handoff_${action}`)?.description;
    for (const text of [instructions, description("list")]) {
      expect(text).toContain("asks to continue");
      expect(text).toContain("handoff_list");
      expect(text).toContain("handoff_get");
      expect(text).toContain("Ask if ambiguous");
    }
    for (const text of [instructions, description("create")]) {
      expect(text).toContain("only when meaningful work remains");
      expect(text).toContain("without a status filter");
      expect(text).toContain("handoff_claim");
      expect(text).toContain("handoff_update");
    }
    const briefing = await reader.callTool({ name: "memory_briefing", arguments: {} });
    expect(briefing.content).toEqual([
      expect.objectContaining({ text: expect.stringContaining("even if today's part is done") }),
    ]);
    expect(description("claim")).toContain("asking for input");
    expect(description("get")).toContain("Never infer approval");
    expect(description("update")).toContain("same ID");
    expect(description("update")).toContain("handoff_release");
    const create = tools.find((t) => t.name === "handoff_create");
    expect(create?.description).toContain("plain language");
    expect(create?.inputSchema.properties?.tasks).toMatchObject({
      items: {
        properties: {
          details: { description: expect.stringContaining("why") },
          verify: { description: expect.stringContaining("success") },
        },
      },
    });
    for (const text of [instructions, description("create"), description("update")]) {
      expect(text).toContain("continuation_prompt");
      expect(text).toContain("60–100 words");
    }
    const task = {
      text: "Check file preview focus",
      details: "Close the preview with Escape so the next file can be reached from the keyboard.",
      verify: "Press Enter. The same file should open again.",
    };
    const { id } = await call(writer, "create", {
      general: true,
      title: "Review attachments",
      continuation_prompt: task.details,
      tasks: [task],
    });
    const item = await call(reader, "get", { id });
    expect(item.continuation_prompt).toBe(task.details);
    expect(item.note).toContain("explicit user approval");
    const tasks = item.tasks as { id: string; done: boolean }[];
    expect(tasks).toMatchObject([{ ...task, done: false }]);
    const claim = await call(reader, "claim", { id, expected_version: 1 });
    expect(claim.note).toContain("handoff_release");
    const patch = await call(reader, "update", {
      id,
      expected_version: 2,
      claim_token: claim.claim_token,
      patch: { continuation_prompt: task.verify, tasks: tasks.map((t) => ({ ...t, done: true })) },
    });
    expect((await call(writer, "get", { id })).continuation_prompt).toBe(task.verify);
    expect(patch.note).toContain("handoff_release");
    expect(patch.revision).toBe(3);
    expect(await call(writer, "list", { general: true })).toMatchObject({
      total: 1,
      items: [{ id, status: "in_progress", revision: 3 }],
    });
    expect(await call(reader, "get", { id })).toMatchObject({ tasks: [{ ...task, done: true }] });
    const owner = { id, claim_token: claim.claim_token };
    await call(reader, "update", { ...owner, expected_version: 3, patch: { summary: "Checked" } });
    expect((await call(writer, "get", { id })).continuation_prompt).toBe(task.verify);
    expect(
      await call(reader, "update", {
        ...owner,
        expected_version: 4,
        patch: { continuation_prompt: null },
      }),
    ).toMatchObject({ revision: 5 });
    expect(await call(writer, "get", { id })).not.toHaveProperty("continuation_prompt");
    expect(await call(writer, "history", { id, revision: 4 })).toMatchObject({
      snapshot: { continuation_prompt: task.verify },
    });
    expect(await call(writer, "history", { id, revision: 1 })).toMatchObject({
      snapshot: { tasks: [{ ...task, done: false }] },
    });
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
}, 30000);
