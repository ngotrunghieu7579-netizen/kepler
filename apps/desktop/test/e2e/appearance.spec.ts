import { createRequire } from "node:module";
import { resolve } from "node:path";
import { _electron, type ElectronApplication, expect, type Locator, test } from "@playwright/test";
import { makeSandbox, type Sandbox } from "./seed";

const APP_DIR = resolve(__dirname, "..", "..");
// From Node, the electron package's main export is the path to its executable.
const ELECTRON = createRequire(__filename)("electron") as string;

let box: Sandbox | undefined;
let app: ElectronApplication | undefined;

function surfaceStyle(surface: Locator, layer?: string) {
  return surface.evaluate((el, layer) => {
    const style = getComputedStyle(el, layer);
    return {
      fill: style.backgroundColor,
      blur: style.backdropFilter,
      frame: style.boxShadow,
      corners: style.borderRadius,
    };
  }, layer);
}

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
  const sidebar = page.getByRole("navigation", { name: "Main" });
  const shortcuts = sidebar.locator("kbd");
  let searchStyle: Awaited<ReturnType<typeof surfaceStyle>> | undefined;
  if (process.platform === "darwin") {
    await expect(root).toHaveAttribute("data-platform", "darwin");
    await expect(shortcuts).toHaveText(["⌘ K", "⌘ N", "⌘ ,"]);
    await expect(shortcuts.first()).toHaveCSS("font-size", "14px");
    // The full-height sidebar uses the solid workspace surface, even with no dialog open.
    await expect(sidebar).toHaveCSS("backdrop-filter", "none");
    await expect(sidebar).toHaveCSS("box-shadow", "none");
    await expect(sidebar).toHaveCSS("background-color", /^rgb\(/);
    expect(await sidebar.evaluate((el) => getComputedStyle(el, "::before").content)).toBe("none");
    const active = sidebar.getByRole("button", { name: "All projects", exact: true });
    const highlight = sidebar.locator('[data-selection-glide="row"]');
    const activeStyle = await surfaceStyle(active);
    expect(activeStyle.frame).not.toBe("none");
    expect(await surfaceStyle(highlight)).toEqual(activeStyle);
    await expect(sidebar.getByRole("button", { name: "Sessions", exact: true })).toHaveCSS(
      "box-shadow",
      "none",
    );
    const workspace = sidebar.getByRole("button", { name: "Memento workspace" });
    await workspace.click();
    const menu = page.getByRole("menu", { name: "Memento workspace" });
    const menuStyle = await surfaceStyle(menu);
    await expect(sidebar).toHaveCSS("backdrop-filter", "none");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    // A closing flyout must release focus and Escape to its parent immediately.
    const filter = page.getByRole("button", { name: "Filter projects" });
    await filter.click();
    const group = page.getByRole("menuitem", { name: "Activity" });
    await group.focus();
    await page.keyboard.press("ArrowRight");
    const flyout = page.getByRole("menu", { name: "Activity" });
    await expect(flyout).toBeVisible();
    await expect(flyout).toHaveCSS("backdrop-filter", menuStyle.blur);
    await expect(flyout).toHaveCSS("transition-property", "opacity, scale");
    await page.keyboard.press("ArrowLeft");
    await expect(group).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(filter).toBeFocused();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await workspace.click();
    // Reduce Motion keeps the fade and drops the movement.
    await expect(menu).toHaveCSS("transition-duration", "0.09s, 0s");
    await page.keyboard.press("Escape");
    await expect(page.locator('[role="menu"]')).toHaveCount(0);
    await page.emulateMedia({ reducedMotion: null });
    await page.keyboard.press("Meta+k");
    const palette = page.getByRole("dialog", { name: "Search everything" });
    const input = palette.getByRole("combobox");
    await expect(input).toBeFocused();
    searchStyle = await surfaceStyle(palette);
    expect(menuStyle.blur).toBe(searchStyle.blur);
    const startHeight = await palette.evaluate((view) => view.clientHeight);
    await page.keyboard.press("Tab");
    await expect(input).toHaveAttribute("placeholder", "Search memories");
    await input.fill("no matches in this category");
    await expect(palette.getByText("No results", { exact: true })).toBeVisible();
    expect(await palette.evaluate((view) => view.clientHeight)).toBe(startHeight);
    await palette.getByRole("button", { name: "Search all" }).click();
    await expect(input).toHaveValue("no matches in this category");
    await expect(input).toBeFocused();
    await page.keyboard.press("Tab");
    await palette.getByRole("button", { name: "Clear search" }).click();
    await expect(input).toHaveValue("");
    await expect(input).toBeFocused();
    await expect(palette.getByRole("button", { name: "Memories" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("ArrowDown");
    await expect(palette.getByRole("option", { selected: true })).toContainText("All sessions");
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();
    // Dialogs are glass too. The picker inside one blurs what is behind it, and closing
    // leaves nothing in the way: focus is back at once and the fading copy is removed.
    await page.getByRole("button", { name: "New project", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "New project" });
    await expect(dialog).toHaveCSS("backdrop-filter", "none");
    expect((await surfaceStyle(dialog, "::before")).blur).toBe(searchStyle.blur);
    await dialog.getByRole("button", { name: /icon/i }).first().click();
    const picker = page.getByRole("dialog", { name: /^Icon and colour/ });
    await expect(picker).toHaveCSS("backdrop-filter", menuStyle.blur);
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.locator("[data-left-behind]")).toHaveCount(0);
  } else {
    await expect(root).not.toHaveAttribute("data-platform", "darwin");
    await expect(shortcuts).toHaveText(["Ctrl ,"]);
  }
  await page.keyboard.press(`${mod}+,`);
  await page.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(root).toHaveAttribute("data-theme", "dark");
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  if (searchStyle) {
    // Settings holds menus of its own, so its glass is a layer behind its contents.
    const glass = await surfaceStyle(settings, "::before");
    // It lets more of the workspace through than Search, at the same blur radius.
    const alpha = (fill: string) => Number(fill.match(/[\d.]+(?=\)$)/)?.[0]);
    const radius = (blur: string) => blur.match(/blur\([^)]*\)/)?.[0];
    expect(alpha(glass.fill)).toBeLessThan(alpha(searchStyle.fill));
    expect(radius(glass.blur)).toBe(radius(searchStyle.blur));
    expect((await surfaceStyle(settings)).frame).toBe(searchStyle.frame);
    // Opaque panes can hide the shared material even when the frame matches.
    const content = settings.locator('[data-arrive="page"]').first();
    await expect(content).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await page.emulateMedia({ contrast: "more" });
    expect((await surfaceStyle(settings, "::before")).blur).toBe("none");
    await page.emulateMedia({ contrast: "no-preference" });
    expect((await surfaceStyle(settings, "::before")).blur).toBe(glass.blur);
  } else {
    await expect(settings).toHaveCSS("backdrop-filter", "none");
  }
  const theme = page.getByLabel("Interface theme");
  if (searchStyle) {
    // The dropdown keeps its keys: Escape closes the list and leaves Settings open.
    await theme.click();
    await expect(page.locator("select:open")).toHaveCount(1);
    const list = await theme.evaluate((el) => {
      const style = getComputedStyle(el, "::picker(select)");
      return { blur: style.backdropFilter, appearance: style.appearance };
    });
    expect(list).toEqual({ blur: searchStyle.blur, appearance: "base-select" });
    await page.keyboard.press("Escape");
    await expect(page.locator("select:open")).toHaveCount(0);
    await expect(settings).toBeVisible();
    await expect(theme).toBeFocused();
  }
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
