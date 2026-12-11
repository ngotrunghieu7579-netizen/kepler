import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Settings → Claude's focus targets are given focus by Kepler (after a run, a Disconnect, or when
// the control that had it went away). Each must show the 2 px white ring, or focus looks lost.
describe("Connect to Claude: focus rings", () => {
  const css = readFileSync(
    fileURLToPath(
      new URL("../src/renderer/src/sheets/settings/settings.module.css", import.meta.url),
    ),
    "utf8",
  );
  const rule = (selector: string) =>
    css.match(new RegExp(String.raw`(?:^|\n)${selector}\s*\{([^}]*)\}`))?.[1] ?? "";

  it("the section's last-resort target shows the ring, but not for a click inside the section", () => {
    expect(rule(String.raw`\.connect:focus-visible`)).toContain("2px solid var(--focus)");
    expect(rule(String.raw`\.connect:focus:not\(:focus-visible\)`)).toContain("outline: none");
  });

  it("a result line shows the ring", () => {
    expect(rule(String.raw`\.noteText:focus`)).toContain("2px solid var(--focus)");
  });
});
