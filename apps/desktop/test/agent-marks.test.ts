import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CLAUDE_PATH, OPENAI_PATH } from "../src/renderer/src/components/brand/marks";

const pathIn = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(`../src/renderer/src/components/brand/${name}.svg`, import.meta.url)),
    "utf8",
  ).match(/<path d="([^"]+)"/)?.[1];

describe("agent marks", () => {
  it("draw exactly the paths in the official SVG files", () => {
    expect(CLAUDE_PATH).toBe(pathIn("claude"));
    expect(OPENAI_PATH).toBe(pathIn("openai"));
  });
});
