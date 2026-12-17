import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { openStore } from "../src/db/open.js";
import { createHost } from "../src/host/host.js";
import { freshDataDir } from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());

it("serves a memory's trace, its attachment bytes and refreshes its PR states", async () => {
  const host = createHost(openStore({ dataDir: freshDataDir() }));
  const file = join(mkdtempSync(join(tmpdir(), "host-")), "bug.png");
  writeFileSync(file, Buffer.from("89504e47", "hex"));
  const saved = (await host.handle({
    id: 1,
    method: "saveMemory",
    params: {
      title: "Bug",
      body: "b",
      references: [
        { type: "file", target: file },
        { type: "pr", target: "acme/app#36" },
      ],
    },
  })) as { result: { memory: { id: string } } };
  const id = saved.result.memory.id;
  const trace = (await host.handle({ id: 2, method: "memoryTrace", params: { id } })) as {
    result: { references: { id: string; type: string }[] };
  };
  const png = trace.result.references.find((r) => r.type === "file")?.id as string;
  expect(
    await host.handle({
      id: 3,
      method: "memoryAttachmentPart",
      params: { memoryId: id, attachmentId: png },
    }),
  ).toMatchObject({
    ok: true,
    result: { mime: "image/png", size: 4, data: Buffer.from("89504e47", "hex").toString("base64") },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            state: "closed",
            merged: true,
            draft: false,
            title: "Add trace",
            head: { sha: "f".repeat(40) },
          }),
          { status: 200 },
        ),
    ),
  );
  expect(await host.handle({ id: 4, method: "refreshReferences", params: { id } })).toMatchObject({
    ok: true,
    result: { checked: 1 },
  });
  const after = (await host.handle({ id: 5, method: "memoryTrace", params: { id } })) as {
    result: { references: { type: string; now: { text: string } }[] };
  };
  expect(after.result.references.find((r) => r.type === "pr")?.now.text).toBe("Now merged");
});
