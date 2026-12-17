// The milestone 3 smoke test: the built app (`pnpm build` first) on a temporary, seeded data
// folder, driven through its real window. Run: `pnpm --filter @kepler/desktop test:e2e`.
//
// The sandbox (seed.ts) keeps it away from everything real: its own KEPLER_DATA_DIR, Claude's
// folders redirected to temporary paths, a KEPLER_CLAUDE_BIN that points at nothing, and an empty
// fonts folder, so it passes without the proprietary fonts.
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
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    // Chromium reports the CSP meta tag's frame-ancestors at parse time on some runs. Not ours.
    if (message.text().includes("frame-ancestors")) return;
    const from = message.location().url;
    errors.push(`console: ${message.text()} [${from}]`);
  });
  page.on("pageerror", (error) => errors.push(`page: ${error.message}`));

  // It opens on the space (or on the List, where WebGL can't draw). The List holds the seeded
  // memories: 50, plus the two sessions' summaries, which are memories too.
  const dock = page.getByRole("navigation", { name: "Main" });
  const listButton = dock.getByRole("button", { name: "List, 52 memories" });
  await expect(listButton).toBeVisible();
  const memoriesHeading = page.getByRole("heading", { level: 1, name: "Memories" });
  if (!(await memoriesHeading.isVisible())) await listButton.click();
  await expect(memoriesHeading).toBeVisible();

  // A link is a real destination in the reader. Keep the project context in its name.
  const reader = page.getByRole("article", { name: "Memory" });
  await expect(
    reader.getByRole("button", { name: /Bún chả at lunch only.*Hanoi trip/ }),
  ).toBeVisible();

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
  const panel = page.locator("aside");
  await expect(panel.getByRole("heading", { name: COFFEE_TITLE })).toBeVisible();
  await panel.getByRole("button", { name: "Edit" }).click();
  const body = panel.locator("textarea");
  await body.fill(`${await body.inputValue()} Less ice since December.`);
  await panel.getByPlaceholder("Why (optional)").fill("Less ice now");
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel.getByText("Less ice since December.")).toBeVisible();
  await panel.getByRole("button", { name: "History" }).click();
  await expect(panel.getByRole("list", { name: "Versions" }).getByRole("listitem")).toHaveCount(2);

  // Each sheet from the dock.
  const open = async (label: string, heading: string) => {
    await dock.getByRole("button", { name: label }).click();
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  };
  await open("Sessions", "Sessions");
  await expect(page.getByText("Planning the Hanoi food list")).toBeVisible();
  // Changing sheets leaves the List reader.
  await expect(panel).toBeHidden();
  // Grab a divider away from its centre. Its guide is monochrome and its grip stays short.
  const splitter = page.getByRole("separator", { name: "Resize the session list" });
  await expect(splitter).toHaveAttribute("aria-valuenow", "400");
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
    "rgb(81, 83, 89)",
  );
  await page.mouse.move(x - 32, y, { steps: 3 });
  await page.mouse.up();
  await expect(splitter).toHaveAttribute("aria-valuenow", String(original - 32));
  await splitter.press("ArrowRight");
  await expect(splitter).toHaveAttribute("aria-valuenow", String(original - 16));
  await open("Projects", "Projects");
  await expect(
    page
      .getByRole("list", { name: "Projects" })
      .getByRole("button", { name: "Hanoi trip", exact: true }),
  ).toBeVisible();
  await open("Sessions", "Sessions");
  await expect(splitter).toHaveAttribute("aria-valuenow", String(original - 16));
  await splitter.dblclick();
  await expect(splitter).toHaveAttribute("aria-valuenow", String(original));
  await open("List", "Memories");
  await open("Settings", "Settings");

  // Dark only: there is no Appearance setting, and the void is near-black whatever Windows is set to.
  await expect(page.getByRole("group", { name: "Appearance" })).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--void").trim().toLowerCase(),
    ),
  ).toBe("#08090a");

  await app.close();
  app = undefined;
  expect(errors).toEqual([]);
});
