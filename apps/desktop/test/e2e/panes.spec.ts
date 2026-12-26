// Every pane beside another can be dragged wider and narrower, and closed and reopened (issue 32).
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { _electron, expect, type Page, test } from "@playwright/test";
import { choose } from "./native-ui";
import { call, connect, makeSandbox, seed } from "./seed";

const desktop = resolve(__dirname, "../..");
const cli = resolve(desktop, "../../packages/backend/dist/kepler.js");

/** Drags the edge by `dx` and gives how far it moved. */
async function drag(page: Page, label: string, dx: number): Promise<number> {
  const edge = page.getByRole("separator", { name: label });
  await expect(edge).toBeVisible();
  // A page slides a few pixels as it arrives.
  await page.waitForTimeout(400);
  const from = await edge.boundingBox();
  if (!from) throw new Error(`${label} is not on screen`);
  const x = from.x + from.width / 2;
  const y = from.y + from.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 4 });
  await page.mouse.up();
  const to = await edge.boundingBox();
  return Math.round((to?.x ?? 0) - from.x);
}

/** Both ways, at the window's default size. */
async function dragsBothWays(page: Page, label: string, by = 30) {
  expect(await drag(page, label, -by), `${label}, left`).toBeCloseTo(-by, -1);
  expect(await drag(page, label, by), `${label}, right`).toBeCloseTo(by, -1);
}

test("panes resize, close and stay as they were left", async () => {
  const box = makeSandbox();
  try {
    await seed(cli, box.env);
    const agent = await connect(cli, box.env, "claude-code");
    try {
      await call(agent, "handoff_create", {
        project: "Kepler",
        title: "Finish the importer",
        objective: "Accept files from the old version",
        tasks: [{ text: "Read the old format" }],
      });
    } finally {
      await agent.close();
    }
    const doc = join(box.dataDir, "projects", "kepler", "Plans", "Launch.md");
    mkdirSync(dirname(doc), { recursive: true });
    writeFileSync(doc, "# Launch\n\nSteps.\n");
    for (const name of ["release-check", "review"]) {
      const folder = join(box.root, "codex-home", "skills", name);
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, "SKILL.md"),
        `---\nname: ${name}\ndescription: About ${name}\n---\nText of ${name}.\n`,
      );
    }
    execFileSync(process.execPath, [cli, "skills", "sync"], { env: box.env });

    const launch = () =>
      _electron.launch({
        executablePath: createRequire(__filename)("electron") as string,
        args: [desktop],
        env: box.env,
      });
    let app = await launch();
    try {
      let page = await app.firstWindow();
      let nav = page.getByRole("navigation", { name: "Main" });
      const toggle = (name: string) => page.getByRole("button", { name, exact: true });

      await test.step("Skills", async () => {
        await nav.getByRole("button", { name: /^Skills\b/ }).click();
        const skill = page.getByRole("article", { name: "Skill" });
        await expect(skill).toBeVisible();
        await dragsBothWays(page, "Resize the places");
        // From its narrowest, so there is room each way.
        await drag(page, "Resize the skill list", -400);
        expect(await drag(page, "Resize the skill list", 60)).toBeCloseTo(60, -1);
        await toggle("Skill preview").click();
        await expect(skill).toHaveCount(0);
        // Closed, a skill opens over the list, and Esc comes back to it.
        await page.getByRole("option", { name: /^review/ }).click();
        await expect(skill.getByRole("heading", { name: "review" })).toBeVisible();
        await expect(toggle("Back to skills")).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(skill).toHaveCount(0);
        await expect(page.getByRole("option", { name: /^review/ })).toBeFocused();
      });

      await test.step("Sessions", async () => {
        await nav.getByRole("button", { name: /^Sessions\b/ }).click();
        await dragsBothWays(page, "Resize the session list");
        await toggle("Session preview").click();
        await expect(page.locator("[data-reading-pane]")).toBeHidden();
        await toggle("Session preview").click();
        await expect(page.locator("[data-reading-pane]")).toBeVisible();
      });

      const tab = (name: string) =>
        page.getByRole("tablist", { name: "Project" }).getByRole("tab", { name }).click();
      await nav.getByRole("button", { name: /^Kepler/ }).click();
      await test.step("Project resources", async () => {
        await dragsBothWays(page, "Resize the project resources");
        await toggle("Project resources").click();
        await expect(
          page.getByRole("separator", { name: "Resize the project resources" }),
        ).toHaveCount(0);
      });

      await test.step("Knowledge", async () => {
        await tab("Knowledge");
        const sections = page.getByRole("navigation", { name: "Knowledge sections" });
        await dragsBothWays(page, "Resize the sections", 20);
        await toggle("Sections list").click();
        await expect(sections).toBeHidden();
        await expect(page.getByRole("combobox", { name: "Knowledge section" })).toBeVisible();
        await page.getByRole("button", { name: "More", exact: true }).click();
        await choose(app, page, "All memories");
        const memory = page.getByRole("article", { name: "Memory" });
        await expect(memory).toBeVisible();
        await dragsBothWays(page, "Resize the record list");
        await toggle("Memory preview").click();
        await expect(memory).toBeHidden();
        await toggle("Memory preview").click();
        await expect(memory).toBeVisible();
      });

      await test.step("Handoffs", async () => {
        await tab("Handoffs");
        await dragsBothWays(page, "Resize handoffs list", 20);
        await toggle("Expand").click();
        await dragsBothWays(page, "Resize the handoff progress", 20);
        await page.keyboard.press("Escape");
      });

      await test.step("Documents", async () => {
        await tab("Docs");
        const tree = page.getByRole("navigation", { name: "Documents of this project" });
        await dragsBothWays(page, "Resize the documents list");
        await toggle("Documents list").click();
        await expect(tree).toBeHidden();
      });

      await test.step("New memory", async () => {
        await page.keyboard.press("Control+N");
        await dragsBothWays(page, "Resize the choices");
      });

      await app.close();
      app = await launch();
      page = await app.firstWindow();
      nav = page.getByRole("navigation", { name: "Main" });
      await nav.getByRole("button", { name: /^Skills\b/ }).click();
      await expect(page.getByRole("option", { name: /^review/ })).toBeVisible();
      await expect(page.getByRole("article", { name: "Skill" })).toHaveCount(0);
      await expect(toggle("Skill preview")).toHaveAttribute("aria-pressed", "false");
    } finally {
      await app.close();
    }
  } finally {
    box.remove();
  }
});
