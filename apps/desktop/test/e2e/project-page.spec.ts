// The project page's four tabs in the built app (`pnpm build` first), on a temporary, seeded data
// folder: Overview's totals and chart, Memories filtered and opened in the reading panel, the
// Sessions timeline, and Settings. Run: `pnpm --filter @kepler/desktop test:e2e`.
// Set KEPLER_SHOTS=<dir> to keep screenshots.
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, expect, test } from "@playwright/test";
import { makeSandbox, type Sandbox, seed } from "./seed";

const APP_DIR = resolve(__dirname, "..", "..");
const KEPLER_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "kepler.js");
const ELECTRON = createRequire(__filename)("electron") as string;
const SHOTS = process.env.KEPLER_SHOTS;

let box: Sandbox | undefined;
let app: ElectronApplication | undefined;

test.afterEach(async () => {
  await app?.close().catch(() => {});
  app = undefined;
  box?.remove();
  box = undefined;
});

test("project page: overview, memories, sessions and settings tabs", async () => {
  box = makeSandbox();
  await seed(KEPLER_JS, box.env);
  app = await _electron.launch({ executablePath: ELECTRON, args: [APP_DIR], env: box.env });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on("console", (message) => {
    // The CSP meta tag's frame-ancestors warning is Chromium's, not ours (see documents.spec.ts).
    if (message.type() === "error" && !message.text().includes("frame-ancestors")) {
      errors.push(`console: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => errors.push(`page: ${error.message}`));
  const shot = async (name: string) => {
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `project-${name}.png`) });
  };

  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: "Projects" })
    .click();
  await page
    .getByRole("list", { name: "Projects" })
    .getByRole("button", { name: "Kepler", exact: true })
    .click();
  const system = page
    .getByRole("list", { name: "Projects" })
    .getByRole("button", { name: "Kepler", exact: true })
    .locator("svg[data-star]");
  await expect(system).toBeVisible();
  const moving = () =>
    system.evaluate((svg) =>
      svg.getAnimations({ subtree: true }).some((a) => a.playState === "running"),
    );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(moving).toBe(false);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(moving).toBe(true);
  await page.emulateMedia({ reducedMotion: null });
  await page.getByRole("button", { name: "Open project" }).click();
  await expect(page.getByRole("tablist", { name: "Project" })).toBeVisible();

  // Overview: totals, the chart (90 days by default), agents and kinds.
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    page.getByRole("group", { name: /memories added in the last 90 days/ }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Agents in this project" })).toBeVisible();
  await expect(page.getByRole("table").getByText("Claude Code")).toBeVisible();
  await shot("1-overview");
  const decisions = page.getByRole("button", { name: /^Decisions,/ });
  await decisions.focus();
  await expect(decisions).toHaveAttribute("data-on", "true");
  await expect(decisions.locator("circle")).toBeVisible();
  await decisions.press("Enter");
  await expect(page.getByRole("tab", { name: "Memories" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByRole("button", { name: /Decisions/, pressed: true })).toBeVisible();
  await page.getByRole("tab", { name: "Overview" }).click();
  await page.getByRole("button", { name: "7 days" }).click();
  await expect(page.getByRole("group", { name: /in the last 7 days, by day/ })).toBeVisible();
  await shot("2-overview-7-days");

  // Memories: search narrows the list; a row opens the reading panel.
  await page.getByRole("button", { name: /^View all memories/ }).click();
  await expect(page.getByRole("searchbox")).toBeVisible();
  await shot("3-memories");
  const first = page.getByRole("tabpanel").getByRole("listitem").first().getByRole("button");
  const title = (await first.locator('[class*="ellipsis"]').textContent()) ?? "";
  await page.getByRole("searchbox").fill(title.slice(0, 12));
  await expect(page.getByRole("tabpanel").getByText(/\d+ of \d+ match/)).toBeVisible();
  await first.click();
  await expect(page.getByRole("complementary").getByText(title).first()).toBeVisible();
  await shot("4-memory-open");
  await page.keyboard.press("Escape");

  await expect(page.getByRole("tab", { name: "Memories" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByRole("searchbox")).toHaveValue(title.slice(0, 12));
  // Sessions and Settings.
  await page.getByRole("tab", { name: "Sessions" }).click();
  await expect(
    page
      .getByRole("tabpanel")
      .getByText(/session/)
      .first(),
  ).toBeVisible();
  await shot("5-sessions");
  await page.getByRole("tab", { name: "Settings" }).click();
  await expect(page.getByRole("radiogroup", { name: "Ramp" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Archive project" })).toBeVisible();
  await expect(page.locator('main header svg[data-star="blue"]')).toBeVisible();
  const scope = page.getByRole("group", { name: "Briefing scope" });
  await expect(scope.locator("svg[data-star]")).toHaveCount(2);
  await shot("6-settings");

  // New projects use the same star slot and orbit colour before and after saving.
  await page.getByRole("button", { name: "All projects" }).click();
  await page.getByRole("button", { name: "New project" }).click();
  const form = page.getByRole("form", { name: "New project" });
  await form.getByRole("textbox", { name: "Name", exact: true }).fill("Atlas");
  await form.getByRole("radio", { name: "Moss" }).press("Space");
  const mark = 'svg[data-star="silver"][data-orbit="moss"]';
  await expect(form.locator(mark)).toBeVisible();
  await shot("7-create");
  await form.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Atlas" })).toBeVisible();
  await expect(page.locator(`main header ${mark}`)).toBeVisible();
  await page.getByRole("tab", { name: "Settings" }).click();
  await expect(page.getByRole("radio", { name: "Moss" })).toBeChecked();
  await page.getByRole("radio", { name: "Glacier" }).press("Space");
  await expect(
    page.locator('main header svg[data-star="silver"][data-orbit="glacier"]'),
  ).toBeVisible();

  expect(errors).toEqual([]);
});
