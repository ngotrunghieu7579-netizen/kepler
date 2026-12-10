import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Metafile {
  outputs: Record<
    string,
    {
      inputs: Record<string, unknown>;
      imports: { path: string; kind: string; external?: boolean }[];
    }
  >;
}

const meta = JSON.parse(
  readFileSync(new URL("../dist/metafile-esm.json", import.meta.url), "utf8"),
) as Metafile;

/** Everything a chunk loads before it runs: its static imports, followed through other chunks. */
function staticClosure(start: string): { inputs: Set<string>; externals: Set<string> } {
  const inputs = new Set<string>();
  const externals = new Set<string>();
  const seen = new Set<string>();
  const queue = [start];
  while (queue.length > 0) {
    const out = queue.pop() as string;
    if (seen.has(out)) continue;
    seen.add(out);
    const entry = meta.outputs[out];
    if (!entry) continue;
    for (const input of Object.keys(entry.inputs)) inputs.add(input);
    for (const imp of entry.imports) {
      if (imp.kind !== "import-statement") continue;
      if (imp.external) externals.add(imp.path);
      else queue.push(imp.path);
    }
  }
  return { inputs, externals };
}

const HEAVY = /@huggingface\/transformers|onnxruntime|sharp/;

describe("hook fast path (blueprint §4)", () => {
  const hookChunk = Object.keys(meta.outputs).find(
    (out) =>
      out.endsWith(".js") && "src/hook/session-start.ts" in (meta.outputs[out]?.inputs ?? {}),
  );

  it("builds the session-start hook into its own chunk", () => {
    expect(hookChunk).toBeDefined();
  });

  it("never loads the MCP SDK, zod or ops/", () => {
    const { inputs, externals } = staticClosure(hookChunk as string);
    expect(inputs).toContain("src/hook/session-start.ts");
    expect([...externals].filter((e) => /zod|@modelcontextprotocol/.test(e))).toEqual([]);
    expect([...inputs].filter((i) => /src\/(ops|mcp)\//.test(i))).toEqual([]);
  });

  it("loads only the job queue's producer side, never the worker, the kick or the model code", () => {
    const { inputs } = staticClosure(hookChunk as string);
    expect(inputs).toContain("src/jobs/queue.ts");
    expect(inputs).toContain("src/db/session-writes.ts");
    expect(inputs).toContain("src/db/project-guess.ts");
    const loaded = [...inputs].filter((i) =>
      /src\/(jobs\/(worker|kick|lease)|capture|summarize)/.test(i),
    );
    expect(loaded).toEqual([]);
  });

  it("never statically reaches transformers, onnxruntime-node or sharp", () => {
    const { inputs, externals } = staticClosure(hookChunk as string);
    expect([...externals].filter((e) => HEAVY.test(e))).toEqual([]);
    expect([...inputs].filter((i) => /src\/embed\//.test(i))).toEqual([]);
  });
});

describe("session-end hook fast path", () => {
  const endChunk = Object.keys(meta.outputs).find(
    (out) => out.endsWith(".js") && "src/hook/session-end.ts" in (meta.outputs[out]?.inputs ?? {}),
  );

  it("builds into a chunk the kepler entry can load on its own", () => {
    expect(endChunk).toBeDefined();
  });

  it("never loads the MCP SDK, zod, ops/, mcp/, the worker side or the model code", () => {
    const { inputs, externals } = staticClosure(endChunk as string);
    expect(inputs).toContain("src/hook/session-end.ts");
    expect(inputs).toContain("src/db/session-writes.ts");
    expect(inputs).toContain("src/jobs/queue.ts");
    expect([...externals].filter((e) => /zod|@modelcontextprotocol|keyring/.test(e))).toEqual([]);
    expect([...externals].filter((e) => HEAVY.test(e))).toEqual([]);
    const loaded = [...inputs].filter((i) =>
      /src\/(ops|mcp|embed|jobs\/(worker|kick|lease)|capture|summarize)/.test(i),
    );
    expect(loaded).toEqual([]);
  });
});

describe("back-end host entry (final review)", () => {
  it("doesn't load the keyring at start-up, so a keyring failure can't take the host down", () => {
    const { externals } = staticClosure("dist/host.js");
    expect(externals.size).toBeGreaterThan(0);
    expect([...externals].filter((e) => e.includes("keyring"))).toEqual([]);
  });

  it("never statically reaches transformers, onnxruntime-node or sharp", () => {
    const { externals } = staticClosure("dist/host.js");
    expect([...externals].filter((e) => HEAVY.test(e))).toEqual([]);
  });
});
