import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

test("Skill sync copies on demand, follows edits automatically and stops", async () => {
  const box = makeSandbox();
  try {
    const codex = join(box.root, "codex-home", "skills", "review");
    const claude = join(box.root, "claude-home", "skills", "review");
    const shared = join(box.root, "agents-home", ".agents", "skills", "review");
    mkdirSync(join(codex, "scripts"), { recursive: true });
    writeFileSync(
      join(codex, "SKILL.md"),
      "---\nname: review\ndescription: Review changes\n---\nReview",
    );
    const script = (root: string) => join(root, "scripts", "review.js");
    writeFileSync(script(codex), "first");
    const app = await _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [desktop],
      env: box.env,
    });
    try {
      const page = await app.firstWindow();
      const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
      await page.getByRole("button", { name: /^Skills\b/ }).click();
      await expect(page.getByRole("tab", { name: "Overview" })).toBeVisible();
      await click("Skill sync · off");
      await click("Turn on");
      await expect(page.getByRole("button", { name: "Sync now" })).toBeEnabled();
      expect(existsSync(claude)).toBe(false);
      await click("Sync now");
      await expect(page.getByRole("status").filter({ hasText: "2 folders updated" })).toBeVisible();
      for (const root of [claude, shared]) expect(readFileSync(script(root), "utf8")).toBe("first");
      writeFileSync(script(claude), "second");
      await page.getByLabel("Sync automatically").click();
      await expect(page.getByLabel("Sync automatically")).toBeChecked();
      await expect.poll(() => readFileSync(script(codex), "utf8")).toBe("second");
      await click("Done");
      writeFileSync(script(shared), "third");
      await expect
        .poll(() => readFileSync(script(claude), "utf8"), { timeout: 45000 })
        .toBe("third");
      await click("Skill sync · automatic");
      await click("Turn off");
      await expect(page.getByRole("button", { name: "Turn on" })).toBeVisible();
      writeFileSync(script(shared), "fourth");
      await page.waitForTimeout(32000);
      expect(readFileSync(script(codex), "utf8")).toBe("third");
    } finally {
      await app.close();
    }
  } finally {
    box.remove();
  }
});
