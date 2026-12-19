import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, expect, test } from "@playwright/test";
import { makeSandbox } from "./seed";

const desktop = resolve(__dirname, "../..");
const cli = resolve(desktop, "../../packages/backend/dist/kepler.js");

test("Skills shares Codex installs, rescans and version history with the back end", async () => {
  const box = makeSandbox();
  try {
    const folder = join(box.root, "codex-home", "skills", "release-check");
    const file = join(folder, "SKILL.md");
    mkdirSync(folder, { recursive: true });
    const header = "---\nname: release-check\ndescription: Check a release\n---\n";
    writeFileSync(file, `${header}Check the build.\n`);
    const skills = (...args: string[]) =>
      execFileSync(process.execPath, [cli, "skills", ...args], { env: box.env, encoding: "utf8" });
    expect(skills("sync")).toContain("1 new skill");
    const app = await _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [desktop],
      env: box.env,
    });
    try {
      const page = await app.firstWindow();
      await page.getByRole("button", { name: /^Skills\b/ }).click();
      const reader = page.getByRole("article", { name: "Skill" });
      await reader.getByRole("tab", { name: "SKILL.md" }).click();
      await expect(reader).toContainText("Check the build.");
      await reader.getByRole("tab", { name: "Overview" }).click();
      await expect(reader).toContainText("Codex");
      const revised = `${header}Verify the installer.\n`;
      writeFileSync(file, revised);
      await page.getByRole("button", { name: "Rescan agent folders" }).click();
      await reader.getByRole("tab", { name: "Versions" }).click();
      const changes = reader.getByRole("figure", { name: "Changes" });
      await expect(changes).toContainText("Check the build.");
      await expect(changes).toContainText("Verify the installer.");
      expect(readFileSync(file, "utf8")).toBe(revised);
    } finally {
      await app.close();
    }
    expect(JSON.parse(skills("list", "--json"))).toMatchObject([{ name: "release-check" }]);
  } finally {
    box.remove();
  }
});
