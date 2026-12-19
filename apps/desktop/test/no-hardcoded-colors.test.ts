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

it("reserves colour for identity, actions and named states", () => {
  const css = readFileSync(join(RENDERER, "tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  expect(css).toContain("--void: #000000;");
  expect(css).toContain("--brand-claude: #d97757;");
  expect(css).toContain("--ramp-sage-icon: #61a34f;");
  expect(css).toContain("--dev-merged: #bc99fa;");
  const neutral = css.replace(
    /--(?:brand-[\w-]+|ramp-[\w-]+-icon|dev-(?:positive|negative|merged)|accent(?:-strong|-line|-tint)?|primary(?:-hover)?|danger(?:-hover)?|workflow-(?:active|complete)|success|conflict-attention|failure(?:-text|-line|-fill)?):[^;]+;/g,
    "",
  );
  for (const [literal, hex, rgb] of neutral.matchAll(/#([a-f\d]{6})\b|rgba?\(([^)]+)\)/gi)) {
    const channels = hex
      ? hex.match(/../g)
      : rgb
          ?.split(",")
          .slice(0, 3)
          .map((v) => v.trim());
    expect(new Set(channels).size, literal).toBe(1);
  }
});
