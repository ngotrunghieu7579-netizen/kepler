import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// First run's waiting buttons (Skip setup, Next, Show me around, Try again, Check again) are
// aria-disabled, never disabled, so focus stays on them; controls.module.css styles only
// :disabled, so first run's own stylesheet must make them look and act disabled, on the card and
// on the welcome alike. Its motion goes through the tokens, so reduced motion keeps fades only.
const css = readFileSync(
  fileURLToPath(new URL("../src/renderer/src/first-run/FirstRun.module.css", import.meta.url)),
  "utf8",
);
const rulesFor = (pattern: RegExp) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => pattern.test(m[1] ?? ""))
    .map((m) => m[2] ?? "")
    .join("\n");

describe("first run: buttons that wait look disabled", () => {
  for (const surface of ["card", "welcome"]) {
    it(`a waiting button on the ${surface} is muted, with no hover and no press`, () => {
      const body = rulesFor(new RegExp(`\\.${surface} button\\[aria-disabled="true"\\]`));
      expect(body).toMatch(/color:\s*var\(--muted\)/);
      expect(body).toMatch(/cursor:\s*default/);
      expect(body).toMatch(/transform:\s*none/);
    });

    it(`a waiting primary button on the ${surface} loses its white fill`, () => {
      expect(
        rulesFor(new RegExp(`\\.${surface} button\\[data-primary\\]\\[aria-disabled="true"\\]`)),
      ).toMatch(/background:\s*var\(--raised\)/);
    });
  }
});

describe("first run: motion", () => {
  it("the card's content slides by a distance that reduced motion takes out", () => {
    const keyframes = [...css.matchAll(/@keyframes from-(next|back)\s*\{[\s\S]*?\n\}/g)].map(
      (m) => m[0],
    );
    expect(keyframes).toHaveLength(2);
    for (const k of keyframes) expect(k).toMatch(/translateX\(calc\(-?14px \* var\(--motion\)\)\)/);
  });

  it("the card's height glides at --dur, cut with reduced motion (--motion 0)", () => {
    expect(rulesFor(/^\s*\.card\s*$/)).toMatch(
      /height calc\(var\(--dur\) \* var\(--motion\)\) var\(--ease\)/,
    );
  });

  it("completed steps use the primary action colour, separate from service status", () => {
    const card = readFileSync(
      fileURLToPath(
        new URL("../src/renderer/src/checklist/GetStarted.module.css", import.meta.url),
      ),
      "utf8",
    );
    expect(card).not.toMatch(/--success/);
    expect(card).toMatch(/\.item\[data-done\] \.mark \{[^}]*background: var\(--primary\)/);
  });

  it("the active beat's line opens by grid rows, and the switch is a real switch", () => {
    expect(rulesFor(/\.beatText\s*$/)).toMatch(/grid-template-rows:\s*0fr/);
    expect(rulesFor(/\.beat\[aria-current="step"\] \.beatText/)).toMatch(
      /grid-template-rows:\s*1fr/,
    );
    expect(rulesFor(/\.switch\[aria-checked="true"\]::after/)).toMatch(/translateX\(14px\)/);
  });
});
