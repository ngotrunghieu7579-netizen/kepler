// Projects-first navigation in Electron, with a temporary store and agent homes.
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

test("project workspace, knowledge, sessions, handoffs and icon choices", async () => {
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

  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav.getByText("More", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "All projects" })).toBeVisible();
  await nav.getByRole("button", { name: /^Kepler/ }).click();
  const tabs = page.getByRole("tablist", { name: "Project" });
  await expect(tabs.getByRole("tab")).toHaveCount(7);
  await expect(tabs.getByRole("tab", { name: "Overview", selected: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Project knowledge/ })).toBeVisible();
  const favorite = page.getByRole("button", { name: "Favorite project" });
  await favorite.click();
  await expect(nav.getByRole("button", { name: "Favorites", exact: true })).toBeVisible();
  await favorite.click();
  await nav.getByRole("button", { name: "Go to Knowledge in Kepler" }).click();
  await expect(tabs.getByRole("tab", { name: "Knowledge", selected: true })).toBeVisible();
  await tabs.getByRole("tab", { name: "Overview" }).click();
  await shot("1-overview");
  await nav.getByRole("button", { name: /^Kepler/ }).click({ button: "right" });
  const projectMenu = page.getByRole("menu", { name: "Actions for Kepler" });
  await expect(projectMenu.getByRole("menuitem", { name: "Project settings" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(nav.getByRole("button", { name: "Actions for Kepler" })).toBeFocused();
  await tabs.getByRole("tab", { name: "Knowledge" }).click();
  await expect(page.getByRole("heading", { name: /Storage/ })).toBeVisible();
  // The same decision is listed under a second topic without duplicating it in All.
  const topicRail = page.getByRole("navigation", { name: "Knowledge topics" });
  const chooseFilter = async (group: string, value: string) => {
    await page.getByRole("button", { name: "Knowledge filters" }).click();
    await page.getByRole("menuitem", { name: group, exact: true }).click();
    await page.getByRole("menuitemradio", { name: value, exact: true }).click();
  };
  const trigger = page.getByRole("button", { name: "Knowledge filters" });
  await trigger.click();
  await page.getByRole("textbox", { name: "Add filter" }).fill("typ");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("menuitemradio", { name: "All types" })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("menuitem", { name: "Type", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  const renderer = topicRail.getByRole("button", { name: /Renderer/ });
  if (await renderer.isVisible()) await renderer.click();
  else await chooseFilter("Topic", "Renderer");
  const listRow = page.getByRole("button", { name: /Reduced motion is respected/ }).first();
  await listRow.click();
  await expect(page.getByRole("tabpanel").getByText("Also in", { exact: true })).toBeVisible();
  await listRow.click({ button: "right" });
  await expect(page.getByRole("button", { name: "Copy title" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Copy title" })).toHaveCount(0);
  if (await renderer.isVisible())
    await topicRail.getByRole("button", { name: /All knowledge/ }).click();
  else await chooseFilter("Topic", "All topics");
  const preview = page.getByRole("button", { name: "Preview pane" });
  if (await preview.isVisible()) {
    await preview.click();
    await expect(page.getByRole("button", { name: "Expand", exact: true })).toHaveCount(0);
    await preview.click();
    await expect(page.getByRole("button", { name: "Expand", exact: true })).toBeVisible();
  }
  await chooseFilter("Type", "Decision");
  await expect(page.getByRole("button", { name: "Knowledge filters" })).toBeFocused();
  await page.getByRole("searchbox", { name: "Search knowledge" }).fill("SQLite");
  await page.getByRole("button", { name: /Backups use the SQLite backup API/ }).click();
  await expect(page.getByRole("tabpanel")).toContainText("Never VACUUM INTO");
  await page.getByRole("button", { name: "Open memory" }).click();
  await expect(page.locator("[data-reading-panel]")).toContainText("Never VACUUM INTO");
  const reader = page.locator("[data-reading-panel]");
  await expect(reader).toHaveCSS("transform", "none");
  await expect(reader.getByRole("button", { name: "Close", exact: true })).toBeInViewport({
    ratio: 1,
  });
  await shot("2-reader");
  await page.keyboard.press("Escape");
  await nav.getByRole("button", { name: /^Garden/ }).click();
  await expect(tabs.getByRole("tab", { name: "Overview", selected: true })).toBeVisible();
  await nav.getByRole("button", { name: /^Kepler/ }).click();
  await expect(tabs.getByRole("tab", { name: "Knowledge", selected: true })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Search knowledge" })).toHaveValue("SQLite");
  const settingsButton = nav.getByRole("button", { name: "Settings", exact: true });
  await settingsButton.click();
  const modal = page.getByRole("dialog", { name: "Settings" });
  await modal.getByRole("searchbox", { name: "Search settings" }).fill("backup");
  await page.keyboard.press("Enter");
  await expect(modal.getByRole("heading", { name: "Backup", level: 2 })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settingsButton).toBeFocused();
  await expect(tabs.getByRole("tab", { name: "Knowledge", selected: true })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Search knowledge" })).toHaveValue("SQLite");
  await tabs.getByRole("tab", { name: "Sessions" }).click();
  await page
    .getByRole("tabpanel")
    .getByRole("button", { name: /Settings sheet layout/ })
    .click();
  await expect(page.getByText("What it knew")).toBeVisible();
  await page.getByRole("button", { name: "Expand", exact: true }).click();
  await page.getByRole("button", { name: "Back to list" }).click();
  await expect(tabs.getByRole("tab", { name: "Sessions", selected: true })).toBeVisible();
  for (const name of ["Code", "Skills", "Handoffs"]) {
    await tabs.getByRole("tab", { name, exact: true }).click();
    await expect(tabs.getByRole("tab", { name, selected: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "New handoff", exact: true }).click();
  await page.getByLabel("Title", { exact: true }).fill("Check navigation");
  await page.getByLabel("Objective", { exact: true }).fill("Verify project scope.");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("heading", { name: "Check navigation" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Handoff progress" })).toContainText(
    "Waiting for an agent",
  );
  await shot("3-handoff");
  await expect(page.getByRole("button", { name: /Check navigation/ })).toBeVisible();
  await expect(tabs.getByRole("tab", { name: "Handoffs", selected: true })).toBeVisible();
  await expect(
    page.getByRole("tabpanel").getByRole("heading", { name: "Check navigation" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Project settings" }).click();
  await expect(page.getByRole("button", { name: "Archive project" })).toBeVisible();
  await expect(page.getByText("Orbit colour")).toHaveCount(0);
  await expect(
    page.getByRole("group", { name: "Briefing scope" }).locator("[data-project-icon]"),
  ).toHaveCount(2);
  await tabs.getByRole("tab", { name: "Docs" }).click();
  await expect(page.getByRole("button", { name: "New document" })).toBeVisible();
  await nav.getByRole("button", { name: "All projects" }).click();
  await page.getByRole("button", { name: "New project" }).click();
  const form = page.getByRole("form", { name: "New project" });
  await form.getByRole("textbox", { name: "Name", exact: true }).fill("Atlas");
  await form.getByRole("button", { name: "Choose project icon and colour" }).click();
  const colours = page.getByRole("group", { name: "Colour" }).getByRole("button");
  expect(
    await colours.evaluateAll((buttons) => buttons.map((b) => getComputedStyle(b).color)),
  ).toEqual([
    "rgb(228, 98, 99)",
    "rgb(231, 117, 70)",
    "rgb(240, 169, 49)",
    "rgb(97, 163, 79)",
    "rgb(73, 169, 141)",
    "rgb(94, 156, 221)",
    "rgb(141, 130, 214)",
    "rgb(217, 100, 144)",
    "rgb(164, 164, 164)",
  ]);
  await page.getByRole("button", { name: "Yellow" }).click();
  const searchIcon = page.getByRole("searchbox", { name: "Search icons" });
  await searchIcon.fill("book");
  await searchIcon.press("ArrowDown");
  await expect(page.getByRole("button", { name: "book", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await form.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Atlas" })).toBeVisible();
  const icon = nav.getByRole("button", { name: "Change the icon of Atlas" });
  await expect(icon.locator("[data-project-icon=book]")).toHaveCSS("color", "rgb(240, 169, 49)");
  await icon.click();
  await page.getByRole("button", { name: "No colour" }).click();
  await expect(icon.locator("[data-project-icon=book]")).toHaveCSS("color", "rgb(164, 164, 164)");
  await shot("4-picker");
  expect(errors).toEqual([]);
});

test("shortcuts can interrupt motion without leaving focus in a closing surface", async () => {
  box = makeSandbox();
  await seed(KEPLER_JS, box.env);
  app = await _electron.launch({ executablePath: ELECTRON, args: [APP_DIR], env: box.env });
  const page = await app.firstWindow();
  await expect(page.getByRole("heading", { name: "All projects" })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: /^Kepler/ })
    .click();
  const tabs = page.getByRole("tablist", { name: "Project" });
  const settings = page.getByRole("dialog", { name: "Settings" });
  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    await page.emulateMedia({ reducedMotion });
    await tabs.getByRole("tab", { name: "Overview" }).focus();
    for (const key of ["ArrowRight", "ArrowRight", "ArrowLeft", "ArrowRight"]) {
      await page.keyboard.press(key);
    }
    await expect(tabs.getByRole("tab", { name: "Knowledge", selected: true })).toBeFocused();
    if (reducedMotion === "reduce") {
      await expect(tabs.locator("[data-selection-glide]:not([hidden])")).toHaveCount(0);
    }
    await page.keyboard.press("Home");
    await page.keyboard.press("Control+,");
    await expect(settings.getByRole("main")).toBeFocused();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+,");
    await expect(settings.getByRole("main")).toBeFocused();
    await page.keyboard.press("Control+k");
    await expect(page.getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+n");
    await expect(
      page.getByRole("main", { name: "New memory" }).getByRole("textbox").first(),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(tabs).toBeVisible();
  }
});
