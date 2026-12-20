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
      await expect(page.getByRole("status").filter({ hasText: "1 pending" })).toBeVisible();
      await click("Sync now");
      await expect(page.getByRole("status").filter({ hasText: "2 folders updated" })).toBeVisible();
      for (const root of [claude, shared]) expect(readFileSync(script(root), "utf8")).toBe("first");
      await click("Done");
      await expectAgentLogos(page);
      writeFileSync(script(claude), "second");
      const selected = page.locator('[role="option"][data-id][aria-selected="true"]');
      await expect(selected.getByTitle("Out of date in Codex")).toBeVisible({ timeout: 10000 });
      await expect(selected.getByTitle("Sync pending")).toBeVisible();
      expect(readFileSync(script(codex), "utf8")).toBe("first");
      await click("Skill sync · manual");
      await page.getByLabel("Sync automatically").click();
      await expect(page.getByLabel("Sync automatically")).toBeChecked();
      await expect.poll(() => readFileSync(script(codex), "utf8")).toBe("second");
      await click("Done");
      writeFileSync(script(shared), "third");
      await expect
        .poll(() => readFileSync(script(claude), "utf8"), { timeout: 45000 })
        .toBe("third");
      await expectAgentLogos(page);
      writeFileSync(script(claude), "different");
      writeFileSync(script(shared), "conflict");
      await expect(
        page.getByRole("article", { name: "Skill" }).getByText("Conflicting edits"),
      ).toBeVisible({ timeout: 10000 });
      await expect(selected.getByTitle("Synced across all three personal folders")).toHaveCount(0);
      expect(readFileSync(script(codex), "utf8")).toBe("third");
      await page.getByRole("button", { name: /Skill sync · automatic/ }).click();
      await expect(
        page.getByText("Different edits in multiple folders", { exact: false }),
      ).toBeVisible();
      await click("Turn off");
      await expect(page.getByRole("button", { name: "Turn on" })).toBeVisible();
      writeFileSync(script(shared), "fourth");
      writeFileSync(script(claude), "third");
      await page.waitForTimeout(32000);
      expect(readFileSync(script(codex), "utf8")).toBe("third");
    } finally {
      await app.close();
    }
  } finally {
    box.remove();
  }
});

test("Scheduled sync refreshes agent logos in the selected row and Overview when roots are new", async () => {
  const box = makeSandbox();
  try {
    const root = join(box.root, "codex-home", "skills");
    const seed = join(root, ".system", "starter");
    mkdirSync(seed, { recursive: true });
    writeFileSync(join(seed, "SKILL.md"), "---\nname: starter\ndescription: Starter\n---\nStart");
    const app = await _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [desktop],
      env: box.env,
    });
    try {
      const page = await app.firstWindow();
      await page.getByRole("button", { name: /^Skills\b/ }).click();
      // Wait for startup discovery. System skills stay local, so neither destination exists.
      await expect(page.getByRole("option", { name: /starter/i })).toBeVisible();
      await page.getByRole("button", { name: "Skill sync · off" }).click();
      await page.getByRole("button", { name: "Turn on" }).click();
      await page.getByLabel("Sync automatically").click();
      await expect(page.getByLabel("Sync automatically")).toBeChecked();
      await page.getByRole("button", { name: "Done", exact: true }).click();
      const folder = join(root, "review");
      mkdirSync(folder);
      writeFileSync(
        join(folder, "SKILL.md"),
        "---\nname: review\ndescription: Review changes\n---\nReview",
      );
      const row = page.locator('[role="option"][data-id]').filter({ hasText: "Review changes" });
      await row.click();
      await expect(row.getByTitle("Installed in Codex").locator("svg")).toBeVisible();
      await expect(row.getByTitle("Synced across all three personal folders")).toBeVisible({
        timeout: 10000,
      });
      const targets = [
        join(box.root, "claude-home", "skills"),
        join(box.root, "agents-home", ".agents", "skills"),
      ];
      // A watch event can complete the copy before the row is selected.
      await expect
        .poll(() => targets.every((dir) => existsSync(join(dir, "review", "SKILL.md"))), {
          timeout: 35000,
          intervals: [100],
        })
        .toBe(true);
      await expectAgentLogos(page);
    } finally {
      await app.close();
    }
  } finally {
    box.remove();
  }
});

async function expectAgentLogos(page: import("@playwright/test").Page) {
  const row = page
    .locator('[role="option"][data-id][aria-selected="true"]')
    .filter({ hasText: "Review changes" });
  const marks = row.locator('span[title^="Installed in "] svg');
  await expect(row.getByTitle("Synced across all three personal folders")).toBeVisible();
  await expect(
    page.getByRole("article", { name: "Skill" }).getByText("Synced", { exact: true }),
  ).toBeVisible();
  await Promise.all([
    expect(marks).toHaveCount(3, { timeout: 1800 }),
    ...["Codex", "Claude Code", "Shared folder"].map((agent) =>
      expect(
        page
          .getByRole("article", { name: "Skill" })
          .getByTitle(`Installed in ${agent}`, { exact: true })
          .locator("svg"),
      ).toBeVisible({
        timeout: 1800,
      }),
    ),
  ]);
}
