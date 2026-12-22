import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const dist = resolve(import.meta.dirname, "../dist");
const metafile = resolve(dist, "metafile-esm.json");

// The SDKs are bundled, so a package that only works unbundled would fail in the installed app alone.
describe.skipIf(!existsSync(metafile))("the AI SDKs in the built back end", () => {
  type Output = { entryPoint?: string; imports: { path: string; kind: string }[] };
  const outputs = (): Record<string, Output> =>
    existsSync(metafile) ? JSON.parse(readFileSync(metafile, "utf8")).outputs : {};

  it.each([
    ["@anthropic-ai/sdk", "default"],
    ["openai", "default"],
    ["@google/genai", "GoogleGenAI"],
  ])("%s loads and makes a client", (name, exported) => {
    const chunk = Object.entries(outputs()).find(([, o]) =>
      new RegExp(`node_modules/${name}/(dist/node/)?index\\.mjs$`).test(o.entryPoint ?? ""),
    );
    expect(chunk, `${name} has its own chunk`).toBeDefined();
    const url = pathToFileURL(resolve(dist, "..", (chunk as [string, Output])[0])).href;
    const run = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(url)}); new m[${JSON.stringify(exported)}]({ apiKey: "x" }); console.log("ok");`,
      ],
      { encoding: "utf8", windowsHide: true },
    );
    expect(run.stderr).toBe("");
    expect(run.stdout.trim()).toBe("ok");
  });
});
