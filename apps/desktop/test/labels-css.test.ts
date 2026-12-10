import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("label type", () => {
  const css = readFileSync(
    fileURLToPath(new URL("../src/renderer/src/space/Labels.module.css", import.meta.url)),
    "utf8",
  );
  const rule = (name: string) =>
    css.match(new RegExp(String.raw`\.${name}\s*\{([^}]*)\}`))?.[1] ?? "";

  it("sets planet names in the app's type, and has no moon titles (they are in the hover card)", () => {
    expect(rule("planet")).toContain("var(--font-sans)");
    expect(rule("moon")).toBe("");
  });

  it("sets the hover card's title in the memory type", () => {
    const card = readFileSync(
      fileURLToPath(new URL("../src/renderer/src/space/HoverCard.module.css", import.meta.url)),
      "utf8",
    );
    const title = card.match(/\.title\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(title).toContain("var(--font-memory)");
    expect(title).toContain("var(--weight-memory-title)");
  });

  it("uses no all-caps", () => {
    expect(css).not.toMatch(/text-transform/);
  });
});
