import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Every color is a token. Only tokens.css may hold color values.
const RENDERER = fileURLToPath(new URL("../src/renderer/src/", import.meta.url));
const COLOR = /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\boklch\(/i;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );
}

describe("renderer colors", () => {
  const sources = files(RENDERER).filter(
    (f) => /\.(tsx?|css)$/.test(f) && !f.endsWith("tokens.css"),
  );

  it("has sources to check", () => {
    expect(sources.length).toBeGreaterThan(0);
  });

  it("uses only tokens outside tokens.css", () => {
    const offenders = sources.flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .map((line, i) => ({ where: `${f}:${i + 1}`, line }))
        .filter(({ line }) => COLOR.test(line)),
    );
    expect(offenders).toEqual([]);
  });
});
