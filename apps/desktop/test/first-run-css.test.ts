import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// First run's waiting buttons (Skip setup, Done, Not now, Summarize, Try again, Check again) are
// aria-disabled, never disabled, so focus stays on them; controls.module.css styles only
// :disabled, so first run's own stylesheet must make them look and act disabled.
describe("first run: buttons that wait look disabled", () => {
  const css = readFileSync(
    fileURLToPath(new URL("../src/renderer/src/first-run/FirstRun.module.css", import.meta.url)),
    "utf8",
  );
  const rulesFor = (pattern: RegExp) =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((m) => pattern.test(m[1] ?? ""))
      .map((m) => m[2] ?? "")
      .join("\n");

  it("a waiting button is muted, with no hover and no press", () => {
    const body = rulesFor(/\.card button\[aria-disabled="true"\]/);
    expect(body).toMatch(/color:\s*var\(--muted\)/);
    expect(body).toMatch(/cursor:\s*default/);
    expect(body).toMatch(/transform:\s*none/);
  });

  it("a waiting primary button loses its white fill", () => {
    expect(rulesFor(/\.card button\[data-primary\]\[aria-disabled="true"\]/)).toMatch(
      /background:\s*var\(--raised\)/,
    );
  });
});
