// One memory_trace call reads what it needs once (final review minor 11): the connection's grants
// once per call, and of each recorded briefing only the memory versions, never its whole text.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it, vi } from "vitest";

const TOOL_ID = { "claudecode/toolUseId": "toolu_test_call" };

const spy = vi.hoisted(() => ({ access: 0, briefingTexts: 0 }));

vi.mock("../src/handoffs/access.js", async (importOriginal) => {
  const m = await importOriginal<typeof import("../src/handoffs/access.js")>();
  return {
    ...m,
    accessFor: (...args: Parameters<typeof m.accessFor>) => {
      spy.access++;
      return m.accessFor(...args);
    },
  };
});
vi.mock("../src/db/briefing-record.js", async (importOriginal) => {
  const m = await importOriginal<typeof import("../src/db/briefing-record.js")>();
  return {
    ...m,
    briefingsOf: (...args: Parameters<typeof m.briefingsOf>) => {
      spy.briefingTexts++;
      return m.briefingsOf(...args);
    },
  };
});

import { recordBriefing } from "../src/db/briefing-record.js";
import { recordSessionStart } from "../src/db/session-writes.js";
import { createMcpServer } from "../src/mcp/server.js";
import { freshStore } from "./helpers.js";

it("reads the grants once per call, and no briefing text, however much a trace shows", async () => {
  const store = freshStore();
  recordSessionStart(store, {
    id: "s1",
    cwd: null,
    sourcePath: null,
    projectId: null,
    now: new Date(),
  });
  const server = createMcpServer({
    store,
    env: {},
    sessionResolver: { name: "t", resolve: () => "s1" },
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

  // A plain save reads no grants at all.
  const plain = spy.access;
  await call("memory_save", { title: "Uses pnpm", body: "pnpm 12" });
  expect(spy.access).toBe(plain);

  const dir = mkdtempSync(join(tmpdir(), "reads-"));
  const files = ["a.txt", "b.txt", "c.txt"].map((name) => {
    const path = join(dir, name);
    writeFileSync(path, name);
    return { type: "file", target: path };
  });
  const id = (await call("memory_save", { title: "Notes", body: "b", references: files })).memory
    .id;
  recordBriefing(store, {
    sessionId: "s1",
    source: "hook",
    text: `- Notes (id ${id}): b`,
    memories: [{ id, version: 1 }],
    at: new Date(),
  });

  const before = spy.access;
  const texts = spy.briefingTexts;
  const trace = await call("memory_trace", { id });
  expect(spy.access - before).toBe(1);
  expect(spy.briefingTexts).toBe(texts);
  expect(trace.references).toHaveLength(3);
  expect(trace.sessions[0].briefings).toEqual([
    { at: expect.any(String), source: "hook", version: 1 },
  ]);
});
