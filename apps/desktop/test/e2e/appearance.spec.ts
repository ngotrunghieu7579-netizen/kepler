import { createRequire } from "node:module";
import { resolve } from "node:path";
import { _electron, type ElectronApplication, expect, test } from "@playwright/test";
import { panelPage } from "./native-ui";
import { makeSandbox, type Sandbox } from "./seed";

const APP_DIR = resolve(__dirname, "..", "..");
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

test("Appearance follows the system and remembers menu zoom", async () => {
  box = makeSandbox();
  app = await _electron.launch({ executablePath: ELECTRON, args: [APP_DIR], env: box.env });
  let page = await app.firstWindow();
  const root = page.locator("html");
  // Settings is a window of its own on a Mac; on Windows this is the page itself.
  let settings = page;
  const find = async (running: ElectronApplication) => {
    settings = await panelPage(running, page, "memento-settings");
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  };
  const open = async (running: ElectronApplication) => {
    await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    await find(running);
  };
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  await expect(page.getByRole("button", { name: "Search everything" })).toHaveAttribute(
    "aria-keyshortcuts",
    `${mod}+K`,
  );
  if (process.platform === "darwin") {
    // The toolbar can exist before the first AppKit control is attached to the window.
    await expect(page.getByLabel("Find a project")).toHaveAttribute("data-native-search", "group");
  }
  await page.keyboard.press(`${mod}+,`);
  await find(app);
  if (process.platform === "darwin")
    await expect(settings.getByLabel("Search settings")).toHaveAttribute(
      "data-native-search",
      "group",
    );
  await expect(root).toHaveAttribute("data-theme", "dark");
  const theme = () => settings.getByLabel("Interface theme");
  await theme().selectOption("system");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root).toHaveAttribute("data-theme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(root).toHaveAttribute("data-theme", "dark");
  await theme().selectOption("light");
  await expect(root).toHaveAttribute("data-theme", "light");
  const pointer = () => settings.getByRole("switch", { name: "Use pointer cursors" });
  await pointer().click();
  const plus = () => settings.getByRole("button", { name: "Zoom in" });
  await expect(plus()).toHaveCSS("cursor", "default");
  await plus().click();
  const zoom = () =>
    app?.evaluate(({ BrowserWindow }) => BrowserWindow.fromId(1)?.webContents.getZoomFactor());
  await expect.poll(zoom).toBeCloseTo(1.1);
  await page.mouse.wheel(0, 100);
  await expect.poll(zoom).toBeCloseTo(1.1);
  await page.keyboard.down(mod);
  await page.mouse.wheel(0, -100);
  await page.keyboard.up(mod);
  await expect.poll(zoom).toBeCloseTo(1.2);
  await page.reload();
  await open(app);
  await expect(root).toHaveAttribute("data-theme", "light");
  await expect(pointer()).not.toBeChecked();
  await expect.poll(zoom).toBeCloseTo(1.2);
  const resize = async (width: number, height: number) => {
    if (!app) return;
    for (const target of new Set([page, settings]))
      await (await app.browserWindow(target)).evaluate((w, [x, y]) => w.setSize(x, y), [
        width,
        height,
      ] as [number, number]);
  };
  await resize(820, 560);
  for (let i = 0; i < 3; i++) await page.keyboard.press("Control+=");
  await expect(plus()).toBeDisabled();
  await expect(plus()).toBeInViewport();
  await expect(settings.getByRole("button", { name: "Appearance", exact: true })).toBeInViewport();
  await settings.getByRole("button", { name: "Zoom out" }).click();
  await expect.poll(zoom).toBeCloseTo(1.4);
  await page.keyboard.press("Control+0");
  await expect.poll(zoom).toBeCloseTo(1);
  await resize(1260, 820);
  await page.keyboard.press("Control+-");
  await expect.poll(zoom).toBeCloseTo(0.9);
  await app.close();
  app = await _electron.launch({ executablePath: ELECTRON, args: [APP_DIR], env: box.env });
  page = await app.firstWindow();
  await open(app);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect.poll(zoom).toBeCloseTo(0.9);
});
