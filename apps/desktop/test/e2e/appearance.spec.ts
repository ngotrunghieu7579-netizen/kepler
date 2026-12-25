import { createRequire } from "node:module";
import { resolve } from "node:path";
import { _electron, type ElectronApplication, expect, test } from "@playwright/test";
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
  const open = async () => {
    await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    await page.getByRole("button", { name: "Appearance", exact: true }).click();
  };
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  await expect(page.getByRole("button", { name: "Search everything" })).toHaveAttribute(
    "aria-keyshortcuts",
    `${mod}+K`,
  );
  await page.keyboard.press(`${mod}+,`);
  await page.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(root).toHaveAttribute("data-theme", "dark");
  const theme = page.getByLabel("Interface theme");
  await theme.selectOption("system");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root).toHaveAttribute("data-theme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(root).toHaveAttribute("data-theme", "dark");
  await theme.selectOption("light");
  await expect(root).toHaveAttribute("data-theme", "light");
  const pointer = page.getByRole("switch", { name: "Use pointer cursors" });
  await pointer.click();
  const plus = page.getByRole("button", { name: "Zoom in" });
  await expect(plus).toHaveCSS("cursor", "default");
  await plus.click();
  const zoom = () =>
    app?.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.webContents.getZoomFactor(),
    );
  await expect.poll(zoom).toBeCloseTo(1.1);
  await page.mouse.wheel(0, 100);
  await expect.poll(zoom).toBeCloseTo(1.1);
  await page.keyboard.down(mod);
  await page.mouse.wheel(0, -100);
  await page.keyboard.up(mod);
  await expect.poll(zoom).toBeCloseTo(1.2);
  await page.reload();
  await open();
  await expect(root).toHaveAttribute("data-theme", "light");
  await expect(pointer).not.toBeChecked();
  await expect.poll(zoom).toBeCloseTo(1.2);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(820, 560));
  for (let i = 0; i < 3; i++) await page.keyboard.press("Control+=");
  await expect(plus).toBeDisabled();
  await expect(plus).toBeInViewport();
  await expect(page.getByRole("button", { name: "Appearance", exact: true })).toBeInViewport();
  await page.getByRole("button", { name: "Zoom out" }).click();
  await expect.poll(zoom).toBeCloseTo(1.4);
  await page.keyboard.press("Control+0");
  await expect.poll(zoom).toBeCloseTo(1);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1260, 820));
  await page.keyboard.press("Control+-");
  await expect.poll(zoom).toBeCloseTo(0.9);
  await app.close();
  app = await _electron.launch({ executablePath: ELECTRON, args: [APP_DIR], env: box.env });
  page = await app.firstWindow();
  await open();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect.poll(zoom).toBeCloseTo(0.9);
});
