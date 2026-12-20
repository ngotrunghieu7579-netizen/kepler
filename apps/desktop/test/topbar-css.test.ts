import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../src/renderer/src/${path}`, import.meta.url)), "utf8");

describe("desktop caption regions", () => {
  it("reserves native window buttons and excludes interactive header controls from drag", () => {
    const shell = read("shell/Shell.module.css");
    expect(shell).toContain("env(titlebar-area-width");
    expect(shell).toMatch(/\[data-caption\]\s*\{[^}]*padding-right:[^;]*var\(--caption-space\)/);
    expect(shell).toMatch(/\[data-drag\][^{]*\[data-caption\][^{]*\{[^}]*-webkit-app-region: drag/);
    expect(shell).toMatch(
      /\[data-window-grip\][^{]*button[^{]*input[^{]*\{[^}]*-webkit-app-region: no-drag/,
    );
    expect(read("shell/TopBar.tsx")).toContain("data-window-grip");
    expect(read("sheets/ProjectPage.tsx")).toContain("data-caption");
  });
  it("truncates the project breadcrumb without moving the actions", () => {
    const project = read("sheets/ProjectPage.module.css");
    expect(project).toMatch(/\.crumb\s*\{[^}]*text-overflow:\s*ellipsis/);
    expect(project).toMatch(/\.crumb,\s*\.words\s*\{[^}]*min-width:\s*0/);
  });
});
