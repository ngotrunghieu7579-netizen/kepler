// The milestone 3 smoke test: the built app (`pnpm build` first) on a temporary, seeded data
// folder, driven through its real window. Run: `pnpm --filter @kepler/desktop test:e2e`.
//
// The sandbox (seed.ts) keeps it away from everything real: its own KEPLER_DATA_DIR, Claude's
// folders redirected to temporary paths, a KEPLER_CLAUDE_BIN that points at nothing, and an empty
// fonts folder, so it passes without the proprietary fonts.
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, expect, test } from "@playwright/test";
import { COFFEE_TITLE, makeSandbox, type Sandbox, seed } from "./seed";

const APP_DIR = resolve(__dirname, "..", "..");
const KEPLER_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "kepler.js");
// From Node, the electron package's main export is the path to its executable.
const ELECTRON = createRequire(__filename)("electron") as string;

let box: Sandbox | undefined;
let app: ElectronApplication | undefined;

test.afterEach(async () => {
  await app?.close().catch(() => {});
  app = undefined;
  box?.remove();
  box = undefined;
});

test("search, edit with history, every sheet, dark mode, quit: no console errors", async () => {
  box = makeSandbox();
  expect(await seed(KEPLER_JS, box.env)).toEqual({ memories: 50, sessions: 2 });

  app = await _electron.launch({ executablePath: ELECTRON, args: [APP_DIR], env: box.env });
  const page = await app.firstWindow();
  await expect(page).toHaveTitle("Memento");
  const workspace = page.getByRole("button", { name: "Memento workspace" });
  await expect(workspace).toContainText("Memento");
  await expect(workspace.locator("svg").first()).toBeVisible();
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    // Chromium reports the CSP meta tag's frame-ancestors at parse time on some runs. Not ours.
    if (message.text().includes("frame-ancestors")) return;
    const from = message.location().url;
    errors.push(`console: ${message.text()} [${from}]`);
  });
  page.on("pageerror", (error) => errors.push(`page: ${error.message}`));

  // The seed has 50 notes plus two session summaries.
  const dock = page.getByRole("navigation", { name: "Main" });
  await expect(page.getByRole("heading", { name: "All projects", level: 1 })).toBeVisible();
  await expect(page.getByText("52 memories saved")).toBeVisible();
  // There is no global Memories page: memories are found by search, and read inside a project.
  await expect(dock.getByRole("button", { name: "Memories", exact: true })).toHaveCount(0);

  // Ctrl+K, a Vietnamese query, the hit. Keyword search works without the embedding model.
  await page.keyboard.press("Control+K");
  const palette = page.getByRole("dialog", { name: "Search everything" });
  await palette.getByRole("combobox").fill("cà phê");
  // Waits for this query's hit, so a previous query's result can't be the one opened.
  const hit = palette.getByRole("option", { name: new RegExp(COFFEE_TITLE) });
  await expect(hit).toBeVisible();
  await hit.click();
  await expect(palette).toBeHidden();

  // The reading panel: edit the body, save, and History shows two versions.
  const panel = page.locator("[data-reading-panel]");
  await expect(panel.getByRole("heading", { name: COFFEE_TITLE })).toBeVisible();
  await panel.getByRole("button", { name: "Edit" }).click();
  const body = panel.locator("textarea");
  await body.fill(`${await body.inputValue()} Less ice since December.`);
  await panel.getByPlaceholder("Why (optional)").fill("Less ice now");
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel.getByText("Less ice since December.")).toBeVisible();
  await panel.getByRole("button", { name: "History" }).click();
  await expect(panel.getByRole("list", { name: "Versions" }).getByRole("listitem")).toHaveCount(2);

  // Navigate directly from the sidebar with a reader open.
  const open = async (label: string, heading: string) => {
    await dock.getByRole("button", { name: label }).click();
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  };
  await open("Sessions", "Sessions");
  await expect(
    page.getByRole("tree", { name: "Sessions" }).getByText("Planning the Hanoi food list"),
  ).toBeVisible();
  // Close the memory reader to give Sessions the full workspace width.
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await expect(panel).toBeHidden();
  if (process.platform === "darwin") {
    const views = page.getByRole("tablist", { name: "Session views" });
    const plate = views.locator("[data-selection-glide]");
    const selected = views.getByRole("tab", { selected: true });
    await selected.focus();
    await page.keyboard.press("ArrowRight");
    await expect(selected).toBeFocused();
    await expect(plate).toBeHidden();
    const fill = await plate.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(fill).not.toBe("rgba(0, 0, 0, 0)");
    await expect(selected).toHaveCSS("background-color", fill);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.keyboard.press("ArrowLeft");
    await expect(selected).toBeFocused();
    await expect(plate).toHaveAttribute("hidden", "");
    await expect(selected).toHaveCSS("background-color", fill);
    await page.emulateMedia({ reducedMotion: null });
  }
  // Grab a divider away from its centre. Its guide is monochrome and its grip stays short.
  const splitter = page.getByRole("separator", { name: "Resize the session list" });
  await expect(splitter).toBeVisible();
  const paneWidth = await splitter.evaluate((el) => el.parentElement?.clientWidth ?? 0);
  await expect(splitter).toHaveAttribute("aria-valuenow", paneWidth <= 960 ? "320" : "400");
  await splitter.hover();
  const bounds = await splitter.boundingBox();
  if (!bounds) throw new Error("No session list divider");
  const original = Number(await splitter.getAttribute("aria-valuenow"));
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 3;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(splitter).toHaveAttribute("data-dragging", "");
  expect(await splitter.evaluate((el) => getComputedStyle(el, "::after").height)).toBe("24px");
  expect(await splitter.evaluate((el) => getComputedStyle(el, "::before").backgroundColor)).toBe(
    "rgb(98, 98, 98)",
  );
  await page.mouse.move(x - 32, y, { steps: 3 });
  await page.mouse.up();
  await expect(splitter).toHaveAttribute("aria-valuenow", String(original - 32));
  await splitter.press("ArrowRight");
  await expect(splitter).toHaveAttribute("aria-valuenow", String(original - 16));
  await page.keyboard.press("Control+k");
  await palette.getByRole("option", { name: /Manage projects/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
  await expect(
    page
      .getByRole("list", { name: "Projects" })
      .getByRole("button", { name: "Hanoi trip", exact: true }),
  ).toBeVisible();
  await open("Sessions", "Sessions");
  await expect(splitter).toHaveAttribute("aria-valuenow", String(original - 16));
  await splitter.dblclick();
  await expect(splitter).toHaveAttribute("aria-valuenow", String(original));
  await open("All projects", "All projects");
  await dock.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("main", { name: "Settings" })).toBeVisible();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings.getByRole("button", { name: "Close Settings" })).toBeVisible();
  await expect(dock).toHaveCount(0);
  const settingsDivider = settings.getByRole("separator", { name: "Resize the Settings index" });
  const startWidth = Number(await settingsDivider.getAttribute("aria-valuenow"));
  await settingsDivider.press("ArrowLeft");
  await expect(settingsDivider).toHaveAttribute("aria-valuenow", String(startWidth - 16));
  await settingsDivider.dblclick();
  await expect(settingsDivider).toHaveAttribute("aria-valuenow", String(startWidth));
  await settings.getByRole("button", { name: "Connected agents", exact: true }).click();
  await expect(
    settings.getByRole("button", { name: "Connected agents", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Connected agents" })).toBeVisible();
  await expect(settings.getByRole("navigation", { name: "Settings sections" })).toBeVisible();

  await settings.getByRole("searchbox", { name: "Search settings" }).fill("backup");
  await page.keyboard.press("Enter");
  await expect(settings.getByRole("heading", { name: "Backup", level: 2 })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "All projects", level: 1 })).toBeVisible();
  await expect(dock.getByRole("button", { name: "Settings", exact: true })).toBeFocused();

  // Dark only: there is no Appearance setting, and the void is near-black whatever Windows is set to.
  await expect(page.getByRole("group", { name: "Appearance" })).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--void").trim().toLowerCase(),
    ),
  ).toBe("#000000");

  await app.close();
  app = undefined;
  expect(errors).toEqual([]);
});

test("first run keeps the workspace inert and returns focus to search", async () => {
  box = makeSandbox();
  writeFileSync(
    join(box.dataDir, "config.json"),
    JSON.stringify({ onboarding: { checklistDismissed: true } }),
  );
  app = await _electron.launch({ executablePath: ELECTRON, args: [APP_DIR], env: box.env });
  const page = await app.firstWindow();
  const setup = page.getByRole("dialog");
  await expect(setup.getByRole("button", { name: "Get started" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);
  await setup.getByRole("button", { name: "Get started" }).click();
  await expect(setup.getByRole("button", { name: "Back" })).toBeVisible();
  await setup.getByRole("button", { name: "Skip setup" }).click();
  await expect(page.getByRole("heading", { name: "All projects", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Search everything" })).toBeFocused();
});
